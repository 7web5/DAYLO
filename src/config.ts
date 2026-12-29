import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface Config {
  port: number;
  production: boolean;
  appUrl: string;
  dataDir: string;
  /** A hosted libSQL (Turso) database. Without it, everything lives in dataDir. */
  database: { url: string; token: string } | null;
  /** Other addresses this deployment answers on, such as Vercel previews. */
  altUrls: string[];
  maxFile: number;
  cronSecret: string | null;
  /** Encrypts uploaded documents at rest (AES-256-GCM). */
  encryptionKey: Buffer;
  anthropicKey: string | null;
  anthropicModel: string;
  resendKey: string | null;
  mailFrom: string;
  trustProxy: boolean;
}

/** A problem the site's owner can fix. Messages name settings, never their values. */
export class SetupError extends Error {}

/** Vercel's storage add-ons may put a prefix in front of the names. */
function find(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const key = env[name] ? name : Object.keys(env).find((k) => k.endsWith(`_${name}`) && env[k]);
  return key && env[key]?.trim();
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const vercel = !!env.VERCEL;
  const production = vercel || env.NODE_ENV === 'production';
  const port = Number(env.PORT || 8790);
  const dataDir = resolve(env.DATA_DIR || './data');
  const host = env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  const appUrl = (env.APP_URL || (host && `https://${host}`) || `http://localhost:${port}`).replace(/\/$/, '');
  const [dbUrl, dbToken] = [find(env, 'TURSO_DATABASE_URL'), find(env, 'TURSO_AUTH_TOKEN')];
  const database = dbUrl ? { url: dbUrl, token: dbToken ?? '' } : null;
  // Vercel's disk is wiped between requests: refuse to start rather than lose people's data.
  const missing = vercel ? [!dbUrl && 'TURSO_DATABASE_URL', !dbToken && 'TURSO_AUTH_TOKEN', !env.ENCRYPTION_KEY?.trim() && 'ENCRYPTION_KEY'].filter(Boolean) : [];
  if (missing.length) throw new SetupError(`Missing in Vercel’s environment variables: ${missing.join(', ')}. Add ${missing.length === 1 ? 'it' : 'them'}, then redeploy.`);
  if (production && !appUrl.startsWith('https://')) throw new SetupError('Set APP_URL to the https:// address people use.');
  return {
    database,
    altUrls: [env.VERCEL_URL, env.VERCEL_BRANCH_URL].filter(Boolean).map((h) => `https://${h}`),
    maxFile: (vercel ? 4 : 10) * 1024 * 1024, // Vercel refuses requests over 4.5 MB
    cronSecret: env.CRON_SECRET || null,
    port, production, appUrl, dataDir,
    encryptionKey: loadKey(env.ENCRYPTION_KEY?.trim(), dataDir, production),
    anthropicKey: env.ANTHROPIC_API_KEY || null,
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-6',
    resendKey: env.RESEND_API_KEY || null,
    mailFrom: env.MAIL_FROM || 'DEYLO <onboarding@resend.dev>',
    trustProxy: vercel || env.TRUST_PROXY === 'true',
  };
}

function loadKey(value: string | undefined, dataDir: string, production: boolean): Buffer {
  if (value) {
    if (!/^[0-9a-f]{64}$/i.test(value)) throw new SetupError('ENCRYPTION_KEY must be exactly 64 characters, using only 0-9 and a-f.');
    return Buffer.from(value, 'hex');
  }
  if (production) throw new SetupError('ENCRYPTION_KEY is required in production. See .env.example.');
  // Local use: create one key and keep it, so documents stay readable after a restart.
  const file = join(dataDir, 'encryption.key');
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
}
