import { CATEGORIES as C, FIELDS as F } from '../../public/js/shared/fields.js';

export type Category = 'coupon' | 'subscription' | 'return';
export interface Field {
  name: string;
  label: string;
  type: 'text' | 'long' | 'url' | 'date' | 'money' | 'int' | 'enum' | 'currency';
  required?: boolean;
  key?: boolean;
  max?: number;
  min?: number;
  options?: { value: string; label: string }[];
  ai?: string | false;
}
export const CATEGORIES = C as Category[];
export const FIELDS = F as unknown as Record<Category, Field[]>;
export { conflicts, keyDates, titleOf } from '../../public/js/shared/fields.js';
