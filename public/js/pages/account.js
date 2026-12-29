import { add, api, button, failure, fill, h, icon, skeleton, toast } from '../ui.js';
import { CAT, dateText, relative, stampDay } from '../labels.js';
import { addDays, addMonths, daysInMonth, diffDays, format, make, parts, startOfWeek, weekday } from '../shared/dates.js';
import { act, canceledDialog, decideDialog, linkTo, postponeDialog, refundDialog, undo } from '../actions.js';
import { state } from '../main.js';
import { recordForm } from '../form.js';

// Kept between visits, so returning from a record restores the same calendar.
let cal = null;
let filter = 'all';
let last = null;
let scroll = 0;
export const resetAccount = () => { cal = last = null; filter = 'all'; scroll = 0; };

export function accountPage() {
  const slot = h('div', { class: 'account-body' });
  const first = state.user.name.split(' ')[0];
  const el = h('div', { class: 'page' },
    h('header', { class: 'page-head' }, h('div', null, h('h1', null, state.user.trial_ends ? 'Welcome to DEYLO.' : `Welcome back, ${first}.`), h('p', { class: 'lead' }, 'Here’s what’s coming up.')),
      h('a', { class: 'btn secondary', href: '/account/settings' }, icon('settings'), h('span', null, 'Settings'))), slot);

  const load = async () => {
    try {
      const d = await api('GET', '/dashboard');
      state.user.today = d.today;
      last = d;
      draw(slot, d, load);
    } catch (e) {
      if (e.status !== 401 && !last) fill(slot, failure(e, load));
    }
  };
  if (last) draw(slot, last, load);
  else fill(slot, skeleton(4));
  load();
  const y = scroll;
  el.restoreScroll = () => scrollTo(0, y);
  addEventListener('scroll', function track() {
    if (el.isConnected) scroll = scrollY;
    else removeEventListener('scroll', track);
  }, { passive: true });
  return el;
}

function draw(slot, d, reload) {
  if (!cal) cal = { view: 'month', anchor: d.today, selected: d.today };
  const stat = (n, label, href) => h('a', { href, class: 'stat' }, h('b', null, n), h('span', null, label));
  const isNew = d.total_records === 0;
  const had = slot.querySelector('#checklist')?.contains(document.activeElement);
  fill(slot,
    isNew ? welcome() : [
      h('nav', { class: 'stats', 'aria-label': 'Account overview' },
        stat(d.counts.subscriptions, d.counts.subscriptions === 1 ? 'active subscription' : 'active subscriptions', '/subscriptions'), stat(d.counts.coupons, d.counts.coupons === 1 ? 'saved coupon' : 'saved coupons', '/coupons'), stat(d.counts.returns, d.counts.returns === 1 ? 'open return' : 'open returns', '/returns'),
        h('button', { type: 'button', class: 'stat', onclick: () => document.getElementById('checklist').scrollIntoView({ behavior: 'smooth' }) }, h('b', null, d.counts.tasks), h('span', null, d.counts.tasks === 1 ? 'task to do' : 'tasks to do'))),
      reminders(d, reload),
    ],
    calendar(d.today),
    h('div', { class: 'duo' }, upcoming(d), checklist(d, reload)));
  if (had) slot.querySelector('#checklist h2').focus({ preventScroll: true });
}

function welcome() {
  const start = (cat, text) => h('a', { class: 'start', href: CAT[cat].path }, icon(cat), h('span', null, h('b', null, CAT[cat].plural), h('small', null, text)), icon('right', 'go'));
  return h('section', { class: 'welcome' }, h('div', null, h('h2', null, 'Welcome to DEYLO.'), h('p', null, 'Your financial deadlines will appear here once you add your first coupon, subscription, or return.')),
    h('div', { class: 'starts' }, start('coupon', 'Save a discount code before it expires'), start('subscription', 'Track a free trial or a renewal'), start('return', 'Watch a return window or a refund')));
}

function reminders(d, reload) {
  if (!d.reminders.length) return null;
  const list = d.reminders.slice(0, 3);
  return h('section', { class: 'reminders', 'aria-label': 'Reminders' }, list.map((r) => h('div', { class: 'reminder' }, icon('bell'),
    h('a', { href: linkTo(r) }, h('b', null, r.title), ` ${plain(r.label)} · `, h('span', { class: 'nowrap' }, relative(r.date, d.today))),
    h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Dismiss reminder for ${r.title}`, onclick: async () => {
      await api('POST', `/reminders/${r.id}/dismiss`).catch((e) => toast(e.message));
      reload();
    } }, icon('close')))),
  d.reminders.length > 3 && h('p', { class: 'hint' }, `And ${d.reminders.length - 3} more in Coming Up.`));
}

// ---------------------------------------------------------------- calendar
const long = (d) => format(d, { weekday: 'long', month: 'long', day: 'numeric' });
export const basisTag = (basis) => (basis === 'stated' ? null : h('span', { class: `tag ${basis}` }, basis === 'suggested' ? 'Suggested' : 'Calculated'));

const plain = (label) => label.replace(' (calculated)', '');
/** A few words that fit inside a month cell. */
const SHORT = { coupon_expiry: 'Expires', trial_end: 'Trial ends', cancel_deadline: 'Cancel by', cancel_suggested: 'Suggested', first_payment: 'Payment', renewal: 'Renews', return_deadline: 'Start by', ship_deadline: 'Ship by', dropoff_deadline: 'Drop off by', refund_followup: 'Follow up' };

function calendar(today) {
  const title = h('h2', { id: 'cal-title', 'aria-live': 'polite' });
  const grid = h('div', { class: 'cal-grid', role: 'grid', 'aria-labelledby': 'cal-title' });
  const day = h('div', { class: 'day', 'aria-live': 'polite' });
  const seg = ['month', 'week'].map((v) => h('button', { type: 'button', onclick: () => { cal.view = v; cal.anchor = cal.selected; paint(); } }, v === 'month' ? 'Month' : 'Week'));
  const nav = (dir) => h('button', { type: 'button', class: 'icon-btn', onclick: () => move(dir) }, icon(dir < 0 ? 'left' : 'right'));
  const [prev, next] = [nav(-1), nav(1)];
  let events = new Map();
  let run = 0;
  let moved = false; // the day was picked by paging, not by the person

  const move = (dir) => {
    if (cal.view === 'week') {
      cal.anchor = addDays(cal.anchor, 7 * dir);
      cal.selected = addDays(cal.selected, 7 * dir);
    } else {
      cal.anchor = addMonths(make(parts(cal.anchor).y, parts(cal.anchor).m, 1), dir);
      cal.selected = parts(cal.anchor).y === parts(today).y && parts(cal.anchor).m === parts(today).m ? today : cal.anchor;
      moved = cal.selected !== today;
    }
    paint();
  };
  const select = (d, focus) => {
    moved = false;
    cal.selected = d;
    const [a, b] = [parts(d), parts(cal.anchor)];
    const outside = cal.view === 'month' ? a.y !== b.y || a.m !== b.m : startOfWeek(d) !== startOfWeek(cal.anchor);
    cal.anchor = d;
    if (outside) paint(focus);
    else {
      cells();
      showDay();
      if (focus) grid.querySelector('[tabindex="0"]')?.focus();
    }
  };
  const range = () => {
    if (cal.view === 'week') return [startOfWeek(cal.anchor), 7];
    const { y, m } = parts(cal.anchor);
    const from = startOfWeek(make(y, m, 1));
    return [from, Math.ceil((weekday(make(y, m, 1)) + daysInMonth(y, m)) / 7) * 7];
  };

  function cells() {
    const [from, n] = range();
    const month = parts(cal.anchor).m;
    const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    grid.className = `cal-grid ${cal.view}`;
    const rows = [h('div', { role: 'row', class: 'cal-row head' }, names.map((x, i) => h('div', { role: 'columnheader', 'aria-label': format(addDays(from, i), { weekday: 'long' }) }, x)))];
    for (let w = 0; w < n; w += 7) {
      rows.push(h('div', { role: 'row', class: 'cal-row' }, Array.from({ length: 7 }, (_, i) => {
        const d = addDays(from, w + i);
        const list = events.get(d) ?? [];
        const max = cal.view === 'week' ? 6 : 2;
        const shown = list.length > max + 1 ? list.slice(0, max) : list.slice(0, max + 1);
        const chosen = d === cal.selected;
        const label = `${long(d)}${d === today ? ', today' : ''}, ${list.length ? `${list.length} ${list.length === 1 ? 'event' : 'events'}: ${list.map((e) => `${e.title}, ${e.label}`).join('; ')}` : 'no events'}`;
        return h('div', { role: 'gridcell', 'aria-selected': String(chosen), class: `cell${chosen ? ' sel' : ''}${d === today ? ' today' : ''}${cal.view === 'month' && parts(d).m !== month ? ' out' : ''}` },
          h('button', { type: 'button', class: 'cell-hit', tabindex: chosen ? '0' : '-1', 'aria-label': label, 'aria-current': d === today ? 'date' : null, dataset: { d }, onclick: () => select(d) }, h('span', { class: 'num' }, parts(d).d)),
          h('div', { class: 'chips', 'aria-hidden': 'true' }, shown.map((e) => h('a', { class: `chip ${e.category}${e.status === 'completed' ? ' done' : ''}`, href: linkTo(e), tabindex: '-1', title: `${e.title}: ${e.label}` }, icon(e.category), h('span', null, e.title), cal.view === 'week' ? h('small', null, plain(e.label)) : list.length < 3 && h('small', null, SHORT[e.type] ?? ''))),
            list.length > shown.length && h('span', { class: 'more' }, `+${list.length - shown.length} more`)));
      })));
    }
    fill(grid, rows);
  }
  function showDay() {
    const list = events.get(cal.selected) ?? [];
    fill(day, h('h3', null, long(cal.selected), h('small', null, cal.selected === today ? 'Today' : relative(cal.selected, today))),
      list.length ? h('ul', { class: 'day-list' }, list.map((e) => h('li', null, h('a', { href: linkTo(e), class: 'day-item' }, h('span', { class: `cat-ic ${e.category}` }, icon(e.category)),
        h('span', null, h('b', null, e.title), h('span', { class: 'sub' }, plain(e.label)), h('span', { class: 'meta' }, CAT[e.category].name, e.status === 'completed' ? ' · Done' : e.date < today ? ' · Passed' : '', ' ', basisTag(e.basis)))))))
        : h('p', { class: 'quiet' }, 'Nothing due on this day.'));
  }
  async function paint(focus) {
    const mine = ++run;
    title.textContent = format(cal.anchor, { month: 'long', year: 'numeric' });
    prev.setAttribute('aria-label', `Previous ${cal.view}`);
    next.setAttribute('aria-label', `Next ${cal.view}`);
    seg.forEach((b, i) => b.setAttribute('aria-pressed', String(cal.view === ['month', 'week'][i])));
    cells();
    showDay();
    if (focus) grid.querySelector('[tabindex="0"]')?.focus();
    const [from, n] = range();
    try {
      const list = await api('GET', `/events?from=${from}&to=${addDays(from, n - 1)}`);
      if (mine !== run) return;
      events = Map.groupBy ? Map.groupBy(list, (e) => e.date) : list.reduce((m, e) => m.set(e.date, [...(m.get(e.date) ?? []), e]), new Map());
      const due = moved && list.find((e) => e.status !== 'completed' && parts(e.date).m === parts(cal.anchor).m);
      if (due) cal.selected = due.date;
      moved = false;
      const had = grid.contains(document.activeElement);
      cells();
      showDay();
      if (had) grid.querySelector('[tabindex="0"]')?.focus();
    } catch (e) {
      if (e.status !== 401 && mine === run) fill(day, h('p', { class: 'quiet' }, e.message), button('Try again', () => paint()));
    }
  }
  grid.addEventListener('keydown', (e) => {
    const d = e.target.dataset?.d;
    if (!d) return;
    const to = { ArrowLeft: () => addDays(d, -1), ArrowRight: () => addDays(d, 1), ArrowUp: () => addDays(d, -7), ArrowDown: () => addDays(d, 7), PageUp: () => addMonths(d, -1), PageDown: () => addMonths(d, 1), Home: () => startOfWeek(d), End: () => addDays(startOfWeek(d), 6) }[e.key];
    if (to) {
      e.preventDefault();
      select(to(), true);
    }
  });
  paint();
  return h('section', { class: 'card calendar', 'aria-label': 'Calendar' },
    h('div', { class: 'cal-head' }, title, h('div', { class: 'cal-nav' }, prev, button('Today', () => { cal.anchor = cal.selected = today; paint(); }), next), h('div', { class: 'seg', role: 'group', 'aria-label': 'Calendar view' }, seg)),
    h('div', { class: 'cal-body' }, h('div', { class: 'cal-main' }, grid, h('div', { class: 'legend' }, Object.entries(CAT).map(([k, c]) => h('span', { class: k }, icon(k), c.plural)))), day));
}

// ---------------------------------------------------------------- upcoming
function upcoming(d) {
  return h('section', { class: 'card' }, h('h2', null, 'Coming Up'), d.upcoming.length
    ? h('ul', { class: 'up' }, d.upcoming.map((e) => {
      const n = diffDays(d.today, e.date);
      return h('li', null, h('a', { href: linkTo(e) },
        h('span', { class: `date${n <= 3 ? ' soon' : ''}` }, h('small', null, format(e.date, { month: 'short' })), h('b', null, parts(e.date).d)),
        h('span', { class: 'grow' }, h('b', null, e.title), h('span', { class: 'sub' }, plain(e.label)), h('span', { class: 'meta' }, CAT[e.category].name, ' ', basisTag(e.basis))),
        h('span', { class: `when${n <= 3 ? ' soon' : ''}` }, relative(e.date, d.today))));
    }))
    : h('p', { class: 'quiet' }, d.total_records ? 'No upcoming dates. You’re all caught up.' : 'Your next important dates will be listed here.'));
}

// --------------------------------------------------------------- checklist
export function runTask(t, done) {
  const { record_id: id, category: cat } = t;
  const name = t.title;
  switch (t.type) {
    case 'use_coupon': return act('coupon', id, 'mark_used', {}, done, 'Coupon marked used.');
    case 'start_return': return act('return', id, 'mark_requested', {}, done, 'Return marked as requested.');
    case 'confirm_cancel': return act('subscription', id, 'confirm_canceled', {}, done, 'Cancellation confirmed.');
    case 'cancel': return canceledDialog(id, name.replace(/^Cancel /, ''), done);
  }
  return api('GET', `/records/${cat}/${id}`).then((r) => {
    if (t.type === 'verify_dates') return recordForm({ cat, record: r, onSaved: done });
    if (t.type === 'decide') return decideDialog({ id, title: r.title, decideBy: r.decide_by, task: t, done });
    if (t.type === 'send_item') return act('return', id, r.fields.method === 'store' ? 'mark_dropped_off' : 'mark_shipped', {}, done, r.fields.method === 'store' ? 'Marked as dropped off.' : 'Marked as shipped.');
    if (t.type === 'followup_refund') return refundDialog({ id, title: r.title, expected: r.fields.expected_refund ?? r.fields.amount, currency: r.fields.currency, done });
  }).catch((e) => toast(e.message));
}

function checklist(d, reload) {
  const box = h('div');
  const over = (t) => t.status === 'pending' && t.due_on && t.due_on < d.today;
  const tests = { all: (t) => t.status === 'pending', upcoming: (t) => t.status === 'pending' && !over(t), overdue: over, completed: (t) => t.status === 'done' };
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Filter checklist' }, ['all', 'upcoming', 'overdue', 'completed'].map((k) => {
    const n = d.tasks.filter(tests[k]).length;
    return h('button', { type: 'button', dataset: { k }, onclick: () => { filter = k; paint(); } }, k[0].toUpperCase() + k.slice(1), n > 0 && h('span', { class: 'n' }, n));
  }));
  const item = (t) => {
    const done = t.status === 'done';
    const id = `t-${t.id}`;
    // The box shows saved state: it changes only when the server has recorded the step.
    const tick = h('input', { type: 'checkbox', id, checked: done, onclick: (e) => {
      e.preventDefault();
      if (done) undo(t.category, t.record_id, reload);
      else runTask(t, reload);
    } });
    const n = t.due_on && diffDays(d.today, t.due_on);
    return h('li', { class: done ? 'done' : '' }, h('span', { class: 'tick' }, tick),
      h('div', { class: 'grow' }, h('label', { for: id }, t.title),
        h('span', { class: 'meta' }, h('a', { href: linkTo(t) }, icon(t.category), CAT[t.category].name),
          done ? ` Done ${stampDay(t.completed_at, state.user.timezone)}` : t.due_on ? ` Due ${dateText(t.due_on, d.today)}` : ' No due date',
          t.postponed_to && t.postponed_to > d.today && h('span', { class: 'tag' }, `Reminding you ${dateText(t.postponed_to, d.today)}`),
          over(t) ? h('span', { class: 'tag bad' }, 'Overdue') : !done && t.due_on && n <= 3 && h('span', { class: 'tag warn' }, relative(t.due_on, d.today)))),
      !done && t.due_on && t.type !== 'verify_dates' && t.due_on !== d.today && h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remind me later about: ${t.title}`, title: 'Remind me later', onclick: () => postponeDialog(t, reload) }, icon('clock')));
  };
  const EMPTY = { all: d.total_records ? 'Nothing to do right now.' : 'Tasks will appear here when you add your first records.', upcoming: 'No upcoming tasks.', overdue: 'Nothing is overdue.', completed: 'Completed tasks will be kept here.' };
  function paint() {
    for (const b of tabs.children) b.setAttribute('aria-pressed', String(b.dataset.k === filter));
    const list = d.tasks.filter(tests[filter]);
    fill(box, list.length ? h('ul', { class: 'checks' }, list.map(item)) : h('p', { class: 'quiet' }, EMPTY[filter]));
  }
  paint();
  return add(h('section', { class: 'card', id: 'checklist' }), [h('h2', { tabindex: '-1' }, 'Your Checklist'), tabs, box]);
}
