import { api, busy, button, dialog, field, h, icon, toast, upload } from './ui.js';
import { CAT, dateText, money } from './labels.js';
import { addDays, format } from './shared/dates.js';
import { state } from './main.js';

/** Runs a workflow step, then offers to undo it. `done` refreshes the caller. */
export async function act(cat, id, action, extra, done, message, afterUndo = done) {
  try {
    const rec = await api('POST', `/records/${cat}/${id}/actions`, { action, ...extra });
    toast(message, { label: 'Undo', run: () => undo(cat, id, afterUndo) });
    await done(rec);
    return rec;
  } catch (e) {
    toast(e.message);
    await done();
  }
}
export async function undo(cat, id, done) {
  try {
    await api('POST', `/records/${cat}/${id}/undo`);
    toast('Undone.');
  } catch (e) {
    toast(e.message);
  }
  await done();
}

/** "I canceled it" and "the provider confirmed it" are recorded separately. */
export function canceledDialog(id, title, done) {
  const d = dialog({ title: `Mark ${title} as canceled` });
  let doc = null;
  const note = h('p', { class: 'hint' }, 'A PNG, JPG or PDF, kept with this subscription.');
  const pick = h('input', { type: 'file', accept: '.png,.jpg,.jpeg,.pdf', onchange: async () => {
    const f = pick.files[0];
    if (!f) return;
    note.textContent = 'Uploading…';
    try {
      if (doc) await api('DELETE', `/documents/${doc.id}`).catch(() => {});
      doc = await upload(f, f.name, () => {});
      note.textContent = `${doc.filename} is ready.`;
    } catch (e) {
      doc = null;
      note.textContent = e.message;
    }
  } });
  const send = (confirmed) => async (e) => {
    await busy(e.currentTarget, 'Saving…', async () => {
      const rec = await act('subscription', id, 'mark_canceled', { confirmed }, async () => {}, confirmed ? `${title} is canceled.` : `Marked canceled. DEYLO will ask you to verify it.`, done);
      if (rec && doc) await api('POST', `/documents/${doc.id}/attach`, { record_id: id, kind: 'confirmation' }).catch((x) => toast(x.message));
      d.close();
      await done();
    });
  };
  d.body.append(h('p', null, 'DEYLO can’t cancel with the provider for you. Has the provider confirmed your cancellation, for example by email?'),
    field('Confirmation', pick, { optional: true }), note);
  d.foot.append(button('Not yet', send(false)), button('Yes, it’s confirmed', send(true), { kind: 'primary' }));
}

export function decideDialog({ id, title, decideBy, task, done }) {
  const d = dialog({ title: 'Do you want to keep this subscription?' });
  const choose = (action, msg) => () => { d.close(); act('subscription', id, action, {}, done, msg); };
  d.body.append(h('p', null, h('b', null, title), decideBy ? ` needs a decision by ${format(decideBy, { weekday: 'long', month: 'long', day: 'numeric' })}.` : ''),
    h('div', { class: 'choices' },
      choice('check', 'Keep it', 'DEYLO will still show its renewals.', choose('keep', `Keeping ${title}.`)),
      choice('clock', 'I want to cancel', 'Adds a cancellation task to your checklist.', choose('plan_cancel', `Added “Cancel ${title}” to your checklist.`)),
      choice('close', 'I already canceled', 'Records it and asks about confirmation.', () => { d.close(); canceledDialog(id, title, done); }),
      task && choice('bell', 'Remind me later', 'Pick a date to be reminded again.', () => { d.close(); postponeDialog(task, done); })));
}
export const choice = (ic, title, text, onclick) => h('button', { type: 'button', class: 'choice', onclick }, icon(ic), h('span', null, h('b', null, title), h('small', null, text)));

export function postponeDialog(task, done) {
  const today = state.user.today;
  const d = dialog({ title: 'Remind me later' });
  const late = task.due_on && task.due_on > today ? task.due_on : null;
  const input = h('input', { type: 'date', min: addDays(today, 1), max: late, value: task.postponed_to ?? addDays(today, 1) });
  const f = field('Remind me on', input, { hint: late ? `The deadline is ${dateText(late, today)}. You’ll always be reminded on or before it.` : null });
  if (late === addDays(today, 1)) f.append(h('p', { class: 'hint' }, 'The deadline is tomorrow, so that is the latest date available.'));
  d.body.append(h('p', null, task.title), f);
  const save = (to) => async (e) => busy(e.currentTarget, 'Saving…', async () => {
    try {
      await api('POST', `/tasks/${task.id}/postpone`, { postponed_to: to() });
      d.close();
      toast(to() ? `You’ll be reminded on ${dateText(to(), today)}.` : 'Reminders are back on.');
      done();
    } catch (x) {
      f.setError(x.message);
    }
  });
  if (task.postponed_to) d.foot.append(button('Stop postponing', save(() => null)));
  d.foot.append(button('Save', save(() => input.value), { kind: 'primary' }));
}

export function refundDialog({ id, title, expected, currency, done }) {
  const today = state.user.today;
  const d = dialog({ title: 'Refund received' });
  const amt = field('Amount refunded', h('input', { inputmode: 'decimal', value: expected != null ? (expected / 100).toFixed(2) : '' }), { optional: true, hint: expected != null ? `You expected ${money(expected, currency)}. Enter what actually arrived.` : null });
  const on = field('Refund date', h('input', { type: 'date', value: today, max: today }));
  d.body.append(h('p', null, `Record this once the refund for ${title} shows up in your account.`), amt, on);
  d.foot.append(button('Save refund', async (e) => {
    const cents = parseMoney(amt.control.value);
    if (Number.isNaN(cents)) return amt.setError('Enter an amount such as 49.99.');
    const btn = e.currentTarget;
    await busy(btn, 'Saving…', async () => {
      try {
        const rec = await api('POST', `/records/return/${id}/actions`, { action: 'mark_refunded', refund_amount: cents, refund_on: on.control.value || null });
        d.close();
        toast(rec.partial_refund ? 'Partial refund recorded.' : 'Refund recorded.', { label: 'Undo', run: () => undo('return', id, done) });
        done();
      } catch (x) {
        (x.fields.refund_on ? on : amt).setError(x.message);
      }
    });
  }, { kind: 'primary' }));
}

/** "1,234.50" to 123450. Blank is null; anything unclear is NaN. */
export function parseMoney(s) {
  const t = String(s).trim().replace(/^[$€£]\s*/, '');
  if (!t) return null;
  if (!/^(\d{1,3}(,\d{3})+|\d+)?(\.\d{1,2})?$/.test(t) || t === '.') return NaN;
  return Math.round(parseFloat(t.replace(/,/g, '')) * 100);
}
export const linkTo = (e) => `${CAT[e.category].path}/${e.record_id}`;
