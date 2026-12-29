// The single definition of every record's fields. The server validates with it,
// the forms render from it and document extraction is restricted to it.
//
// type: text | long | url | date | money (integer cents) | int | enum
// key date: `date: true` fields go on the calendar only after confirmation.

const opt = (value, label) => ({ value, label });

export const CATEGORIES = ['coupon', 'subscription', 'return'];
export const CATEGORY_LABEL = { coupon: 'Coupon', subscription: 'Subscription', return: 'Return' };

export const FREQUENCIES = [
  opt('weekly', 'Weekly'),
  opt('monthly', 'Monthly'),
  opt('quarterly', 'Every 3 months'),
  opt('semiannual', 'Every 6 months'),
  opt('yearly', 'Yearly'),
  opt('irregular', 'Irregular'),
];
const YES_NO = [opt('yes', 'Yes'), opt('no', 'No')];

const f = (name, label, type, extra = {}) => ({ name, label, type, ...extra });

export const FIELDS = {
  coupon: [
    f('retailer', 'Retailer', 'text', { required: true, group: 'Coupon', max: 120, ai: 'Store or brand that accepts the coupon' }),
    f('discount_type', 'Discount type', 'enum', {
      group: 'Coupon',
      options: [opt('percent', 'Percent off'), opt('amount', 'Amount off'), opt('free_shipping', 'Free shipping'), opt('bogo', 'Buy one, get one'), opt('other', 'Other')],
    }),
    f('discount_percent', 'Percent off', 'int', { group: 'Coupon', min: 1, max: 100, when: ['discount_type', 'percent'], suffix: '%', ai: 'Whole number, only for percentage discounts' }),
    f('discount_amount', 'Amount off', 'money', { group: 'Coupon', when: ['discount_type', 'amount'], ai: 'Only for fixed-amount discounts' }),
    f('code', 'Coupon code', 'text', { group: 'Coupon', max: 60, mono: true, ai: 'The code exactly as printed' }),
    f('expires_on', 'Expiration date', 'date', { group: 'Coupon', key: true }),
    f('min_purchase', 'Minimum purchase', 'money', { group: 'Conditions' }),
    f('restrictions', 'Restrictions', 'long', { group: 'Conditions', max: 2000 }),
    f('eligible_products', 'Eligible products', 'long', { group: 'Conditions', max: 1000 }),
    f('usage_limits', 'Usage limits', 'text', { group: 'Conditions', max: 300, ai: 'For example "one per customer"' }),
    f('original_url', 'Original link', 'url', { group: 'Conditions' }),
    f('currency', 'Currency', 'currency', { group: 'Conditions' }),
    f('notes', 'Notes', 'long', { group: 'Conditions', max: 2000, ai: false }),
  ],
  subscription: [
    f('service', 'Service', 'text', { required: true, group: 'Subscription', max: 120, ai: 'Company or service name' }),
    f('plan', 'Plan', 'text', { group: 'Subscription', max: 120 }),
    f('sub_type', 'Type', 'enum', { group: 'Subscription', options: [opt('trial', 'Free trial'), opt('paid', 'Paid subscription')] }),
    f('amount', 'Price', 'money', { group: 'Payment', ai: 'Regular recurring price (after any trial)' }),
    f('currency', 'Currency', 'currency', { group: 'Payment' }),
    f('frequency', 'Billing frequency', 'enum', { group: 'Payment', options: FREQUENCIES }),
    f('renewal_amount', 'Renewal price, if different', 'money', { group: 'Payment', ai: 'Only when the renewal price differs from the current price' }),
    f('start_on', 'Start date', 'date', { group: 'Dates' }),
    f('trial_end_on', 'Trial ends', 'date', { group: 'Dates', key: true }),
    f('first_payment_on', 'First payment', 'date', { group: 'Dates', key: true }),
    f('renews_on', 'Next renewal', 'date', { group: 'Dates', key: true }),
    f('cancel_by_on', 'Cancellation deadline', 'date', { group: 'Dates', key: true, hint: 'The last day the agreement lets you cancel, if it states one.', ai: 'Only a deadline the document states as a date' }),
    f('auto_renews', 'Renews automatically', 'enum', { group: 'Agreement', options: YES_NO }),
    f('notice_days', 'Notice required (days)', 'int', { group: 'Agreement', min: 0, max: 365, ai: 'Days of notice required before renewal; round hours up to whole days' }),
    f('cancel_fee', 'Cancellation fee', 'money', { group: 'Agreement' }),
    f('cancel_conditions', 'Cancellation conditions', 'long', { group: 'Agreement', max: 2000 }),
    f('cancel_instructions', 'How to cancel', 'long', { group: 'Agreement', max: 2000 }),
    f('cancel_url', 'Cancellation link', 'url', { group: 'Agreement' }),
    f('access_after_cancel', 'Access after canceling', 'enum', { group: 'Agreement', options: [opt('immediate', 'Ends immediately'), opt('end_of_period', 'Lasts until the paid period ends')] }),
    f('notes', 'Notes', 'long', { group: 'Agreement', max: 2000, ai: false }),
  ],
  return: [
    f('retailer', 'Retailer', 'text', { required: true, group: 'Purchase', max: 120 }),
    f('item', 'Item', 'text', { required: true, group: 'Purchase', max: 200, ai: 'Product name; if several, the main one followed by "and N more"' }),
    f('order_number', 'Order number', 'text', { group: 'Purchase', max: 80, mono: true }),
    f('amount', 'Purchase amount', 'money', { group: 'Purchase', ai: 'Total paid' }),
    f('currency', 'Currency', 'currency', { group: 'Purchase' }),
    f('purchased_on', 'Purchase date', 'date', { group: 'Purchase' }),
    f('delivered_on', 'Delivery date', 'date', { group: 'Purchase' }),
    f('eligibility', 'Can it be returned?', 'enum', { group: 'Return policy', options: [opt('eligible', 'Yes'), opt('not_eligible', 'No, final sale or nonreturnable')], ai: 'Only if the document says so' }),
    f('window_starts_on', 'Return window starts', 'date', { group: 'Return policy' }),
    f('return_by_on', 'Last day to start the return', 'date', { group: 'Return policy', key: true, ai: 'Only a deadline the document states as a date' }),
    f('ship_by_on', 'Last day to ship it', 'date', { group: 'Return policy', key: true }),
    f('dropoff_by_on', 'Last day to drop it off', 'date', { group: 'Return policy', key: true }),
    f('method', 'Return method', 'enum', { group: 'Return policy', options: [opt('ship', 'Ship it back'), opt('store', 'Drop off in store'), opt('pickup', 'Scheduled pickup')] }),
    f('instructions', 'Return instructions', 'long', { group: 'Return policy', max: 2000 }),
    f('restrictions', 'Restrictions', 'long', { group: 'Return policy', max: 2000, ai: 'Policy conditions, restocking fees, final-sale wording' }),
    f('policy_source', 'Where the policy came from', 'text', { group: 'Return policy', max: 300, hint: 'For example the receipt, or the retailer’s website.', ai: false }),
    f('policy_checked_on', 'Policy checked on', 'date', { group: 'Return policy', ai: false }),
    f('expected_refund', 'Expected refund', 'money', { group: 'Refund', ai: false }),
    f('followup_on', 'Follow up on refund', 'date', { group: 'Refund', key: true, ai: false }),
    f('notes', 'Notes', 'long', { group: 'Refund', max: 2000, ai: false }),
  ],
};

export const fieldOf = (category, name) => FIELDS[category].find((x) => x.name === name);
export const keyDates = (category) => FIELDS[category].filter((x) => x.key).map((x) => x.name);
export const optionLabel = (category, name, value) => fieldOf(category, name)?.options?.find((o) => o.value === value)?.label ?? null;

export const titleOf = (category, r) => (category === 'subscription' ? [r.service, r.plan].filter(Boolean).join(' ') : category === 'return' ? r.item : r.retailer);

/**
 * Contradictions a person should look at before relying on the dates.
 * These never block saving: the document itself may be what is wrong.
 */
export function conflicts(category, r) {
  const out = [];
  const after = (a, b, message) => {
    if (r[a] && r[b] && r[a] > r[b]) out.push({ fields: [a, b], message });
  };
  if (category === 'subscription') {
    after('start_on', 'trial_end_on', 'The trial ends before the subscription starts.');
    after('start_on', 'renews_on', 'The renewal date is before the start date.');
    after('trial_end_on', 'first_payment_on', 'The first payment is before the trial ends.');
    after('trial_end_on', 'renews_on', 'The renewal date is before the trial ends.');
    after('cancel_by_on', 'renews_on', 'The cancellation deadline is after the renewal date.');
    if (r.sub_type === 'trial' && !r.trial_end_on) out.push({ fields: ['trial_end_on'], message: 'This is a free trial with no end date. Add one so DEYLO can remind you.' });
  }
  if (category === 'return') {
    after('purchased_on', 'delivered_on', 'The delivery date is before the purchase date.');
    after('purchased_on', 'return_by_on', 'The return deadline is before the purchase date.');
    after('window_starts_on', 'return_by_on', 'The return window closes before it opens.');
    if (r.eligibility === 'not_eligible' && r.return_by_on) out.push({ fields: ['eligibility', 'return_by_on'], message: 'This item is marked nonreturnable but has a return deadline.' });
  }
  return out;
}
