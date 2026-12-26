// What plans and packs cost, what their Stripe prices must look like, and what an account
// pays (api/v1/billing/pricing.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { planSlots, packSlot, slotTotal, stripeTotal, priceMismatch, tiersFor, quote, wantedItem, roundAcres } from '../../api/v1/billing/pricing.mjs';

// The draft prices in 341_platform_catalogue_seed.sql.
const BASIC = { monthly: 19, yearly: 180 };
const PRO = { yearly_by_acres: [{ up_to: 160, yearly: 420 }, { up_to: 640, yearly: 720 }, { up_to: 2000, yearly: 1380 }] };
const BUSINESS = { yearly_per_acre: 1, yearly_minimum: 2400 };
const BUYER = { yearly_per_supplier_farm: 90, first_farms: 250, yearly_per_farm_after: 60, yearly_minimum: 12000 };
const TRIAL = { free_days: 14, card_required: true };

// A Stripe price as Stripe returns it (tiers expanded).
const stripePrice = (over = {}) => ({ object: 'price', id: 'price_x', active: true, currency: 'usd', tax_behavior: 'exclusive',
  type: 'recurring', recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' }, billing_scheme: 'per_unit', unit_amount: 0, ...over });
const tieredFor = (slot) => stripePrice({ billing_scheme: 'tiered', tiers_mode: 'graduated', unit_amount: null,
  tiers: tiersFor(slot).map((t) => ({ ...t, up_to: t.up_to === 'inf' ? null : t.up_to, flat_amount: null })) });

test('each plan shape needs its own slots; the trial is never sold', () => {
  assert.deepEqual(planSlots(BASIC).map((s) => [s.slot, s.interval, s.amountCents]), [['monthly', 'month', 1900], ['yearly', 'year', 18000]]);
  assert.deepEqual(planSlots(PRO).map((s) => [s.slot, s.amountCents, s.bandUpTo]), [['band:160', 42000, 160], ['band:640', 72000, 640], ['band:2000', 138000, 2000]]);
  assert.deepEqual(planSlots(BUSINESS).map((s) => [s.slot, s.unitCents, s.minimumCents]), [['per_acre', 100, 240000]]);
  assert.deepEqual(planSlots(BUYER).map((s) => [s.slot, s.unitCents, s.firstUnits, s.afterCents, s.minimumCents]), [['per_supplier_farm', 9000, 250, 6000, 1200000]]);
  assert.deepEqual(planSlots(TRIAL), []);
});

test('a shape this code cannot sell is refused, never approved by accident', () => {
  for (const p of [null, [], { monthly: 'free' }, { weekly: 5 }, { yearly_by_acres: [] }, { yearly_by_acres: [{ up_to: 10, yearly: 1 }, { up_to: 5, yearly: 2 }] },
    { yearly_per_acre: 1 }, { ...BUSINESS, yearly_per_supplier_farm: 1 }, { ...BASIC, ...PRO }, { monthly: -1 }]) {
    assert.throws(() => planSlots(p), /price_shape_unknown/, JSON.stringify(p));
  }
});

test('what a slot charges: minimum, per unit, and the cheaper farms after the first ones', () => {
  const [biz] = planSlots(BUSINESS); const [buy] = planSlots(BUYER);
  assert.deepEqual([1, 2400, 2401, 5000].map((n) => slotTotal(biz, n)), [240000, 240000, 240100, 500000]);
  assert.deepEqual([1, 133, 134, 250, 251, 300].map((n) => slotTotal(buy, n)), [1200000, 1200000, 1206000, 2250000, 2256000, 2550000]);
  assert.equal(slotTotal(packSlot({ usd: '225.00' }), 1), 22500);
});

test('the tiers made for a minimum charge exactly the plan price for every quantity', () => {
  for (const p of [BUSINESS, BUYER, { yearly_per_supplier_farm: 90, yearly_minimum: 0 }, { yearly_per_acre: 0.75, yearly_minimum: 1000 }]) {
    const [s] = planSlots(p);
    const price = tieredFor(s);
    for (let n = 1; n <= 3000; n += 1) assert.equal(stripeTotal(price, n), slotTotal(s, n), `${JSON.stringify(p)} at ${n}`);
    assert.deepEqual(priceMismatch(s, price), []);
  }
  assert.deepEqual(tiersFor(planSlots(BUSINESS)[0]), [{ up_to: 1, unit_amount: 240000 }, { up_to: 2400, unit_amount: 0 }, { up_to: 'inf', unit_amount: 100 }]);
});

test('a Stripe price that charges differently anywhere is refused, in words', () => {
  const [biz] = planSlots(BUSINESS);
  // A plain $1 an acre forgets the minimum.
  assert.match(priceMismatch(biz, stripePrice({ unit_amount: 100 })).join(), /For 1 acres Stripe would charge \$1; the plan says \$2,400/);
  // Right minimum, but one tier off by a cent far out.
  const off = tieredFor(biz); off.tiers.at(-1).unit_amount = 101;
  assert.equal(priceMismatch(biz, off).length, 1);
  // An extra break Stripe has and the plan does not.
  const extra = tieredFor(biz); extra.tiers.splice(2, 0, { up_to: 9000, unit_amount: 100, flat_amount: 500 });
  assert.equal(priceMismatch(biz, extra).length, 1);
  const [monthly] = planSlots(BASIC);
  const good = stripePrice({ unit_amount: 1900, recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } });
  assert.deepEqual(priceMismatch(monthly, good), []);
  assert.equal(priceMismatch(monthly, { ...good, unit_amount: 2000 }).length, 1);
  assert.match(priceMismatch(monthly, { ...good, recurring: { interval: 'year' } }).join(), /renew every month/);
  assert.match(priceMismatch(monthly, { ...good, recurring: { interval: 'month', interval_count: 3 } }).join(), /renew every month/);
  assert.match(priceMismatch(monthly, { ...good, tax_behavior: 'inclusive' }).join(), /tax added on top/);
  assert.match(priceMismatch(monthly, { ...good, currency: 'eur' }).join(), /US dollars/);
  assert.match(priceMismatch(monthly, { ...good, active: false }).join(), /archived/);
  assert.match(priceMismatch(monthly, { ...good, transform_quantity: { divide_by: 10 } }).join(), /cannot work out/);
  const pack = packSlot({ usd: 50 });
  assert.deepEqual(priceMismatch(pack, stripePrice({ type: 'one_time', recurring: null, unit_amount: 5000 })), []);
  assert.match(priceMismatch(pack, stripePrice({ unit_amount: 5000 })).join(), /one-time/);
});

test('Stripe volume tiers are worked out as Stripe does', () => {
  const v = stripePrice({ billing_scheme: 'tiered', tiers_mode: 'volume', tiers: [{ up_to: 10, unit_amount: 100, flat_amount: 50 }, { up_to: null, unit_amount: 80, flat_amount: 0 }] });
  assert.deepEqual([stripeTotal(v, 10), stripeTotal(v, 11)], [1050, 880]);
});

test('what an account pays, and why', () => {
  const usage = (acres, supplierFarms = 0) => ({ acres, supplierFarms });
  assert.deepEqual(quote(planSlots(BASIC), usage(3)), { slot: 'monthly', interval: 'month', quantity: 1, totalCents: 1900, basis: 'flat' });
  assert.equal(quote(planSlots(BASIC), usage(3), 'year').totalCents, 18000);
  assert.deepEqual(quote(planSlots(BASIC), usage(3), 'week'), { error: 'interval_invalid' });
  assert.deepEqual(quote(planSlots(PRO), usage(160.4)), { slot: 'band:160', interval: 'year', quantity: 1, totalCents: 42000, basis: 'acre_band', acres: 160, bandUpTo: 160 });
  assert.equal(quote(planSlots(PRO), usage(161)).slot, 'band:640');
  assert.deepEqual(quote(planSlots(PRO), usage(2400)), { error: 'too_large_for_plan', acres: 2400, bandUpTo: 2000 });
  const small = quote(planSlots(BUSINESS), usage(300));
  assert.deepEqual([small.quantity, small.totalCents, small.minimumApplies, small.acres], [300, 240000, true, 300]);
  const big = quote(planSlots(BUSINESS), usage(5000.2));
  assert.deepEqual([big.quantity, big.totalCents, big.minimumApplies], [5000, 500000, false]);
  assert.equal(quote(planSlots(BUSINESS), usage(0)).quantity, 1, 'nothing measured yet: the minimum');
  const buyer = quote(planSlots(BUYER), usage(0, 300));
  assert.deepEqual([buyer.quantity, buyer.totalCents, buyer.farms, buyer.minimumApplies], [300, 2550000, 300, false]);
  assert.deepEqual([buyer.unitCents, buyer.firstUnits, buyer.afterCents], [9000, 250, 6000], 'the page can say farms past 250 cost less');
  assert.equal('firstUnits' in big, false);
  assert.deepEqual(quote([], usage(1)), { error: 'not_for_sale' });
  assert.equal(roundAcres(-3), 0);
});

test('what a live subscription should be billed for as the account changes', () => {
  assert.deepEqual(wantedItem(planSlots(BASIC), 'yearly', { acres: 999 }), { slot: 'yearly', quantity: 1 });
  assert.deepEqual(wantedItem(planSlots(PRO), 'band:160', { acres: 700 }), { slot: 'band:2000', quantity: 1 });
  assert.deepEqual(wantedItem(planSlots(PRO), 'band:2000', { acres: 5000 }), { slot: 'band:2000', quantity: 1 }, 'over the top band: the top band');
  assert.deepEqual(wantedItem(planSlots(BUSINESS), 'per_acre', { acres: 3100.4 }), { slot: 'per_acre', quantity: 3100 });
  assert.deepEqual(wantedItem(planSlots(BUYER), 'per_supplier_farm', { supplierFarms: 12 }), { slot: 'per_supplier_farm', quantity: 12 });
});

