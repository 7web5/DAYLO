import { banner, h, icon } from '../ui.js';
import { state } from '../main.js';

const TERMS = () => [
  ['What DEYLO is', 'DEYLO helps you organize coupons, subscriptions and returns, and the dates that go with them. It is free. There are no paid features and it never asks for payment details.'],
  ['What DEYLO is not', 'DEYLO is not a bank, a financial adviser or a legal service. It isn’t connected to your bank, shopping or subscription accounts. It cannot cancel a subscription, start a return or claim a refund for you; marking something done in DEYLO only updates your own records.'],
  ['Check your dates', 'Details read from documents can be wrong or incomplete, and so can dates DEYLO calculates. Review them before you save, and rely on the retailer’s or provider’s own terms for the final word. Reminders are a convenience and could be delayed or missed.'],
  ['Your account', 'Give accurate details, keep your password private, and use DEYLO only for your own information or information you’re allowed to store. You can delete your account at any time in Settings.'],
  ['Your content', 'What you save and upload stays yours. DEYLO uses it only to run the service for you.'],
];
const PRIVACY = () => [
  ['What is stored', 'Your name, email address, timezone, theme and reminder settings; the records you create; and the documents you upload. Your password is stored only as a scrypt hash, which can’t be turned back into the password. To block password guessing, DEYLO briefly counts attempts using scrambled codes made from the email and network address.'],
  ['Trying DEYLO without an account', 'A trial stores no name, email or password. One cookie connects your browser to it. The trial, including anything you add or upload, is erased after 7 days, or as soon as you end it, unless you turn it into an account.'],
  ['What is not collected', 'DEYLO doesn’t ask for bank, card, email, shopping or social media access. It has no advertising and no analytics or tracking.'],
  ['Cookies and browser storage', 'One cookie keeps you signed in for up to 30 days of inactivity. Your browser also remembers your theme and whether you’ve seen the opening animation.'],
  ['How documents are read', 'Documents are encrypted before they’re saved. By default, text is recognized on DEYLO’s own server and nothing is sent to anyone else.'],
  ['Claude, by Anthropic', state.config.claude ? 'If you tick “Read it with Claude” for a document, that document is sent to Anthropic’s Claude service in order to pull out details such as dates and prices. Your name, email and other records aren’t included, though the document itself may mention them. Anthropic may keep the request for up to 30 days. DEYLO records when you agreed.' : 'This server isn’t connected to Claude or any other outside AI service.'],
  ['Email', state.config.email ? 'Password, confirmation and reminder messages are delivered by Resend, which receives your email address and the message.' : `This server isn’t connected to an email service. ${state.config.outbox ? 'Password-reset messages are written to a private folder on the server.' : 'No messages are sent.'}`],
  ['Keeping and deleting', 'Records and documents are kept until you delete them. Files you upload but don’t save are removed after about a day. Deleting your account erases your records and documents immediately. DEYLO makes no backups of its own; whoever runs the server may keep separate ones.'],
  ['Your choices', 'In Settings you can correct your details, export everything DEYLO holds about you, and delete your account.'],
];

export function legalPage(which, { back, backLabel }) {
  const terms = which === 'terms';
  return h('article', { class: 'page narrow legal' }, h('a', { class: 'back', href: back }, icon('left'), h('span', null, backLabel)), h('h1', null, terms ? 'Terms and Conditions' : 'Privacy Policy'),
    banner('warn', h('b', null, 'Draft, not yet a final policy'), h('p', null, `This describes how DEYLO works today, but it hasn’t been reviewed by a lawyer. It needs the operator’s name, contact details and legal review before DEYLO is offered to the public.`)),
    (terms ? TERMS() : PRIVACY()).map(([t, p]) => [h('h2', null, t), h('p', null, p)]),
    h('p', null, h('a', { href: terms ? '/privacy' : '/terms' }, terms ? 'Read the Privacy Policy' : 'Read the Terms and Conditions')));
}
