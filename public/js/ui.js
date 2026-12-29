// Small DOM toolkit. Text is always set as text, never parsed as HTML, so
// nothing a user or a document contains can become markup.

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (['value', 'checked', 'disabled', 'selected', 'indeterminate', 'htmlFor'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  add(el, kids);
  return el;
}
export function add(el, kids) {
  for (const k of [kids].flat(Infinity)) if (k !== null && k !== undefined && k !== false && k !== '') el.append(k);
  return el;
}
export const fill = (el, ...kids) => (el.replaceChildren(), add(el, kids));

const svg = (view, body, cls) => {
  const s = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}" aria-hidden="true">${body}</svg>`, 'image/svg+xml').documentElement;
  s.setAttribute('class', cls);
  return s;
};
// Icons are fixed strings from this file only.
const ICONS = {
  account: '<rect x="3.500" y="5" width="17" height="15.500" rx="2.500"/><path d="M3.500 10h17M8 3v4M16 3v4"/>',
  coupon: '<path d="M4 6.500h16a1 1 0 0 1 1 1v2.300a2.200 2.200 0 0 0 0 4.400v2.300a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-2.300a2.200 2.200 0 0 0 0-4.400V7.500a1 1 0 0 1 1-1z"/><path d="M14 10v.01M14 14v.01"/>',
  subscription: '<path d="M20 11.500A8 8 0 0 0 5.700 7L4 9M4 4.500V9h4.500M4 12.500A8 8 0 0 0 18.300 17l1.700-2M20 19.500V15h-4.500"/>',
  return: '<path d="M9 14.500 4.500 10 9 5.500"/><path d="M4.500 10H15a4.750 4.750 0 0 1 0 9.500h-3.500"/>',
  settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', close: '<path d="m6 6 12 12M18 6 6 18"/>', left: '<path d="m14.500 6-6 6 6 6"/>', right: '<path d="m9.500 6 6 6-6 6"/>',
  search: '<circle cx="11" cy="11" r="6.500"/><path d="m20 20-4.300-4.300"/>', copy: '<rect x="8.500" y="8.500" width="11.500" height="11.500" rx="2"/><path d="M15.500 8.500V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7.500a2 2 0 0 0 2 2h2.500"/>',
  file: '<path d="M13.500 3.500H7a1.500 1.500 0 0 0-1.500 1.500v14A1.500 1.500 0 0 0 7 20.500h10a1.500 1.500 0 0 0 1.500-1.500V8.500z"/><path d="M13.500 3.500v5h5"/>',
  upload: '<path d="M12 15.500V4.500M7.500 9 12 4.500 16.500 9M4.500 15.500V18a1.500 1.500 0 0 0 1.500 1.500h12a1.500 1.500 0 0 0 1.500-1.500v-2.500"/>',
  eye: '<path d="M2.500 12S6 5.500 12 5.500 21.500 12 21.500 12 18 18.500 12 18.500 2.500 12 2.500 12z"/><circle cx="12" cy="12" r="2.800"/>',
  bell: '<path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 1.500h-15zM10 20.500h4"/>', check: '<path d="m5 12.500 4.500 4.500L19 7.500"/>', clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.500V12l3 2"/>',
  alert: '<path d="M12 4 2.800 19.500h18.400zM12 10v4.500M12 17v.01"/>',
};
export const icon = (name, cls = '') => svg('0 0 24 24', ICONS[name], `icon ${cls}`);
export const logo = (cls = '') => svg('0 0 40 40', '<g fill="none" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"><path class="lg-a" d="M8 5.500h9.500a14.500 14.500 0 0 1 0 29H8z"/><path class="lg-b" d="M15.500 13.500h2a6.500 6.500 0 0 1 0 13h-2"/></g><circle class="lg-c" cx="15.500" cy="20" r="2.200"/>', `logo ${cls}`);

// ------------------------------------------------------------------ server
export class ApiError extends Error {
  constructor(status, e) {
    super(e.message);
    Object.assign(this, { status, code: e.code, fields: e.fields ?? {}, detail: e });
  }
}
let onSignedOut = () => {};
export const setSignedOutHandler = (f) => (onSignedOut = f);

function finish(status, text) {
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {
    /* handled as a failure below */
  }
  if (status >= 200 && status < 300) return body;
  const err = new ApiError(status, body.error ?? { code: 'server', message: 'Something went wrong. Try again.' });
  if (err.code === 'signed_out') onSignedOut();
  throw err;
}
const offline = (sending = true) => new ApiError(0, { code: 'offline', message: `DEYLO couldn’t be reached. Check your connection and try again.${sending ? ' What you entered is still here.' : ''}` });

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: { 'X-Deylo': '1', ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  } catch {
    throw offline(!!body);
  }
  return finish(res.status, await res.text());
}
/** Upload with progress, which fetch can't report. */
export function upload(file, name, onProgress) {
  return new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open('POST', '/api/documents');
    x.setRequestHeader('X-Deylo', '1');
    x.setRequestHeader('X-Filename', encodeURIComponent(name));
    x.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    x.onerror = () => no(offline());
    x.onload = () => {
      try {
        ok(finish(x.status, x.responseText));
      } catch (e) {
        no(e);
      }
    };
    x.send(file);
  });
}

// -------------------------------------------------------------- components
export function toast(message, action) {
  const box = document.getElementById('toasts');
  const el = h('div', { class: 'toast', dataset: { for: action?.label ?? '' } }, h('span', null, message));
  const close = () => el.remove();
  if (action) el.append(h('button', { type: 'button', class: 'toast-act', onclick: () => { close(); action.run(); } }, action.label));
  box.replaceChildren(el);
  let timer = setTimeout(close, action ? 8000 : 4000);
  el.onpointerenter = () => clearTimeout(timer);
  el.onpointerleave = () => (timer = setTimeout(close, 3000));
}

export const button = (label, onclick, { kind = 'secondary', ic, ...rest } = {}) =>
  h('button', { type: 'button', class: `btn ${kind}`, onclick, ...rest }, ic && icon(ic), h('span', null, label));

/** Runs an async action with the button showing progress and blocked from a second click. */
export async function busy(btn, label, fn) {
  const text = btn.querySelector('span');
  const old = text.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  text.textContent = label;
  try {
    return await fn();
  } finally {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    text.textContent = old;
  }
}

/** Modal built on <dialog>: the browser handles focus trapping and Escape. */
export function dialog({ title, wide, guard, onClose }) {
  const id = `dlg-${Math.random().toString(36).slice(2)}`;
  const body = h('div', { class: 'dlg-body' });
  const foot = h('div', { class: 'dlg-foot' });
  const head = h('h2', { id, tabindex: '-1' }, title);
  const el = h('dialog', { class: `dlg${wide ? ' wide' : ''}`, 'aria-labelledby': id });
  const tryClose = async () => {
    if (!guard || (await guard())) close();
  };
  // Browsers can deliver the close event late once the element is gone, so don't wait for it.
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    onClose?.();
  };
  const close = () => {
    if (el.open) el.close();
    el.remove();
    end();
  };
  el.append(h('div', { class: 'dlg-head' }, head, h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: tryClose }, icon('close'))), body, foot);
  el.addEventListener('cancel', (e) => {
    if (e.target !== el) return;
    e.preventDefault();
    tryClose();
  });
  // Close on a backdrop click only when the press began there too.
  let down = false;
  el.addEventListener('pointerdown', (e) => (down = e.target === el));
  el.addEventListener('click', (e) => e.target === el && down && tryClose());
  el.addEventListener('close', end);
  // Enter finishes a short dialog. Long review forms need a deliberate click.
  if (!wide) el.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.matches('input:not([type=checkbox], [type=file])')) return;
    e.preventDefault();
    foot.querySelector('.btn.primary, .btn.danger')?.click();
  });
  document.body.append(el);
  el.showModal();
  head.focus({ preventScroll: true });
  return { el, body, foot, close, setTitle: (t) => (head.textContent = t) };
}

export function confirmDialog({ title, text, yes, no = 'Cancel', danger }) {
  return new Promise((done) => {
    let answer = false;
    const d = dialog({ title, onClose: () => done(answer) });
    add(d.body, [text].flat().map((t) => h('p', null, t)));
    d.foot.append(button(no, () => d.close()), button(yes, () => { answer = true; d.close(); }, { kind: danger ? 'danger' : 'primary' }));
  });
}

let fid = 0;
/** Label + control + hint + error, wired together for screen readers. */
export function field(label, control, { hint, optional, error } = {}) {
  const id = control.id || `f${++fid}`;
  control.id = id;
  const err = h('p', { class: 'err', id: `${id}-e` }, error);
  err.hidden = !error;
  const tip = hint && h('p', { class: 'hint', id: `${id}-h` }, hint);
  control.setAttribute('aria-describedby', [tip && `${id}-h`, `${id}-e`].filter(Boolean).join(' '));
  const el = h('div', { class: 'field' }, h('label', { for: id }, label, optional && h('span', { class: 'opt' }, ' optional')), control.outer ?? control, tip, err);
  el.setError = (m) => {
    err.textContent = m ?? '';
    err.hidden = !m;
    el.classList.toggle('bad', !!m);
    if (m) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  };
  el.control = control;
  control.addEventListener('input', () => el.setError(null));
  return el;
}
/** Puts server errors on their fields and moves focus to the first. Returns what wasn't placed. */
export function showErrors(fields, e) {
  let first;
  for (const [k, f] of Object.entries(fields)) {
    f.setError(e.fields?.[k]);
    if (e.fields?.[k]) first ??= f;
  }
  if (first) {
    const d = first.closest('details');
    if (d) d.open = true;
    first.control.focus();
  }
  return first ? '' : e.message;
}
export const banner = (kind, ...kids) => h('div', { class: `banner ${kind}`, role: kind === 'error' ? 'alert' : null }, icon(kind === 'info' ? 'bell' : 'alert'), h('div', null, kids));
export const skeleton = (n = 3) => h('div', { class: 'skel', role: 'status', 'aria-label': 'Loading' }, Array.from({ length: n }, () => h('div')));
export const failure = (e, retry) => h('div', { class: 'empty', role: 'alert' }, h('h2', null, 'This didn’t load'), h('p', null, e.message), button('Try again', retry));
