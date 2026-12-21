// The mid-period rule (billing/proration.mjs): more is charged now, less waits for the
// renewal and is never credited; a zone deleted and drawn again does not charge twice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChange, quantityStep, inRenewalWindow, yearlyCents, costOf, chargeOf, encodeQuote, decodeQuote, quoteSigned,
  renewalPhases, QUOTE_VALID_SECONDS } from '../../api/v1/billing/proration.mjs';
import { planSlots } from '../../api/v1/billing/pricing.mjs';

test('a dearer plan on the same schedule is charged now; anything else waits for the renewal', () => {
  assert.equal(classifyChange({ interval: 'year', cents: 42000 }, { interval: 'year', cents: 240000 }), 'now');
  assert.equal(classifyChange({ interval: 'year', cents: 240000 }, { interval: 'year', cents: 42000 }), 'at_renewal');
  assert.equal(classifyChange({ interval: 'year', cents: 42000 }, { interval: 'year', cents: 42000 }), 'at_renewal', 'the same cost: nothing to charge');
  // A change of schedule would start a new period and credit the old one: never now.
  assert.equal(classifyChange({ interval: 'month', cents: yearlyCents(1900, 'month') }, { interval: 'year', cents: 240000 }), 'at_renewal');
  assert.equal(classifyChange({ interval: 'year', cents: 19000 }, { interval: 'month', cents: yearlyCents(1900, 'month') }), 'at_renewal');
  assert.equal(classifyChange(null, { interval: 'year', cents: 1 }), 'at_renewal');
  assert.equal(yearlyCents(1900, 'month'), 22800);
  assert.equal(yearlyCents(19000, 'year'), 19000);
});

test('a dearer plan waits when the subscription was lowered for the renewal below what was paid', () => {
  // Charging now would credit only the lowered amount and charge part of the period again.
  assert.equal(classifyChange({ interval: 'year', cents: 42000 }, { interval: 'year', cents: 240000 }, { belowPeak: true }), 'at_renewal');
  assert.equal(classifyChange({ interval: 'year', cents: 42000 }, { interval: 'year', cents: 240000 }, { belowPeak: false }), 'now');
});

test('more land than ever billed this period is charged now, from the peak', () => {
  assert.deepEqual(quantityStep({ itemCents: 300000, peakCents: 300000, wantCents: 350000 }), { step: 'charge', restore: false });
  assert.deepEqual(quantityStep({ itemCents: 300000, peakCents: null, wantCents: 350000 }), { step: 'charge', restore: false });
  // Lowered for the renewal, then land added past what was paid: put back to the peak first.
  assert.deepEqual(quantityStep({ itemCents: 250000, peakCents: 300000, wantCents: 350000, renewal: true }), { step: 'charge', restore: true });
});

test('less land waits for the renewal, then is written with no credit', () => {
  assert.deepEqual(quantityStep({ itemCents: 300000, peakCents: 300000, wantCents: 250000 }), { step: 'wait', restore: false });
  assert.deepEqual(quantityStep({ itemCents: 300000, peakCents: 300000, wantCents: 250000, renewal: true }), { step: 'set', restore: false });
});

test('a zone deleted and drawn again is not charged twice', () => {
  // Deleted: a decrease, nothing happens mid-period, Stripe still bills the 3,000 acres paid.
  assert.equal(quantityStep({ itemCents: 300000, peakCents: 300000, wantCents: 250000 }).step, 'wait');
  // Drawn again: the same as billed.
  assert.equal(quantityStep({ same: true, itemCents: 300000, peakCents: 300000, wantCents: 300000 }).step, 'none');
  // Deleted just before the renewal (written down), then drawn again: back up with no charge.
  assert.equal(quantityStep({ itemCents: 250000, peakCents: 300000, wantCents: 300000, renewal: true }).step, 'set');
  assert.equal(quantityStep({ itemCents: 250000, peakCents: 300000, wantCents: 280000 }).step, 'set');
});

test('more land inside the minimum costs nothing more, so nothing is charged', () => {
  const slots = planSlots({ yearly_per_acre: 1, yearly_minimum: 2400 });
  const item = costOf(slots, 'per_acre', 100); const want = costOf(slots, 'per_acre', 900);
  assert.equal(item, want);
  assert.equal(quantityStep({ itemCents: item, peakCents: item, wantCents: want }).step, 'set');
  assert.equal(costOf(slots, 'nope', 1), null);
});

test('the renewal window', () => {
  const now = Date.parse('2026-12-21T00:00:00Z');
  assert.equal(inRenewalWindow('2026-12-23T00:00:00Z', now), true);
  assert.equal(inRenewalWindow('2026-12-30T00:00:00Z', now), false);
  assert.equal(inRenewalWindow('2026-12-20T00:00:00Z', now), false, 'already past');
  assert.equal(inRenewalWindow(Math.floor(now / 1000) + 3600, now), true);
  assert.equal(inRenewalWindow(null, now), false);
  assert.equal(inRenewalWindow('garbage', now), false);
});

test('what a preview charges now, with tax', () => {
  assert.deepEqual(chargeOf({ subtotal: 1000, total: 1080, amount_due: 1080, currency: 'usd' }),
    { subtotalCents: 1000, taxCents: 80, totalCents: 1080, amountDueCents: 1080, currency: 'usd' });
  assert.equal(chargeOf({}).totalCents, 0);
});

test('a quote is read back exactly, and refused when stale, made up, edited or for another account', () => {
  const now = 1_800_000_000;
  const bind = { secret: Buffer.from('server-secret'), tenantId: 't-1', subscriptionId: 'sub_1' };
  const fields = { kind: 'now', at: now, priceId: 'price_ABC123', quantity: 2500, cents: 14375 };
  const q = encodeQuote(fields, bind);
  const d = decodeQuote(q, now + 10);
  assert.deepEqual({ ...d, sig: undefined }, { ...fields, sig: undefined });
  assert.equal(quoteSigned(d, bind), true);
  // The same quote for another account, another subscription, or with another server key.
  assert.equal(quoteSigned(d, { ...bind, tenantId: 't-2' }), false);
  assert.equal(quoteSigned(d, { ...bind, subscriptionId: 'sub_2' }), false);
  assert.equal(quoteSigned(d, { ...bind, secret: Buffer.from('other') }), false);
  // Edited by the client: an earlier proration date, another quantity or amount.
  for (const edit of [q.replace(`.${now}.`, `.${now - 1500}.`), q.replace('.2500.', '.2400.'), q.replace('.14375.', '.100.')]) {
    const e = decodeQuote(edit, now + 10);
    assert.ok(e && !e.expired, edit);
    assert.equal(quoteSigned(e, bind), false, edit);
  }
  assert.equal(quoteSigned(null, bind), false);
  assert.equal(quoteSigned(d, { ...bind, secret: null }), false);
  assert.deepEqual(decodeQuote(q, now + QUOTE_VALID_SECONDS + 1), { expired: true });
  assert.deepEqual(decodeQuote(encodeQuote({ ...fields, at: now + 600 }, bind), now), { expired: true });
  const sig = q.split('.').at(-1);
  for (const bad of [null, 42, '', `later.${now}.price_A.1.0.${sig}`, `now.${now}.prod_A.1.0.${sig}`, `now.${now}.price_A.-1.0.${sig}`,
    `now.${now}.price_A.1.0.${sig};x`, `now.${now}.price_A.1.0`, `now.${now}.price_A.1.0.short`]) {
    assert.equal(decodeQuote(bad, now), null, String(bad));
  }
});

test('the schedule keeps this period as it is and starts the new plan at its end, never prorated', () => {
  const schedule = {
    current_phase: { start_date: 100, end_date: 200 },
    phases: [{ start_date: 100, end_date: 200, items: [{ price: { id: 'price_old' }, quantity: 3000 }],
      automatic_tax: { enabled: true }, discounts: [{ coupon: null, discount: 'di_1', promotion_code: null }] }],
  };
  const p = renewalPhases(schedule, { priceId: 'price_new', quantity: 1, interval: 'month' });
  assert.deepEqual(p[0], { items: [{ price: 'price_old', quantity: 3000 }], start_date: 100, end_date: 200, proration_behavior: 'none',
    automatic_tax: { enabled: true }, discounts: [{ discount: 'di_1' }] });
  assert.deepEqual(p[1], { items: [{ price: 'price_new', quantity: 1 }], duration: { interval: 'month', interval_count: 1 }, proration_behavior: 'none',
    automatic_tax: { enabled: true }, discounts: [{ discount: 'di_1' }] });
  assert.throws(() => renewalPhases({ phases: [] }, { priceId: 'price_x', quantity: 1, interval: 'year' }), /schedule_has_no_phase/);
});
