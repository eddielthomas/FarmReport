// billing/pricing.mjs: what a plan or credit pack costs and what its Stripe Price must
// look like, as pure functions (tests/unit/billing-pricing.test.mjs). No database, no
// network. Amounts are whole cents.
//
// A plan's price (platform.plan_version.price, in dollars) needs one Stripe Price per
// "slot":
//   {monthly, yearly}                 flat: 'monthly' and 'yearly', quantity 1
//   {yearly_by_acres: [{up_to, yearly}]}   acre_band: one yearly price per band ('band:160'),
//                                      chosen by the acres measured in the account's zones
//   {yearly_per_acre, yearly_minimum} per_acre: one yearly price; quantity = acres
//   {yearly_per_supplier_farm, first_farms, yearly_per_farm_after, yearly_minimum}
//                                     per_supplier_farm: one yearly price; quantity = farms
// A per-unit price with a minimum is a graduated tiered Stripe Price (tiersFor), so Stripe
// charges exactly max(minimum, units x price) for every quantity.

const NOT_SOLD = ['free_days', 'card_required'];          // the trial: never bought
const money = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const cents = (usd) => Math.round(usd * 100);

export const PACK_VALID_MONTHS = 12;                       // owner's decision 6

// The slots a plan's price needs, or throws 'price_shape_unknown' for a shape this code
// cannot sell (so a new shape is never approved by accident).
export function planSlots(price) {
  if (!price || typeof price !== 'object' || Array.isArray(price)) throw new Error('price_shape_unknown');
  const used = new Set(NOT_SOLD);
  const need = (...keys) => {
    for (const k of keys) {
      used.add(k);
      if (!money(price[k])) throw new Error('price_shape_unknown');
    }
  };
  const out = [];
  for (const [key, interval] of [['monthly', 'month'], ['yearly', 'year']]) {
    if (!(key in price)) continue;
    need(key);
    out.push({ slot: key, shape: 'flat', interval, amountCents: cents(price[key]) });
  }
  if ('yearly_by_acres' in price) {
    used.add('yearly_by_acres');
    const bands = price.yearly_by_acres;
    if (!Array.isArray(bands) || !bands.length) throw new Error('price_shape_unknown');
    let last = 0;
    for (const b of bands) {
      if (!b || !Number.isInteger(b.up_to) || b.up_to <= last || !money(b.yearly)) throw new Error('price_shape_unknown');
      last = b.up_to;
      out.push({ slot: `band:${b.up_to}`, shape: 'acre_band', interval: 'year', amountCents: cents(b.yearly), bandUpTo: b.up_to });
    }
  }
  if ('yearly_per_acre' in price) {
    need('yearly_per_acre', 'yearly_minimum');
    out.push({ slot: 'per_acre', shape: 'per_acre', interval: 'year', unitCents: cents(price.yearly_per_acre),
      minimumCents: cents(price.yearly_minimum) });
  }
  if ('yearly_per_supplier_farm' in price) {
    need('yearly_per_supplier_farm', 'yearly_minimum');
    const tiered = 'first_farms' in price;
    if (tiered) {
      need('yearly_per_farm_after');
      used.add('first_farms');
      if (!Number.isInteger(price.first_farms) || price.first_farms < 1) throw new Error('price_shape_unknown');
    }
    out.push({ slot: 'per_supplier_farm', shape: 'per_supplier_farm', interval: 'year',
      unitCents: cents(price.yearly_per_supplier_farm), minimumCents: cents(price.yearly_minimum),
      firstUnits: tiered ? price.first_farms : null, afterCents: tiered ? cents(price.yearly_per_farm_after) : null });
  }
  for (const k of Object.keys(price)) if (!used.has(k)) throw new Error('price_shape_unknown');
  const perUnit = out.filter((s) => s.shape === 'per_acre' || s.shape === 'per_supplier_farm');
  // One way of charging per plan: a checkout sells one line.
  if (perUnit.length > 1 || (perUnit.length && out.length > 1) || (out.some((s) => s.shape === 'acre_band') && out.some((s) => s.shape === 'flat'))) {
    throw new Error('price_shape_unknown');
  }
  return out;
}

export const packSlot = (pack) => ({ slot: 'pack', shape: 'pack', interval: null, amountCents: cents(Number(pack.usd)) });

// What a slot charges for a quantity, in cents.
export function slotTotal(s, qty) {
  if (s.shape === 'flat' || s.shape === 'acre_band' || s.shape === 'pack') return s.amountCents * qty;
  const first = s.firstUnits ?? Infinity;
  const base = Math.min(qty, first) * s.unitCents + Math.max(0, qty - first) * (s.afterCents ?? s.unitCents);
  return Math.max(s.minimumCents ?? 0, base);
}

// What a Stripe Price charges for a quantity, in cents, as Stripe computes it; null for a
// price this code does not understand (which then never matches).
export function stripeTotal(price, qty) {
  if (!price || price.transform_quantity) return null;
  const num = (int, dec) => (int ?? (dec != null ? Number(dec) : 0));
  if (!price.billing_scheme || price.billing_scheme === 'per_unit') {
    const u = num(price.unit_amount, price.unit_amount_decimal);
    return price.unit_amount == null && price.unit_amount_decimal == null ? null : u * qty;
  }
  if (price.billing_scheme !== 'tiered' || !Array.isArray(price.tiers) || !price.tiers.length) return null;
  const top = (t) => (t.up_to == null || t.up_to === 'inf' ? Infinity : t.up_to);
  if (price.tiers_mode === 'volume') {
    const t = price.tiers.find((x) => qty <= top(x));
    return t ? num(t.unit_amount, t.unit_amount_decimal) * qty + num(t.flat_amount, t.flat_amount_decimal) : null;
  }
  if (price.tiers_mode !== 'graduated') return null;
  let total = 0; let prev = 0;
  for (const t of price.tiers) {
    const end = top(t);
    if (qty > prev) total += (Math.min(qty, end) - prev) * num(t.unit_amount, t.unit_amount_decimal) + num(t.flat_amount, t.flat_amount_decimal);
    prev = end;
    if (qty <= end) break;
  }
  return qty > prev ? null : total;
}

// Quantities at which both ways of charging may change slope or jump, and two after each.
// Two piecewise-straight lines that agree on each of these agree everywhere.
function checkQuantities(s, price) {
  if (s.shape === 'flat' || s.shape === 'acre_band' || s.shape === 'pack') return [1];
  const marks = [0, 1];
  if (s.unitCents > 0 && s.minimumCents > 0) marks.push(Math.floor(s.minimumCents / s.unitCents), Math.ceil(s.minimumCents / s.unitCents));
  if (s.firstUnits) marks.push(s.firstUnits);
  for (const t of price?.tiers ?? []) if (Number.isInteger(t.up_to)) marks.push(t.up_to);
  const out = new Set();
  for (const m of marks) for (const d of [0, 1, 2]) if (m + d >= 1) out.add(m + d);
  out.add(1_000_000);
  return [...out].sort((a, b) => a - b);
}

const dollars = (c) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const UNIT = { per_acre: 'acres', per_supplier_farm: 'supplier farms' };

// Why a Stripe Price does not sell a slot exactly, in plain words. Empty: it does.
// Prices are US dollars, tax added on top (Stripe Tax), and charged per period or once.
export function priceMismatch(s, price) {
  if (!price || price.object !== 'price') return ['It is not a Stripe price'];
  const out = [];
  if (price.active !== true) out.push('The Stripe price is archived');
  if (price.currency !== 'usd') out.push('The Stripe price is not in US dollars');
  if (price.tax_behavior !== 'exclusive') out.push('The Stripe price must have tax added on top (tax behavior "exclusive")');
  if (s.interval) {
    const r = price.recurring;
    if (price.type !== 'recurring' || !r || r.interval !== s.interval || (r.interval_count ?? 1) !== 1 || (r.usage_type ?? 'licensed') !== 'licensed') {
      out.push(`The Stripe price must renew every ${s.interval}`);
    }
  } else if (price.type !== 'one_time') out.push('The Stripe price must be a one-time price');
  for (const qty of checkQuantities(s, price)) {
    const want = slotTotal(s, qty); const got = stripeTotal(price, qty);
    if (got !== want) {
      out.push(UNIT[s.shape]
        ? `For ${qty.toLocaleString('en-US')} ${UNIT[s.shape]} Stripe would charge ${got == null ? 'an amount this page cannot work out' : dollars(got)}; the plan says ${dollars(want)}`
        : `Stripe would charge ${got == null ? 'an amount this page cannot work out' : dollars(got)}; it should be ${dollars(want)}`);
      break;
    }
  }
  return out;
}

// The graduated tiers that make Stripe charge exactly slotTotal for every quantity of 1 or
// more: the first unit costs the whole first-unit price (the minimum, usually), then each
// further unit costs what it adds. Used by the setup script to create the prices.
export function tiersFor(s) {
  const f = (n) => slotTotal(s, n);
  let end = 3;
  if (s.unitCents > 0 && s.minimumCents > 0) end = Math.max(end, Math.ceil(s.minimumCents / s.unitCents) + 2);
  if (s.firstUnits) end = Math.max(end, s.firstUnits + 2);
  if (end > 1_000_000) throw new Error('too_many_tiers');
  const tiers = [{ up_to: 1, unit_amount: f(1) }];
  for (let n = 2; n <= end + 1; n += 1) {
    const m = f(n) - f(n - 1);
    const last = tiers.at(-1);
    if (last.up_to !== 1 && last.unit_amount === m) last.up_to = n;
    else tiers.push({ up_to: n, unit_amount: m });
  }
  tiers.at(-1).up_to = 'inf';
  return tiers;
}

// How much of each a plan counts. Acres are whole acres, the nearest one.
export const roundAcres = (acres) => Math.max(0, Math.round(Number(acres) || 0));

// What this account would pay for a plan, and why, from what it has today:
//   { slot, interval, quantity, totalCents, basis, acres?, farms?, bandUpTo?, unitCents?,
//     minimumCents?, minimumApplies? }  or  { error }
// interval: 'month' or 'year' where the plan offers both; otherwise ignored if it matches.
export function quote(slots, { acres = 0, supplierFarms = 0 } = {}, interval = null) {
  if (!slots.length) return { error: 'not_for_sale' };
  if (interval != null && !slots.some((s) => s.interval === interval)) return { error: 'interval_invalid' };
  const flat = slots.filter((s) => s.shape === 'flat');
  if (flat.length) {
    const s = flat.find((x) => x.interval === interval) ?? flat[0];
    return { slot: s.slot, interval: s.interval, quantity: 1, totalCents: s.amountCents, basis: 'flat' };
  }
  const a = roundAcres(acres);
  const bands = slots.filter((s) => s.shape === 'acre_band');
  if (bands.length) {
    const s = bands.find((b) => a <= b.bandUpTo);
    if (!s) return { error: 'too_large_for_plan', acres: a, bandUpTo: bands.at(-1).bandUpTo };
    return { slot: s.slot, interval: s.interval, quantity: 1, totalCents: s.amountCents, basis: 'acre_band', acres: a, bandUpTo: s.bandUpTo };
  }
  const s = slots[0];
  const counted = s.shape === 'per_acre' ? a : Math.max(0, Math.trunc(Number(supplierFarms) || 0));
  const quantity = Math.max(1, counted);
  const totalCents = slotTotal(s, quantity);
  const withoutMinimum = slotTotal({ ...s, minimumCents: 0 }, quantity);
  return { slot: s.slot, interval: s.interval, quantity, totalCents, basis: s.shape,
    ...(s.shape === 'per_acre' ? { acres: a } : { farms: counted }),
    unitCents: s.unitCents, minimumCents: s.minimumCents, minimumApplies: withoutMinimum < totalCents,
    // Per supplier farm with a lower price after the first ones: both, so the page can say so.
    ...(s.firstUnits ? { firstUnits: s.firstUnits, afterCents: s.afterCents } : {}) };
}

// What a live subscription on slot `current` should be billed for, from what the account
// has today: { slot, quantity }. A flat price never changes. An acre band follows the
// acres (the top band when over it: the plan's limits stop more land being added). A per
// unit price follows the count.
export function wantedItem(slots, current, usage) {
  const s = slots.find((x) => x.slot === current);
  if (!s || s.shape === 'flat') return { slot: current, quantity: 1 };
  if (s.shape === 'acre_band') {
    const bands = slots.filter((x) => x.shape === 'acre_band');
    const a = roundAcres(usage.acres);
    return { slot: (bands.find((b) => a <= b.bandUpTo) ?? bands.at(-1)).slot, quantity: 1 };
  }
  return { slot: current, quantity: quote([s], usage).quantity };
}

