import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, addMonths, diffDays, isDate, nextOccurrence, todayIn } from '../public/js/shared/dates.js';
import { derive, type Meta, type Row } from '../src/records/engine.ts';

const ctx = (today: string) => ({ today, timezone: 'America/New_York', reminderDays: [3, 1, 0] });
const sub = (r: Row): Row => ({ service: 'Stream', decision: 'undecided', created_at: '2026-12-20T12:00:00Z', ...r });
const ev = (d: ReturnType<typeof derive>, t: string) => d.events.find((e) => e.type === t);
const task = (d: ReturnType<typeof derive>, t: string) => d.tasks.find((e) => e.type === t);

test('date maths: leap years, month ends, daylight saving', () => {
  assert.equal(isDate('2028-02-29'), true);
  assert.equal(isDate('2027-02-29'), false);
  assert.equal(addMonths('2027-01-31', 1), '2027-02-28');
  assert.equal(addDays('2027-03-13', 1), '2027-03-14'); // US clocks change
  assert.equal(diffDays('2027-03-01', '2027-04-01'), 31);
  assert.equal(nextOccurrence('2027-01-31', 'monthly', '2027-03-05'), '2027-03-31'); // back to the 31st
  assert.equal(nextOccurrence('2024-02-29', 'yearly', '2027-03-01'), '2028-02-29');
  assert.equal(nextOccurrence('2027-01-05', 'weekly', '2027-01-20'), '2027-01-26');
  assert.equal(nextOccurrence('2027-01-05', 'monthly', '2027-01-05'), '2027-01-05');
  const late = new Date('2027-01-09T03:00:00Z');
  assert.equal(todayIn('America/New_York', late), '2027-01-08');
  assert.equal(todayIn('Asia/Tokyo', late), '2027-01-09');
});

test('a free trial produces separate, labelled events', () => {
  const d = derive('subscription', sub({ trial_end_on: '2027-01-08', first_payment_on: '2027-01-09', renews_on: '2027-02-09', frequency: 'monthly', cancel_by_on: '2027-01-07' }), {}, ctx('2027-01-01'));
  assert.equal(d.status, 'trial');
  assert.deepEqual(d.events.map((e) => [e.type, e.date, e.basis]), [
    ['trial_end', '2027-01-08', 'stated'], ['cancel_deadline', '2027-01-07', 'stated'], ['cancel_suggested', '2027-01-05', 'suggested'], ['first_payment', '2027-01-09', 'stated'], ['renewal', '2027-02-09', 'stated'],
  ]);
  assert.equal(task(d, 'decide')?.due, '2027-01-07');
});

test('unconfirmed dates stay off the calendar', () => {
  const meta: Record<string, Meta> = { expires_on: { origin: 'extracted', confirmed: false } };
  const d = derive('coupon', { retailer: 'Nike', status: 'active', expires_on: '2027-01-15' }, meta, ctx('2027-01-01'));
  assert.equal(d.events.length, 0);
  assert.equal(d.status, 'unverified');
  assert.equal(d.tasks[0].type, 'verify_dates');
});

test('a notice period gives a calculated deadline for the next period you can still act on', () => {
  const r = sub({ renews_on: '2027-01-10', frequency: 'monthly', notice_days: 15 });
  const d = derive('subscription', r, {}, ctx('2027-01-01'));
  assert.equal(ev(d, 'cancel_deadline')?.date, '2027-01-26'); // 15 days before Feb 10; Jan's window has closed
  assert.equal(ev(d, 'cancel_deadline')?.basis, 'calculated');
});

test('notice during a trial counts back from the trial end, not the later first charge', () => {
  const d = derive('subscription', sub({ trial_end_on: '2027-01-08', first_payment_on: '2027-01-09', notice_days: 2, frequency: 'monthly' }), {}, ctx('2027-01-01'));
  assert.equal(ev(d, 'cancel_deadline')?.date, '2027-01-06');
});

test('renewals roll forward, and stop once canceled', () => {
  const r = sub({ renews_on: '2026-12-31', frequency: 'monthly' });
  assert.equal(derive('subscription', r, {}, ctx('2027-02-15')).nextRenewal, '2027-02-28');
  const said = derive('subscription', { ...r, decision: 'cancel', canceled_at: '2027-01-05T15:00:00Z' }, {}, ctx('2027-01-20'));
  assert.equal(said.status, 'cancel_pending');
  assert.equal(ev(said, 'renewal')?.status, 'upcoming'); // still at risk of a charge
  assert.match(ev(said, 'renewal')!.label, /unless your cancellation/);
  const sure = derive('subscription', { ...r, decision: 'cancel', canceled_at: '2027-01-05T15:00:00Z', cancel_confirmed_at: '2027-01-06T15:00:00Z' }, {}, ctx('2027-01-20'));
  assert.equal(sure.status, 'canceled');
  assert.equal(ev(sure, 'renewal')?.status, 'canceled');
  assert.equal(derive('subscription', { ...r, auto_renews: 'no' }, {}, ctx('2027-02-15')).nextRenewal, '2026-12-31');
  assert.equal(derive('subscription', { ...r, frequency: 'irregular' }, {}, ctx('2027-02-15')).nextRenewal, '2026-12-31');
});

test('keeping a yearly plan is asked again next year; a monthly one is not', () => {
  const kept = { decision: 'keep', decided_at: '2027-01-02T12:00:00Z', decided_for: '2027-01-10', renews_on: '2027-01-10' };
  assert.equal(task(derive('subscription', sub({ ...kept, frequency: 'yearly' }), {}, ctx('2028-01-02')), 'decide')?.status, 'pending');
  assert.equal(task(derive('subscription', sub({ ...kept, frequency: 'monthly' }), {}, ctx('2028-01-02')), 'decide')?.status, 'done');
});

test('returns: start and ship deadlines are separate, ineligible items create nothing', () => {
  const r = { item: 'Headphones', status: 'not_started', return_by_on: '2027-01-20', ship_by_on: '2027-01-27' };
  const d = derive('return', r, {}, ctx('2027-01-01'));
  assert.deepEqual(d.events.map((e) => e.type), ['return_deadline', 'ship_deadline']);
  assert.equal(derive('return', r, {}, ctx('2027-01-21')).status, 'expired');
  const no = derive('return', { ...r, eligibility: 'not_eligible' }, {}, ctx('2027-01-01'));
  assert.equal(no.status, 'nonreturnable');
  assert.equal(no.tasks.length, 0);
  assert.ok(no.events.every((e) => e.status === 'canceled'));
});
