import { api, button, fill, h, icon, logo, setSignedOutHandler, toast } from './ui.js';
import { brandStage } from './intro.js';
import { authPage, startTrial, upgradeDialog } from './auth.js';
import { accountPage, resetAccount } from './pages/account.js';
import { detailPage, listPage, resetLists } from './pages/records.js';
import { settingsPage } from './pages/settings.js';
import { legalPage } from './pages/legal.js';

const app = document.getElementById('app');
export const state = { user: null, config: { email: false, claude: false, max_file: 10485760 } };
let stage = null;
let shell = null;
let ticket = 0;
let depth = history.state?.depth ?? 0; // pages opened inside the app, so Back never leaves it

export function go(path, { replace, keepScroll } = {}) {
  if (path !== location.pathname) {
    if (!replace) depth++;
    history[replace ? 'replaceState' : 'pushState']({ depth }, '', path);
  }
  render(keepScroll);
}
export const back = (fallback) => (depth > 0 ? history.back() : go(fallback, { replace: true }));
addEventListener('popstate', (e) => {
  depth = e.state?.depth ?? 0;
  // A dialog belongs to the page it was opened on.
  for (const d of document.querySelectorAll('dialog')) {
    d.close();
    d.remove();
  }
  render(true);
});
// A tab left open overnight would otherwise keep counting from yesterday.
document.addEventListener('visibilitychange', async () => {
  if (document.hidden || !state.user) return;
  const { user } = await api('GET', '/session').catch(() => ({}));
  if (!user || !state.user || user.today === state.user.today) return;
  state.user.today = user.today;
  if (!document.querySelector('dialog') && !location.pathname.endsWith('/settings')) render(true);
});
// Same-app links navigate without a reload; modified clicks behave as usual.
document.addEventListener('click', (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (!a || a.target || a.hasAttribute('download') || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  go(a.getAttribute('href'));
});

export function setUser(user) {
  state.user = user;
  // Signed-out screens are always light; the account remembers the person's choice.
  window.deyloTheme.set(user ? user.theme : 'light');
}
export function signedIn(user) {
  setUser(user);
  resetAccount();
  resetLists();
  go('/account', { replace: true });
}
export function leave(message) {
  setUser(null);
  resetAccount();
  resetLists();
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  shell = null;
  go('/signin', { replace: true });
  if (message) toast(message);
}
setSignedOutHandler(() => state.user && leave(state.user.trial_ends ? 'Your trial has ended.' : 'Your session ended. Sign in again to continue.'));

const NAV = [['/account', 'My Account', 'account'], ['/coupons', 'Coupons', 'coupon'], ['/subscriptions', 'Subscriptions', 'subscription'], ['/returns', 'Returns', 'return']];

function buildShell() {
  const links = NAV.map(([href, label, ic]) => h('a', { href, class: 'nav-link' }, icon(ic), h('span', null, label)));
  const who = h('a', { class: 'who', href: '/account/settings' });
  const main = h('main', { id: 'main', tabindex: '-1' });
  const el = h('div', { class: 'shell' },
    h('a', { class: 'skip', href: '#main', onclick: (e) => { e.preventDefault(); main.focus(); } }, 'Skip to content'),
    h('aside', { class: 'side' }, h('a', { class: 'brand', href: '/account', 'aria-label': 'DEYLO, My Account' }, logo(), h('span', null, 'DEYLO')), h('nav', { 'aria-label': 'Main' }, links), who),
    main);
  return { el, main, links, who };
}

const SECTION = { coupons: 'coupon', subscriptions: 'subscription', returns: 'return' };

async function render(keepScroll = false) {
  const mine = ++ticket;
  const path = location.pathname.replace(/\/+$/, '') || '/';
  const [, a, b, c] = path.split('/');

  // A reset link works even in a browser that is still signed in.
  const resetting = a === 'reset' && location.hash.length > 1;
  if (!state.user || resetting) {
    if (resetting) window.deyloTheme.set('light');
    shell = null;
    if (a === 'terms' || a === 'privacy') {
      stage?.destroy();
      stage = null;
      fill(app, h('main', { class: 'solo' }, legalPage(a, { back: '/signup', backLabel: 'Back' })));
      scrollTo(0, 0);
      return;
    }
    if (!stage) {
      stage = brandStage();
      fill(app, stage.el);
      stage.still();
    }
    // A link to /try opens the trial straight away.
    if (a === 'try') {
      try {
        return await startTrial();
      } catch (e) {
        toast(e.message);
        history.replaceState({}, '', '/signup');
        return render();
      }
    }
    const known = ['signin', 'signup', 'forgot', 'reset', 'verify'].includes(a) ? a : a ? 'signin' : 'signup';
    app.querySelector('.auth')?.remove();
    app.append(authPage(known));
    return;
  }

  if (['', 'signin', 'signup', 'forgot', 'reset', 'try'].includes(a)) return go('/account', { replace: true });
  if (a === 'verify') {
    const token = location.hash.slice(1);
    history.replaceState({}, '', '/account/settings');
    try {
      await api('POST', '/auth/verify', { token });
      setUser(await api('GET', '/me'));
      toast('Email confirmed.');
    } catch (e) {
      toast(e.message);
    }
    return render();
  }
  if (stage) {
    stage.destroy();
    stage = null;
    window.deyloTheme.set(state.user.theme);
  }
  if (!shell) {
    shell = buildShell();
    fill(app, shell.el);
  }
  const top = SECTION[a] ? `/${a}` : '/account';
  for (const l of shell.links) {
    const on = l.getAttribute('href') === top;
    l.classList.toggle('on', on);
    if (on) l.setAttribute('aria-current', 'page');
    else l.removeAttribute('aria-current');
  }
  fill(shell.who, h('span', { class: 'avatar', 'aria-hidden': 'true' }, [...state.user.name][0].toUpperCase()), h('span', { class: 'who-text' }, h('b', null, state.user.name), h('small', null, state.user.trial_ends ? 'Trial' : 'Settings')));

  // An “Open” prompt is pointless once the person has moved on.
  document.querySelector('.toast[data-for=Open]')?.remove();
  let page;
  let title = 'My Account';
  if (SECTION[a]) {
    page = b ? detailPage(SECTION[a], b) : listPage(SECTION[a]);
    title = NAV.find((n) => n[0] === `/${a}`)[1];
  } else if (a === 'account' && b === 'settings') {
    page = settingsPage(c);
    title = 'Settings';
  } else if (a === 'terms' || a === 'privacy') {
    page = legalPage(a, { back: '/account/settings', backLabel: 'Settings' });
    title = a === 'terms' ? 'Terms and Conditions' : 'Privacy Policy';
  } else page = accountPage();
  document.title = `${title} · DEYLO`;
  if (mine !== ticket) return;
  const trial = state.user.trial_ends && h('div', { class: 'trial-bar', role: 'region', 'aria-label': 'Trial' }, h('p', null, h('b', null, 'You’re trying DEYLO.'), ' Items marked Sample are made up. Add your own and see how it works.'), button('Create free account', upgradeDialog, { kind: 'primary' }));
  fill(shell.main, trial, page);
  // Don't drop keyboard users back to the top of the document.
  if (document.activeElement === document.body) shell.main.focus({ preventScroll: true });
  if (page.restoreScroll) page.restoreScroll();
  else if (!keepScroll || b) scrollTo(0, 0);
}

// ------------------------------------------------------------------- start
async function start() {
  const played = (() => {
    try {
      return sessionStorage.getItem('deylo-intro') === '1';
    } catch {
      return true;
    }
  })();
  // Links from an email go straight to what the person clicked.
  const direct = /^\/(reset|verify|terms|privacy)/.test(location.pathname);
  const session = api('GET', '/session').then((s) => [s.user, s.config]);
  session.catch(() => {});
  let me;
  const load = async () => {
    const [user, config] = await session;
    state.config = config;
    me = user;
  };
  try {
    if (!played && !direct) {
      try {
        sessionStorage.setItem('deylo-intro', '1');
      } catch {
        /* storage blocked */
      }
      stage = brandStage();
      fill(app, stage.el);
      // The resting pose depends on whether a sign-in form follows.
      await Promise.race([session.catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);
      const signedOut = await Promise.race([session.then(([u]) => !u, () => true), Promise.resolve(true)]);
      await stage.play({ settle: signedOut });
    }
    await load();
  } catch (e) {
    stage?.destroy();
    stage = null;
    fill(app, h('main', { class: 'solo' }, h('div', { class: 'empty', role: 'alert' }, logo(), h('h1', null, 'DEYLO couldn’t load'), h('p', null, e.message), h('button', { class: 'btn primary', onclick: () => location.reload() }, 'Try again'))));
    return;
  }
  if (me) {
    if (stage) {
      stage.el.classList.add('leaving');
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  setUser(me);
  render();
}
start();
