import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { isDate, isTimeZone, diffDays } from '../../public/js/shared/dates.js';
import { deleteAccount, exportAccount } from '../account.ts';
import { Auth, checkEmail, checkName } from '../auth/auth.ts';
import type { Config } from '../config.ts';
import { AppError, invalid, notFound } from '../core/errors.ts';
import { CATEGORIES, type Category } from '../core/fields.ts';
import type { Logger } from '../core/logger.ts';
import { parseReminderDays } from '../core/validate.ts';
import { Db } from '../db/database.ts';
import { Documents } from '../documents/documents.ts';
import { waitUntil } from '@vercel/functions';
import { runMaintenance } from '../reminders/scheduler.ts';
import { createMailer, type Mailer } from '../mail/mailer.ts';
import { Records, type User } from '../records/records.ts';
import { addSamples, removeSamples, TRIAL_DAYS } from '../trial.ts';

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;
const PUBLIC = join(import.meta.dirname, '../../public');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
export const HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

type Body = Record<string, any>;
interface Ctx { req: IncomingMessage; res: ServerResponse; url: URL; p: string[]; user: User; token?: string; body: () => Promise<Body>; ip: string }
type Handler = (c: Ctx) => unknown;
interface Route { method: string; re: RegExp; open: boolean; run: Handler }

/**
 * Fixed-window counters. Sign-in, upload and similar limits live in the database, so they hold
 * across server processes. The general per-person limit is in memory: it only stops runaway loops.
 */
class Limiter {
  private readonly db: Db;
  private readonly hits = new Map<string, { n: number; until: number }>();
  constructor(db: Db) {
    this.db = db;
  }
  take(name: string, max: number, windowMs: number): void {
    const now = Date.now();
    const key = createHash('sha256').update(name).digest('hex');
    const row = this.db.get(
      'INSERT INTO limits (key,n,until) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET n=CASE WHEN until<? THEN 1 ELSE n+1 END, until=CASE WHEN until<? THEN excluded.until ELSE until END RETURNING n, until',
      key, now + windowMs, now, now,
    )!;
    this.check(row.n, row.until, max, now);
  }
  quick(key: string, max: number, windowMs: number): void {
    const now = Date.now();
    if (this.hits.size > 20_000) for (const [k, v] of this.hits) if (v.until < now) this.hits.delete(k);
    let h = this.hits.get(key);
    if (!h || h.until < now) this.hits.set(key, (h = { n: 0, until: now + windowMs }));
    this.check(++h.n, h.until, max, now);
  }
  private check(n: number, until: number, max: number, now: number): void {
    if (n > max) throw new AppError(429, 'slow_down', `Too many attempts. Try again in ${Math.max(1, Math.ceil((until - now) / 60_000))} min.`);
  }
}

export interface App { db: Db; auth: Auth; records: Records; documents: Documents; mailer: Mailer; config: Config; log: Logger; server: Server; handle: (req: IncomingMessage, res: ServerResponse) => Promise<void> }

export function createApp(config: Config, log: Logger, opts: { dbPath?: string; now?: () => Date; mailer?: Mailer } = {}): App {
  const db = new Db(opts.dbPath ?? join(config.dataDir, 'deylo.db'), config.database);
  const mailer = opts.mailer ?? createMailer(config, log);
  const auth = new Auth(db, mailer, config);
  const records = new Records(db, opts.now);
  const documents = new Documents(db, records, config);
  const limit = new Limiter(db);
  const cookie = config.production ? '__Host-deylo' : 'deylo';
  const MIN = 60_000;

  const setSession = (res: ServerResponse, token: string | null) =>
    res.setHeader('Set-Cookie', `${cookie}=${token ?? ''}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${token ? 30 * 86_400 : 0}${config.production ? '; Secure' : ''}`);
  const me = (u: User) => ({ name: u.name, email: u.is_trial ? null : u.email, trial_ends: u.is_trial ? new Date(Date.parse(u.created_at) + TRIAL_DAYS * 86_400_000).toISOString() : null, email_verified: !!u.email_verified_at, timezone: u.timezone, theme: u.theme, reminder_days: JSON.parse(u.reminder_days), email_reminders: !!u.email_reminders, created_at: u.created_at, today: records.today(u) });

  const needsAccount = () => new AppError(409, 'trial', 'Create a free account to do this.');

  const routes: Route[] = [];
  const on = (method: string, path: string, run: Handler, open = false) =>
    routes.push({ method, open, run, re: new RegExp(`^/api${path.replace(':cat', `(${CATEGORIES.join('|')})`).replace(/:id/g, '([\\w-]{1,64})')}$`) });
  const cat = (c: Ctx) => c.p[0] as Category;

  // ------------------------------------------------------- account access
  on('GET', '/session', (c) => {
    const s = auth.resolve(c.token);
    return { user: s && me(s.user), config: { email: mailer.delivers, outbox: !!mailer.outbox, claude: !!config.anthropicKey, max_file: config.maxFile } };
  }, true);
  on('POST', '/auth/signup', async (c) => {
    limit.take(`signup:${c.ip}`, 20, 60 * MIN);
    const r = await auth.signUp(await c.body());
    setSession(c.res, r.token);
    return me(r.user);
  }, true);
  // Everything works in a trial; there is just no email or password yet.
  on('POST', '/auth/trial', async (c) => {
    const current = auth.resolve(c.token);
    if (current) return me(current.user); // never replaces an open session
    limit.take(`trial:${c.ip}`, 20, 60 * MIN);
    const { timezone } = await c.body();
    const r = db.tx(() => {
      const t = auth.startTrial(timezone);
      addSamples(db, records, t.user);
      return t;
    });
    setSession(c.res, r.token);
    return me(r.user);
  }, true);
  on('POST', '/me/upgrade', async (c) => {
    if (!c.user.is_trial) throw new AppError(409, 'not_trial', 'This is already an account.');
    limit.take(`signup:${c.ip}`, 20, 60 * MIN);
    let files: string[] = [];
    const r = await auth.upgradeTrial(c.user, await c.body(), () => (files = removeSamples(db, c.user)));
    documents.storage.delete(files);
    setSession(c.res, r.token);
    return me(r.user);
  });
  on('POST', '/auth/signin', async (c) => {
    const b = await c.body();
    limit.take(`signin:${c.ip}`, 30, 15 * MIN);
    limit.take(`signin:${String(b.email).trim().toLowerCase().slice(0, 254)}`, 10, 15 * MIN);
    const r = await auth.signIn(b);
    setSession(c.res, r.token);
    return me(r.user);
  }, true);
  on('POST', '/auth/signout', (c) => {
    auth.signOut(c.token);
    setSession(c.res, null);
    // Drop anything the browser cached for this account.
    c.res.setHeader('Clear-Site-Data', '"cache"');
  }, true);
  on('POST', '/auth/forgot', async (c) => {
    const { email } = await c.body();
    limit.take(`forgot:${c.ip}`, 10, 60 * MIN);
    limit.take(`forgot:${String(email).trim().toLowerCase().slice(0, 254)}`, 3, 60 * MIN);
    checkEmail(email);
    // Not awaited, so response time doesn't reveal whether the account exists.
    background(auth.requestReset(email).catch((e) => log('error', 'reset email failed', { error: (e as Error).message })));
  }, true);
  on('POST', '/auth/reset', async (c) => {
    limit.take(`reset:${c.ip}`, 20, 60 * MIN);
    const b = await c.body();
    const r = await auth.reset(b.token, b.password);
    setSession(c.res, r.token);
    return me(r.user);
  }, true);
  on('POST', '/auth/verify', async (c) => auth.verifyEmail((await c.body()).token), true);

  /** Daily job for hosts without a long-running process. Vercel sends the secret itself. */
  on('GET', '/cron', async (c) => {
    const sha = (v: string) => createHash('sha256').update(v).digest();
    if (!config.cronSecret || !timingSafeEqual(sha(c.req.headers.authorization ?? ''), sha(`Bearer ${config.cronSecret}`))) throw notFound('That page');
    await runMaintenance({ db, records, documents, mailer, config, log }, true);
  }, true);

  // ------------------------------------------------------------- settings
  on('GET', '/me', (c) => me(c.user));
  on('PATCH', '/me', async (c) => {
    const b = await c.body();
    const set: Body = {};
    if ('name' in b) set.name = checkName(b.name);
    if ('theme' in b) {
      if (!['light', 'dark', 'system'].includes(b.theme)) throw invalid({ theme: 'Choose light, dark or system.' });
      set.theme = b.theme;
    }
    if ('timezone' in b) {
      if (!isTimeZone(b.timezone)) throw invalid({ timezone: 'Choose a timezone from the list.' });
      set.timezone = b.timezone;
    }
    if ('reminder_days' in b) set.reminder_days = JSON.stringify(parseReminderDays(b.reminder_days));
    if ('email_reminders' in b) set.email_reminders = b.email_reminders ? 1 : 0;
    if ('email' in b && c.user.is_trial) throw needsAccount();
    if ('email' in b && String(b.email).trim() !== c.user.email) {
      set.email = checkEmail(b.email);
      limit.take(`pw:${c.user.id}`, 10, 15 * MIN);
      await auth.requirePassword(c.user.id, b.current_password);
      if (db.get('SELECT 1 FROM users WHERE email=? AND id<>?', set.email, c.user.id)) throw new AppError(409, 'email_taken', 'That email is already used by another account.', { fields: { email: 'That email is already used by another account.' } });
      set.email_verified_at = null;
    }
    if (Object.keys(set).length) db.update('users', c.user.id, { ...set, updated_at: new Date().toISOString() });
    const user = auth.user(c.user.id)!;
    if (set.timezone || set.reminder_days) records.refresh(user, true);
    if (set.email && mailer.delivers) background(auth.sendVerification(user.id, user.email).catch(() => {}));
    return me(user);
  });
  on('POST', '/me/verify-email', async (c) => {
    if (c.user.is_trial) throw needsAccount();
    if (!mailer.delivers) throw new AppError(409, 'no_email', 'Email isn’t set up on this server.');
    limit.take(`verify:${c.user.id}`, 5, 60 * MIN);
    await auth.sendVerification(c.user.id, c.user.email);
  });
  on('POST', '/me/password', async (c) => {
    if (c.user.is_trial) throw needsAccount();
    const b = await c.body();
    limit.take(`pw:${c.user.id}`, 10, 15 * MIN);
    setSession(c.res, await auth.changePassword(c.user, b.current_password, b.password));
  });
  on('GET', '/me/export', (c) => {
    limit.take(`export:${c.user.id}`, 10, 60 * MIN);
    c.res.setHeader('Content-Disposition', 'attachment; filename="deylo-export.json"');
    return exportAccount(db, records, documents, c.user);
  });
  on('POST', '/me/delete', async (c) => {
    limit.take(`pw:${c.user.id}`, 10, 15 * MIN);
    if (!c.user.is_trial) await auth.requirePassword(c.user.id, (await c.body()).current_password);
    deleteAccount(db, documents, c.user);
    setSession(c.res, null);
  });

  // ------------------------------------------------ calendar and checklist
  on('GET', '/dashboard', (c) => records.dashboard(c.user));
  on('GET', '/events', (c) => {
    const [from, to] = [c.url.searchParams.get('from'), c.url.searchParams.get('to')];
    if (!isDate(from) || !isDate(to) || diffDays(from, to) > 400 || diffDays(from, to) < 0) throw new AppError(400, 'bad_range', 'Choose a valid date range.');
    return records.events(c.user, from!, to!);
  });
  on('POST', '/tasks/:id/postpone', async (c) => records.postpone(c.user, c.p[0], (await c.body()).postponed_to ?? null));
  on('POST', '/reminders/:id/dismiss', (c) => records.dismissReminder(c.user, c.p[0]));

  // -------------------------------------------------------------- records
  on('GET', '/records/:cat', (c) => {
    const q = c.url.searchParams;
    return records.list(c.user, cat(c), { search: q.get('q')?.slice(0, 200), filter: q.get('filter') ?? undefined, sort: q.get('sort') ?? undefined, limit: Number(q.get('limit')) || undefined, offset: Number(q.get('offset')) || undefined });
  });
  on('POST', '/records/:cat', async (c) => records.create(c.user, cat(c), await c.body()));
  on('GET', '/records/:cat/:id', (c) => {
    records.refresh(c.user);
    return records.get(c.user, cat(c), c.p[1]);
  });
  on('PATCH', '/records/:cat/:id', async (c) => records.update(c.user, cat(c), c.p[1], await c.body()));
  on('DELETE', '/records/:cat/:id', (c) => documents.storage.delete(records.remove(c.user, cat(c), c.p[1])));
  on('POST', '/records/:cat/:id/actions', async (c) => {
    const b = await c.body();
    return records.act(c.user, cat(c), c.p[1], String(b.action), b);
  });
  on('POST', '/records/:cat/:id/undo', (c) => records.undo(c.user, cat(c), c.p[1]));

  // ------------------------------------------------------------ documents
  on('POST', '/documents', async (c) => {
    limit.take(`upload:${c.user.id}`, 60, 60 * MIN);
    let name = 'document';
    try {
      name = decodeURIComponent(String(c.req.headers['x-filename'] ?? name));
    } catch {
      /* keep the default */
    }
    return documents.add(c.user, await readBody(c.req, config.maxFile, `That file is over the ${mb(config.maxFile)} limit.`), name);
  });
  on('POST', '/documents/:id/extract', async (c) => {
    const b = await c.body();
    if (!CATEGORIES.includes(b.category)) throw new AppError(400, 'bad_category', 'Unknown category.');
    limit.take(`extract:${c.user.id}`, 40, 60 * MIN);
    return documents.extract(c.user, c.p[0], b.category, b.method, b.consent);
  });
  on('POST', '/documents/:id/attach', async (c) => {
    const b = await c.body();
    documents.attach(c.user, c.p[0], b.record_id, b.kind);
  });
  on('DELETE', '/documents/:id', (c) => documents.remove(c.user, c.p[0]));
  on('GET', '/documents/:id/file', (c) => {
    const f = documents.file(c.user, c.p[0]);
    c.res.writeHead(200, { 'Content-Type': f.mime === 'text/plain' ? 'text/plain; charset=utf-8' : f.mime, 'Content-Length': f.data.length, 'Cache-Control': 'private, no-store', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(f.filename)}` });
    c.res.end(f.data);
  });

  // ---------------------------------------------------------------- server
  const origins = new Set([config.appUrl, ...config.altUrls, ...(config.production ? [] : [`http://localhost:${config.port}`, `http://127.0.0.1:${config.port}`])]);

  async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
    const matches = routes.map((r) => ({ r, m: url.pathname.match(r.re) })).filter((x) => x.m);
    const hit = matches.find((x) => x.r.method === req.method);
    if (!hit) throw matches.length ? new AppError(405, 'method', 'Not supported.') : notFound('That page');
    // SameSite cookies plus an Origin check stop other sites acting for the user.
    if (req.method !== 'GET' && (req.headers.origin ? !origins.has(req.headers.origin) && !sameHost(req.headers.origin, req.headers.host) : req.headers['x-deylo'] !== '1')) throw new AppError(403, 'origin', 'This request came from another site.');
    const token = req.headers.cookie?.split(/;\s*/).find((x) => x.startsWith(`${cookie}=`))?.slice(cookie.length + 1);
    const session = hit.r.open ? null : auth.resolve(token);
    if (!hit.r.open && !session) throw new AppError(401, 'signed_out', 'Your session has ended. Sign in again.');
    if (session?.renewed) setSession(res, token!);
    const ip = (config.trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)?.trim()) || req.socket.remoteAddress || '';
    if (session) limit.quick(`api:${session.user.id}`, 600, MIN);
    const body = async (): Promise<Body> => {
      const raw = await readBody(req, 256 * 1024);
      try {
        const v = raw.length ? JSON.parse(raw.toString('utf8')) : {};
        if (v && typeof v === 'object' && !Array.isArray(v)) return v;
      } catch {
        /* handled below */
      }
      throw new AppError(400, 'bad_json', 'The request could not be read.');
    };
    const out = await hit.r.run({ req, res, url, p: hit.m!.slice(1), user: session?.user as User, token, body, ip });
    if (!res.headersSent) json(res, 200, out ?? { ok: true });
  }

  async function page(res: ServerResponse, pathname: string): Promise<void> {
    const ext = extname(pathname);
    const file = ext ? normalize(join(PUBLIC, decodeURIComponent(pathname))) : join(PUBLIC, 'index.html');
    if (!file.startsWith(PUBLIC + sep) || !MIME[extname(file)]) throw notFound('That page');
    const data = await readFile(file).catch(() => {
      throw notFound('That page');
    });
    res.writeHead(200, { 'Content-Type': MIME[extname(file)], 'Cache-Control': ext === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache', 'Content-Length': data.length });
    res.end(data);
  }

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    for (const [k, v] of Object.entries(HEADERS)) res.setHeader(k, v);
    if (config.production) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    try {
      const url = new URL(req.url ?? '/', 'http://local');
      if (url.pathname.startsWith('/api/')) await api(req, res, url);
      else if (req.method === 'GET' || req.method === 'HEAD') await page(res, url.pathname);
      else throw new AppError(405, 'method', 'Not supported.');
    } catch (e) {
      const known = e instanceof AppError;
      if (!known) log('error', 'request failed', { method: req.method, path: req.url?.split('?')[0], error: (e as Error).stack });
      if (res.headersSent) return void res.end();
      json(res, known ? e.status : 500, { error: known ? { code: e.code, message: e.message, ...e.extra } : { code: 'server', message: 'Something went wrong on our side. Nothing was changed. Try again.' } });
    }
  };
  return { db, auth, records, documents, mailer, config, log, handle, server: createServer(handle) };
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

/** True when a request comes from a page on the very address it was sent to. */
function sameHost(origin: string, host: string | undefined): boolean {
  return !!host && URL.canParse(origin) && new URL(origin).host === host;
}

/** Lets work finish after the reply. Serverless hosts otherwise freeze it. */
function background(work: Promise<unknown>): void {
  waitUntil(work);
}

async function readBody(req: IncomingMessage, max: number, tooLarge = 'That request is too large.'): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size <= max) chunks.push(c);
    else if (size > max * 2) break; // keep reading a little so the browser receives the error
  }
  if (size > max) throw new AppError(413, 'too_large', tooLarge);
  return Buffer.concat(chunks);
}
