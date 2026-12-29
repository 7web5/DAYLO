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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const vercel = !!env.VERCEL;
  const production = vercel || env.NODE_ENV === 'production';
  const port = Number(env.PORT || 8790);
  const dataDir = resolve(env.DATA_DIR || './data');
  const appUrl = (env.APP_URL || (env.VERCEL_PROJECT_PRODUCTION_URL && `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`) || `http://localhost:${port}`).replace(/\/$/, '');
  if (production && !appUrl.startsWith('https://')) throw new Error('In production APP_URL must be the https:// address people use.');
  const database = env.TURSO_DATABASE_URL ? { url: env.TURSO_DATABASE_URL, token: env.TURSO_AUTH_TOKEN ?? '' } : null;
  // Vercel's disk is wiped between requests: refuse to start rather than lose people's data.
  if (vercel && !database) throw new Error('On Vercel, DEYLO needs TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. See the README.');
  return {
    database,
    altUrls: [env.VERCEL_URL, env.VERCEL_BRANCH_URL].filter(Boolean).map((h) => `https://${h}`),
    maxFile: (vercel ? 4 : 10) * 1024 * 1024, // Vercel refuses requests over 4.5 MB
    cronSecret: env.CRON_SECRET || null,
    port, production, appUrl, dataDir,
    encryptionKey: loadKey(env.ENCRYPTION_KEY, dataDir, production),
    anthropicKey: env.ANTHROPIC_API_KEY || null,
    anthropicModel: env.ANTHROPIC_MODEL || 'claude-opus-5-6',
    resendKey: env.RESEND_API_KEY || null,
    mailFrom: env.MAIL_FROM || 'DEYLO <onboarding@resend.dev>',
    trustProxy: vercel || env.TRUST_PROXY === 'true',
  };
}

function loadKey(value: string | undefined, dataDir: string, production: boolean): Buffer {
  if (value) {
    if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('ENCRYPTION_KEY must be 64 hexadecimal characters.');
    return Buffer.from(value, 'hex');
  }
  if (production) throw new Error('ENCRYPTION_KEY is required in production. See .env.example.');
  // Local use: create one key and keep it, so documents stay readable after a restart.
  const file = join(dataDir, 'encryption.key');
  if (!existsSync(file)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  return Buffer.from(readFileSync(file, 'utf8').trim(), 'hex');
}
