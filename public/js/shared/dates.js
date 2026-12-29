// Calendar-date maths. A deadline is a plain "YYYY-MM-DD" string everywhere in
// DEYLO: it is never turned into a timestamp, so no timezone or daylight-saving
// change can move it to a neighbouring day.

const RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY = 86_400_000;

export function daysInMonth(year, month /* 1-12 */) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isDate(s) {
  const m = typeof s === 'string' && s.match(RE);
  if (!m) return false;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  return y >= 1970 && y <= 2200 && mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth(y, mo);
}

export function parts(s) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}

export function make(y, m, d) {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const toUtc = (s) => {
  const { y, m, d } = parts(s);
  return Date.UTC(y, m - 1, d);
};

export function addDays(s, n) {
  const t = new Date(toUtc(s) + n * DAY);
  return make(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** Adds months, clamping to the end of shorter months (Jan 31 + 1 = Feb 28/29). */
export function addMonths(s, n) {
  const { y, m, d } = parts(s);
  const idx = y * 12 + (m - 1) + n;
  const ny = Math.floor(idx / 12);
  const nm = (idx % 12) + 1;
  return make(ny, nm, Math.min(d, daysInMonth(ny, nm)));
}

export function diffDays(from, to) {
  return Math.round((toUtc(to) - toUtc(from)) / DAY);
}

/** 0 = Sunday */
export function weekday(s) {
  return new Date(toUtc(s)).getUTCDay();
}

export function startOfWeek(s) {
  return addDays(s, -weekday(s));
}

/** Today's calendar date in an IANA timezone. */
export function todayIn(timeZone, now = new Date()) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}`;
}

export function hourIn(timeZone, now = new Date()) {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now));
}

export function isTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return typeof tz === 'string' && tz.length > 0;
  } catch {
    return false;
  }
}

/** @param {string} s @param {Intl.DateTimeFormatOptions} [opts]
 * Formats without ever applying the viewer's own timezone. */
export function format(s, opts = { month: 'short', day: 'numeric', year: 'numeric' }) {
  return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(new Date(toUtc(s)));
}

const STEP = { weekly: ['d', 7], monthly: ['m', 1], quarterly: ['m', 3], semiannual: ['m', 6], yearly: ['m', 12] };

/**
 * First occurrence of a recurring date on or after `today`. Always counted from
 * the original anchor, so a subscription billed on the 31st returns to the 31st
 * after passing through February.
 */
export function nextOccurrence(anchor, frequency, today) {
  const step = STEP[frequency];
  if (!step || anchor >= today) return anchor;
  const [unit, size] = step;
  let n =
    unit === 'd'
      ? Math.floor(diffDays(anchor, today) / size)
      : Math.max(0, Math.floor(((parts(today).y - parts(anchor).y) * 12 + parts(today).m - parts(anchor).m) / size) - 1);
  for (;;) {
    const at = unit === 'd' ? addDays(anchor, n * size) : addMonths(anchor, n * size);
    if (at >= today) return at;
    n += 1;
  }
}
