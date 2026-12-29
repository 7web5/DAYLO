import { randomUUID } from 'node:crypto';
import type { Config } from '../config.ts';
import { AppError, notFound } from '../core/errors.ts';
import type { Category } from '../core/fields.ts';
import type { Db } from '../db/database.ts';
import type { Records, User } from '../records/records.ts';
import { createClaudeExtractor } from './claude.ts';
import { readText } from './read.ts';
import { extractByRules, type Extraction } from './rules.ts';
import { inDatabase, MAX_TOTAL, onDisk, safeName, sniff, Storage } from './storage.ts';

const MAX_TRIAL = 30 * 1024 * 1024;

export class Documents {
  private readonly db: Db;
  private readonly records: Records;
  private readonly maxFile: number;
  readonly storage: Storage;
  private readonly claude: ReturnType<typeof createClaudeExtractor> | null;
  constructor(db: Db, records: Records, config: Config) {
    this.db = db;
    this.records = records;
    this.storage = new Storage(config.database ? inDatabase(db) : onDisk(config.dataDir), config.encryptionKey);
    this.maxFile = config.maxFile;
    this.claude = config.anthropicKey ? createClaudeExtractor(config.anthropicKey, config.anthropicModel) : null;
  }

  add(user: User, data: Buffer, filename: string) {
    if (data.length > this.maxFile) throw new AppError(413, 'too_large', 'That file is too large.');
    const mime = sniff(data);
    const used = this.db.get('SELECT coalesce(sum(size),0) n FROM documents WHERE user_id=?', user.id)!.n;
    if (user.is_trial && used + data.length > MAX_TRIAL) throw new AppError(413, 'quota', 'A trial can hold 30 MB of documents. Create a free account for more room.');
    if (used + data.length > MAX_TOTAL) throw new AppError(413, 'quota', 'Your document storage is full (200 MB). Delete some uploaded documents first.');
    const doc = { id: randomUUID(), user_id: user.id, filename: safeName(filename), mime, size: data.length, storage_key: this.storage.put(data), created_at: this.records.now().toISOString() };
    this.db.insert('documents', doc);
    return { id: doc.id, filename: doc.filename, mime, size: doc.size };
  }

  private row(user: User, id: string) {
    const d = this.db.get('SELECT * FROM documents WHERE id=? AND user_id=?', id, user.id);
    if (!d) throw notFound('That document');
    return d;
  }
  file(user: User, id: string) {
    const d = this.row(user, id);
    return { data: this.storage.get(d.storage_key), mime: d.mime as string, filename: d.filename as string };
  }

  async extract(user: User, id: string, category: Category, method: unknown, consent: unknown): Promise<Extraction> {
    const d = this.row(user, id);
    const today = this.records.today(user);
    const useClaude = method === 'claude';
    if (useClaude && !this.claude) throw new AppError(409, 'ai_off', 'Reading with Claude isn’t set up on this server.');
    // Trials are anonymous, so they can't spend the operator's Claude budget.
    if (useClaude && user.is_trial) throw new AppError(403, 'ai_trial', 'Reading with Claude needs a free account.');
    if (useClaude && consent !== true) throw new AppError(400, 'consent', 'Agree to send this document to Anthropic first.');
    this.db.update('documents', id, { state: 'processing', ...(useClaude && { ai_consent_at: this.records.now().toISOString() }) });
    try {
      const data = this.storage.get(d.storage_key);
      let result: Extraction;
      if (useClaude) {
        // Image text isn't read locally here, so quotes from images can't be double-checked.
        const pages = d.mime.startsWith('image/') ? null : await readText(d.mime, data).catch(() => null);
        const readable = pages && pages.join('').trim().length > 40 ? pages : null;
        result = await this.claude!(category, { mime: d.mime, data, pages: readable }, today);
      } else {
        const pages = await readText(d.mime, data);
        if (pages.join('').trim().length < 8) {
          throw new AppError(422, 'no_text', d.mime === 'application/pdf' ? 'This PDF has no readable text; it looks like a scan. Upload a photo or screenshot of the page instead, or enter the details yourself.' : 'No readable text was found. Try a sharper, closer image, or enter the details yourself.');
        }
        result = extractByRules(category, pages, today);
      }
      this.db.update('documents', id, { state: 'extracted', extraction: JSON.stringify(result) });
      return result;
    } catch (e) {
      this.db.update('documents', id, { state: 'failed' });
      throw e;
    }
  }

  attach(user: User, id: string, recordId: unknown, kind: unknown): void {
    const d = this.row(user, id);
    if (d.record_id) throw new AppError(409, 'attached', 'That document already belongs to a record.');
    if (!this.db.get('SELECT 1 FROM records WHERE id=? AND user_id=?', recordId, user.id)) throw notFound('That record');
    this.db.update('documents', id, { record_id: recordId, kind: kind === 'confirmation' ? 'confirmation' : 'source' });
    this.records.log(user, recordId as string, kind === 'confirmation' ? 'Confirmation added' : 'Document added', d.filename);
  }

  remove(user: User, id: string): void {
    const d = this.row(user, id);
    this.db.run('DELETE FROM documents WHERE id=?', id);
    this.storage.delete([d.storage_key]);
    if (d.record_id) this.records.log(user, d.record_id, 'Document deleted', d.filename);
  }

  /** Uploads that were never saved to a record are removed after a day. */
  purgeAbandoned(): number {
    const old = this.db.all('SELECT id, storage_key FROM documents WHERE record_id IS NULL AND created_at<?', new Date(this.records.now().getTime() - 86_400_000).toISOString());
    for (const d of old) this.db.run('DELETE FROM documents WHERE id=?', d.id);
    this.storage.delete(old.map((d) => d.storage_key));
    return old.length;
  }
}
