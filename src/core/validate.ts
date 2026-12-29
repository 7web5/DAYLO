import { isDate } from '../../public/js/shared/dates.js';
import { invalid } from './errors.ts';
import { FIELDS, type Category, type Field } from './fields.ts';

export type Value = string | number | null;
const MAX_MONEY = 100_000_000_00;

/** Returns the normalised value, or throws a message for the user. Blank means unknown (null). */
export function parseField(field: Field, raw: unknown): Value {
  if (raw === null || raw === undefined || (typeof raw === 'string' && raw.trim() === '')) return null;
  switch (field.type) {
    case 'date':
      if (!isDate(raw)) throw new Error(`${field.label} is not a real calendar date.`);
      return raw as string;
    case 'money':
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 0 || raw > MAX_MONEY) throw new Error(`${field.label} must be a valid amount.`);
      return raw;
    case 'int': {
      const [min, max] = [field.min ?? 0, field.max ?? 1_000_000];
      if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) throw new Error(`${field.label} must be a whole number from ${min} to ${max}.`);
      return raw;
    }
    case 'enum':
      if (!field.options!.some((o) => o.value === raw)) throw new Error(`Choose one of the options for ${field.label}.`);
      return raw as string;
    case 'currency': {
      const c = String(raw).trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(c)) throw new Error('Currency must be a three-letter code such as USD.');
      return c;
    }
    case 'url': {
      const s = String(raw).trim();
      try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`);
        // Anything but http(s), such as javascript:, would run when clicked.
        if (!['http:', 'https:'].includes(u.protocol) || s.length > 2000) throw 0;
        return u.href;
      } catch {
        throw new Error(`${field.label} must be a web address.`);
      }
    }
    default: {
      if (typeof raw !== 'string') throw new Error(`${field.label} must be text.`);
      const s = raw.trim();
      const max = field.max ?? 300;
      if (s.length > max) throw new Error(`${field.label} must be ${max} characters or fewer.`);
      return s;
    }
  }
}

/** Validates the supplied fields only; unknown names are ignored. */
export function parseFields(category: Category, input: Record<string, unknown>, { partial = false } = {}): Record<string, Value> {
  const out: Record<string, Value> = {};
  const errors: Record<string, string> = {};
  for (const field of FIELDS[category]) {
    if (!(field.name in input)) {
      if (!partial) out[field.name] = null;
      if (field.required && !partial) errors[field.name] = `${field.label} is required.`;
      continue;
    }
    try {
      out[field.name] = parseField(field, input[field.name]);
      if (field.required && out[field.name] === null) errors[field.name] = `${field.label} is required.`;
    } catch (e) {
      errors[field.name] = (e as Error).message;
    }
  }
  if (Object.keys(errors).length) throw invalid(errors);
  return out;
}

export function parseReminderDays(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length > 6 || raw.some((n) => !Number.isInteger(n) || n < 0 || n > 60)) {
    throw invalid({ reminder_days: 'Choose up to six reminders, each from 0 to 60 days before.' });
  }
  return [...new Set(raw as number[])].sort((a, b) => b - a);
}
