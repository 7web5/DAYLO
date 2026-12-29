import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { Db } from '../src/db/database.ts';
import { inDatabase, Storage } from '../src/documents/storage.ts';
import { HEADERS } from '../src/server/server.ts';
import { boot } from './helpers.ts';

const key = 'ab'.repeat(32);
const vercel = { VERCEL: '1', ENCRYPTION_KEY: key, VERCEL_PROJECT_PRODUCTION_URL: 'deylo.example.com', VERCEL_URL: 'deylo-abc.example.com' };

test('on Vercel, DEYLO refuses to run on a disk that gets wiped', () => {
  assert.throws(() => loadConfig(vercel), /TURSO_DATABASE_URL, TURSO_AUTH_TOKEN\./);
  assert.throws(() => loadConfig({ ...vercel, ENCRYPTION_KEY: undefined, TURSO_DATABASE_URL: 'libsql://x', TURSO_AUTH_TOKEN: 't' }), /variables: ENCRYPTION_KEY\./);
  const c = loadConfig({ ...vercel, STORAGE_TURSO_DATABASE_URL: 'libsql://x', STORAGE_TURSO_AUTH_TOKEN: 't' });
  assert.deepEqual(c.database, { url: 'libsql://x', token: 't' });
  assert.deepEqual([c.production, c.trustProxy, c.appUrl, c.altUrls], [true, true, 'https://deylo.example.com', ['https://deylo-abc.example.com']]);
  assert.ok(c.maxFile < 4.5e6);
});

test('the database driver, which Vercel can’t detect by itself, is listed for packaging', () => {
  const json = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.ok(json.functions['api/index.js'].includeFiles.length <= 256, 'Vercel rejects longer lists');
  for (const name of ['libsql', '@libsql', '@neon-rs', 'detect-libc']) assert.ok(json.functions['api/index.js'].includeFiles.includes(`${name},`), name);
});

test('pages on Vercel get the same security headers as the local server', () => {
  const json = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  const sent = Object.fromEntries(json.headers[0].headers.map((x: { key: string; value: string }) => [x.key, x.value]));
  for (const [k, v] of Object.entries(HEADERS)) assert.equal(sent[k], v, k);
});

test('documents kept in the database are encrypted and removable', () => {
  const db = new Db(':memory:');
  const s = new Storage(inDatabase(db), Buffer.from(key, 'hex'));
  const name = s.put(Buffer.from('secret coupon'));
  assert.ok(!Buffer.from(db.get('SELECT data FROM blobs')!.data).includes('secret'));
  assert.equal(s.get(name).toString(), 'secret coupon');
  s.delete([name]);
  assert.equal(db.get('SELECT count(*) n FROM blobs')!.n, 0);
  db.close();
});

test('the daily job needs its secret; attempt counters hold no addresses', async () => {
  const t = await boot();
  try {
    const c = t.client();
    assert.equal((await c('GET', '/cron')).status, 404);
    t.app.config.cronSecret = 'a-long-secret';
    assert.equal((await c('GET', '/cron', undefined, { authorization: 'Bearer nope' })).status, 404);
    assert.equal((await c('GET', '/cron', undefined, { authorization: 'Bearer a-long-secret' })).status, 200);
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await c('POST', '/auth/signin', { email: 'who@example.com', password: 'x' })).status;
    assert.equal(last, 429);
    assert.ok(t.app.db.all('SELECT key FROM limits').every((r) => /^[0-9a-f]{64}$/.test(r.key)));
  } finally {
    t.close();
  }
});
