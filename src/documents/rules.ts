import { addDays, format, isDate, make, parts } from '../../public/js/shared/dates.js';
import { FIELDS, type Category } from '../core/fields.ts';
import { parseField, type Value } from '../core/validate.ts';

export interface Extracted {
  value: Value;
  origin: 'extracted' | 'calculated';
  confidence: 'high' | 'low';
  quote?: string;
  page?: number;
  basis?: string;
}
export interface Extraction {
  method: 'on_server' | 'claude';
  fields: Record<string, Extracted>;
  warnings: string[];
}

/** One line of a document and the page it came from. */
interface Line { text: string; page?: number }

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';

export interface FoundDate { at: number; end: number; date: string; yearGuessed: boolean; ambiguous: boolean }

/** Every date in a line. Dates without a year take the nearest one in the expected direction. */
export function findDates(text: string, today: string, prefer: 'future' | 'past' = 'future'): FoundDate[] {
  const out: FoundDate[] = [];
  const add = (m: RegExpMatchArray, y: number | null, mo: number, d: number, ambiguous = false) => {
    const at = m.index!;
    if (out.some((o) => at < o.end && at + m[0].length > o.at)) return;
    let year = y;
    if (year !== null && year < 100) year += 2000;
    if (year === null) {
      let y2: number = parts(today).y;
      const guess = make(y2, mo, d);
      if (prefer === 'future' && guess < today) y2 += 1;
      if (prefer === 'past' && guess > today) y2 -= 1;
      year = y2;
    }
    const date = make(year, mo, d);
    if (isDate(date)) out.push({ at, end: at + m[0].length, date, yearGuessed: y === null, ambiguous });
  };
  const month = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase()) + 1;
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(m, +m[1], +m[2], +m[3]);
  for (const m of text.matchAll(new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?`, 'gi'))) add(m, m[3] ? +m[3] : null, month(m[1]), +m[2]);
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}(?:,?\\s+(\\d{4})\\b)?`, 'gi'))) add(m, m[3] ? +m[3] : null, month(m[2]), +m[1]);
  for (const m of text.matchAll(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/g)) {
    const [a, b] = [+m[1], +m[2]];
    if (a > 12) add(m, +m[3], b, a);
    else add(m, +m[3], a, b, b <= 12 && a !== b);
  }
  return out.sort((x, y) => x.at - y.at);
}

const SYMBOL: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
export function findMoney(text: string): { at: number; cents: number; currency: string }[] {
  const out: { at: number; cents: number; currency: string }[] = [];
  const cents = (s: string) => Math.round(parseFloat(s.replace(/,/g, '')) * 100);
  for (const m of text.matchAll(/(?<cur>[A-Z]{2})?(?<sym>[$€£])\s?(?<n>\d[\d,]*(?:\.\d{1,2})?)/g)) {
    const g = m.groups!;
    out.push({ at: m.index!, cents: cents(g.n), currency: g.cur === 'CA' ? 'CAD' : g.cur === 'AU' ? 'AUD' : SYMBOL[g.sym] });
  }
  for (const m of text.matchAll(/\b(\d[\d,]*\.\d{2})\s?(USD|EUR|GBP|CAD|AUD)\b/g)) out.push({ at: m.index!, cents: cents(m[1]), currency: m[2] });
  return out.sort((a, b) => a.at - b.at);
}

/** Reads common wording from plain text. Anything it isn't sure of stays blank. */
export function extractByRules(category: Category, pages: string[], today: string): Extraction {
  const lines: Line[] = pages.flatMap((p, i) => p.split(/\r?\n/).map((t) => ({ text: t.replace(/\s+/g, ' ').trim(), page: pages.length > 1 ? i + 1 : undefined }))).filter((l) => l.text);
  const fields: Record<string, Extracted> = {};
  const warnings: string[] = [];

  const set = (name: string, value: unknown, line: Line | null, extra: Partial<Extracted> = {}) => {
    if (fields[name] || value === null || value === undefined) return;
    try {
      const v = parseField(FIELDS[category].find((f) => f.name === name)!, value);
      if (v === null) return;
      fields[name] = { value: v, origin: 'extracted', confidence: 'high', ...(line && { quote: line.text.slice(0, 300), page: line.page }), ...extra };
    } catch {
      /* not a valid value for this field: leave it blank */
    }
  };

  const labelled = (name: string, label: RegExp, prefer: 'future' | 'past' = 'future', not?: RegExp) => {
    const hits: { d: FoundDate; line: Line }[] = [];
    lines.forEach((line, i) => {
      const m = line.text.match(label);
      if (!m || not?.test(line.text)) return;
      const end = m.index! + m[0].length;
      const here = findDates(line.text, today, prefer);
      // After the label, else before it ("January 8: trial ends"), else on the next line.
      const near = here.find((d) => d.at >= end && d.at - end < 60) ?? here.filter((d) => d.end <= m.index! && m.index! - d.end < 30).at(-1);
      if (near) hits.push({ d: near, line });
      else if (!here.length && line.text.length < 50 && lines[i + 1]) {
        const next = findDates(lines[i + 1].text, today, prefer)[0];
        if (next && next.at < 4) hits.push({ d: next, line: { text: `${line.text} ${lines[i + 1].text}`, page: line.page } });
      }
    });
    if (!hits.length) return;
    const distinct = [...new Set(hits.map((h) => h.d.date))];
    const { d, line } = hits[0];
    const title = FIELDS[category].find((f) => f.name === name)!.label;
    if (distinct.length > 1) warnings.push(`${title}: the document gives more than one date (${distinct.map((x) => format(x)).join(' and ')}). Check which one applies.`);
    if (d.yearGuessed) warnings.push(`${title}: the document doesn’t state a year, so ${parts(d.date).y} is a guess.`);
    if (d.ambiguous) warnings.push(`${title}: the date was read as month/day. Check it if the document uses day/month.`);
    set(name, d.date, line, { confidence: distinct.length > 1 || d.yearGuessed || d.ambiguous ? 'low' : 'high' });
  };

  const match = (name: string, re: RegExp, pick: (m: RegExpMatchArray) => unknown = (m) => m[1], extra: Partial<Extracted> = {}) => {
    for (const line of lines) {
      const m = line.text.match(re);
      if (m) {
        set(name, pick(m), line, extra);
        if (fields[name]) return;
      }
    }
  };
  const amountNear = (name: string, label: RegExp, not?: RegExp) => {
    for (const line of lines) {
      const m = line.text.match(label);
      if (!m || not?.test(line.text)) continue;
      const found = findMoney(line.text);
      const best = found.find((x) => x.at >= m.index!) ?? found[0];
      if (best) {
        set(name, best.cents, line);
        set('currency', best.currency, line);
        return;
      }
    }
  };
  /** A short opening line is often the brand. It is only a guess, and is marked that way. */
  const brandGuess = (name: string) => {
    const l = lines.slice(0, 4).find((x) => /^[A-Za-z][\w&'’.\- ]{1,30}$/.test(x.text) && !/\b(receipt|invoice|order|confirmation|coupon|off|thank|welcome|agreement|subscription|terms|date|total|save|hello|hi|dear|return)\b/i.test(x.text));
    if (l) set(name, l.text, l, { confidence: 'low' });
  };
  const paragraph = (name: string, re: RegExp) => {
    const hits = lines.filter((l) => re.test(l.text)).slice(0, 4);
    if (hits.length) set(name, hits.map((h) => h.text).join('\n').slice(0, 1000), hits[0]);
  };

  if (category === 'coupon') {
    match('retailer', /\b(?:retailer|store|merchant|brand)\s*:\s*(.{2,60})$/i);
    match('retailer', /\b(?:at|from)\s+([A-Z][\w&'’-]+(?:\s[A-Z][\w&'’-]+){0,2})(?=[\s.,!]|$)/, undefined, { confidence: 'low' });
    brandGuess('retailer');
    match('discount_percent', /\b(\d{1,3})\s?%\s*(?:off|discount|savings?)/i, (m) => +m[1]);
    match('discount_percent', /\b(?:save|discount(?: of)?|get)\s*:?\s*(?:up to )?(\d{1,3})\s?%/i, (m) => +m[1]);
    if (fields.discount_percent) set('discount_type', 'percent', null);
    else {
      match('discount_amount', /[$€£]\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:off|discount)|\b(?:save|take)\s+[$€£]\s?(\d[\d,]*(?:\.\d{1,2})?)/i, (m) => Math.round(parseFloat((m[1] ?? m[2]).replace(/,/g, '')) * 100));
      if (fields.discount_amount) set('discount_type', 'amount', null);
      else if (lines.some((l) => /\bfree (?:standard )?shipping\b/i.test(l.text))) set('discount_type', 'free_shipping', lines.find((l) => /free (?:standard )?shipping/i.test(l.text))!);
      else if (lines.some((l) => /buy one,? get one|\bbogo\b/i.test(l.text))) set('discount_type', 'bogo', lines.find((l) => /buy one,? get one|\bbogo\b/i.test(l.text))!);
    }
    const codes = new Map<string, Line>();
    for (const line of lines) for (const m of line.text.matchAll(/\b(?:code|coupon|promo|voucher)(?:\s+(?:code|is|at checkout))*\s*[:\-–]?\s*["'“]?([A-Z0-9][A-Z0-9-]{2,24})\b/gi)) if (/^(?=.*[A-Z])[A-Z0-9-]+$/.test(m[1]) && !/^(CODE|COUPON|EXPIRES?|VALID|OFF|FOR|AND|THE|TERMS|USE)$/.test(m[1])) codes.set(m[1], codes.get(m[1]) ?? line);
    const [first] = codes;
    if (first) set('code', first[0], first[1], { confidence: codes.size > 1 ? 'low' : 'high' });
    if (codes.size > 1) warnings.push(`More than one code appears in the document: ${[...codes.keys()].join(', ')}. Check which one you want.`);
    labelled('expires_on', /\b(?:expir\w*(?:\s+(?:date|on))?|valid (?:until|through|thru|to)|good (?:until|through|thru)|offer ends|ends(?: on)?|use by|redeem by|until|through)\b\s*:?/i);
    amountNear('min_purchase', /\b(?:minimum|min\.?|orders? (?:of|over|above)|purchases? (?:of|over|above)|when you spend|spend)\b/i);
    match('usage_limits', /\b((?:limit )?(?:one|1|two|2|single)[ -](?:use|time use|per (?:customer|person|household|order))[^.]*)/i);
    paragraph('restrictions', /\b(?:exclu\w+|not valid|cannot be combined|can’t be combined|can't be combined|restrictions?|may not be|some exclusions)\b/i);
    match('original_url', /\b(https?:\/\/[^\s)]+)/i);
  }

  if (category === 'subscription') {
    match('service', /\b(?:service|merchant|provider|subscription)\s*:\s*(.{2,60})$/i);
    match('service', /\b(?:[Ss]ubscribing to|[Ss]ubscribed to|[Ww]elcome to|[Ss]igning up for|[Ss]ubscription to|[Tt]rial of|[Jj]oining)\s+([A-Z][\w&'’+-]*(?:\s[A-Z][\w&'’+-]*){0,3})/, undefined, { confidence: 'low' });
    match('service', /\b[Yy]our\s+([A-Z][\w&'’+-]*(?:\s[A-Z][\w&'’+-]*){0,2})\s+(?:subscription|membership|free trial|trial|plan)/, undefined, { confidence: 'low' });
    brandGuess('service');
    match('plan', /\b(?:plan|membership|tier)\s*:\s*(.{2,60})$/i);
    labelled('start_on', /\b(?:start(?:s|ed)?(?: date| on)?|effective(?: date)?|sign(?:ed)?[- ]?up date|subscribed on|begins?(?: on)?|trial start\w*)\b\s*:?/i, 'past', /renew/i);
    labelled('trial_end_on', /\b(?:trial\s+(?:period\s+)?(?:ends?|expires?|expiration|end date|through|until)|free (?:trial )?until|free through)\b(?:\s+(?:on|date))?\s*:?/i);
    labelled('first_payment_on', /\b(?:first (?:payment|charge|bill\w*)|(?:will|you.ll) be (?:first )?(?:charged|billed)|billing (?:starts|begins))\b/i);
    labelled('renews_on', /\b(?:renew(?:s|al)?(?: date| on)?|next (?:billing|payment|charge|renewal|bill)(?: date)?|renews automatically on)\b\s*:?/i, 'future', /\bcancel\b.*\bbefore\b/i);
    labelled('cancel_by_on', /\b(?:cancel(?:lation)?\s+(?:by|before|deadline|no later than|on or before)|must cancel by|deadline to cancel)\b\s*:?/i);
    // "Cancel before March 9" means March 8 is the last safe day.
    const cb = fields.cancel_by_on;
    if (cb && /cancel\w*\s+before\b/i.test(cb.quote ?? '')) Object.assign(cb, { value: addDays(cb.value as string, -1), origin: 'calculated', basis: `The document says to cancel before ${format(cb.value as string)}, so this is the day before.` });
    match('notice_days', /\b(\d{1,3})\s*(?:calendar |business )?(days?|hours?)(?:['’]s?)?\s+(?:prior |written |advance |of )*(?:notice|before|prior|in advance)/i, (m) => (/hour/i.test(m[2]) ? Math.ceil(+m[1] / 24) : +m[1]));
    const per: [string, RegExp][] = [['monthly', /(?:\/|per |a |each |every )\s?mo(?:nth)?\b|\bmonthly\b/i], ['yearly', /(?:\/|per |a |each |every )\s?(?:yr|year)\b|\b(?:annual(?:ly)?|yearly)\b/i], ['weekly', /(?:\/|per |a |each |every )\s?(?:wk|week)\b|\bweekly\b/i], ['quarterly', /\bquarterly\b|every (?:3|three) months/i], ['semiannual', /every (?:6|six) months|semi-?annual/i]];
    const priced = lines.find((l) => findMoney(l.text).some((m) => m.cents > 0) && per.some(([, re]) => re.test(l.text)));
    const src = priced ?? lines.find((l) => /\b(?:billing|renews?|billed)\b/i.test(l.text) && per.some(([, re]) => re.test(l.text)));
    if (src) set('frequency', per.map(([v, re]) => ({ v, i: src.text.search(re) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i)[0].v, src);
    if (priced) {
      const m = findMoney(priced.text).find((x) => x.cents > 0)!;
      set('amount', m.cents, priced);
      set('currency', m.currency, priced);
    } else amountNear('amount', /\b(?:price|amount|total|charged?|billed|renewal)\b/i, /fee/i);
    amountNear('cancel_fee', /\b(?:cancell?ation|early termination)\s+(?:fee|charge)\b/i);
    if (lines.some((l) => /\b(?:does not|won.t|will not) (?:auto\w*[- ])?renew/i.test(l.text))) set('auto_renews', 'no', lines.find((l) => /(?:does not|won.t|will not) (?:auto\w*[- ])?renew/i.test(l.text))!);
    match('auto_renews', /\b(?:auto(?:matic(?:ally)?)?[- ]?renew\w*|renews? automatically|automatic renewal)\b/i, () => 'yes');
    paragraph('cancel_instructions', /\b(?:to cancel|cancel (?:any ?time|online|in your|by (?:calling|emailing|visiting|going))|you (?:can|may) cancel)\b/i);
    paragraph('cancel_conditions', /\b(?:non-?refundable|no refunds|early termination|minimum (?:term|commitment)|cancell?ation fee)\b/i);
    match('access_after_cancel', /\b(?:access|continue|keep|remain)\b.*\b(?:until|through|end of)\b.*\b(?:period|cycle|term)\b/i, () => 'end_of_period');
    const trial = lines.map((l) => ({ l, m: l.text.match(/\b(\d{1,3})[- ](day|week|month)s?\s+(?:free\s+)?trial\b/i) })).find((x) => x.m);
    if (fields.trial_end_on || trial || lines.some((l) => /\bfree trial\b/i.test(l.text))) set('sub_type', 'trial', trial?.l ?? lines.find((l) => /trial/i.test(l.text))!);
    if (trial && fields.start_on && !fields.trial_end_on && !/month/i.test(trial.m![2])) {
      const n = +trial.m![1] * (/week/i.test(trial.m![2]) ? 7 : 1);
      const start = fields.start_on.value as string;
      set('trial_end_on', addDays(start, n), trial.l, { origin: 'calculated', confidence: 'low', basis: `${trial.m![1]} ${trial.m![2]}s after the start date, ${format(start)}` });
    }
    if (fields.sub_type?.value === 'trial' && !fields.trial_end_on) warnings.push('This looks like a free trial, but the document doesn’t say when it ends.');
  }

  if (category === 'return') {
    match('retailer', /\b(?:retailer|store|merchant|seller|sold by)\s*:\s*(.{2,60})$/i);
    match('retailer', /\b(?:shopping (?:at|with)|order from|purchase (?:at|from)|ordering from)\s+([A-Z][\w&'’-]+(?:\s[A-Z][\w&'’-]+){0,2})/, undefined, { confidence: 'low' });
    brandGuess('retailer');
    match('item', /\b(?:item|product|description)s?\s*:\s*(.{2,120}?)(?:\s+[$€£]\s?\d.*)?$/i);
    const itemLine = lines.find((l) => /^(?:\d+\s*x?\s+)?[A-Za-z][^$€£:]{3,80}\s+[$€£]\s?\d[\d,]*\.\d{2}$/.test(l.text) && !/\b(?:sub-?total|total|tax|shipping|discount|payment|visa|mastercard|card|balance|change|cash|savings|refund|fee)\b/i.test(l.text));
    if (itemLine) set('item', itemLine.text.replace(/\s+[$€£].*$/, '').replace(/^\d+\s*x?\s+/, ''), itemLine, { confidence: 'low' });
    match('order_number', /\border\s*(?:number|no\.?|num|id|#)?\s*[:#]?\s*#?\s*((?=[A-Z-]*\d)[A-Z0-9][A-Z0-9-]{3,30})\b/i);
    labelled('purchased_on', /\b(?:purchase(?:d)?(?: date| on)?|order(?:ed)?(?: date| on| placed)|placed on|transaction date|date)\b\s*:?/i, 'past', /deliver|return|refund|ship/i);
    labelled('delivered_on', /\bdelivered\b(?:\s+on)?\s*:?|\bdelivery date\b\s*:?/i, 'past', /return/i);
    labelled('return_by_on', /\b(?:return (?:by|before|until|deadline|window (?:closes|ends)|eligible (?:through|until))|returns? accepted (?:until|through)|returnable (?:until|through)|eligible for return (?:through|until)|last day to return)\b(?:\s+(?:on|date))?\s*:?/i);
    labelled('ship_by_on', /\b(?:ship (?:back )?by|(?:must be )?(?:shipped|postmarked|mailed)(?: back)? by|drop off (?:package )?at carrier by)\b\s*:?/i);
    for (const re of [/\b(?:grand |order )?total\b(?!\s*savings)/i, /\bamount (?:paid|charged)\b/i]) amountNear('amount', re, /\bsub-?total\b/i);
    if (lines.some((l) => /\b(?:final sale|non-?returnable|not returnable|cannot be returned|no returns)\b/i.test(l.text))) set('eligibility', 'not_eligible', lines.find((l) => /final sale|non-?returnable|not returnable|cannot be returned|no returns/i.test(l.text))!, { confidence: 'low' });
    paragraph('restrictions', /\b(?:restocking|final sale|unopened|original (?:packaging|condition|receipt)|tags attached|non-?returnable|must be returned)\b/i);
    const win = lines.map((l) => ({ l, m: l.text.match(/\bwithin\s+(\d{1,3})\s+(?:calendar )?days?\s+(?:of|from|after)\s+(?:the\s+|your\s+)?(?:date of\s+)?(delivery|receipt|receiving|purchase|order)|(\d{1,3})[- ]days?\s+(?:return|refund)/i) })).find((x) => x.m);
    if (win && !fields.return_by_on && fields.eligibility?.value !== 'not_eligible') {
      const n = +(win.m![1] ?? win.m![3]);
      const from = win.m![2]?.toLowerCase();
      const key = !from ? null : /purchase|order/.test(from) ? 'purchased_on' : 'delivered_on';
      const start = key && fields[key];
      if (start) {
        set('window_starts_on', start.value, start.quote ? { text: start.quote, page: start.page } : null);
        set('return_by_on', addDays(start.value as string, n), win.l, { origin: 'calculated', confidence: 'low', basis: `${n} days after the ${key === 'purchased_on' ? 'purchase' : 'delivery'} date, ${format(start.value as string)}` });
      } else warnings.push(`The document mentions a ${n}-day return window, but not ${key === 'delivered_on' ? 'the delivery date it counts from' : 'which date it counts from'}. Enter the deadline yourself once you know it.`);
    }
    if (!fields.return_by_on && !win) warnings.push('No return deadline was found. Check the retailer’s policy and enter the date yourself.');
  }
  return { method: 'on_server', fields, warnings };
}
