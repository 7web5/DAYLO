import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AppError } from '../core/errors.ts';
import type { Db } from '../db/database.ts';

export const MAX_TOTAL = 200 * 1024 * 1024;

interface Place { write(name: string, data: Buffer): void; read(name: string): Buffer; remove(name: string): void }

export function onDisk(dataDir: string): Place {
  const dir = join(dataDir, 'documents');
  mkdirSync(dir, { recursive: true });
  return {
    write: (n, data) => writeFileSync(join(dir, n), data, { mode: 0o600 }),
    read: (n) => readFileSync(join(dir, n)),
    remove: (n) => rmSync(join(dir, n), { force: true }),
  };
}
export function inDatabase(db: Db): Place {
  return {
    write: (n, data) => db.insert('blobs', { name: n, data }),
    read: (n) => Buffer.from(db.get('SELECT data FROM blobs WHERE name=?', n)!.data),
    remove: (n) => void db.run('DELETE FROM blobs WHERE name=?', n),
  };
}

/** Files are encrypted before they are stored, under random names. */
export class Storage {
  private readonly place: Place;
  private readonly key: Buffer;
  constructor(place: Place, key: Buffer) {
    this.place = place;
    this.key = key;
  }
  put(data: Buffer): string {
    const name = randomUUID();
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.key, iv);
    c.setAAD(Buffer.from(name)); // a file swapped for another one fails to decrypt
    const body = Buffer.concat([c.update(data), c.final()]);
    this.place.write(name, Buffer.concat([iv, c.getAuthTag(), body]));
    return name;
  }
  get(name: string): Buffer {
    const raw = this.place.read(name);
    const d = createDecipheriv('aes-256-gcm', this.key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(name));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
  }
  delete(names: string[]): void {
    for (const n of names) this.place.remove(n);
  }
}

/** Identifies a file from its contents. The name and declared type are not trusted. */
export function sniff(data: Buffer): 'image/png' | 'image/jpeg' | 'application/pdf' | 'text/plain' {
  if (data.length === 0) throw new AppError(422, 'empty_file', 'That file is empty.');
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 1024).includes('%PDF-')) return 'application/pdf';
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (!/[\x00-\x08\x0e-\x1f]/.test(text)) return 'text/plain';
  } catch {
    /* not text */
  }
  throw new AppError(415, 'bad_type', 'DEYLO can read PNG, JPG and PDF files, or pasted text. This file is something else.');
}

export const safeName = (s: string): string => s.replace(/[\x00-\x1f\x7f/\\:*?"<>|]+/g, ' ').trim().slice(0, 120) || 'document';
