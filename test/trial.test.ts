import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { purgeTrials } from '../src/trial.ts';
import { boot } from './helpers.ts';

let t: Awaited<ReturnType<typeof boot>>;
before(async () => { t = await boot(); });
after(() => t.close());
const mine = { fields: { retailer: 'My shop', code: 'MINE', expires_on: '2027-01-20' } };

test('a trial opens with samples, needs no details, and is private', async () => {
  const a = t.client();
  const me = (await a('POST', '/auth/trial', { timezone: 'America/Chicago' })).body;
  assert.equal(me.email, null);
  assert.ok(me.trial_ends);
  const d = (await a('GET', '/dashboard')).body;
  assert.equal(d.total_records, 6);
  assert.ok(d.upcoming.length > 0 && d.tasks.length > 0 && d.reminders.length > 0);
  const id = (await a('GET', '/records/coupon')).body.items[0].id;
  const b = t.client();
  await b('POST', '/auth/trial', {});
  assert.equal((await b('GET', `/records/coupon/${id}`)).status, 404);
  // Asking again keeps the open trial.
  await a('POST', '/records/coupon', mine);
  await a('POST', '/auth/trial', {});
  assert.equal((await a('GET', '/dashboard')).body.total_records, 7);
  assert.equal((await a('GET', '/me/export')).body.account.email, null);
});

test('a trial never replaces an account that is signed in', async () => {
  const c = await t.signUp('owner@example.com');
  assert.equal((await c('POST', '/auth/trial', {})).body.email, 'owner@example.com');
});

test('a trial can’t be signed in to, reset or given a password', async () => {
  const c = t.client();
  await c('POST', '/auth/trial', {});
  const email = t.app.db.get('SELECT email FROM users WHERE is_trial=1 ORDER BY rowid DESC')!.email;
  const other = t.client();
  assert.equal((await other('POST', '/auth/signin', { email, password: '' })).status, 401);
  t.mails.length = 0;
  await other('POST', '/auth/forgot', { email });
  assert.equal(t.mails.length, 0);
  assert.equal((await c('POST', '/me/password', { current_password: '', password: 'quiet green river' })).body.error.code, 'trial');
  assert.equal((await c('PATCH', '/me', { email: 'x@example.com' })).body.error.code, 'trial');
  assert.equal((await c('PATCH', '/me', { theme: 'dark' })).body.theme, 'dark');
});

test('upgrading keeps what the person added and drops the samples', async () => {
  const c = t.client();
  await c('POST', '/auth/trial', {});
  await c('POST', '/records/coupon', mine);
  const taken = await c('POST', '/me/upgrade', { name: 'Sam', email: 'owner@example.com', password: 'quiet green river' });
  assert.equal(taken.body.error.code, 'email_taken');
  assert.equal((await c('GET', '/dashboard')).body.total_records, 7);
  const up = await c('POST', '/me/upgrade', { name: 'Sam', email: 'sam@example.com', password: 'quiet green river' });
  assert.equal(up.body.trial_ends, null);
  assert.equal((await c('GET', '/dashboard')).body.total_records, 1);
  assert.equal((await c('POST', '/me/upgrade', { name: 'Sam', email: 's2@example.com', password: 'quiet green river' })).body.error.code, 'not_trial');
  const again = t.client();
  assert.equal((await again('POST', '/auth/signin', { email: 'sam@example.com', password: 'quiet green river' })).status, 200);
  assert.equal((await again('GET', '/records/coupon')).body.items[0].fields.retailer, 'My shop');
});

test('trials are erased when ended and after a week; accounts are not', async () => {
  const c = t.client();
  await c('POST', '/auth/trial', {});
  assert.equal((await c('POST', '/me/delete', {})).status, 200);
  assert.equal((await c('GET', '/me')).status, 401);
  assert.equal(purgeTrials(t.app.db, t.app.documents), 0);
  const left = t.app.db.get('SELECT count(*) n FROM users WHERE is_trial=1')!.n;
  assert.ok(left > 0);
  assert.equal(purgeTrials(t.app.db, t.app.documents, Date.now() + 8 * 86_400_000), left);
  assert.ok(t.app.db.get("SELECT 1 FROM users WHERE email='owner@example.com'"));
});
