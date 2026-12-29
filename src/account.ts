import type { Db } from './db/database.ts';
import type { Documents } from './documents/documents.ts';
import { CATEGORIES } from './core/fields.ts';
import type { Records, User } from './records/records.ts';

/** Everything DEYLO holds about one person, uploaded files included. */
export function exportAccount(db: Db, records: Records, documents: Documents, user: User) {
  records.refresh(user);
  const all = CATEGORIES.map((c) => [c, db.all('SELECT id FROM records WHERE user_id=? AND category=?', user.id, c).map((r) => records.get(user, c, r.id))]);
  return {
    exported_at: records.now().toISOString(),
    note: 'Amounts are in hundredths of the currency (1799 = 17.99). Document contents are base64.',
    account: { name: user.name, email: user.is_trial ? null : user.email, email_verified_at: user.email_verified_at, timezone: user.timezone, theme: user.theme, reminder_days: JSON.parse(user.reminder_days), email_reminders: !!user.email_reminders, created_at: user.created_at },
    records: Object.fromEntries(all),
    reminders: db.all('SELECT event_id,days_before,remind_on,emailed_at,dismissed_at FROM reminders WHERE user_id=?', user.id),
    documents: db.all('SELECT id,record_id,kind,filename,mime,size,state,extraction,ai_consent_at,created_at FROM documents WHERE user_id=?', user.id).map((d) => ({
      ...d, extraction: d.extraction && JSON.parse(d.extraction), content_base64: documents.file(user, d.id).data.toString('base64'),
    })),
  };
}

export function deleteAccount(db: Db, documents: Documents, user: User): void {
  const keys = db.all('SELECT storage_key FROM documents WHERE user_id=?', user.id).map((d) => d.storage_key);
  db.run('DELETE FROM users WHERE id=?', user.id); // every other table cascades
  documents.storage.delete(keys);
  db.scrub();
}
