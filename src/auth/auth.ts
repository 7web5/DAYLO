import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { isTimeZone } from '../../public/js/shared/dates.js';
import type { Config } from '../config.ts';
import { AppError, invalid } from '../core/errors.ts';
import type { Db } from '../db/database.ts';
import type { Mailer } from '../mail/mailer.ts';
import type { User } from '../records/records.ts';
import { waitUntil } from '@vercel/functions';

/**
 * Accounts and sessions, built on Node's own crypto and OWASP's published
 * parameters: scrypt (N=2^17, r=8, p=1) with a random salt per password, and
 * random 256-bit session tokens of which only a hash is stored.
 */
const COST = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const SESSION_DAYS = 30;
const DAY = 86_400_000;
export const MIN_PASSWORD = 10;

const derive = (password: string, salt: Buffer, opts: ScryptOptions): Promise<Buffer> =>
  new Promise((ok, no) => scrypt(password.normalize('NFKC'), salt, 32, opts, (e, k) => (e ? no(e) : ok(k))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, COST);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, N, r, p, salt, key] = stored.split('$');
  const want = Buffer.from(key, 'base64');
  const got = await derive(password, Buffer.from(salt, 'base64'), { N: +N, r: +r, p: +p, maxmem: COST.maxmem });
  return timingSafeEqual(want, got);
}

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const COMMON = ['password', '1234567890', 'qwertyuiop', 'letmein', 'iloveyou', 'deylo'];

export function checkPassword(pw: unknown, email = ''): string {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD) throw invalid({ password: `Use at least ${MIN_PASSWORD} characters.` });
  if (pw.length > 200) throw invalid({ password: 'Use 200 characters or fewer.' });
  const low = pw.toLowerCase();
  const local = email.split('@')[0].toLowerCase();
  if (new Set(low).size < 5 || COMMON.some((c) => low.replace(/[\d\W_]+$/, '') === c || low === c) || (local.length > 3 && low.replace(/\d+$/, '') === local)) {
    throw invalid({ password: 'That password is easy to guess. Try a short phrase of unrelated words.' });
  }
  return pw;
}
export function checkEmail(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > 254 || !/^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(s)) throw invalid({ email: 'Enter an email address like name@example.com.' });
  return s;
}
export function checkName(v: unknown): string {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!s || s.length > 80) throw invalid({ name: 'Enter your name (up to 80 characters).' });
  return s;
}

export class Auth {
  private readonly db: Db;
  private readonly mailer: Mailer;
  private readonly config: Config;
  private readonly decoy = hashPassword(randomBytes(12).toString('hex'));
  constructor(db: Db, mailer: Mailer, config: Config) {
    this.db = db;
    this.mailer = mailer;
    this.config = config;
  }

  private async checkNew(b: Record<string, unknown>) {
    const errors: Record<string, string> = {};
    const attempt = <T>(fn: () => T): T | undefined => {
      try {
        return fn();
      } catch (e) {
        Object.assign(errors, (e as AppError).extra.fields);
      }
    };
    const name = attempt(() => checkName(b.name));
    const email = attempt(() => checkEmail(b.email));
    const password = attempt(() => checkPassword(b.password, email));
    if (Object.keys(errors).length) throw invalid(errors);
    const taken = () => new AppError(409, 'email_taken', 'An account with this email already exists.', { fields: { email: 'An account with this email already exists. Sign in instead.' } });
    if (this.db.get('SELECT 1 FROM users WHERE email=?', email)) throw taken();
    return { name: name!, email: email!, hash: await hashPassword(password!), taken };
  }

  async signUp(b: Record<string, unknown>): Promise<{ user: User; token: string }> {
    const { name, email, hash, taken } = await this.checkNew(b);
    const now = new Date().toISOString();
    const id = randomUUID();
    try {
      this.db.insert('users', {
        id, name, email, password_hash: hash, created_at: now, updated_at: now,
        timezone: isTimeZone(b.timezone) ? b.timezone : 'America/New_York',
        theme: ['light', 'dark', 'system'].includes(b.theme as string) ? b.theme : 'light',
      });
    } catch (e) {
      if (/UNIQUE/.test((e as Error).message)) throw taken(); // two sign-ups at once
      throw e;
    }
    if (this.mailer.delivers) waitUntil(this.sendVerification(id, email).catch(() => {}));
    return { user: this.user(id)!, token: this.startSession(id) };
  }

  /** A private account with no email or password: only this browser's session can open it. */
  startTrial(timezone: unknown): { user: User; token: string } {
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db.insert('users', {
      id, name: 'Guest', email: `${id}@trial.invalid`, password_hash: '', is_trial: 1, email_reminders: 0, created_at: now, updated_at: now,
      timezone: isTimeZone(timezone) ? timezone : 'America/New_York',
    });
    return { user: this.user(id)!, token: this.startSession(id) };
  }
  /** Turns a trial into an account, keeping what the person added. `also` runs in the same transaction. */
  async upgradeTrial(user: User, b: Record<string, unknown>, also: () => void): Promise<{ user: User; token: string }> {
    const { name, email, hash, taken } = await this.checkNew(b);
    try {
      this.db.tx(() => {
        const done = this.db.run('UPDATE users SET name=?, email=?, password_hash=?, is_trial=0, email_reminders=1, updated_at=? WHERE id=? AND is_trial=1', name, email, hash, new Date().toISOString(), user.id);
        if (!done) throw new AppError(409, 'not_trial', 'This is already an account.');
        also();
        this.db.run('DELETE FROM sessions WHERE user_id=?', user.id);
      });
    } catch (e) {
      if (/UNIQUE/.test((e as Error).message)) throw taken();
      throw e;
    }
    if (this.mailer.delivers) waitUntil(this.sendVerification(user.id, email).catch(() => {}));
    return { user: this.user(user.id)!, token: this.startSession(user.id) };
  }

  async signIn(b: Record<string, unknown>): Promise<{ user: User; token: string }> {
    const email = typeof b.email === 'string' ? b.email.trim() : '';
    const password = typeof b.password === 'string' ? b.password.slice(0, 200) : '';
    const row = this.db.get('SELECT id, password_hash FROM users WHERE email=? AND is_trial=0', email);
    // Same work and same answer whether or not the account exists.
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.decoy));
    if (!row || !ok) throw new AppError(401, 'bad_credentials', 'That email and password don’t match an account.');
    return { user: this.user(row.id)!, token: this.startSession(row.id) };
  }

  startSession(userId: string): string {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.run('DELETE FROM sessions WHERE expires_at<?', new Date(now).toISOString());
    this.db.insert('sessions', { token_hash: sha(token), user_id: userId, created_at: new Date(now).toISOString(), expires_at: new Date(now + SESSION_DAYS * DAY).toISOString() });
    return token;
  }
  /** Sessions renew while in use, at most one write a day. */
  resolve(token: string | undefined): { user: User; renewed: boolean } | null {
    if (!token) return null;
    const s = this.db.get('SELECT * FROM sessions WHERE token_hash=?', sha(token));
    if (!s || s.expires_at < new Date().toISOString()) return null;
    const renewed = Date.parse(s.expires_at) - Date.now() < (SESSION_DAYS - 1) * DAY;
    if (renewed) this.db.run('UPDATE sessions SET expires_at=? WHERE token_hash=?', new Date(Date.now() + SESSION_DAYS * DAY).toISOString(), s.token_hash);
    const user = this.user(s.user_id);
    return user ? { user, renewed } : null;
  }
  signOut(token: string | undefined): void {
    if (token) this.db.run('DELETE FROM sessions WHERE token_hash=?', sha(token));
  }
  user(id: string): User | undefined {
    return this.db.get('SELECT id,name,email,timezone,theme,reminder_days,email_reminders,email_verified_at,synced_on,created_at,is_trial FROM users WHERE id=?', id) as User | undefined;
  }
  async requirePassword(userId: string, password: unknown): Promise<void> {
    const row = this.db.get('SELECT password_hash FROM users WHERE id=?', userId)!;
    if (typeof password !== 'string' || !(await verifyPassword(password.slice(0, 200), row.password_hash))) {
      throw invalid({ current_password: 'That isn’t your current password.' });
    }
  }
  /** Changing a password signs out every other device. */
  async changePassword(user: User, current: unknown, next: unknown): Promise<string> {
    await this.requirePassword(user.id, current);
    await this.setPassword(user.id, checkPassword(next, user.email));
    return this.startSession(user.id);
  }
  private async setPassword(userId: string, password: string): Promise<void> {
    const hash = await hashPassword(password);
    this.db.tx(() => {
      this.db.update('users', userId, { password_hash: hash, updated_at: new Date().toISOString() });
      this.db.run('DELETE FROM sessions WHERE user_id=?', userId);
      this.db.run("DELETE FROM email_tokens WHERE user_id=? AND purpose='reset'", userId);
    });
  }

  private emailToken(userId: string, email: string, purpose: 'reset' | 'verify', ttl: number): string {
    const token = randomBytes(32).toString('base64url');
    this.db.run('DELETE FROM email_tokens WHERE user_id=? AND purpose=?', userId, purpose);
    this.db.insert('email_tokens', { token_hash: sha(token), user_id: userId, purpose, email, expires_at: new Date(Date.now() + ttl).toISOString() });
    return token;
  }
  private takeToken(token: unknown, purpose: string): Record<string, any> {
    const row = typeof token === 'string' && this.db.get('SELECT * FROM email_tokens WHERE token_hash=? AND purpose=?', sha(token), purpose);
    if (!row || row.expires_at < new Date().toISOString()) throw new AppError(400, 'bad_token', 'This link has expired or was already used. Request a new one.');
    return row;
  }

  /** Answers the same way for unknown addresses, so it can't be used to find accounts. */
  async requestReset(emailInput: unknown): Promise<void> {
    const email = checkEmail(emailInput);
    const row = this.db.get('SELECT id, email FROM users WHERE email=? AND is_trial=0', email);
    if (!row) return;
    const token = this.emailToken(row.id, row.email, 'reset', 3_600_000);
    // The token sits after "#", so browsers never send it in a request or Referer.
    await this.mailer.send({
      to: row.email, subject: 'Reset your DEYLO password',
      text: `Someone asked to reset the password for this DEYLO account.\n\nChoose a new password (the link works once, for one hour):\n${this.config.appUrl}/reset#${token}\n\nIf this wasn't you, ignore this email. Your password hasn't changed.`,
    });
  }
  async reset(token: unknown, password: unknown): Promise<{ user: User; token: string }> {
    const row = this.takeToken(token, 'reset');
    await this.setPassword(row.user_id, checkPassword(password, row.email));
    this.db.run('UPDATE users SET email_verified_at=coalesce(email_verified_at,?) WHERE id=? AND email=?', new Date().toISOString(), row.user_id, row.email);
    return { user: this.user(row.user_id)!, token: this.startSession(row.user_id) };
  }
  async sendVerification(userId: string, email: string): Promise<void> {
    const token = this.emailToken(userId, email, 'verify', 3 * DAY);
    await this.mailer.send({ to: email, subject: 'Confirm your email for DEYLO', text: `Confirm this address so DEYLO can send your reminders here:\n${this.config.appUrl}/verify#${token}\n\nThe link works for three days.` });
  }
  verifyEmail(token: unknown): void {
    const row = this.takeToken(token, 'verify');
    this.db.run('UPDATE users SET email_verified_at=? WHERE id=? AND email=?', new Date().toISOString(), row.user_id, row.email);
    this.db.run('DELETE FROM email_tokens WHERE token_hash=?', row.token_hash);
  }
}
