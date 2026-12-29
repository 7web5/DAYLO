import { api, banner, busy, button, confirmDialog, dialog, field, fill, h, icon, showErrors, toast, upload } from './ui.js';
import { CAT, ORIGIN } from './labels.js';
import { FIELDS, conflicts, titleOf } from './shared/fields.js';
import { parseMoney } from './actions.js';
import { state } from './main.js';

const UPLOAD_HELP = {
  coupon: 'Upload a screenshot, coupon image, or document containing your discount information.',
  subscription: 'Upload an agreement, a sign-up confirmation, or a screenshot showing the price and dates.',
  return: 'Upload a receipt, an order or delivery confirmation, or a screenshot of the return policy.',
};
const METHODS = { coupon: 'Upload a coupon', subscription: 'Upload agreement or confirmation', return: 'Upload receipt or order confirmation' };

/** Add flow: choose how, read the document, then review. */
export function addDialog(cat, onSaved) {
  let doc = null; // stored on the server but not yet part of a record
  let form = null;
  const discard = () => { if (doc) api('DELETE', `/documents/${doc.id}`).catch(() => {}); doc = null; };
  const d = dialog({
    title: `Add ${CAT[cat].name.toLowerCase()}`, wide: true,
    guard: () => !form?.dirty() || confirmDialog({ title: 'Discard this?', text: 'What you entered hasn’t been saved.', yes: 'Discard', no: 'Keep editing', danger: true }),
    onClose: discard,
  });
  const saved = (rec) => { doc = null; d.close(); onSaved(rec); };
  const review = (extraction) => {
    d.setTitle(extraction ? `Review your ${CAT[cat].name.toLowerCase()}` : `Add ${CAT[cat].name.toLowerCase()}`);
    form = recordFields(cat, { extraction, doc });
    fill(d.body, doc && docStrip(doc, () => { discard(); form = null; choose(); }), form.el);
    const save = button(extraction ? 'Confirm and save' : 'Save', () => form.submit(save, (payload) => api('POST', `/records/${cat}`, { ...payload, client_key: key, document_ids: doc ? [doc.id] : [] }), saved), { kind: 'primary' });
    fill(d.foot, button('Back', async () => {
      if (form.dirty() && !(await confirmDialog({ title: 'Go back?', text: 'What you entered here will be cleared.', yes: 'Go back', no: 'Stay here' }))) return;
      form = null;
      discard();
      choose();
    }), save);
    d.body.scrollTop = 0;
  };
  // One key per attempt: if the connection drops while saving, retrying can't create a second record.
  const key = crypto.randomUUID?.() ?? String(Math.random()).slice(2) + Date.now();

  function choose() {
    d.setTitle(`Add ${CAT[cat].name.toLowerCase()}`);
    d.foot.replaceChildren();
    const box = h('div');
    const tabs = [['upload', METHODS[cat], 'upload'], ['text', 'Paste text', 'copy'], ['manual', 'Enter manually', 'plus']];
    const bar = h('div', { class: 'methods', role: 'group', 'aria-label': 'How to add it' }, tabs.map(([k, label, ic]) => h('button', { type: 'button', dataset: { k }, onclick: () => pick(k) }, icon(ic), h('span', null, label))));
    const pick = (k) => {
      if (k === 'manual') return review(null);
      for (const b of bar.children) b.setAttribute('aria-pressed', String(b.dataset.k === k));
      d.foot.replaceChildren();
      uploader({ cat, box, foot: d.foot, mode: k, onDoc: (x) => { discard(); doc = x; }, onRead: review });
    };
    fill(d.body, bar, box);
    pick('upload');
  }
  choose();
}

export function docStrip(doc, onRemove) {
  return h('div', { class: 'doc-strip' }, doc.mime.startsWith('image/') ? h('img', { src: `/api/documents/${doc.id}/file`, alt: '' }) : icon('file'),
    h('a', { href: `/api/documents/${doc.id}/file`, target: '_blank', rel: 'noopener' }, doc.filename), onRemove && button('Remove', onRemove, { kind: 'quiet' }));
}

/** Shared upload steps: empty, selected, uploading, processing, done or failed. */
export function uploader({ cat, box, foot, mode, onDoc, onRead }) {
  let file = null;
  let url = null;
  let stored = null;
  const status = h('div', { class: 'up-status', role: 'status' });
  const input = h('input', { type: 'file', accept: '.png,.jpg,.jpeg,.pdf,image/png,image/jpeg,application/pdf', class: 'sr', id: 'file-in', onchange: () => input.files[0] && choose(input.files[0]) });
  const text = h('textarea', { rows: 9, placeholder: 'Paste the email or confirmation text here' });
  const textField = field('Copied text', text);
  const limit = `${Math.round(state.config.max_file / 1024 / 1024)} MB`;
  const canClaude = state.config.claude && !state.user.trial_ends;
  const claude = h('input', { type: 'checkbox', id: 'use-claude' });
  const consent = canClaude && h('div', { class: 'consent' }, h('label', { class: 'check' }, claude, h('span', null, h('b', null, 'Read it with Claude for better accuracy'), h('small', null, 'This sends this one document to Anthropic, the company that makes Claude. It leaves DEYLO’s server, and Anthropic may keep it for up to 30 days under its own terms. Leave this off to read it on DEYLO’s server only.'))));
  const local = !canClaude && h('p', { class: 'hint' }, 'Your document is read on DEYLO’s own server and isn’t sent to anyone else.');

  const drop = h('div', { class: 'drop' });
  for (const [ev, on] of [['dragenter', true], ['dragover', true], ['dragleave', false], ['drop', false]]) {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.toggle('over', on);
      if (ev === 'drop' && e.dataTransfer.files[0]) choose(e.dataTransfer.files[0]);
    });
  }
  const empty = () => fill(drop, icon('upload', 'big'), h('p', null, h('b', null, 'Drop a file here'), ' or ', h('label', { for: 'file-in', class: 'linkish' }, 'browse your files')), h('p', { class: 'hint' }, UPLOAD_HELP[cat]), h('p', { class: 'hint' }, `PNG, JPG or PDF, up to ${limit}.`));

  function choose(f) {
    input.value = '';
    status.replaceChildren();
    const ok = /^(image\/png|image\/jpeg|application\/pdf)$/.test(f.type) || /\.(png|jpe?g|pdf)$/i.test(f.name);
    const problem = !ok ? 'DEYLO can read PNG, JPG and PDF files. This file is something else.' : f.size > state.config.max_file ? `That file is over the ${limit} limit. Try a smaller copy.` : f.size === 0 ? 'That file is empty.' : null;
    if (problem) return void fill(status, banner('error', problem));
    file = f;
    stored = null;
    if (url) URL.revokeObjectURL(url);
    url = URL.createObjectURL(f);
    fill(drop, h('div', { class: 'picked' }, f.type.startsWith('image/') ? h('img', { src: url, alt: 'Preview of the selected image' }) : icon('file', 'big'),
      h('div', null, h('b', null, f.name), h('small', null, f.size < 1e6 ? `${Math.max(1, Math.round(f.size / 1024))} KB` : `${(f.size / 1024 / 1024).toFixed(1)} MB`),
        h('div', { class: 'row' }, h('label', { for: 'file-in', class: 'btn quiet' }, 'Replace'), button('Remove', () => { file = stored = null; URL.revokeObjectURL(url); url = null; empty(); actions(); }, { kind: 'quiet' })))));
    actions();
  }

  async function send() {
    if (stored) return stored;
    const src = mode === 'text' ? new Blob([text.value], { type: 'text/plain' }) : file;
    const bar = h('progress', { max: 1, value: 0, 'aria-label': 'Upload progress' });
    fill(status, h('p', null, 'Uploading…'), bar);
    stored = await upload(src, mode === 'text' ? 'Pasted text.txt' : file.name, (p) => (bar.value = p));
    onDoc(stored);
    return stored;
  }
  const run = (btn, label, read) => busy(btn, label, async () => {
    try {
      const doc = await send();
      if (!read) return onRead(null);
      fill(status, h('p', { class: 'working' }, claude.checked ? 'Claude is reading your document. This can take up to a minute…' : 'Reading your document…'));
      onRead(await api('POST', `/documents/${doc.id}/extract`, { category: cat, method: claude.checked ? 'claude' : 'on_server', consent: claude.checked }));
    } catch (e) {
      fill(status, banner('error', e.message), h('p', { class: 'hint' }, 'You can try again, choose another file, or enter the details yourself.'));
    }
  });
  function actions() {
    const ready = mode === 'text' ? text.value.trim().length > 0 : !!file;
    if (!ready) return foot.replaceChildren();
    const read = button('Read document', () => run(read, 'Reading…', true), { kind: 'primary' });
    const skip = button('Attach and enter details myself', () => run(skip, 'Uploading…', false));
    foot.replaceChildren(skip, read);
  }
  text.addEventListener('input', () => { stored = null; status.replaceChildren(); if (!!text.value.trim() !== !!foot.children.length) actions(); });
  empty();
  fill(box, mode === 'text' ? textField : [input, drop], consent, local, status);
}

/** Edit an existing record in a dialog. */
export function recordForm({ cat, record, onSaved }) {
  const form = recordFields(cat, { record });
  const d = dialog({
    title: `Edit ${CAT[cat].name.toLowerCase()}`, wide: true,
    guard: () => !form.dirty() || confirmDialog({ title: 'Discard your changes?', text: 'Your edits haven’t been saved.', yes: 'Discard', no: 'Keep editing', danger: true }),
  });
  d.body.append(form.el);
  const save = button('Save changes', () => form.submit(save, (p) => api('PATCH', `/records/${cat}/${record.id}`, { ...p, version: record.version }), (rec) => { d.close(); toast('Changes saved.'); onSaved(rec); }), { kind: 'primary' });
  d.foot.append(button('Cancel', () => d.el.dispatchEvent(new Event('cancel', { cancelable: true }))), save);
}

function recordFields(cat, { record, extraction, doc }) {
  const fields = {};
  const meta = {};

  const start = record ? { ...record.fields } : Object.fromEntries(Object.entries(extraction?.fields ?? {}).map(([k, v]) => [k, v.value]));
  if (!record && !start.currency) start.currency = 'USD';
  for (const [k, m] of Object.entries(record?.meta ?? {})) meta[k] = { ...m };
  for (const [k, x] of Object.entries(extraction?.fields ?? {})) {
    const def = FIELDS[cat].find((f) => f.name === k);
    meta[k] = { origin: x.origin, confirmed: !def.key, quote: x.quote, page: x.page, basis: x.basis, low: x.confidence === 'low' };
  }
  let touched = false;
  const notes = h('div', { class: 'conflicts', 'aria-live': 'polite' });
  const pending = h('p', { class: 'hint pending', 'aria-live': 'polite' });
  const problem = h('div');

  const read = () => {
    const out = {};
    const bad = {};
    for (const def of FIELDS[cat]) {
      const raw = fields[def.name].control.value;
      let v = raw === '' ? null : raw;
      if (v !== null && def.type === 'money') { v = parseMoney(raw); if (Number.isNaN(v)) bad[def.name] = 'Enter an amount such as 17.99.'; }
      if (v !== null && def.type === 'int') { v = Number(raw); if (!Number.isInteger(v)) bad[def.name] = 'Enter a whole number.'; }
      // A half-typed date reads as empty; don't silently drop it.
      if (def.type === 'date' && fields[def.name].control.validity?.badInput) bad[def.name] = 'Enter a complete, real date.';
      out[def.name] = v;
    }
    return { out, bad };
  };
  const refresh = () => {
    const { out } = read();
    for (const def of FIELDS[cat]) if (def.when) fields[def.name].hidden = out[def.when[0]] !== def.when[1];
    const list = conflicts(cat, out);
    fill(notes, list.length > 0 && banner('warn', h('b', null, 'Check these dates'), h('ul', null, list.map((c) => h('li', null, c.message)))));
    const n = FIELDS[cat].filter((f) => f.key && out[f.name] && meta[f.name]?.confirmed === false).length;
    pending.textContent = n ? `${n === 1 ? 'One date isn’t' : `${n} dates aren’t`} confirmed yet. You can still save, but unconfirmed dates stay off your calendar.` : '';
  };

  const make = (def) => {
    const v = start[def.name] ?? null;
    const common = { maxlength: def.max ?? null };
    let c;
    if (def.type === 'enum') c = h('select', null, h('option', { value: '' }, 'Not known'), def.options.map((o) => h('option', { value: o.value, selected: o.value === v }, o.label)));
    else if (def.type === 'long') c = h('textarea', { rows: 3, value: v ?? '', ...common });
    else if (def.type === 'date') c = h('input', { type: 'date', min: '1970-01-01', max: '2200-12-31', value: v ?? '' });
    else if (def.type === 'money') c = h('input', { inputmode: 'decimal', value: v === null ? '' : (v / 100).toFixed(2), placeholder: '0.00' });
    else if (def.type === 'int') c = h('input', { inputmode: 'numeric', value: v ?? '' });
    else if (def.type === 'url') c = h('input', { type: 'url', value: v ?? '', placeholder: 'https://', maxlength: 2000 });
    else if (def.type === 'currency') {
      const list = [...new Set([v ?? 'USD', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY', 'INR', 'MXN', 'CHF', 'NZD', 'SEK'])];
      c = h('select', null, list.map((x) => h('option', { value: x, selected: x === (v ?? 'USD') }, x)));
    } else c = h('input', { value: v ?? '', class: def.mono ? 'mono' : null, ...common });
    const el = field(def.label, c, { hint: def.hint, optional: !def.required && !extraction });
    if (def.required) c.required = true;
    if (['long', 'url'].includes(def.type)) el.classList.add('full');

    const src = h('div', { class: 'source' });
    const paintSource = () => {
      const m = meta[def.name];
      if (c.value === '' || !m || (m.origin === 'manual' && !m.low)) return fill(src, extraction && c.value === '' && def.ai !== false && !record && ['date', 'money'].includes(def.type) && h('span', { class: 'hint' }, 'Not found in the document'));
      const tick = def.key && h('label', { class: `check confirm${m.confirmed ? ' on' : ''}` }, h('input', { type: 'checkbox', checked: m.confirmed, onchange: (e) => { m.confirmed = e.target.checked; touched = true; paintSource(); refresh(); } }), 'I’ve checked this date');
      fill(src, h('span', { class: 'src-line' }, h('span', { class: `tag ${m.origin}` }, ORIGIN[m.origin]), m.low && h('span', { class: 'tag warn' }, 'Double-check')),
        m.basis && h('span', { class: 'hint' }, m.basis), m.quote && h('q', { class: 'quote' }, m.quote), m.quote && m.page && h('span', { class: 'hint' }, ` Page ${m.page}`), tick);
      const again = document.activeElement === document.body && tick;
      if (again) tick.querySelector('input').focus();
    };
    c.addEventListener('input', () => {
      touched = true;
      // Correcting a value by hand replaces its source, and counts as confirming it.
      meta[def.name] = { origin: 'manual', confirmed: true };
      paintSource();
      refresh();
    });
    paintSource();
    el.append(src);
    return (fields[def.name] = el);
  };

  const groups = [...new Set(FIELDS[cat].map((f) => f.group))];
  const sections = groups.map((g, i) => {
    const inner = h('div', { class: 'grid2' }, FIELDS[cat].filter((f) => f.group === g).map(make));
    const filled = FIELDS[cat].some((f) => f.group === g && f.name !== 'currency' && start[f.name] != null);
    // Rarely needed groups start folded unless they already hold something.
    const fold = i > 0 && !['Payment', 'Dates', 'Return policy'].includes(g);
    return fold ? h('details', { class: 'group', open: filled }, h('summary', null, g, h('span', { class: 'opt' }, ' optional')), inner) : h('section', { class: 'group' }, h('h3', null, g), inner);
  });

  // Reminders for this record
  const own = record?.reminder_days ?? null;
  const remind = reminderPicker(own ?? state.user.reminder_days);
  const custom = h('input', { type: 'checkbox', checked: !!own, onchange: () => { touched = true; remind.el.hidden = !custom.checked; } });
  remind.el.hidden = !own;
  remind.el.addEventListener('change', () => (touched = true));
  const remindBox = h('details', { class: 'group', open: !!own }, h('summary', null, 'Reminders'), h('label', { class: 'check' }, custom, h('span', null, 'Use a different schedule for this one')), remind.el);

  const found = extraction && Object.keys(extraction.fields).length;
  const el = h('form', { class: 'rec-form', novalidate: true, onsubmit: (e) => e.preventDefault() },
    extraction && (found ? h('p', { class: 'lead' }, 'Check each detail against your document before saving. Blank means it wasn’t found.') : banner('warn', 'No details were found in this document. You can enter them yourself; the document will stay attached.')),
    extraction?.warnings.length > 0 && banner('warn', h('b', null, 'Worth a closer look'), h('ul', null, extraction.warnings.map((w) => h('li', null, w)))),
    problem, notes, sections, remindBox, pending);
  refresh();

  async function submit(btn, send, onSaved, extra = {}) {
    problem.replaceChildren();
    const { out, bad } = read();
    for (const f of FIELDS[cat]) {
      if (f.required && !out[f.name]) bad[f.name] = `${f.label} is required.`;
      if (f.when && out[f.when[0]] !== f.when[1]) { out[f.name] = null; delete bad[f.name]; }
    }
    if (Object.keys(bad).length) return void showErrors(fields, { fields: bad });
    await busy(btn, 'Saving…', async () => {
      try {
        const clean = Object.fromEntries(Object.entries(meta).filter(([k]) => out[k] !== null).map(([k, { low, ...m }]) => [k, m]));
        onSaved(await send({ fields: out, meta: clean, reminder_days: custom.checked ? remind.value() : null, ...extra }));
      } catch (e) {
        if (e.code === 'duplicate') {
          const ok = await confirmDialog({ title: 'You may have this already', text: `“${titleOf(cat, out)}” looks the same as one you saved before. Save another copy?`, yes: 'Save anyway', no: 'Don’t save' });
          if (ok) setTimeout(() => submit(btn, send, onSaved, { allow_duplicate: true }));
          return;
        }
        const rest = showErrors(fields, e);
        if (rest) {
          fill(problem, banner('error', rest));
          problem.scrollIntoView({ block: 'center' });
        }
      }
    });
  }
  return { el, dirty: () => touched || (!!extraction && found > 0), submit };
}

export function reminderPicker(days) {
  const options = [[14, '2 weeks before'], [7, '1 week before'], [3, '3 days before'], [1, '1 day before'], [0, 'On the day']];
  for (const d of days) if (!options.some(([n]) => n === d)) options.push([d, `${d} days before`]);
  const boxes = options.sort((a, b) => b[0] - a[0]).map(([n, label]) => ({ n, box: h('input', { type: 'checkbox', checked: days.includes(n) }), label }));
  return { el: h('div', { class: 'checks-row' }, boxes.map((b) => h('label', { class: 'check' }, b.box, h('span', null, b.label)))), value: () => boxes.filter((b) => b.box.checked).map((b) => b.n) };
}
