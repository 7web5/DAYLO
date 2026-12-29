import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const MIGRATIONS = join(import.meta.dirname, 'migrations');
type Row = Record<string, any>;

interface Stmt { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown; run(...a: unknown[]): { changes: number | bigint } }
interface Conn { exec(sql: string): unknown; prepare(sql: string): Stmt; close(): void }
const IDLE_MS = 5000;

/**
 * SQLite, either in a local file (Node's own driver) or on a hosted libSQL server.
 * Both drivers are synchronous, so a transaction can't interleave with another request.
 */
export class Db {
  private conn: Conn;
  private depth = 0;
  private used = Date.now();
  private readonly reopen: (() => Conn) | null;

  constructor(path: string, remote?: { url: string; token: string } | null) {
    if (remote) {
      const Libsql = createRequire(import.meta.url)('libsql') as new (url: string, o: object) => Conn;
      this.reopen = () => new Libsql(remote.url, { authToken: remote.token });
      this.conn = this.reopen();
      this.migrate();
      return;
    }
    this.reopen = null;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.conn = new DatabaseSync(path) as unknown as Conn;
    // secure_delete overwrites deleted rows, so deleting an account removes the bytes too.
    this.conn.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 4000;');
    if (path !== ':memory:') this.conn.exec('PRAGMA journal_mode = WAL;');
    this.migrate();
  }

  /** The server drops connections that sit idle, so start a new one after a pause. */
  private live(): Conn {
    const now = Date.now();
    if (this.reopen && this.depth === 0 && now - this.used > IDLE_MS) {
      try {
        this.conn.close();
      } catch {
        /* already gone */
      }
      this.conn = this.reopen();
    }
    this.used = now;
    return this.conn;
  }
  private stmt(sql: string): Stmt {
    return this.live().prepare(sql);
  }
  /** Don't leave deleted rows in the local write-ahead log. */
  scrub(): void {
    if (!this.reopen) this.conn.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }

  all(sql: string, ...args: unknown[]): Row[] {
    return this.stmt(sql).all(...args) as Row[];
  }
  get(sql: string, ...args: unknown[]): Row | undefined {
    const row = this.stmt(sql).get(...args) as Row | undefined;
    if (row && this.reopen) delete row._metadata; // timing details the hosted driver adds
    return row;
  }
  run(sql: string, ...args: unknown[]): number {
    return Number(this.stmt(sql).run(...args).changes);
  }
  /** Column names must come from code, never from a request. */
  insert(table: string, row: Row): void {
    const cols = Object.keys(row);
    this.run(`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => row[c]));
  }
  update(table: string, id: string, row: Row): void {
    const cols = Object.keys(row);
    if (cols.length) this.run(`UPDATE ${table} SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`, ...cols.map((c) => row[c]), id);
  }
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.live().exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.conn.exec('COMMIT');
      return out;
    } catch (e) {
      this.rollback();
      throw e;
    } finally {
      this.depth = 0;
    }
  }
  close(): void {
    this.conn.close();
  }
  private rollback(): void {
    try {
      this.conn.exec('ROLLBACK');
    } catch {
      /* the connection failed; report the original error */
    }
  }

  private migrate(): void {
    this.conn.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    const done = new Set(this.all('SELECT version FROM schema_migrations').map((r) => r.version));
    for (const file of readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(file)) continue;
      this.tx(() => {
        this.conn.exec(readFileSync(join(MIGRATIONS, file), 'utf8'));
        this.run('INSERT INTO schema_migrations VALUES (?,?)', file, new Date().toISOString());
      });
    }
  }
}
