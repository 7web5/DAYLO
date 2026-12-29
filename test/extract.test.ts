import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check } from '../src/documents/claude.ts';
import { extractByRules } from '../src/documents/rules.ts';

const run = (c: 'coupon' | 'subscription' | 'return', text: string) => extractByRules(c, [text], '2027-01-01');
const v = (x: ReturnType<typeof run>) => Object.fromEntries(Object.entries(x.fields).map(([k, f]) => [k, f.value]));

test('subscription agreement', () => {
  const x = run('subscription', `Welcome to Example Streaming
Plan: Premium
Your free trial starts January 1, 2027
Your free trial ends on January 8, 2027.
Your first payment will be charged on January 9, 2027.
You will be charged $17.99/month. Your subscription renews automatically.
To cancel, go to Account > Billing. Cancel at least 24 hours before your trial ends.
A cancellation fee of $5.00 applies to early termination.`);
  const f = v(x);
  assert.equal(f.service, 'Example Streaming');
  assert.equal(f.trial_end_on, '2027-01-08');
  assert.equal(f.first_payment_on, '2027-01-09');
  assert.equal(f.amount, 1799);
  assert.equal(f.currency, 'USD');
  assert.equal(f.frequency, 'monthly');
  assert.equal(f.auto_renews, 'yes');
  assert.equal(f.notice_days, 1);
  assert.equal(f.cancel_fee, 500);
  assert.equal(f.sub_type, 'trial');
  assert.match(x.fields.trial_end_on.quote!, /trial ends/);
});

test('a trial with no end date is reported, not invented', () => {
  const x = run('subscription', 'Welcome to Acme\nEnjoy your free trial. Then $9.99/month.');
  assert.equal(x.fields.trial_end_on, undefined);
  assert.ok(x.warnings.some((w) => /when it ends/.test(w)));
});

test('"cancel before" means the day before', () => {
  const x = run('subscription', 'Acme\nCancel before March 9, 2027 to avoid being charged.');
  assert.equal(x.fields.cancel_by_on.value, '2027-03-08');
  assert.equal(x.fields.cancel_by_on.origin, 'calculated');
});

test('receipt with a policy window', () => {
  const x = run('return', `Soundly
Order #SND-48213
Order date: 12/20/2026
Delivered on December 24, 2026
Wireless Headphones $120.00
Subtotal $120.00
Tax $9.90
Total $129.90
Returns accepted within 30 days of delivery. Must be returned in original packaging.`);
  const f = v(x);
  assert.equal(f.retailer, 'Soundly');
  assert.equal(f.item, 'Wireless Headphones');
  assert.equal(f.order_number, 'SND-48213');
  assert.equal(f.purchased_on, '2026-12-20');
  assert.equal(f.delivered_on, '2026-12-24');
  assert.equal(f.amount, 12990);
  assert.equal(f.return_by_on, '2027-01-23');
  assert.equal(x.fields.return_by_on.origin, 'calculated');
});

test('no universal return policy is assumed', () => {
  const none = run('return', 'Shoply\nLamp $20.00\nTotal $20.00\nOrder date: 12/20/2026');
  assert.equal(none.fields.return_by_on, undefined);
  const noStart = run('return', 'Shoply\nOrder date: 12/20/2026\nReturns accepted within 30 days of delivery');
  assert.equal(noStart.fields.return_by_on, undefined);
  assert.ok(noStart.warnings.some((w) => /delivery date/.test(w)));
  assert.equal(run('return', 'Shoply\nFinal sale. No returns.').fields.eligibility.value, 'not_eligible');
});

test('coupon conflicts are flagged', () => {
  const x = run('coupon', 'NIKE\n20% OFF\nUse code NIKE20\nor code NIKE25\nExpires 01/15/2027\nValid until February 1, 2027\nMinimum purchase of $50');
  assert.equal(v(x).retailer, 'NIKE');
  assert.equal(v(x).min_purchase, 5000);
  assert.ok(x.warnings.some((w) => /More than one code/.test(w)));
  assert.ok(x.warnings.some((w) => /more than one date/.test(w)));
  assert.equal(x.fields.expires_on.confidence, 'low');
  assert.equal(run('coupon', 'NIKE\n20% OFF\nCode: NIKE20').fields.expires_on, undefined);
});

test('Claude replies are validated and quotes are checked against the document', () => {
  const base = { page: 1, confidence: 'high' as const, calculation: '' };
  const x = check('coupon', { warnings: [], fields: [
    { ...base, name: 'retailer', value: 'Nike', quote: 'NIKE' },
    { ...base, name: 'expires_on', value: '2027-02-31', quote: 'x' },
    { ...base, name: 'code', value: 'FAKE99', quote: 'Use FAKE99 today' },
    { ...base, name: 'min_purchase', value: '$1,050.50', quote: 'min $1,050.50' },
  ] }, ['NIKE 20% off, min $1,050.50']);
  assert.equal(x.fields.retailer.confidence, 'high');
  assert.equal(x.fields.expires_on, undefined);
  assert.equal(x.fields.code.confidence, 'low');
  assert.equal(x.fields.min_purchase.value, 105050);
  assert.equal(x.warnings.length, 2);
});
