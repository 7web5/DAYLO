import { api, banner, busy, button, confirmDialog, dialog, field, h, icon, showErrors, toast } from '../ui.js';
import { stampDay } from '../labels.js';
import { passwordInput, upgradeDialog } from '../auth.js';
import { reminderPicker } from '../form.js';
import { leave, setUser, state } from '../main.js';
import { resetAccount } from './account.js';

export function settingsPage() {
  const u = state.user;
  const el = h('div', { class: 'page narrow' }, h('a', { class: 'back', href: '/account' }, icon('left'), h('span', null, 'My Account')),
    h('header', { class: 'page-head' }, h('h1', null, 'Settings')), u.trial_ends ? trial(u) : account(u), appearance(u), reminders(u), privacy(u), !u.trial_ends && h('section', { class: 'card' }, h('h2', null, 'Sign out'), h('p', null, 'Your records stay saved in your account.'), button('Sign out', signOut)));
  return el;
}
function trial(u) {
  return h('section', { class: 'card' }, h('h2', null, 'Your trial'),
    h('p', null, `Everything works, and only this browser can open it. The trial and what’s in it are erased on ${stampDay(u.trial_ends, u.timezone)} unless you create an account, which is free.`),
    h('div', { class: 'row' }, button('Create free account', upgradeDialog, { kind: 'primary' }), button('End trial', endTrial, { kind: 'danger-quiet' })),
    h('p', { class: 'hint' }, 'Already have an account? End the trial, then sign in.'));
}
async function endTrial() {
  if (!(await confirmDialog({ title: 'End your trial?', text: 'Everything in it, including anything you added or uploaded, is erased right away. This can’t be undone.', yes: 'End trial', no: 'Keep trying', danger: true }))) return;
  try {
    await api('POST', '/me/delete', {});
    leave('Your trial was erased.');
  } catch (e) {
    toast(e.message);
  }
}
async function signOut(e) {
  await busy(e.currentTarget, 'Signing out…', async () => {
    try {
      await api('POST', '/auth/signout');
      leave('You’re signed out.');
    } catch (x) {
      toast(x.message); // still signed in: say so rather than pretend
    }
  });
}
const save = async (patch) => {
  setUser(await api('PATCH', '/me', patch));
  return state.user;
};

function account(u) {
  const f = {
    name: field('Name', h('input', { value: u.name, autocomplete: 'name', maxlength: 80 })),
    email: field('Email address', h('input', { type: 'email', value: u.email, autocomplete: 'email' })),
    current_password: field('Current password', passwordInput({ autocomplete: 'current-password' }), { hint: 'Needed to change your email.' }),
    timezone: field('Timezone', h('select', null, [...new Set([u.timezone, ...Intl.supportedValuesOf('timeZone')])].sort().map((z) => h('option', { value: z, selected: z === u.timezone }, z.replaceAll('_', ' ')))), { hint: 'Decides when a day begins for your deadlines and reminders.' }),
  };
  f.current_password.hidden = true;
  f.email.control.addEventListener('input', () => (f.current_password.hidden = f.email.control.value.trim() === u.email));
  const btn = button('Save changes', null, { kind: 'primary' });
  btn.type = 'submit';
  const problem = h('div');
  const status = state.config.email && !u.email_verified && banner('info', h('p', null, `Confirm ${u.email} to get reminders by email.`), button('Send confirmation link', async (e) => busy(e.currentTarget, 'Sending…', () => api('POST', '/me/verify-email').then(() => toast('Confirmation link sent.'), (x) => toast(x.message)))));
  return h('section', { class: 'card' }, h('h2', null, 'Account information'), status,
    h('form', { novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      busy(btn, 'Saving…', async () => {
        try {
          await save({ name: f.name.control.value, timezone: f.timezone.control.value, email: f.email.control.value, current_password: f.current_password.control.value });
          resetAccount();
          document.querySelector('.who b').textContent = state.user.name;
          u = state.user;
          f.current_password.control.value = '';
          f.current_password.hidden = true;
          problem.replaceChildren();
          toast('Account updated.');
        } catch (x) {
          const rest = showErrors(f, x);
          problem.replaceChildren(rest ? banner('error', rest) : '');
        }
      });
    } }, problem, h('div', { class: 'grid2' }, f.name, f.timezone, f.email, f.current_password), h('div', { class: 'row' }, btn, button('Change password', passwordDialog))),
    h('p', { class: 'hint' }, `Member since ${stampDay(u.created_at, u.timezone)}. DEYLO is completely free.`));
}

function passwordDialog() {
  const d = dialog({ title: 'Change password' });
  const f = {
    current_password: field('Current password', passwordInput({ autocomplete: 'current-password' })),
    password: field('New password', passwordInput({ autocomplete: 'new-password' }), { hint: 'At least 10 characters. A few unrelated words work well.' }),
    confirm: field('Confirm new password', passwordInput({ autocomplete: 'new-password' })),
  };
  const problem = h('div');
  d.body.append(h('p', null, 'This signs you out on your other devices.'), problem, ...Object.values(f));
  d.foot.append(button('Change password', async (e) => {
    if (f.password.control.value !== f.confirm.control.value) return f.confirm.setError('The passwords don’t match.');
    await busy(e.currentTarget, 'Saving…', async () => {
      try {
        await api('POST', '/me/password', { current_password: f.current_password.control.value, password: f.password.control.value });
        d.close();
        toast('Password changed.');
      } catch (x) {
        const rest = showErrors(f, x);
        if (rest) problem.replaceChildren(banner('error', rest));
      }
    });
  }, { kind: 'primary' }));
}

function appearance(u) {
  const opts = [['light', 'Light'], ['dark', 'Dark'], ['system', 'Match my device']];
  return h('section', { class: 'card' }, h('h2', null, 'Appearance'), h('div', { class: 'themes', role: 'radiogroup', 'aria-label': 'Theme' }, opts.map(([v, l]) => h('label', { class: 'theme' }, h('input', { type: 'radio', name: 'theme', value: v, checked: u.theme === v, onchange: async () => {
    const old = window.deyloTheme.get();
    window.deyloTheme.set(v);
    try {
      await save({ theme: v });
      toast('Theme changed.');
    } catch (e) {
      window.deyloTheme.set(old);
      toast(e.message);
    }
  } }), h('span', { class: `swatch ${v}`, 'aria-hidden': 'true' }), h('span', null, l)))));
}

function reminders(u) {
  const pick = reminderPicker(u.reminder_days);
  const mail = h('input', { type: 'checkbox', checked: u.email_reminders && state.config.email, disabled: !state.config.email });
  const btn = button('Save reminders', () => busy(btn, 'Saving…', async () => {
    try {
      await save({ reminder_days: pick.value(), ...(state.config.email && { email_reminders: mail.checked }) });
      resetAccount();
      toast('Reminders updated.');
    } catch (e) {
      toast(e.message);
    }
  }), { kind: 'primary' });
  return h('section', { class: 'card' }, h('h2', null, 'Reminders'), h('p', null, 'When DEYLO should remind you about a deadline. You can also set a different schedule on any record.'), pick.el,
    h('label', { class: 'check' }, mail, h('span', null, 'Also email me', h('small', null, state.config.email ? 'One message a day at most, after 9 am your time, once your address is confirmed.' : 'Email isn’t set up on this server, so reminders only appear in My Account.'))), btn);
}

function privacy(u) {
  return h('section', { class: 'card' }, h('h2', null, 'Privacy and data'),
    h('h3', null, 'How your documents are handled'),
    h('p', null, 'Uploaded files are encrypted before they’re stored, and only your account can open them. By default they’re read on DEYLO’s own server and aren’t sent to anyone else.'),
    h('h3', null, 'Reading with Claude'),
    h('p', null, state.config.claude ? 'When you add a document you can choose to have it read by Claude, an AI service made by Anthropic. Only that document is sent, only when you tick the box, and Anthropic may keep it for up to 30 days. It is never used for advertising.' : 'This server isn’t connected to any outside AI service, so your documents never leave it.'),
    h('div', { class: 'row' }, h('a', { class: 'btn secondary', href: '/privacy' }, 'Privacy Policy'), h('a', { class: 'btn secondary', href: '/terms' }, 'Terms and Conditions'), h('a', { class: 'btn secondary', href: '/api/me/export', download: 'deylo-export.json' }, 'Export my data')),
    !u.trial_ends && h('div', { class: 'danger-zone' }, h('h3', null, 'Delete account'), h('p', null, 'Permanently removes your account, records and documents.'), button('Delete account', deleteDialog, { kind: 'danger-quiet' })));
}

function deleteDialog() {
  const d = dialog({ title: 'Delete your account?' });
  const pw = field('Current password', passwordInput({ autocomplete: 'current-password' }));
  d.body.append(h('ul', { class: 'plain' },
    h('li', null, 'Your account, coupons, subscriptions, returns, calendar, checklist and history are deleted right away.'),
    h('li', null, 'Your uploaded documents are deleted from DEYLO’s storage at the same time.'),
    h('li', null, 'DEYLO makes no backups of its own. Whoever runs this server may keep separate ones.'),
    h('li', null, state.config.claude ? 'Documents you chose to have read by Claude are removed by Anthropic on its own schedule, within about 30 days. DEYLO doesn’t send Anthropic a deletion request.' : 'No outside service holds your documents, so there is nothing else to request.')),
  h('p', null, h('b', null, 'This can’t be undone.'), ' You may want to ', h('a', { href: '/api/me/export', download: 'deylo-export.json' }, 'export your data'), ' first.'), pw);
  d.foot.append(button('Cancel', () => d.close()), button('Delete my account', async (e) => busy(e.currentTarget, 'Deleting…', async () => {
    try {
      await api('POST', '/me/delete', { current_password: pw.control.value });
      d.close();
      leave('Your account was deleted.');
    } catch (x) {
      pw.setError(x.message);
    }
  }), { kind: 'danger' }));
}
