import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { loadConfig } from '../src/config.ts';
import type { Mail } from '../src/mail/mailer.ts';
import { createApp } from '../src/server/server.ts';

export async function boot(start = '2027-01-01T17:00:00Z') {
  const dir = mkdtempSync(join(tmpdir(), 'deylo-'));
  const clock = { now: new Date(start) };
  const mails: Mail[] = [];
  // Set DEYLO_TEST_DB to a disposable libSQL server to run the same tests in hosted mode.
  const config = loadConfig({ DATA_DIR: dir, TURSO_DATABASE_URL: process.env.DEYLO_TEST_DB });
  const app = createApp(config, (l, m, x) => l === 'error' && console.error(m, x), { now: () => clock.now, mailer: { delivers: true, send: async (m) => void mails.push(m) } });
  await new Promise<void>((ok) => app.server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}/api`;

  const client = () => {
    let cookie = '';
    return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> => {
      const raw = body instanceof Uint8Array;
      const res = await fetch(base + path, { method, headers: { 'x-deylo': '1', cookie, ...headers }, body: body === undefined ? undefined : raw ? (body as BodyInit) : JSON.stringify(body) });
      const set = res.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      const text = await res.text();
      let parsed: any = text;
      try { parsed = JSON.parse(text); } catch { /* a file */ }
      return { status: res.status, body: parsed };
    };
  };
  const signUp = async (email = 'maya@example.com', timezone = 'America/New_York') => {
    const c = client();
    const r = await c('POST', '/auth/signup', { name: 'Maya Lin', email, password: 'quiet green river', timezone });
    if (r.status !== 200) throw new Error(JSON.stringify(r.body));
    return c;
  };
  const close = () => {
    app.server.close();
    app.server.closeAllConnections();
    app.db.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { app, hosted: !!config.database, dir, clock, mails, client, signUp, close };
}
