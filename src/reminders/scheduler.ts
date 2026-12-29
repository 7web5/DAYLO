import { format, hourIn } from '../../public/js/shared/dates.js';
import type { Config } from '../config.ts';
import type { Logger } from '../core/logger.ts';
import type { Db } from '../db/database.ts';
import type { Documents } from '../documents/documents.ts';
import type { Mailer } from '../mail/mailer.ts';
import { purgeTrials } from '../trial.ts';
import type { Records, User } from '../records/records.ts';

const SEND_HOUR = 9; // local time

/**
 * Emails one digest per person per day from 9 am in their own timezone.
 * In-app reminders need no job: My Account reads them when it opens.
 */
export async function sendDueReminders(deps: { db: Db; records: Records; mailer: Mailer; config: Config; log: Logger }, anyHour = false): Promise<number> {
  const { db, records, mailer, config, log } = deps;
  if (!mailer.delivers) return 0;
  let sent = 0;
  const users = db.all('SELECT * FROM users WHERE email_reminders=1 AND email_verified_at IS NOT NULL') as User[];
  for (const user of users) {
    if (!anyHour && hourIn(user.timezone, records.now()) < SEND_HOUR) continue;
    records.refresh(user);
    const due = records.dueReminders(user).filter((r) => !db.get('SELECT emailed_at FROM reminders WHERE id=?', r.id)!.emailed_at);
    if (!due.length) continue;
    const lines = due.map((r) => `- ${r.title}: ${r.label}, ${format(r.date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}${r.basis === 'stated' ? '' : ` (${r.basis})`}`);
    try {
      await mailer.send({
        to: user.email,
        subject: due.length === 1 ? `${due[0].title}: ${due[0].label}, ${format(due[0].date, { month: 'short', day: 'numeric', year: undefined })}` : `${due.length} deadlines coming up`,
        text: `Coming up in DEYLO:\n\n${lines.join('\n')}\n\nOpen My Account: ${config.appUrl}/account\n\nTo stop these emails, open Settings, then Reminders.`,
      });
      const now = records.now().toISOString();
      for (const r of due) db.run('UPDATE reminders SET emailed_at=? WHERE id=?', now, r.id);
      sent += 1;
    } catch (e) {
      log('error', 'reminder email failed; will retry', { error: (e as Error).message });
    }
  }
  return sent;
}

type Deps = Parameters<typeof sendDueReminders>[0] & { documents: Documents };

/** Reminder emails plus housekeeping. `anyHour` is for hosts that can only run this once a day. */
export async function runMaintenance(deps: Deps, anyHour = false): Promise<void> {
  await sendDueReminders(deps, anyHour);
  deps.documents.purgeAbandoned();
  purgeTrials(deps.db, deps.documents);
  const now = new Date();
  deps.db.run('DELETE FROM sessions WHERE expires_at<?', now.toISOString());
  deps.db.run('DELETE FROM email_tokens WHERE expires_at<?', now.toISOString());
  deps.db.run('DELETE FROM limits WHERE until<?', now.getTime());
}

export function startScheduler(deps: Deps): () => void {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runMaintenance(deps);
    } catch (e) {
      deps.log('error', 'scheduler failed', { error: (e as Error).message });
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
