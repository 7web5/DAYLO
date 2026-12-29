import { addDays, diffDays, format, nextOccurrence, todayIn } from '../../public/js/shared/dates.js';
import { titleOf, type Category } from '../core/fields.ts';

/**
 * The calendar and checklist engine. `derive` is a pure function: the same
 * record on the same day always gives the same events and tasks. Nothing else
 * decides what belongs on the calendar, so edits, undo and day changes cannot
 * leave duplicates or orphans behind.
 */
export interface Meta {
  origin: 'manual' | 'extracted' | 'calculated' | 'suggested';
  confirmed: boolean;
  quote?: string;
  page?: number;
  basis?: string;
}
export type Row = Record<string, any>;
export interface EventSpec {
  type: string;
  label: string;
  date: string;
  basis: 'stated' | 'calculated' | 'suggested';
  status: 'upcoming' | 'completed' | 'canceled';
  remind: number[];
}
export interface TaskSpec {
  type: string;
  title: string;
  due: string | null;
  status: 'pending' | 'done';
  completedAt?: string | null;
}
export interface Derived {
  title: string;
  status: string;
  unverified: string[];
  events: EventSpec[];
  tasks: TaskSpec[];
  /** Subscriptions: the next charge and the date a decision is needed by. */
  nextRenewal?: string | null;
  decideBy?: string | null;
  decision?: string;
}
export interface Context {
  today: string;
  timezone: string;
  reminderDays: number[];
}

/** Ask about a renewal only once it is close enough to act on. */
const DECIDE_WINDOW_DAYS = 30;
const SAFETY_MARGIN_DAYS = 2;

export function derive(category: Category, r: Row, meta: Record<string, Meta>, ctx: Context): Derived {
  const unverified = Object.keys(meta).filter((k) => r[k] && meta[k].confirmed === false);
  // An unconfirmed date is treated as unknown.
  const date = (k: string): string | null => (r[k] && meta[k]?.confirmed !== false ? r[k] : null);
  const basisOf = (k: string): EventSpec['basis'] => {
    const o = meta[k]?.origin;
    return o === 'calculated' || o === 'suggested' ? o : 'stated';
  };
  const base = { title: titleOf(category, r) as string, unverified };
  const out =
    category === 'coupon' ? coupon(base.title, r, date, basisOf, ctx)
    : category === 'subscription' ? subscription(base.title, r, date, basisOf, ctx)
    : returns(base.title, r, date, basisOf, ctx);
  if (unverified.length) {
    if (category === 'coupon' && out.status !== 'used') out.status = 'unverified';
    if (category === 'subscription' && ['active', 'trial'].includes(out.status)) out.status = 'needs_review';
    const closed = ['used', 'canceled', 'refunded', 'keeping'].includes(out.status);
    if (!closed) out.tasks.unshift({ type: 'verify_dates', title: `Confirm the dates for ${base.title}`, due: null, status: 'pending' });
  }
  return { ...base, ...out };
}

type DateFn = (k: string) => string | null;
type BasisFn = (k: string) => EventSpec['basis'];
type Part = Omit<Derived, 'title' | 'unverified'>;

function coupon(title: string, r: Row, date: DateFn, basisOf: BasisFn, { today, reminderDays }: Context): Part {
  const used = r.status === 'used';
  const exp = date('expires_on');
  const expired = !!exp && exp < today;
  const events: EventSpec[] = [];
  const tasks: TaskSpec[] = [];
  if (exp) {
    events.push({ type: 'coupon_expiry', label: 'Coupon expires', date: exp, basis: basisOf('expires_on'), status: used ? 'completed' : 'upcoming', remind: reminderDays });
    if (used) tasks.push({ type: 'use_coupon', title: `Use your ${title} coupon`, due: exp, status: 'done', completedAt: r.used_at });
    // Nothing is left to do about a coupon that has already expired.
    else if (!expired) tasks.push({ type: 'use_coupon', title: `Use your ${title} coupon`, due: exp, status: 'pending' });
  }
  const status = used ? 'used' : expired ? 'expired' : exp && diffDays(today, exp) <= 7 ? 'expiring' : 'active';
  return { status, events, tasks };
}

function subscription(title: string, r: Row, date: DateFn, basisOf: BasisFn, ctx: Context): Part {
  const { today, timezone, reminderDays } = ctx;
  const canceledOn: string | null = r.canceled_at ? todayIn(timezone, new Date(r.canceled_at)) : null;
  const confirmed = !!r.cancel_confirmed_at;
  // Once canceled, dates stop rolling forward.
  const ref = canceledOn ?? today;
  const rolls = r.auto_renews !== 'no' && r.frequency && r.frequency !== 'irregular';

  const trialEnd = date('trial_end_on');
  const firstPay = date('first_payment_on');
  const statedRenewal = date('renews_on');
  const trialActive = !!trialEnd && trialEnd >= ref;

  let renewal: string | null = null;
  let renewalBasis = basisOf('renews_on');
  const anchor = statedRenewal ?? (firstPay && firstPay < ref && rolls ? firstPay : null);
  if (anchor) {
    renewal = rolls ? nextOccurrence(anchor, r.frequency, ref) : anchor;
    if (renewal !== statedRenewal) renewalBasis = 'calculated';
  }

  // The deadline the agreement sets: stated outright, or worked out from its notice period.
  let deadline = date('cancel_by_on');
  let deadlineBasis = basisOf('cancel_by_on');
  const renewalMovedOn = !!statedRenewal && renewal !== statedRenewal;
  if ((!deadline || (deadline < ref && renewalMovedOn)) && r.notice_days > 0) {
    // In a trial, count from its end. It can only be earlier than the first charge, so it is the safe choice.
    const charge = trialActive ? trialEnd : anchor && rolls ? nextOccurrence(anchor, r.frequency, addDays(ref, r.notice_days)) : renewal;
    deadline = charge ? addDays(charge, -r.notice_days) : null;
    deadlineBasis = 'calculated';
  } else if (deadline && deadline < ref && renewalMovedOn) {
    deadline = null; // belonged to a period that is over
  }

  const decideBy = deadline ?? (trialActive ? trialEnd : renewal) ?? trialEnd;

  // "Keep" lasts for good on short cycles; long cycles are worth asking about again.
  const longCycle = r.frequency === 'yearly' || r.frequency === 'semiannual';
  const lapsed = r.decision === 'keep' && longCycle && r.decided_for && decideBy && decideBy > r.decided_for;
  const decision = lapsed ? 'undecided' : r.decision;

  const events: EventSpec[] = [];
  const chargeStatus = !canceledOn ? 'upcoming' : confirmed ? 'canceled' : 'upcoming';
  const dutyStatus = (d: string): EventSpec['status'] => (!canceledOn ? 'upcoming' : d < canceledOn ? 'completed' : 'canceled');
  const unless = canceledOn && !confirmed ? ', unless your cancellation went through' : '';

  if (trialEnd) events.push({ type: 'trial_end', label: 'Free trial ends', date: trialEnd, basis: basisOf('trial_end_on'), status: dutyStatus(trialEnd), remind: deadline || decision === 'keep' ? [] : reminderDays });
  if (deadline) {
    events.push({
      type: 'cancel_deadline',
      label: deadlineBasis === 'calculated' ? 'Cancellation deadline (calculated)' : 'Cancellation deadline',
      date: deadline, basis: deadlineBasis, status: dutyStatus(deadline), remind: decision === 'keep' ? [] : reminderDays,
    });
  }
  if (decideBy && decision !== 'keep') {
    const suggested = addDays(decideBy, -SAFETY_MARGIN_DAYS);
    const createdOn = todayIn(timezone, new Date(r.created_at));
    if (suggested >= createdOn) events.push({ type: 'cancel_suggested', label: 'Suggested day to cancel', date: suggested, basis: 'suggested', status: dutyStatus(suggested), remind: [0] });
  }
  if (firstPay && firstPay !== renewal) events.push({ type: 'first_payment', label: `First payment${firstPay >= ref ? unless : ''}`, date: firstPay, basis: basisOf('first_payment_on'), status: firstPay < ref ? 'completed' : chargeStatus, remind: canceledOn ? reminderDays : [] });
  if (renewal) events.push({ type: 'renewal', label: `Renews${unless}`, date: renewal, basis: renewalBasis, status: chargeStatus, remind: trialActive ? [] : deadline && decision !== 'keep' ? [0] : reminderDays });

  const tasks: TaskSpec[] = [];
  const decided = decision !== 'undecided' || !!canceledOn;
  const decideTitle = trialEnd && decideBy && (!renewal || decideBy <= trialEnd || trialActive) ? `Review your ${title} free trial` : `Decide whether to keep ${title}`;
  if (decided && r.decided_at) tasks.push({ type: 'decide', title: decideTitle, due: r.decided_for ?? decideBy, status: 'done', completedAt: r.decided_at });
  else if (!decided && decideBy && diffDays(today, decideBy) <= DECIDE_WINDOW_DAYS) tasks.push({ type: 'decide', title: decideTitle, due: decideBy, status: 'pending' });
  if (decision === 'cancel' && !canceledOn) tasks.push({ type: 'cancel', title: `Cancel ${title}`, due: decideBy, status: 'pending' });
  if (canceledOn) {
    tasks.push({ type: 'cancel', title: `Cancel ${title}`, due: decideBy, status: 'done', completedAt: r.canceled_at });
    tasks.push({ type: 'confirm_cancel', title: `Verify your ${title} cancellation`, due: addDays(canceledOn, 3), status: confirmed ? 'done' : 'pending', completedAt: r.cancel_confirmed_at });
  }

  const status = confirmed ? 'canceled' : canceledOn ? 'cancel_pending' : decision === 'cancel' ? 'cancel_needed' : trialActive ? 'trial' : 'active';
  return { status, events, tasks, nextRenewal: renewal, decideBy, decision };
}

function returns(title: string, r: Row, date: DateFn, basisOf: BasisFn, { today, reminderDays }: Context): Part {
  const s: string = r.status;
  const by = date('return_by_on');
  const ship = r.method === 'store' ? null : date('ship_by_on');
  const drop = r.method === 'ship' || r.method === 'pickup' ? null : date('dropoff_by_on');
  const follow = date('followup_on');
  const off = s === 'keeping' || (s === 'not_started' && r.eligibility === 'not_eligible');
  const sent = ['shipped', 'dropped_off', 'refund_pending', 'refunded'].includes(s);

  const events: EventSpec[] = [];
  const duty = (done: boolean): EventSpec['status'] => (off ? 'canceled' : done ? 'completed' : 'upcoming');
  if (by) events.push({ type: 'return_deadline', label: 'Last day to start return', date: by, basis: basisOf('return_by_on'), status: duty(s !== 'not_started'), remind: reminderDays });
  if (ship) events.push({ type: 'ship_deadline', label: 'Last day to ship', date: ship, basis: basisOf('ship_by_on'), status: duty(sent), remind: reminderDays });
  if (drop) events.push({ type: 'dropoff_deadline', label: 'Last day to drop off', date: drop, basis: basisOf('dropoff_by_on'), status: duty(sent), remind: reminderDays });
  if (follow && sent) events.push({ type: 'refund_followup', label: 'Follow up on refund', date: follow, basis: basisOf('followup_on'), status: s === 'refunded' ? 'completed' : 'upcoming', remind: [0] });

  const tasks: TaskSpec[] = [];
  const sendBy = [ship, drop].filter(Boolean).sort()[0] ?? null;
  if (!off) {
    const due = by ?? sendBy;
    if (s === 'not_started') {
      if (due) tasks.push({ type: 'start_return', title: `Start the return for ${title}`, due, status: 'pending' });
    } else tasks.push({ type: 'start_return', title: `Start the return for ${title}`, due, status: 'done', completedAt: r.requested_at ?? r.sent_at ?? r.received_at ?? r.refunded_at });
    const sendTitle = r.method === 'store' ? `Drop off ${title}` : r.method === 'pickup' ? `Hand over ${title} for pickup` : `Send back ${title}`;
    if (s === 'requested') tasks.push({ type: 'send_item', title: sendTitle, due: sendBy, status: 'pending' });
    else if (r.sent_at) tasks.push({ type: 'send_item', title: sendTitle, due: sendBy, status: 'done', completedAt: r.sent_at });
    if (sent) tasks.push({ type: 'followup_refund', title: `Follow up on your refund for ${title}`, due: follow, status: s === 'refunded' ? 'done' : 'pending', completedAt: r.refunded_at });
  }
  const status = s !== 'not_started' ? s : r.eligibility === 'not_eligible' ? 'nonreturnable' : by && by < today ? 'expired' : 'not_started';
  return { status, events, tasks };
}

export const shortDate = (d: string): string => format(d, { month: 'short', day: 'numeric' });
