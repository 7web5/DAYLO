import { diffDays, format, parts } from './shared/dates.js';
import { optionLabel } from './shared/fields.js';

export const CAT = {
  coupon: { path: '/coupons', name: 'Coupon', plural: 'Coupons' },
  subscription: { path: '/subscriptions', name: 'Subscription', plural: 'Subscriptions' },
  return: { path: '/returns', name: 'Return', plural: 'Returns' },
};
/** [label, tone]. Tone is a hint only; the label always carries the meaning. */
export const STATUS = {
  coupon: { active: ['Active', 'ok'], expiring: ['Expiring soon', 'warn'], unverified: ['Unverified', 'warn'], used: ['Used', 'off'], expired: ['Expired', 'off'] },
  subscription: { trial: ['Free trial', 'info'], active: ['Active', 'ok'], cancel_needed: ['Cancellation needed', 'warn'], cancel_pending: ['Cancellation pending', 'warn'], canceled: ['Canceled', 'off'], needs_review: ['Needs review', 'warn'] },
  return: { not_started: ['Not started', 'info'], requested: ['Return requested', 'ok'], shipped: ['Shipped', 'ok'], dropped_off: ['Dropped off', 'ok'], refund_pending: ['Refund pending', 'warn'], refunded: ['Refund received', 'off'], keeping: ['Keeping item', 'off'], expired: ['Expired', 'off'], nonreturnable: ['Nonreturnable', 'off'] },
};
export const ORIGIN = { manual: 'Entered by you', extracted: 'Stated in your document', calculated: 'Calculated', suggested: 'Suggested by DEYLO' };

export function money(cents, currency) {
  if (cents === null || cents === undefined) return null;
  const cur = currency || 'USD';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${cur}`;
  }
}
export const dateText = (d, today) => (d ? format(d, { month: 'short', day: 'numeric', ...(today && parts(d).y === parts(today).y ? {} : { year: 'numeric' }) }) : null);
export function relative(d, today) {
  const n = diffDays(today, d);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days ago`;
  return n < 45 ? `In ${n} days` : `In ${Math.round(n / 30.4)} months`;
}
export function discount(f) {
  if (f.discount_type === 'percent') return f.discount_percent ? `${f.discount_percent}% off` : 'Percent off';
  if (f.discount_type === 'amount') return f.discount_amount ? `${money(f.discount_amount, f.currency).replace(/\.00$/, '')} off` : 'Amount off';
  return optionLabel('coupon', 'discount_type', f.discount_type) ?? 'Discount';
}
const PER = { weekly: '/week', monthly: '/month', quarterly: ' every 3 months', semiannual: ' every 6 months', yearly: '/year', irregular: ', irregular' };
export const price = (f) => (f.amount === null ? null : `${money(f.amount, f.currency)}${PER[f.frequency] ?? ''}`);
/** The local calendar day of a stored timestamp. */
export const stampDay = (iso, timezone) => new Intl.DateTimeFormat('en-US', { timeZone: timezone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso));
