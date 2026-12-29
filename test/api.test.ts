import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { sendDueReminders } from '../src/reminders/scheduler.ts';
import { boot } from './helpers.ts';

let t: Awaited<ReturnType<typeof boot>>;
before(async () => { t = await boot(); });
after(() => t.close());
const coupon = (o = {}) => ({ fields: { retailer: 'Nike', code: 'NIKE20', discount_type: 'percent', discount_percent: 20, expires_on: '2027-01-15', ...o } });

test('accounts: validation, duplicates, sessions, isolation', async () => {
  const anon = t.client();
  assert.equal((await anon('GET', '/dashboard')).status, 401);
  const bad = await anon('POST', '/auth/signup', { name: '', email: 'nope', password: 'short' });
  assert.deepEqual(Object.keys(bad.body.error.fields).sort(), ['email', 'name', 'password']);
  const a = await t.signUp('a@example.com');
  assert.equal((await anon('POST', '/auth/signup', { name: 'B', email: 'A@Example.com', password: 'quiet green river' })).body.error.code, 'email_taken');
  assert.equal((await anon('POST', '/auth/signin', { email: 'a@example.com', password: 'wrong wrong wrong' })).status, 401);
  const rec = (await a('POST', '/records/coupon', coupon())).body;
  const b = await t.signUp('b@example.com');
  for (const [m, p, body] of [['GET', ''], ['PATCH', '', { fields: { code: 'X' } }], ['DELETE', ''], ['POST', '/undo'], ['POST', '/actions', { action: 'mark_used' }]] as [string, string, any?][]) {
    assert.equal((await b(m, `/records/coupon/${rec.id}${p}`, body)).status, 404, `${m} ${p}`);
  }
  assert.equal((await b('GET', '/dashboard')).body.total_records, 0);
  assert.equal((await a('POST', '/records/coupon', coupon(), { origin: 'https://evil.example', 'x-deylo': '1' })).status, 403);
  if (t.hosted) return; // no local file to look inside
  const dbFile = readFileSync(join(t.dir, 'deylo.db')).toString('latin1') + (existsSync(join(t.dir, 'deylo.db-wal')) ? readFileSync(join(t.dir, 'deylo.db-wal')).toString('latin1') : '');
  assert.ok(!dbFile.includes('quiet green river'));
});

test('password reset works once and signs out other devices', async () => {
  const c = await t.signUp('reset@example.com');
  t.mails.length = 0;
  await c('POST', '/auth/forgot', { email: 'reset@example.com' });
  assert.equal((await c('POST', '/auth/forgot', { email: 'nobody@example.com' })).status, 200);
  assert.equal(t.mails.length, 1);
  const token = t.mails[0].text.match(/#(\S+)/)![1];
  const other = t.client();
  assert.equal((await other('POST', '/auth/reset', { token, password: 'seven tall lamps' })).status, 200);
  assert.equal((await c('GET', '/me')).status, 401);
  assert.equal((await other('POST', '/auth/reset', { token, password: 'another long one' })).status, 400);
});

test('workflow B: a coupon reaches the calendar and checklist, and "used" updates both', async () => {
  const c = await t.signUp('coupon@example.com');
  const r = (await c('POST', '/records/coupon', coupon())).body;
  let d = (await c('GET', '/dashboard')).body;
  assert.equal(d.today, '2027-01-01');
  assert.equal(d.upcoming[0].date, '2027-01-15');
  assert.equal(d.tasks[0].type, 'use_coupon');
  const moved = (await c('PATCH', `/records/coupon/${r.id}`, { version: r.version, fields: { expires_on: '2027-01-20' } })).body;
  assert.equal(moved.events.length, 1);
  assert.equal(moved.events[0].id, r.events[0].id);
  assert.equal(moved.events[0].date, '2027-01-20');
  assert.equal((await c('PATCH', `/records/coupon/${r.id}`, { version: r.version, fields: { code: 'Z' } })).body.error.code, 'stale');
  const used = (await c('POST', `/records/coupon/${r.id}/actions`, { action: 'mark_used' })).body;
  assert.equal(used.status, 'used');
  assert.equal(used.tasks[0].status, 'done');
  assert.equal((await c('GET', '/dashboard')).body.upcoming.length, 0);
  assert.equal((await c('POST', `/records/coupon/${r.id}/undo`)).body.status, 'active');
  await c('DELETE', `/records/coupon/${r.id}`);
  d = (await c('GET', '/dashboard')).body;
  assert.deepEqual([d.upcoming.length, d.tasks.length, d.total_records], [0, 0, 0]);
  assert.equal(t.app.db.get('SELECT count(*) n FROM reminders m LEFT JOIN events e ON e.id=m.event_id WHERE e.id IS NULL')!.n, 0);
});

test('coupon edge cases: no expiry, invalid values, duplicates, retries, unsafe links', async () => {
  const c = await t.signUp('edge@example.com');
  assert.deepEqual((await c('POST', '/records/coupon', coupon({ expires_on: null, code: 'NOEXP' }))).body.events, []);
  assert.ok((await c('POST', '/records/coupon', coupon({ expires_on: '2027-02-30' }))).body.error.fields.expires_on);
  assert.ok((await c('POST', '/records/coupon', coupon({ min_purchase: -5 }))).body.error.fields.min_purchase);
  assert.ok((await c('POST', '/records/coupon', coupon({ original_url: 'javascript:alert(1)' }))).body.error.fields.original_url);
  const first = (await c('POST', '/records/coupon', { ...coupon(), client_key: 'k1' })).body;
  assert.equal((await c('POST', '/records/coupon', { ...coupon(), client_key: 'k1' })).body.id, first.id);
  assert.equal((await c('POST', '/records/coupon', coupon())).body.error.code, 'duplicate');
  assert.equal((await c('POST', '/records/coupon', { ...coupon(), allow_duplicate: true })).status, 200);
  assert.equal((await c('POST', '/records/coupon', coupon({ code: 'OLD', expires_on: '2026-12-01' }))).body.status, 'expired');
  assert.equal((await c('GET', '/records/coupon?q=nike20')).body.total, 2);
  assert.equal((await c('GET', '/records/coupon?filter=expired')).body.total, 1);
});

test('workflow C: trial, cancel, confirm, undo', async () => {
  const c = await t.signUp('sub@example.com');
  const r = (await c('POST', '/records/subscription', { fields: { service: 'Streamly', trial_end_on: '2027-01-08', first_payment_on: '2027-01-09', renews_on: '2027-02-09', frequency: 'monthly', amount: 1799, currency: 'USD' } })).body;
  assert.equal(r.status, 'trial');
  const path = `/records/subscription/${r.id}`;
  const snooze = r.tasks.find((x: any) => x.type === 'decide');
  assert.equal((await c('POST', `/tasks/${snooze.id}/postpone`, { postponed_to: '2027-01-30' })).status, 422);
  assert.equal((await c('POST', `/tasks/${snooze.id}/postpone`, { postponed_to: '2027-01-05' })).status, 200);
  const plan = (await c('POST', `${path}/actions`, { action: 'plan_cancel' })).body;
  assert.equal(plan.status, 'cancel_needed');
  const said = (await c('POST', `${path}/actions`, { action: 'mark_canceled', confirmed: false })).body;
  assert.equal(said.status, 'cancel_pending');
  assert.equal(said.tasks.find((x: any) => x.type === 'confirm_cancel').status, 'pending');
  const sure = (await c('POST', `${path}/actions`, { action: 'confirm_canceled' })).body;
  assert.equal(sure.status, 'canceled');
  assert.equal((await c('GET', '/dashboard')).body.upcoming.length, 0);
  assert.equal(t.app.db.get("SELECT count(*) n FROM reminders m JOIN events e ON e.id=m.event_id WHERE e.record_id=? AND e.status='upcoming'", r.id)!.n, 0);
  assert.equal((await c('POST', `${path}/undo`)).body.status, 'cancel_pending');
  assert.equal((await c('POST', `${path}/undo`)).body.status, 'cancel_needed');
});

test('workflow D: request, ship, partial refund; steps out of order are refused', async () => {
  const c = await t.signUp('ret@example.com');
  const r = (await c('POST', '/records/return', { fields: { retailer: 'Soundly', item: 'Headphones', amount: 12000, return_by_on: '2027-01-20', ship_by_on: '2027-01-27' } })).body;
  const act = (action: string, x = {}) => c('POST', `/records/return/${r.id}/actions`, { action, ...x });
  assert.equal((await act('mark_refunded')).status, 409);
  assert.equal((await act('mark_requested')).body.status, 'requested');
  const sent = (await act('mark_shipped')).body;
  assert.equal(sent.fields.followup_on, '2027-01-15');
  assert.equal(sent.events.find((e: any) => e.type === 'refund_followup').basis, 'suggested');
  assert.equal((await act('mark_refunded', { refund_on: '2027-03-01' })).status, 422);
  const done = (await act('mark_refunded', { refund_amount: 10000 })).body;
  assert.equal(done.status, 'refunded');
  assert.equal(done.partial_refund, true);
  assert.ok(done.tasks.every((x: any) => x.status === 'done'));
  assert.equal((await c('POST', `/records/return/${r.id}/undo`)).body.status, 'shipped');
  assert.equal((await act('keep_item')).status, 409);
});

test('documents: validated by content, encrypted, private, deleted with the record', async () => {
  const c = await t.signUp('doc@example.com');
  const text = 'NIKE\n20% OFF your order\nCode: NIKE20\nExpires January 15, 2027\nMinimum purchase $50';
  assert.equal((await c('POST', '/documents', new TextEncoder().encode('MZ\x00\x01bad'), { 'x-filename': 'coupon.png' })).status, 415);
  assert.equal((await c('POST', '/documents', new Uint8Array(10 * 1024 * 1024 + 1))).status, 413);
  const doc = (await c('POST', '/documents', new TextEncoder().encode(text), { 'x-filename': 'c.txt' })).body;
  const files = () => (t.hosted ? t.app.db.all('SELECT data FROM blobs').map((b) => Buffer.from(b.data)) : readdirSync(join(t.dir, 'documents')).map((f) => readFileSync(join(t.dir, 'documents', f))));
  assert.ok(files().length > 0 && files().every((f) => !f.includes('NIKE20')));
  const x = (await c('POST', `/documents/${doc.id}/extract`, { category: 'coupon', method: 'on_server' })).body;
  assert.equal(x.fields.expires_on.value, '2027-01-15');
  assert.equal((await c('POST', `/documents/${doc.id}/extract`, { category: 'coupon', method: 'claude', consent: true })).body.error.code, 'ai_off');
  const r = (await c('POST', '/records/coupon', { ...coupon(), document_ids: [doc.id], meta: { expires_on: { origin: 'extracted', confirmed: false, quote: 'Expires January 15, 2027' } } })).body;
  assert.equal(r.events.length, 0);
  const ok = (await c('PATCH', `/records/coupon/${r.id}`, { fields: {}, meta: { expires_on: { origin: 'extracted', confirmed: true } } })).body;
  assert.equal(ok.events.length, 1);
  const spy = await t.signUp('spy@example.com');
  assert.equal((await spy('GET', `/documents/${doc.id}/file`)).status, 404);
  assert.equal((await c('GET', `/documents/${doc.id}/file`)).body, text);
  const n = files().length;
  await c('DELETE', `/records/coupon/${r.id}`);
  assert.equal(files().length, n - 1);
});

test('reminders: 9 am local, once, never for finished or postponed items', async () => {
  const c = await t.signUp('rem@example.com');
  const token = t.mails.find((m) => m.to === 'rem@example.com')!.text.match(/#(\S+)/)![1];
  await c('POST', '/auth/verify', { token });
  const r = (await c('POST', '/records/coupon', coupon({ expires_on: '2027-01-04' }))).body;
  t.mails.length = 0;
  const run = (iso: string) => { t.clock.now = new Date(iso); return sendDueReminders(t.app); };
  assert.equal(await run('2027-01-01T13:00:00Z'), 0); // 8 am in New York
  assert.equal(await run('2027-01-01T14:30:00Z'), 1);
  assert.equal(await run('2027-01-01T18:00:00Z'), 0);
  await c('POST', `/tasks/${r.tasks[0].id}/postpone`, { postponed_to: '2027-01-04' });
  assert.equal(await run('2027-01-03T15:00:00Z'), 0);
  assert.equal((await c('GET', '/dashboard')).body.reminders.length, 0);
  assert.equal(await run('2027-01-04T15:00:00Z'), 1);
  assert.equal(await run('2027-01-05T15:00:00Z'), 0);
  const d = (await c('GET', '/dashboard')).body;
  assert.equal(d.tasks.length, 0); // expired: nothing left to do
  t.clock.now = new Date('2027-01-01T17:00:00Z');
});

test('workflow F and settings: everything survives sign-out; export and deletion are complete', async () => {
  const c = await t.signUp('keep@example.com', 'Asia/Tokyo');
  await c('POST', '/records/coupon', coupon());
  await c('POST', '/records/subscription', { fields: { service: 'Gym', renews_on: '2027-01-12', frequency: 'monthly' } });
  await c('POST', '/records/return', { fields: { retailer: 'Shop', item: 'Lamp', return_by_on: '2027-01-11' } });
  assert.equal((await c('PATCH', '/me', { theme: 'dark', timezone: 'Mars/Base' })).status, 422);
  await c('PATCH', '/me', { theme: 'dark', reminder_days: [7, 0] });
  await c('POST', '/auth/signout');
  assert.equal((await c('GET', '/me')).status, 401);
  const again = t.client();
  assert.equal((await again('POST', '/auth/signin', { email: 'KEEP@example.com', password: 'quiet green river' })).body.theme, 'dark');
  const d = (await again('GET', '/dashboard')).body;
  assert.equal(d.today, '2027-01-02'); // already tomorrow in Tokyo
  assert.deepEqual([d.counts.coupons, d.counts.subscriptions, d.counts.returns, d.tasks.length], [1, 1, 1, 3]);
  const x = (await again('GET', '/me/export')).body;
  assert.equal(x.records.subscription.length, 1);
  assert.ok(!JSON.stringify(x).includes('scrypt'));
  assert.equal((await again('POST', '/me/delete', { current_password: 'no' })).status, 422);
  assert.equal((await again('POST', '/me/delete', { current_password: 'quiet green river' })).status, 200);
  assert.equal((await again('POST', '/auth/signin', { email: 'keep@example.com', password: 'quiet green river' })).status, 401);
  assert.equal(t.app.db.get('SELECT count(*) n FROM records r LEFT JOIN users u ON u.id=r.user_id WHERE u.id IS NULL')!.n, 0);
});
