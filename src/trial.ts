import { addDays } from '../public/js/shared/dates.js';
import type { Category } from './core/fields.ts';
import type { Db } from './db/database.ts';
import { deleteAccount } from './account.ts';
import type { Documents } from './documents/documents.ts';
import type { Records, User } from './records/records.ts';

export const TRIAL_DAYS = 7;

/** Fictional companies only, with dates that always fall around today. */
export function addSamples(db: Db, records: Records, user: User): void {
  const day = (n: number) => addDays(records.today(user), n);
  const samples: [Category, Record<string, unknown>, string?][] = [
    ['coupon', { retailer: 'Northfield Outdoor', discount_type: 'percent', discount_percent: 20, code: 'TRAIL20', min_purchase: 5000, currency: 'USD', expires_on: day(3) }],
    ['coupon', { retailer: 'Juniper Home', discount_type: 'amount', discount_amount: 1000, code: 'COZY10', currency: 'USD', expires_on: day(18) }],
    ['subscription', { service: 'Streamly', plan: 'Premium', sub_type: 'trial', amount: 1799, currency: 'USD', frequency: 'monthly', start_on: day(-4), trial_end_on: day(6), first_payment_on: day(7), auto_renews: 'yes', notice_days: 1 }],
    ['subscription', { service: 'Cloud Locker', sub_type: 'paid', amount: 299, currency: 'USD', frequency: 'monthly', renews_on: day(12), auto_renews: 'yes' }, 'keep'],
    ['return', { retailer: 'Everwell Shoes', item: 'Running shoes', amount: 8900, currency: 'USD', purchased_on: day(-21), return_by_on: day(9), order_number: 'EW-20418' }],
    ['return', { retailer: 'Lumen & Oak', item: 'Desk lamp', amount: 4500, currency: 'USD', purchased_on: day(-16), return_by_on: day(14) }, 'mark_shipped'],
  ];
  db.tx(() => {
    for (const [category, fields, action] of samples) {
      const rec = records.create(user, category, { fields });
      if (action === 'mark_shipped') records.act(user, category, rec.id, 'mark_requested');
      if (action) records.act(user, category, rec.id, action);
      db.run('UPDATE records SET sample=1 WHERE id=?', rec.id);
    }
  });
}

/** Returns storage keys whose files must now be deleted. */
export function removeSamples(db: Db, user: User): string[] {
  const keys = db.all('SELECT d.storage_key FROM documents d JOIN records r ON r.id=d.record_id WHERE r.user_id=? AND r.sample=1', user.id).map((d) => d.storage_key as string);
  db.run('DELETE FROM records WHERE user_id=? AND sample=1', user.id);
  return keys;
}

export function purgeTrials(db: Db, documents: Documents, now = Date.now()): number {
  const old = db.all('SELECT * FROM users WHERE is_trial=1 AND created_at<?', new Date(now - TRIAL_DAYS * 86_400_000).toISOString()) as User[];
  for (const u of old) deleteAccount(db, documents, u);
  return old.length;
}
