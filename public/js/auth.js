import { api, banner, busy, button, dialog, field, h, icon, showErrors, toast } from './ui.js';
import { go, signedIn, state } from './main.js';

export function passwordInput(props) {
  const input = h('input', { type: 'password', maxlength: 200, ...props });
  const toggle = h('button', { type: 'button', class: 'reveal', 'aria-label': 'Show password', 'aria-pressed': 'false', onclick: () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    toggle.setAttribute('aria-pressed', String(show));
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  } }, icon('eye'));
  input.outer = h('div', { class: 'with-btn' }, input, toggle);
  return input;
}
const PW_HINT = 'At least 10 characters. A few unrelated words work well.';

const VIEWS = {
  signup: () => {
    const f = {
      name: field('Name', h('input', { autocomplete: 'name', maxlength: 80, required: true })),
      email: field('Email address', h('input', { type: 'email', autocomplete: 'email', required: true })),
      password: field('Password', passwordInput({ autocomplete: 'new-password' }), { hint: PW_HINT }),
      confirm: field('Confirm password', passwordInput({ autocomplete: 'new-password' })),
    };
    return {
      trial: true, title: 'Create your DEYLO account', lead: 'Keep your financial deadlines organized in one place.', f, submit: 'Create account', busy: 'Creating account…',
      check: (v) => ({ ...(!v.name.trim() && { name: 'Enter your name.' }), ...(!v.email.trim() && { email: 'Enter your email address.' }), ...(v.password.length < 10 && { password: 'Use at least 10 characters.' }), ...(v.confirm !== v.password && { confirm: 'The passwords don’t match.' }) }),
      run: async (v) => signedIn(await api('POST', '/auth/signup', { name: v.name, email: v.email, password: v.password, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })),
      after: [h('p', { class: 'fine' }, 'By creating an account you agree to the ', h('a', { href: '/terms' }, 'Terms and Conditions'), ' and ', h('a', { href: '/privacy' }, 'Privacy Policy'), '. DEYLO is completely free.'), swap('Already have an account?', 'Sign in', '/signin')],
    };
  },
  signin: () => ({
    trial: true,
    title: 'Welcome back', lead: 'Sign in to see what’s coming up.', submit: 'Sign in', busy: 'Signing in…',
    f: { email: field('Email address', h('input', { type: 'email', autocomplete: 'username', required: true })), password: field('Password', passwordInput({ autocomplete: 'current-password' })) },
    check: (v) => ({ ...(!v.email.trim() && { email: 'Enter your email address.' }), ...(!v.password && { password: 'Enter your password.' }) }),
    run: async (v) => signedIn(await api('POST', '/auth/signin', v)),
    after: [h('p', { class: 'fine' }, h('a', { href: '/forgot' }, 'Forgot your password?')), swap('New to DEYLO?', 'Create account', '/signup')],
  }),
  forgot: () => ({
    title: 'Reset your password', lead: 'Enter your email and DEYLO will send you a link to choose a new one.', submit: 'Send reset link', busy: 'Sending…',
    f: { email: field('Email address', h('input', { type: 'email', autocomplete: 'username', required: true })) },
    check: (v) => (!v.email.trim() ? { email: 'Enter your email address.' } : {}),
    run: async (v, box) => {
      await api('POST', '/auth/forgot', v);
      box.replaceChildren(h('h1', { tabindex: '-1' }, 'Check your email'),
        h('p', { class: 'lead' }, `If ${v.email.trim()} has a DEYLO account, a reset link is on its way. It works for one hour.`),
        !state.config.email ? banner('warn', `Email isn’t set up on this server yet, so nothing was delivered. ${state.config.outbox ? 'Whoever runs the server can find the message in its data/outbox folder.' : 'Ask whoever runs this site to turn it on.'}`) : '',
        h('p', { class: 'swap' }, h('a', { href: '/signin' }, 'Back to sign in')));
      box.querySelector('h1').focus();
    },
    after: [h('p', { class: 'swap' }, h('a', { href: '/signin' }, 'Back to sign in'))],
  }),
  reset: () => {
    const token = location.hash.slice(1);
    return {
      title: 'Choose a new password', lead: 'You’ll be signed out everywhere else.', submit: 'Save password', busy: 'Saving…',
      f: { password: field('New password', passwordInput({ autocomplete: 'new-password' }), { hint: PW_HINT }), confirm: field('Confirm new password', passwordInput({ autocomplete: 'new-password' })) },
      check: (v) => ({ ...(v.password.length < 10 && { password: 'Use at least 10 characters.' }), ...(v.confirm !== v.password && { confirm: 'The passwords don’t match.' }) }),
      run: async (v) => {
        const u = await api('POST', '/auth/reset', { token, password: v.password });
        history.replaceState({}, '', '/account');
        signedIn(u);
      },
      after: [h('p', { class: 'swap' }, h('a', { href: '/forgot' }, 'Request a new link'))],
    };
  },
  verify: () => {
    const token = location.hash.slice(1);
    return {
      title: 'Confirm your email', lead: 'DEYLO can then send your reminders to this address.', submit: 'Confirm email', busy: 'Confirming…', f: {}, check: () => ({}),
      run: async (_v, box) => {
        await api('POST', '/auth/verify', { token });
        box.replaceChildren(h('h1', null, 'Email confirmed'), h('p', { class: 'lead' }, 'Sign in to carry on.'), button('Sign in', () => go('/signin'), { kind: 'primary' }));
      },
      after: [],
    };
  },
};
/** Opens a private trial with sample items. No name, email or password. */
export async function startTrial() {
  signedIn(await api('POST', '/auth/trial', { timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
}
/** Turns the open trial into an account. */
export function upgradeDialog() {
  const d = dialog({ title: 'Create your free account' });
  const f = {
    name: field('Name', h('input', { autocomplete: 'name', maxlength: 80 })),
    email: field('Email address', h('input', { type: 'email', autocomplete: 'email' })),
    password: field('Password', passwordInput({ autocomplete: 'new-password' }), { hint: PW_HINT }),
    confirm: field('Confirm password', passwordInput({ autocomplete: 'new-password' })),
  };
  const problem = h('div');
  d.body.append(h('p', null, 'Everything you added comes with you. The sample items are removed.'), problem, ...Object.values(f),
    h('p', { class: 'fine' }, 'By creating an account you agree to the ', h('a', { href: '/terms', target: '_blank' }, 'Terms and Conditions'), ' and ', h('a', { href: '/privacy', target: '_blank' }, 'Privacy Policy'), '.'));
  d.foot.append(button('Keep trying', () => d.close()), button('Create account', async (e) => {
    const v = Object.fromEntries(Object.entries(f).map(([k, x]) => [k, x.control.value]));
    problem.replaceChildren();
    if (v.confirm !== v.password) return f.confirm.setError('The passwords don’t match.');
    await busy(e.currentTarget, 'Creating account…', async () => {
      try {
        const user = await api('POST', '/me/upgrade', { name: v.name, email: v.email, password: v.password });
        d.close();
        signedIn(user);
        toast('Your account is ready.');
      } catch (x) {
        const rest = showErrors(f, x);
        if (rest) problem.replaceChildren(banner('error', rest));
      }
    });
  }, { kind: 'primary' }));
  f.name.control.focus();
}
const swap = (q, label, href) => h('p', { class: 'swap' }, q, ' ', h('a', { href }, label));

export function authPage(view) {
  const v = VIEWS[view]();
  const problem = h('div');
  const go1 = button(v.submit, null, { kind: 'primary wide' });
  go1.type = 'submit';
  const box = h('div', { class: 'auth-box' });
  const form = h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    problem.replaceChildren();
    const values = Object.fromEntries(Object.entries(v.f).map(([k, x]) => [k, x.control.value]));
    const errors = v.check(values);
    if (Object.keys(errors).length) return void showErrors(v.f, { fields: errors });
    await busy(go1, v.busy, async () => {
      try {
        await v.run(values, box);
      } catch (err) {
        const rest = showErrors(v.f, err);
        if (rest) problem.replaceChildren(banner('error', rest));
      }
    });
  } }, problem, Object.values(v.f), go1);
  const tryIt = v.trial && h('div', { class: `try ${view}` }, h('span', { class: 'or' }, 'or'),
    button('Try it without an account', (e) => busy(e.currentTarget, 'Opening…', () => startTrial().catch((x) => problem.replaceChildren(banner('error', x.message)))), { kind: 'secondary wide' }));
  box.append(h('h1', null, v.title), h('p', { class: 'lead' }, v.lead), form, tryIt || '', ...v.after);
  document.title = `${v.title} · DEYLO`;
  return h('main', { class: 'auth' }, box);
}
