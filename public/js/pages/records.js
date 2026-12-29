import { api, banner, button, confirmDialog, failure, fill, h, icon, skeleton, toast } from '../ui.js';
import { CAT, ORIGIN, STATUS, dateText, discount, money, price, relative, stampDay } from '../labels.js';
import { FIELDS, optionLabel } from '../shared/fields.js';
import { diffDays, format } from '../shared/dates.js';
import { act, canceledDialog, decideDialog, refundDialog, undo } from '../actions.js';
import { addDialog, docStrip, recordForm } from '../form.js';
import { basisTag } from './account.js';
import { back as goBack, go, state } from '../main.js';

const COPY = {
  coupon: { lead: 'Keep your discounts organized.', add: 'Add Coupon', search: 'Search coupons', none: 'No coupons yet.', help: 'Save your first discount to keep its code and expiration organized.', filters: [['all', 'All'], ['active', 'Active'], ['expiring', 'Expiring soon'], ['used', 'Used'], ['expired', 'Expired'], ['unverified', 'Unverified']], sort: ['Expiration date', 'Retailer name'] },
  subscription: { lead: 'Keep track of renewals and free trials.', add: 'Add Subscription', search: 'Search subscriptions', none: 'No subscriptions yet.', help: 'Add a subscription to keep track of free trials and upcoming renewals.', filters: [['all', 'All'], ['trial', 'Free trials'], ['active', 'Active'], ['cancel', 'Canceling'], ['canceled', 'Canceled'], ['review', 'Needs review']], sort: ['Next date', 'Service name'] },
  return: { lead: 'Keep track of purchases and return deadlines.', add: 'Add Return', search: 'Search returns', none: 'No returns yet.', help: 'Add a purchase to track its return window and refund.', filters: [['all', 'All'], ['open', 'To return'], ['refund', 'Awaiting refund'], ['refunded', 'Refunded'], ['closed', 'Closed'], ['unverified', 'Unverified']], sort: ['Next date', 'Retailer name'] },
};
const PAGE = 50;
const blank = () => ({ q: '', filter: 'all', sort: 'date', keep: 0, scroll: 0, data: null });
let lists = {};
export const resetLists = () => (lists = {});

export const statusTag = (cat, s) => {
  const [label, tone] = STATUS[cat][s] ?? [s, 'off'];
  return h('span', { class: `status ${tone}` }, label);
};

// -------------------------------------------------------------------- list
export function listPage(cat) {
  const s = (lists[cat] ??= blank());
  const c = COPY[cat];
  const slot = h('div', { class: 'rows', 'aria-live': 'polite' });
  let run = 0;
  let timer;
  const load = async (more) => {
    const mine = ++run;
    try {
      const have = more === true ? s.data.items : [];
      // A refresh keeps as many rows as were already on screen (up to 100).
      const limit = more === true ? PAGE : Math.min(100, Math.max(PAGE, s.keep));
      const q = new URLSearchParams({ q: s.q, filter: s.filter, sort: s.sort, limit: String(limit), offset: String(have.length) });
      const data = await api('GET', `/records/${cat}?${q}`);
      if (mine !== run) return;
      s.data = { ...data, items: [...have, ...data.items] };
      s.keep = s.data.items.length;
      draw();
    } catch (e) {
      if (mine === run && e.status !== 401) fill(slot, failure(e, load));
    }
  };
  const openAdd = () => addDialog(cat, (rec) => {
    toast(rec.unverified.length ? 'Saved. Confirm its dates to add them to your calendar.' : rec.events.length ? 'Saved and added to your calendar.' : 'Saved.', { label: 'Open', run: () => go(`${CAT[cat].path}/${rec.id}`) });
    load();
  });
  const tools = h('div', { class: 'tools' },
    h('div', { class: 'search' }, icon('search'), h('input', { type: 'search', 'aria-label': c.search, placeholder: `${c.search}…`, value: s.q, oninput: (e) => { s.q = e.target.value; s.keep = 0; clearTimeout(timer); timer = setTimeout(load, 180); } })),
    h('label', { class: 'sort' }, h('span', null, 'Sort by'), h('select', { onchange: (e) => { s.sort = e.target.value; load(); } }, [['date', c.sort[0]], ['recent', 'Recently added'], ['name', c.sort[1]]].map(([v, l]) => h('option', { value: v, selected: v === s.sort }, l)))),
    h('div', { class: 'tabs', role: 'group', 'aria-label': 'Filters' }, c.filters.map(([v, l]) => h('button', { type: 'button', 'aria-pressed': String(v === s.filter), onclick: (e) => {
      s.filter = v;
      s.keep = 0;
      for (const b of e.currentTarget.parentNode.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      load();
    } }, l))));
  function draw() {
    const { items, total, total_all } = s.data;
    tools.hidden = total_all === 0;
    head.querySelector('.btn').hidden = total_all === 0;
    if (!total_all) return fill(slot, h('div', { class: 'empty' }, icon(cat, 'big'), h('h2', null, c.none), h('p', null, c.help), button(c.add, openAdd, { kind: 'primary', ic: 'plus' })));
    if (!items.length) return fill(slot, h('div', { class: 'empty small' }, h('h2', null, 'Nothing matches'), h('p', null, s.q ? `No results for “${s.q}” here.` : 'There is nothing in this filter.')));
    fill(slot, h('ul', { class: 'cards' }, items.map((i) => ROW[cat](i))), total > items.length && button(`Show more (${total - items.length})`, () => load(true)));
  }
  const head = h('header', { class: 'page-head' }, h('div', null, h('h1', null, CAT[cat].plural), h('p', { class: 'lead' }, c.lead)), button(['Add', h('span', { class: 'rest' }, c.add.slice(3))], openAdd, { kind: 'primary', ic: 'plus', 'aria-label': c.add }));
  const el = h('div', { class: 'page' }, head, tools, slot);
  if (s.data) draw();
  else fill(slot, skeleton());
  load();
  const y = s.scroll;
  el.restoreScroll = () => scrollTo(0, y);
  addEventListener('scroll', function track() {
    if (el.isConnected) s.scroll = scrollY;
    else removeEventListener('scroll', track);
  }, { passive: true });
  return el;
}

const due = (label, d, urgent) => {
  if (!d) return h('span', { class: 'due' }, h('small', null, label), h('b', { class: 'none' }, 'Not known'));
  const today = state.user.today;
  const n = diffDays(today, d);
  return h('span', { class: `due${urgent && n >= 0 && n <= 7 ? ' soon' : ''}` }, h('small', null, label), h('b', null, dateText(d, today)), urgent && h('small', null, relative(d, today)));
};
export async function copyCode(code) {
  try {
    await navigator.clipboard.writeText(code);
    toast(`Copied ${code}.`);
  } catch {
    toast(`Copying was blocked. The code is ${code}`);
  }
}
const closed = (i) => ['used', 'expired', 'canceled', 'refunded', 'keeping', 'nonreturnable'].includes(i.status);
const card = (cat, i, ...kids) => h('li', { class: `rec ${cat}${closed(i) ? ' closed' : ''}` }, kids);
const name = (cat, i, text) => h('a', { class: 'rec-name', href: `${CAT[cat].path}/${i.id}` }, text);
const sample = (i) => i.sample && h('span', { class: 'tag' }, 'Sample');
const unver = (i) => i.unverified.length > 0 && !['unverified', 'needs_review'].includes(i.status) && h('span', { class: 'tag warn' }, 'Date unconfirmed');

const ROW = {
  coupon: (i) => {
    const f = i.fields;
    return card('coupon', i, h('span', { class: 'stub' }, discount(f)),
      h('div', { class: 'grow' }, name('coupon', i, f.retailer), h('span', { class: 'meta' }, statusTag('coupon', i.status), sample(i), f.min_purchase && `${money(f.min_purchase, f.currency)} minimum`)),
      f.code && h('button', { type: 'button', class: 'code', title: 'Copy code', 'aria-label': `Copy code ${f.code}`, onclick: () => copyCode(f.code) }, h('span', null, f.code), icon('copy')),
      due(i.status === 'expired' ? 'Expired' : 'Expires', f.expires_on, !closed(i)));
  },
  subscription: (i) => {
    const f = i.fields;
    const label = i.status === 'trial' ? 'Trial ends' : i.status === 'canceled' ? 'Canceled' : 'Next renewal';
    return card('subscription', i, h('span', { class: 'mono-mark', 'aria-hidden': 'true' }, [...f.service][0].toUpperCase()),
      h('div', { class: 'grow' }, name('subscription', i, i.title), h('span', { class: 'meta' }, statusTag('subscription', i.status), sample(i), unver(i))),
      h('span', { class: 'price' }, price(f) ?? h('span', { class: 'none' }, 'Price not known')),
      i.status === 'canceled' ? h('span', { class: 'due' }, h('small', null, label), h('b', null, stampDay(i.state.canceled_at, state.user.timezone))) : due(label, i.main_date, true));
  },
  return: (i) => {
    const f = i.fields;
    const awaiting = ['shipped', 'dropped_off', 'refund_pending'].includes(i.status);
    return card('return', i, h('div', { class: 'grow' }, name('return', i, f.item), h('span', { class: 'meta' }, f.retailer), h('span', { class: 'meta' }, statusTag('return', i.status), sample(i), i.partial_refund && h('span', { class: 'tag' }, 'Partial refund'), unver(i))),
      track(i.status), h('span', { class: 'price' }, money(f.amount, f.currency) ?? ''),
      i.status === 'refunded' ? due('Refunded', i.state.refund_on) : due(awaiting ? 'Follow up' : i.status === 'requested' ? 'Send by' : 'Return by', i.main_date, !closed(i)));
  },
};

const STEPS = ['Not started', 'Requested', 'Sent back', 'Refund pending', 'Refunded'];
const AT = { not_started: 0, requested: 1, shipped: 2, dropped_off: 2, refund_pending: 3, refunded: 4 };
function track(status, big) {
  const at = AT[status];
  if (at === undefined) return null;
  return h('ol', { class: `track${big ? ' big' : ''}`, 'aria-label': `Step ${at + 1} of 5: ${STEPS[at]}` }, STEPS.map((x, n) => h('li', { class: n < at ? 'past' : n === at ? 'now' : '', 'aria-hidden': big ? null : 'true' }, big && h('span', null, x))));
}

// ------------------------------------------------------------------ detail
export function detailPage(cat, id) {
  const slot = h('div', null, skeleton());
  const back = h('button', { type: 'button', class: 'back', onclick: () => leave() }, icon('left'), h('span', null, 'Back'));
  const leave = () => goBack(CAT[cat].path);
  const load = async (fresh) => {
    try {
      draw(fresh?.activity ? fresh : await api('GET', `/records/${cat}/${id}`));
    } catch (e) {
      if (e.status === 404) fill(slot, h('div', { class: 'empty' }, h('h2', null, `This ${CAT[cat].name.toLowerCase()} isn’t here`), h('p', null, 'It may have been deleted.'), h('a', { class: 'btn secondary', href: CAT[cat].path }, `Go to ${CAT[cat].plural}`)));
      else if (e.status !== 401) fill(slot, failure(e, load));
    }
  };
  const draw = (r) => {
    document.title = `${r.title} · DEYLO`;
    const had = slot.contains(document.activeElement);
    fill(slot, h('header', { class: 'page-head detail' }, h('div', null, h('span', { class: 'eyebrow' }, icon(cat), CAT[cat].name), h('h1', { tabindex: '-1' }, r.title), h('div', { class: 'meta' }, statusTag(cat, r.status), sample(r), cat === 'return' && h('span', null, r.fields.retailer))),
      h('div', { class: 'row' }, ACTIONS[cat](r, load))),
    notices(cat, r, load),
    h('div', { class: 'detail-cols' }, h('div', { class: 'stack' }, SUMMARY[cat](r), groups(cat, r)), aside(cat, r, load)));
    if (had) slot.querySelector('h1').focus({ preventScroll: true });
  };
  load();
  return h('div', { class: 'page' }, back, slot);
}

function notices(cat, r, load) {
  const out = [];
  const edit = () => recordForm({ cat, record: r, onSaved: load });
  if (r.unverified.length) out.push(banner('warn', h('b', null, 'Some dates aren’t confirmed'), h('p', null, 'They stay off your calendar and won’t trigger reminders until you check them.'), button('Check dates', edit)));
  if (r.conflicts.length) out.push(banner('warn', h('b', null, 'Check these details'), h('ul', null, r.conflicts.map((c) => h('li', null, c.message)))));
  if (cat === 'subscription') {
    const t = r.tasks.find((x) => x.type === 'decide' && x.status === 'pending');
    if (t) out.push(h('div', { class: 'ask' }, h('div', null, h('h2', null, 'Do you want to keep this subscription?'), h('p', null, `Decide by ${format(r.decide_by, { weekday: 'long', month: 'long', day: 'numeric' })}.`)), button('Decide', () => decideDialog({ id: r.id, title: r.title, decideBy: r.decide_by, task: t, done: load }), { kind: 'primary' })));
    if (r.status === 'cancel_pending') out.push(h('div', { class: 'ask' }, h('div', null, h('h2', null, 'Has the provider confirmed it?'), h('p', null, `You marked this canceled on ${stampDay(r.state.canceled_at, state.user.timezone)}. Until it’s confirmed, the next charge stays on your calendar.`)), button('It’s confirmed', () => act('subscription', r.id, 'confirm_canceled', {}, load, 'Cancellation confirmed.'), { kind: 'primary' })));
  }
  if (cat === 'coupon' && !closed(r)) out.push(h('p', { class: 'hint' }, 'DEYLO can’t check whether the retailer still accepts this coupon.'));
  return out;
}

const ACTIONS = {
  coupon: (r, load) => [r.fields.code && button('Copy code', () => copyCode(r.fields.code), { ic: 'copy' }), r.state.status === 'active' && button('Mark used', () => act('coupon', r.id, 'mark_used', {}, load, 'Coupon marked used.'), { kind: 'primary' })],
  subscription: (r, load) => [
    r.fields.cancel_url && !r.state.canceled_at && h('a', { class: 'btn secondary', href: r.fields.cancel_url, target: '_blank', rel: 'noopener noreferrer' }, 'Open cancellation page'),
    !r.state.canceled_at && r.decision !== 'keep' && button('Keep subscription', () => act('subscription', r.id, 'keep', {}, load, `Keeping ${r.title}.`)),
    !r.state.canceled_at && button('Mark canceled', () => canceledDialog(r.id, r.title, load), { kind: r.status === 'cancel_needed' ? 'primary' : 'secondary' })],
  return: (r, load) => {
    const s = r.state.status;
    const step = (label, action, msg, kind) => button(label, () => act('return', r.id, action, {}, load, msg), { kind });
    const refund = (kind) => button('Refund received', () => refundDialog({ id: r.id, title: r.title, expected: r.fields.expected_refund ?? r.fields.amount, currency: r.fields.currency, done: load }), { kind });
    const m = r.fields.method;
    const send = (main) => [m !== 'store' && step(m === 'pickup' ? 'Mark picked up' : 'Mark shipped', 'mark_shipped', 'Marked as sent.', main && 'primary'), m !== 'ship' && m !== 'pickup' && step('Mark dropped off', 'mark_dropped_off', 'Marked as dropped off.', main && m === 'store' && 'primary')];
    if (s === 'not_started') return [step('Keep item', 'keep_item', 'Keeping this item.'), m === 'store' && send(false), step('Mark requested', 'mark_requested', 'Return marked as requested.', 'primary')];
    if (s === 'requested') return [step('Keep item', 'keep_item', 'Keeping this item.'), send(true)];
    if (s === 'shipped' || s === 'dropped_off') return [step('Retailer has it', 'mark_received', 'Refund is now pending.'), refund('primary')];
    if (s === 'refund_pending') return [refund('primary')];
    if (s === 'keeping') return [step('Return it after all', 'reopen', 'Return reopened.')];
    return [];
  },
};

const glance = (rows) => h('dl', { class: 'glance' }, rows.filter(Boolean).map(([k, v, sub]) => h('div', null, h('dt', null, k), h('dd', null, v, sub && h('small', null, sub)))));
const day = (d) => format(d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

const SUMMARY = {
  coupon: (r) => h('section', { class: 'card ticket' }, h('b', { class: 'huge' }, discount(r.fields)), r.fields.code && h('button', { type: 'button', class: 'code big', 'aria-label': `Copy code ${r.fields.code}`, onclick: () => copyCode(r.fields.code) }, h('span', null, r.fields.code), icon('copy')), h('p', { class: 'meta' }, r.fields.expires_on ? `${r.status === 'expired' ? 'Expired' : 'Expires'} ${day(r.fields.expires_on)}` : 'No expiration date known')),
  subscription: (r) => {
    const f = r.fields;
    const next = r.events.find((e) => e.type === 'cancel_suggested' && e.status === 'upcoming');
    return h('section', { class: 'card' }, h('h2', null, 'Your subscription at a glance'), glance([
      ['Service', f.service, f.plan], ['Price', price(f) ?? 'Not known', f.renewal_amount !== null && f.renewal_amount !== f.amount ? `Renews at ${money(f.renewal_amount, f.currency)}` : null],
      f.trial_end_on && ['Trial ends', day(f.trial_end_on)], f.first_payment_on && ['First payment', day(f.first_payment_on)],
      r.next_renewal && ['Next renewal', day(r.next_renewal), r.next_renewal !== f.renews_on ? 'Calculated from the billing frequency' : null],
      ['Renewal type', f.auto_renews === 'yes' ? 'Automatic' : f.auto_renews === 'no' ? 'Doesn’t renew by itself' : 'Not known'],
      next && ['Suggested action', `Cancel by ${day(next.date)} if you don’t want it`, 'A safety margin from DEYLO, not a term of the agreement'],
    ]));
  },
  return: (r) => {
    const f = r.fields;
    const st = r.state;
    return h('section', { class: 'card' }, track(r.state.status, true) ?? h('p', { class: 'quiet' }, 'You’re keeping this item, so its return deadlines are off your calendar.'), glance([
      ['Item', f.item, f.order_number && `Order ${f.order_number}`], ['Paid', money(f.amount, f.currency) ?? 'Not known'],
      ['Return by', f.return_by_on ? day(f.return_by_on) : 'Not known', f.policy_source ? `Source: ${f.policy_source}${f.policy_checked_on ? `, checked ${dateText(f.policy_checked_on)}` : ''}` : !f.return_by_on ? null : r.meta.return_by_on?.quote ? `From your document: “${r.meta.return_by_on.quote}”` : 'No policy source recorded'],
      st.status === 'refunded' ? ['Refund', st.refund_amount !== null ? money(st.refund_amount, f.currency) : 'Amount not recorded', `Received ${dateText(st.refund_on)}${r.partial_refund ? `. Less than the ${money(f.expected_refund ?? f.amount, f.currency)} expected` : ''}`] : (f.expected_refund ?? f.amount) !== null && ['Expected refund', money(f.expected_refund ?? f.amount, f.currency)],
    ]));
  },
};

function show(cat, def, v, f) {
  if (def.type === 'date') return day(v);
  if (def.type === 'money') return money(v, f.currency);
  if (def.type === 'enum') return optionLabel(cat, def.name, v);
  if (def.type === 'url') return h('a', { href: v, target: '_blank', rel: 'noopener noreferrer' }, v.replace(/^https?:\/\//, '').slice(0, 60));
  return String(v);
}
function groups(cat, r) {
  const names = [...new Set(FIELDS[cat].map((f) => f.group))];
  return names.map((g) => {
    const list = FIELDS[cat].filter((f) => f.group === g && f.type !== 'currency' && r.fields[f.name] !== null);
    if (!list.length) return null;
    return h('section', { class: 'card' }, h('h2', null, g === 'Agreement' ? 'Agreement details' : g), h('dl', { class: 'facts' }, list.map((def) => {
      const m = r.meta[def.name];
      const bad = m?.confirmed === false;
      return h('div', null, h('dt', null, def.label), h('dd', { class: def.mono ? 'mono' : null }, show(cat, def, r.fields[def.name], r.fields),
        (bad || (m && m.origin !== 'manual')) && h('span', { class: 'src-line' }, bad && h('span', { class: 'tag warn' }, 'Unconfirmed'), m.origin !== 'manual' && h('span', { class: `tag ${m.origin}` }, ORIGIN[m.origin])),
        m?.basis && h('small', null, m.basis), m?.quote && m.origin !== 'manual' && h('details', { class: 'evidence' }, h('summary', null, m.page ? `Source text, page ${m.page}` : 'Source text'), h('q', { class: 'quote' }, m.quote))));
    })));
  });
}

function aside(cat, r, load) {
  const live = r.events.filter((e) => e.status !== 'canceled');
  return h('aside', { class: 'stack' },
    h('section', { class: 'card' }, h('h2', null, 'On your calendar'), live.length ? h('ul', { class: 'mini' }, live.map((e) => h('li', null, h('b', null, dateText(e.date, state.user.today)), h('span', null, e.label.replace(' (calculated)', ''), ' ', basisTag(e.basis), e.status === 'completed' && h('span', { class: 'tag' }, 'Done'))))) : h('p', { class: 'quiet' }, 'No dates from this record.')),
    h('section', { class: 'card' }, h('h2', null, 'Documents'), r.documents.length ? r.documents.map((d) => h('div', null, docStrip(d, async () => {
      if (!(await confirmDialog({ title: 'Delete this document?', text: `“${d.filename}” will be permanently deleted. The details you saved stay.`, yes: 'Delete document', danger: true }))) return;
      await api('DELETE', `/documents/${d.id}`).then(() => toast('Document deleted.'), (e) => toast(e.message));
      load();
    }), d.kind === 'confirmation' && h('p', { class: 'hint' }, 'Cancellation confirmation'))) : h('p', { class: 'quiet' }, 'No documents attached.')),
    h('section', { class: 'card history' }, h('h2', null, 'History'), r.can_undo && button('Undo last status change', () => undo(cat, r.id, load)), h('ul', { class: 'log' }, r.activity.map((a) => h('li', { class: a.undone_at ? 'undone' : '' }, h('b', null, a.action), a.detail && h('span', null, a.detail), h('small', null, stampDay(a.created_at, state.user.timezone)))))),
    h('div', { class: 'row' }, button('Edit', () => recordForm({ cat, record: r, onSaved: load })), button('Delete', async () => {
      const n = r.documents.length;
      const yes = await confirmDialog({ title: `Delete ${r.title}?`, danger: true, yes: 'Delete', text: [`Its calendar dates, checklist tasks and reminders will be removed${n ? `, along with ${n === 1 ? 'its uploaded document' : `its ${n} uploaded documents`}` : ''}.`, 'This can’t be undone.'] });
      if (!yes) return;
      try {
        await api('DELETE', `/records/${cat}/${r.id}`);
        toast(`${r.title} was deleted.`);
        go(CAT[cat].path, { replace: true });
      } catch (e) {
        toast(e.message);
      }
    }, { kind: 'danger-quiet' })));
}
