import { randomUUID } from 'node:crypto';
import { addDays, isDate, todayIn } from '../../public/js/shared/dates.js';
import { AppError, invalid, notFound } from '../core/errors.ts';
import { conflicts, FIELDS, keyDates, type Category } from '../core/fields.ts';
import { parseFields, parseReminderDays, type Value } from '../core/validate.ts';
import type { Db } from '../db/database.ts';
import { derive, shortDate, type Derived, type Meta, type Row } from './engine.ts';

const TABLE: Record<Category, string> = { coupon: 'coupons', subscription: 'subscriptions', return: 'returns' };
/** Workflow columns. Only `act` and `undo` may change these. */
const STATE: Record<Category, string[]> = {
  coupon: ['status', 'used_at'],
  subscription: ['decision', 'decided_at', 'decided_for', 'canceled_at', 'cancel_confirmed_at'],
  return: ['status', 'requested_at', 'sent_at', 'received_at', 'refunded_at', 'refund_amount', 'refund_on'],
};
const MAX_RECORDS = 5000;

export interface User {
  id: string;
  name: string;
  email: string;
  timezone: string;
  theme: string;
  reminder_days: string;
  email_reminders: number;
  email_verified_at: string | null;
  synced_on: string | null;
  created_at: string;
  is_trial: number;
}

export class Records {
  private readonly db: Db;
  readonly now: () => Date;
  constructor(db: Db, now: () => Date = () => new Date()) {
    this.db = db;
    this.now = now;
  }

  today(user: User): string {
    return todayIn(user.timezone, this.now());
  }
  private stamp(): string {
    return this.now().toISOString();
  }

  // ---------------------------------------------------------------- reading
  private load(user: User, category: Category, id: string): Row {
    const r = this.db.get(`SELECT t.*, r.field_meta, r.reminder_days, r.version, r.sample, r.created_at, r.updated_at FROM records r JOIN ${TABLE[category]} t ON t.id=r.id WHERE r.id=? AND r.user_id=?`, id, user.id);
    if (!r) throw notFound(`That ${category}`);
    return r;
  }

  private derived(user: User, category: Category, r: Row): Derived {
    return derive(category, r, JSON.parse(r.field_meta), {
      today: this.today(user),
      timezone: user.timezone,
      reminderDays: JSON.parse(r.reminder_days ?? user.reminder_days),
    });
  }

  private view(user: User, category: Category, r: Row) {
    const d = this.derived(user, category, r);
    const fields = Object.fromEntries(FIELDS[category].map((f) => [f.name, r[f.name]]));
    const state = Object.fromEntries(STATE[category].map((k) => [k, r[k]]));
    const expected = r.expected_refund ?? r.amount;
    return {
      id: r.id as string,
      category,
      version: r.version as number,
      sample: !!r.sample,
      title: d.title,
      status: d.status,
      unverified: d.unverified,
      fields,
      state,
      meta: JSON.parse(r.field_meta) as Record<string, Meta>,
      reminder_days: r.reminder_days ? (JSON.parse(r.reminder_days) as number[]) : null,
      conflicts: conflicts(category, r),
      next_renewal: d.nextRenewal ?? null,
      decide_by: d.decideBy ?? null,
      decision: d.decision ?? null,
      partial_refund: category === 'return' && r.refund_amount != null && expected != null && r.refund_amount < expected,
      created_at: r.created_at as string,
      updated_at: r.updated_at as string,
    };
  }

  get(user: User, category: Category, id: string) {
    const rec = this.view(user, category, this.load(user, category, id));
    return {
      ...rec,
      events: this.db.all('SELECT id,type,label,date,basis,status FROM events WHERE record_id=? ORDER BY date', id),
      tasks: this.db.all('SELECT id,type,title,due_on,status,postponed_to FROM tasks WHERE record_id=? ORDER BY due_on', id),
      documents: this.db.all('SELECT id,filename,mime,size,kind,created_at FROM documents WHERE record_id=? ORDER BY created_at', id),
      activity: this.db.all('SELECT id,action,detail,undone_at,created_at FROM activity WHERE record_id=? ORDER BY id DESC LIMIT 100', id),
      can_undo: !!this.lastUndoable(id),
    };
  }

  list(user: User, category: Category, q: { search?: string; filter?: string; sort?: string; limit?: number; offset?: number }) {
    this.refresh(user);
    const rows = this.db.all(`SELECT t.*, r.field_meta, r.reminder_days, r.version, r.sample, r.created_at, r.updated_at FROM records r JOIN ${TABLE[category]} t ON t.id=r.id WHERE r.user_id=? AND r.category=?`, user.id, category);
    let items = rows.map((r) => this.view(user, category, r));
    const total_all = items.length;
    const needle = q.search?.trim().toLowerCase();
    if (needle) items = items.filter((i) => searchText(category, i.fields).includes(needle));
    const match = FILTERS[category][q.filter ?? 'all'];
    if (!match) throw new AppError(400, 'bad_filter', 'Unknown filter.');
    items = items.filter((i) => match(i));
    const name = (i: (typeof items)[number]) => String(i.fields.retailer ?? i.fields.service ?? '').toLowerCase();
    const closed = (i: (typeof items)[number]) => ['used', 'expired', 'canceled', 'refunded', 'keeping', 'nonreturnable'].includes(i.status);
    const when = (i: (typeof items)[number]) => mainDate(category, i) ?? '9999-12-31';
    if (q.sort === 'name') items.sort((a, b) => name(a).localeCompare(name(b)));
    else if (q.sort === 'recent') items.sort((a, b) => b.created_at.localeCompare(a.created_at));
    else items.sort((a, b) => Number(closed(a)) - Number(closed(b)) || when(a).localeCompare(when(b)) || name(a).localeCompare(name(b)));
    const offset = Math.max(0, q.offset ?? 0);
    const limit = Math.min(100, Math.max(1, q.limit ?? 50));
    return { items: items.slice(offset, offset + limit).map((i) => ({ ...i, main_date: mainDate(category, i) })), total: items.length, total_all };
  }

  // ---------------------------------------------------------------- writing
  create(user: User, category: Category, body: Row) {
    const clientKey = typeof body.client_key === 'string' ? body.client_key.slice(0, 80) : null;
    return this.db.tx(() => {
      // A retry after a lost connection returns the record that was already saved.
      const prior = clientKey && this.db.get('SELECT id, category FROM records WHERE user_id=? AND client_key=?', user.id, clientKey);
      if (prior) return this.get(user, prior.category, prior.id);
      const fields = parseFields(category, body.fields ?? {});
      if (!body.allow_duplicate) {
        const twin = this.findDuplicate(user, category, fields);
        if (twin) throw new AppError(409, 'duplicate', 'You already have a record that looks the same.', { existing: twin });
      }
      if (this.db.get('SELECT count(*) n FROM records WHERE user_id=?', user.id)!.n >= MAX_RECORDS) throw new AppError(409, 'limit', `An account can hold up to ${MAX_RECORDS} records.`);
      const id = randomUUID();
      const now = this.stamp();
      this.db.insert('records', {
        id, user_id: user.id, category, client_key: clientKey,
        field_meta: JSON.stringify(cleanMeta(category, fields, body.meta ?? {}, {}, {})),
        reminder_days: body.reminder_days == null ? null : JSON.stringify(parseReminderDays(body.reminder_days)),
        created_at: now, updated_at: now,
      });
      this.db.insert(TABLE[category], { id, ...fields });
      for (const doc of Array.isArray(body.document_ids) ? body.document_ids.slice(0, 5) : []) {
        if (!this.db.run('UPDATE documents SET record_id=? WHERE id=? AND user_id=? AND record_id IS NULL', id, String(doc), user.id)) throw notFound('The uploaded document');
      }
      this.log(user, id, 'Added');
      this.sync(user, category, id);
      return this.get(user, category, id);
    });
  }

  update(user: User, category: Category, id: string, body: Row) {
    return this.db.tx(() => {
      const cur = this.load(user, category, id);
      if (body.version !== undefined && body.version !== cur.version) {
        throw new AppError(409, 'stale', 'This was changed somewhere else since you opened it. Reload to see the latest version.');
      }
      const fields = parseFields(category, body.fields ?? {}, { partial: true });
      const oldMeta = JSON.parse(cur.field_meta) as Record<string, Meta>;
      const meta = cleanMeta(category, { ...cur, ...fields }, body.meta ?? {}, oldMeta, cur);
      const changed = Object.keys(fields).filter((k) => fields[k] !== cur[k]);
      this.db.update(TABLE[category], id, fields);
      const rem = body.reminder_days === undefined ? {} : { reminder_days: body.reminder_days === null ? null : JSON.stringify(parseReminderDays(body.reminder_days)) };
      this.db.update('records', id, { field_meta: JSON.stringify(meta), version: cur.version + 1, updated_at: this.stamp(), ...rem });
      for (const k of changed.filter((c) => keyDates(category).includes(c)) as string[]) {
        const label = FIELDS[category].find((f) => f.name === k)!.label;
        this.log(user, id, 'Date changed', `${label}: ${cur[k] ? shortDate(cur[k]) : 'not set'} → ${fields[k] ? shortDate(fields[k] as string) : 'not set'}`);
      }
      const rest = changed.filter((c) => !keyDates(category).includes(c)).map((c) => FIELDS[category].find((f) => f.name === c)!.label);
      if (rest.length) this.log(user, id, 'Edited', rest.join(', '));
      const newly = keyDates(category).filter((k: string) => oldMeta[k]?.confirmed === false && meta[k]?.confirmed && !changed.includes(k));
      if (newly.length) this.log(user, id, 'Dates confirmed');
      this.sync(user, category, id);
      return this.get(user, category, id);
    });
  }

  /** Returns storage keys whose files must now be deleted. */
  remove(user: User, category: Category, id: string): string[] {
    this.load(user, category, id);
    const keys = this.db.all('SELECT storage_key FROM documents WHERE record_id=?', id).map((d) => d.storage_key as string);
    this.db.run('DELETE FROM records WHERE id=? AND user_id=?', id, user.id); // cascades to events, tasks, reminders, documents, activity
    return keys;
  }

  /** Workflow actions: the only way a status changes. */
  act(user: User, category: Category, id: string, action: string, input: Row = {}) {
    return this.db.tx(() => {
      const cur = this.load(user, category, id);
      const spec = ACTIONS[category][action];
      if (!spec) throw new AppError(400, 'bad_action', 'That action is not available here.');
      if (!spec.when(cur)) throw new AppError(409, 'not_allowed', spec.blocked ?? 'That step does not fit the current status. Reload to see the latest.');
      const d = this.derived(user, category, cur);
      const res = spec.run({ cur, input, now: this.stamp(), today: this.today(user), decideBy: d.decideBy ?? null });
      const before = Object.fromEntries(STATE[category].map((k) => [k, cur[k]]));
      const meta = JSON.parse(cur.field_meta) as Record<string, Meta>;
      // Suggest a follow-up date once an item is on its way back.
      if (res.followUp && !cur.followup_on) {
        const on = addDays(this.today(user), 14);
        Object.assign(res.set, { followup_on: on });
        meta.followup_on = { origin: 'suggested', confirmed: true, basis: '14 days after you sent the item back' };
        Object.assign(before, { followup_on: null });
      }
      this.db.update(TABLE[category], id, res.set);
      this.db.update('records', id, { version: cur.version + 1, updated_at: this.stamp(), field_meta: JSON.stringify(meta) });
      this.log(user, id, spec.label, res.detail, before);
      this.sync(user, category, id);
      return this.get(user, category, id);
    });
  }

  private lastUndoable(id: string): Row | undefined {
    return this.db.get('SELECT id, action, before_state FROM activity WHERE record_id=? AND before_state IS NOT NULL AND undone_at IS NULL ORDER BY id DESC LIMIT 1', id);
  }

  undo(user: User, category: Category, id: string) {
    return this.db.tx(() => {
      const cur = this.load(user, category, id);
      const last = this.lastUndoable(id);
      if (!last) throw new AppError(409, 'nothing_to_undo', 'There is no status change left to undo.');
      this.db.update(TABLE[category], id, JSON.parse(last.before_state));
      this.db.run('UPDATE activity SET undone_at=? WHERE id=?', this.stamp(), last.id);
      this.db.update('records', id, { version: cur.version + 1, updated_at: this.stamp() });
      this.log(user, id, 'Undone', last.action);
      this.sync(user, category, id);
      return this.get(user, category, id);
    });
  }

  postpone(user: User, taskId: string, to: unknown) {
    const t = this.db.get("SELECT * FROM tasks WHERE id=? AND user_id=? AND status='pending'", taskId, user.id);
    if (!t) throw notFound('That task');
    const today = this.today(user);
    if (to !== null) {
      if (!isDate(to) || (to as string) <= today) throw invalid({ postponed_to: 'Pick a date after today.' });
      if (t.due_on && t.due_on > today && (to as string) > t.due_on) throw invalid({ postponed_to: `Pick a date on or before the deadline, ${shortDate(t.due_on)}.` });
    }
    this.db.update('tasks', taskId, { postponed_to: to as string | null, updated_at: this.stamp() });
    this.log(user, t.record_id, to ? 'Reminder postponed' : 'Reminder restored', to ? `${t.title}: ${shortDate(to as string)}` : t.title);
  }

  // ------------------------------------------------- calendar and checklist
  /** Writes the derived events, tasks and reminders for one record. */
  sync(user: User, category: Category, id: string): void {
    const r = this.load(user, category, id);
    const d = this.derived(user, category, r);
    const now = this.stamp();
    const today = this.today(user);

    const oldEvents = new Map(this.db.all('SELECT * FROM events WHERE record_id=?', id).map((e) => [e.type as string, e]));
    for (const e of d.events) {
      const row = { title: d.title, label: e.label, date: e.date, basis: e.basis, status: e.status, reminder_days: JSON.stringify(e.remind), updated_at: now };
      const old = oldEvents.get(e.type);
      const eventId: string = old?.id ?? randomUUID();
      if (old) this.change('events', old, row);
      else this.db.insert('events', { id: eventId, user_id: user.id, record_id: id, category, type: e.type, created_at: now, ...row });
      oldEvents.delete(e.type);
      this.syncReminders(user, eventId, e.status === 'upcoming' && e.date >= today ? e.remind : [], e.date, today);
    }
    for (const gone of oldEvents.values()) this.db.run('DELETE FROM events WHERE id=?', gone.id);

    const oldTasks = new Map(this.db.all('SELECT * FROM tasks WHERE record_id=?', id).map((t) => [t.type as string, t]));
    for (const t of d.tasks) {
      const old = oldTasks.get(t.type);
      const row: Row = { title: t.title, due_on: t.due, status: t.status, completed_at: t.status === 'done' ? (t.completedAt ?? now) : null, updated_at: now };
      // A snooze belongs to one deadline; it ends when the deadline moves or the task is done.
      if (old && (old.due_on !== t.due || t.status === 'done')) row.postponed_to = null;
      if (old) this.change('tasks', old, row);
      else this.db.insert('tasks', { id: randomUUID(), user_id: user.id, record_id: id, category, type: t.type, created_at: now, ...row });
      oldTasks.delete(t.type);
    }
    for (const gone of oldTasks.values()) this.db.run('DELETE FROM tasks WHERE id=?', gone.id);
  }

  /** Writes only when something differs: on a hosted database every statement is a network trip. */
  private change(table: string, old: Row, row: Row): void {
    if (Object.keys(row).some((k) => k !== 'updated_at' && row[k] !== old[k])) this.db.update(table, old.id, row);
  }

  private syncReminders(user: User, eventId: string, offsets: number[], date: string, today: string): void {
    const old = new Map(this.db.all('SELECT * FROM reminders WHERE event_id=?', eventId).map((x) => [x.days_before as number, x]));
    for (const n of offsets) {
      const on = addDays(date, -n);
      const prev = old.get(n);
      old.delete(n);
      if (prev?.remind_on === on) continue;
      if (prev) this.db.run('DELETE FROM reminders WHERE id=?', prev.id);
      if (on >= today) this.db.insert('reminders', { id: randomUUID(), user_id: user.id, event_id: eventId, days_before: n, remind_on: on });
    }
    for (const gone of old.values()) this.db.run('DELETE FROM reminders WHERE id=?', gone.id);
  }

  /** Re-derives everything when the user's day, timezone or reminder defaults change. */
  refresh(user: User, force = false): void {
    const today = this.today(user);
    if (!force && user.synced_on === today) return;
    this.db.tx(() => {
      for (const r of this.db.all('SELECT id, category FROM records WHERE user_id=?', user.id)) this.sync(user, r.category, r.id);
      this.db.run('UPDATE users SET synced_on=? WHERE id=?', today, user.id);
    });
    user.synced_on = today;
  }

  events(user: User, from: string, to: string) {
    this.refresh(user);
    return this.db.all(
      "SELECT id,record_id,category,type,title,label,date,basis,status FROM events WHERE user_id=? AND date BETWEEN ? AND ? AND NOT (status='canceled') ORDER BY date, category, title",
      user.id, from, to,
    );
  }

  tasks(user: User) {
    this.refresh(user);
    const pending = this.db.all("SELECT t.*, (SELECT title FROM events e WHERE e.record_id=t.record_id LIMIT 1) record_title FROM tasks t WHERE user_id=? AND status='pending' ORDER BY due_on IS NULL, due_on, title", user.id);
    const done = this.db.all("SELECT t.*, (SELECT title FROM events e WHERE e.record_id=t.record_id LIMIT 1) record_title FROM tasks t WHERE user_id=? AND status='done' ORDER BY completed_at DESC LIMIT 100", user.id);
    return [...pending, ...done].map((t) => ({
      id: t.id, record_id: t.record_id, category: t.category, type: t.type, title: t.title, due_on: t.due_on,
      status: t.status, completed_at: t.completed_at, postponed_to: t.postponed_to,
      record_title: t.record_title ?? null,
    }));
  }

  dashboard(user: User) {
    this.refresh(user);
    const today = this.today(user);
    const views = (c: Category) => this.db.all(`SELECT t.*, r.field_meta, r.reminder_days, r.version, r.sample, r.created_at, r.updated_at FROM records r JOIN ${TABLE[c]} t ON t.id=r.id WHERE r.user_id=?`, user.id).map((r) => this.derived(user, c, r).status);
    const count = (c: Category, yes: (s: string) => boolean) => views(c).filter(yes).length;
    return {
      today,
      total_records: this.db.get('SELECT count(*) n FROM records WHERE user_id=?', user.id)!.n,
      counts: {
        subscriptions: count('subscription', (s) => s !== 'canceled'),
        coupons: count('coupon', (s) => s !== 'used' && s !== 'expired'),
        returns: count('return', (s) => !['refunded', 'keeping', 'nonreturnable', 'expired'].includes(s)),
        tasks: this.db.get("SELECT count(*) n FROM tasks WHERE user_id=? AND status='pending'", user.id)!.n,
      },
      upcoming: this.db.all("SELECT id,record_id,category,type,title,label,date,basis,status FROM events WHERE user_id=? AND status='upcoming' AND date>=? ORDER BY date, title LIMIT 8", user.id, today),
      reminders: this.dueReminders(user),
      tasks: this.tasks(user),
    };
  }

  /** One reminder per event: whichever came due most recently. */
  dueReminders(user: User): Row[] {
    const today = this.today(user);
    return this.db.all(
      `SELECT m.id, m.remind_on, e.id event_id, e.record_id, e.category, e.type, e.title, e.label, e.date, e.basis
       FROM reminders m JOIN events e ON e.id=m.event_id
       WHERE m.user_id=? AND m.remind_on<=? AND m.dismissed_at IS NULL AND e.status='upcoming' AND e.date>=?
         AND m.days_before=(SELECT min(x.days_before) FROM reminders x WHERE x.event_id=m.event_id AND x.remind_on<=?)
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.record_id=e.record_id AND t.status='pending' AND t.postponed_to>?)
       ORDER BY e.date, e.title`,
      user.id, today, today, today, today,
    );
  }

  dismissReminder(user: User, id: string): void {
    if (!this.db.run('UPDATE reminders SET dismissed_at=? WHERE id=? AND user_id=?', this.stamp(), id, user.id)) throw notFound('That reminder');
  }

  log(user: User, recordId: string, action: string, detail: string | null = null, before: Row | null = null): void {
    this.db.insert('activity', { user_id: user.id, record_id: recordId, action, detail, before_state: before && JSON.stringify(before), created_at: this.stamp() });
  }

  private findDuplicate(user: User, category: Category, f: Record<string, Value>): { id: string; title: string } | null {
    const q = (where: string, ...args: Value[]) =>
      this.db.get(`SELECT t.id FROM records r JOIN ${TABLE[category]} t ON t.id=r.id WHERE r.user_id=? AND ${where} LIMIT 1`, user.id, ...args);
    const same = (c: string) => `lower(coalesce(t.${c},''))=lower(coalesce(?,''))`;
    const hit =
      category === 'coupon' ? f.code && q(`${same('retailer')} AND ${same('code')} AND t.status='active'`, f.retailer, f.code)
      : category === 'subscription' ? q(`${same('service')} AND ${same('plan')} AND t.canceled_at IS NULL`, f.service, f.plan)
      : q(`${same('retailer')} AND ${same('item')} AND ${same('order_number')} AND coalesce(t.purchased_on,'')=coalesce(?,'')`, f.retailer, f.item, f.order_number, f.purchased_on);
    return hit ? { id: hit.id, title: String(f.item ?? f.service ?? f.retailer) } : null;
  }
}

// ------------------------------------------------------------------ helpers
const searchText = (c: Category, f: Row): string =>
  (c === 'coupon' ? [f.retailer, f.code, f.discount_percent && `${f.discount_percent}% off`, f.discount_amount && `$${f.discount_amount / 100} off`, f.discount_type?.replace('_', ' '), f.discount_type === 'bogo' && 'buy one get one', f.eligible_products]
  : c === 'subscription' ? [f.service, f.plan]
  : [f.retailer, f.item, f.order_number]).filter(Boolean).join(' ').toLowerCase();

function mainDate(c: Category, i: { fields: Row; next_renewal: string | null; status: string }): string | null {
  if (c === 'coupon') return i.fields.expires_on;
  if (c === 'subscription') return i.status === 'trial' ? i.fields.trial_end_on : (i.next_renewal ?? i.fields.first_payment_on);
  return ['shipped', 'dropped_off', 'refund_pending'].includes(i.status) ? i.fields.followup_on
    : i.status === 'requested' ? (i.fields.ship_by_on ?? i.fields.dropoff_by_on ?? i.fields.return_by_on) : i.fields.return_by_on;
}

type Item = { status: string; unverified: string[] };
const is = (...s: string[]) => (i: Item) => s.includes(i.status);
const FILTERS: Record<Category, Record<string, (i: Item) => boolean>> = {
  coupon: { all: () => true, active: is('active', 'expiring', 'unverified'), expiring: is('expiring'), used: is('used'), expired: is('expired'), unverified: (i) => i.unverified.length > 0 },
  subscription: { all: () => true, trial: is('trial'), active: is('active', 'trial', 'needs_review'), cancel: is('cancel_needed', 'cancel_pending'), canceled: is('canceled'), review: (i) => i.unverified.length > 0 },
  return: { all: () => true, open: is('not_started', 'requested'), refund: is('shipped', 'dropped_off', 'refund_pending'), refunded: is('refunded'), closed: is('keeping', 'expired', 'nonreturnable'), unverified: (i) => i.unverified.length > 0 },
};

/** Keeps only known keys, and decides whether each important date counts as confirmed. */
function cleanMeta(category: Category, fields: Row, incoming: Row, old: Record<string, Meta>, before: Row): Record<string, Meta> {
  const out: Record<string, Meta> = {};
  for (const f of FIELDS[category]) {
    const value = fields[f.name];
    if (value === null || value === undefined) continue;
    const given = incoming[f.name];
    const changed = before[f.name] !== undefined && before[f.name] !== value;
    if (given && typeof given === 'object' && ['manual', 'extracted', 'calculated', 'suggested'].includes(given.origin)) {
      const m: Meta = { origin: given.origin, confirmed: given.confirmed === true };
      if (typeof given.quote === 'string') m.quote = given.quote.slice(0, 400);
      if (typeof given.basis === 'string') m.basis = given.basis.slice(0, 300);
      if (Number.isInteger(given.page) && given.page > 0) m.page = given.page;
      out[f.name] = m;
    } else if (old[f.name] && !changed) out[f.name] = old[f.name];
    // Typing a date is itself the confirmation.
    else out[f.name] = { origin: 'manual', confirmed: true };
  }
  return out;
}

interface ActionArgs { cur: Row; input: Row; now: string; today: string; decideBy: string | null }
interface Action {
  label: string;
  blocked?: string;
  when: (r: Row) => boolean;
  run: (a: ActionArgs) => { set: Row; detail?: string; followUp?: boolean };
}
const st = (...s: string[]) => (r: Row) => s.includes(r.status);
const money = (v: unknown, field: string): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw invalid({ [field]: 'Enter a valid amount.' });
  return v;
};

export const ACTIONS: Record<Category, Record<string, Action>> = {
  coupon: {
    mark_used: { label: 'Marked used', when: st('active'), run: ({ now }) => ({ set: { status: 'used', used_at: now } }) },
  },
  subscription: {
    keep: { label: 'Decided to keep', when: (r) => !r.canceled_at, run: ({ now, decideBy }) => ({ set: { decision: 'keep', decided_at: now, decided_for: decideBy } }) },
    plan_cancel: { label: 'Decided to cancel', when: (r) => !r.canceled_at, run: ({ now, decideBy }) => ({ set: { decision: 'cancel', decided_at: now, decided_for: decideBy } }) },
    mark_canceled: {
      label: 'Marked canceled', when: (r) => !r.canceled_at,
      run: ({ cur, input, now, decideBy }) => ({
        set: { decision: 'cancel', decided_at: cur.decision === 'cancel' ? cur.decided_at : now, decided_for: decideBy, canceled_at: now, cancel_confirmed_at: input.confirmed === true ? now : null },
        detail: input.confirmed === true ? 'Confirmation received' : 'Not confirmed by the provider yet',
      }),
    },
    confirm_canceled: { label: 'Cancellation confirmed', when: (r) => !!r.canceled_at && !r.cancel_confirmed_at, run: ({ now }) => ({ set: { cancel_confirmed_at: now } }) },
  },
  return: {
    mark_requested: { label: 'Return requested', when: st('not_started'), run: ({ now }) => ({ set: { status: 'requested', requested_at: now } }) },
    mark_shipped: { label: 'Marked shipped', when: st('not_started', 'requested'), run: ({ now }) => ({ set: { status: 'shipped', sent_at: now }, followUp: true }) },
    mark_dropped_off: { label: 'Marked dropped off', when: st('not_started', 'requested'), run: ({ now }) => ({ set: { status: 'dropped_off', sent_at: now }, followUp: true }) },
    mark_received: { label: 'Retailer received the item', when: st('requested', 'shipped', 'dropped_off'), run: ({ now }) => ({ set: { status: 'refund_pending', received_at: now }, followUp: true }) },
    mark_refunded: {
      label: 'Refund received', when: st('requested', 'shipped', 'dropped_off', 'refund_pending'),
      run: ({ input, now, today }) => {
        const on = input.refund_on ?? today;
        if (!isDate(on) || on > today) throw invalid({ refund_on: 'The refund date can’t be in the future.' });
        return { set: { status: 'refunded', refunded_at: now, refund_amount: money(input.refund_amount, 'refund_amount'), refund_on: on } };
      },
    },
    keep_item: { label: 'Keeping the item', when: st('not_started', 'requested'), run: () => ({ set: { status: 'keeping' } }) },
    reopen: { label: 'Return reopened', when: st('keeping'), run: () => ({ set: { status: 'not_started', requested_at: null } }) },
  },
};
