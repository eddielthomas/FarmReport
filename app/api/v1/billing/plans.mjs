// billing/plans.mjs: which Stripe Price sells which plan version or credit pack
// (billing.stripe_price, 600_billing_sell.sql), and the check of those prices with Stripe.
//
// A price is linked only after Stripe itself confirms it charges exactly what the draft
// says (pricing.mjs priceMismatch), and approving a plan or pack checks every price with
// Stripe again (platform/admin.mjs). Each price belongs to one version, so the price on a
// subscription names the version the customer bought.
//
// STRIPE_PRICE_STARTER and STRIPE_PRICE_GROWTH are no longer read: a price must be linked
// here (docs/core/pay-sell.md).
import { q } from '../db/pool.mjs';
import { planSlots, packSlot, priceMismatch } from './pricing.mjs';

export const PRICE_ID_RE = /^price_[A-Za-z0-9]{1,100}$/;

// Slot names in words, for the control page.
export const slotLabel = (slot) => (slot === 'monthly' ? 'Monthly price' : slot === 'yearly' ? 'Yearly price'
  : slot === 'per_acre' ? 'Price per acre' : slot === 'per_supplier_farm' ? 'Price per supplier farm'
  : slot === 'pack' ? 'Pack price' : slot.startsWith('band:') ? `Up to ${Number(slot.slice(5)).toLocaleString('en-US')} acres` : slot);

// The slots a plan version or pack needs. Throws price_shape_unknown for a plan price this
// code cannot sell.
export const slotsFor = (target) => (target.kind === 'pack' ? [packSlot(target.row)] : planSlots(target.row.price));

// Linked prices of a plan version or pack: { slot: row }.
export async function linksOf(target, client = { query: q }) {
  const col = target.kind === 'pack' ? 'pack_id' : 'plan_version_id';
  const { rows } = await client.query(`SELECT * FROM billing.stripe_price WHERE ${col} = $1`, [target.row.id]);
  return Object.fromEntries(rows.map((r) => [r.slot, r]));
}

// The plan version or pack a Stripe Price sells, or null.
export async function linkOfPrice(priceId) {
  if (!priceId) return null;
  const { rows: [r] } = await q(
    `SELECT s.*, p.plan_key, p.price AS plan_price, k.credits AS pack_credits
       FROM billing.stripe_price s
       LEFT JOIN platform.plan_version p ON p.id = s.plan_version_id
       LEFT JOIN platform.credit_pack k ON k.id = s.pack_id
      WHERE s.stripe_price_id = $1`, [priceId]);
  return r ?? null;
}

// A Stripe Price with its tiers (Stripe leaves them out unless asked). null if Stripe has
// none by that id.
export async function fetchPrice(stripe, id, opts) {
  try { return await stripe.prices.retrieve(id, { expand: ['tiers'] }, opts); }
  catch (err) { if (err?.code === 'resource_missing') return null; throw err; }
}

// Ask Stripe about each price in `ids` ({ slot: price id }) for these slots. Returns the
// problems in words (empty: all match) and the prices Stripe returned.
export async function checkWithStripe(stripe, slots, ids) {
  const blockers = []; const prices = {};
  for (const s of slots) {
    const id = ids[s.slot];
    if (!id) { blockers.push(`${slotLabel(s.slot)}: no Stripe price linked`); continue; }
    const price = await fetchPrice(stripe, id);
    if (!price) { blockers.push(`${slotLabel(s.slot)}: Stripe has no price ${id}`); continue; }
    for (const why of priceMismatch(s, price)) blockers.push(`${slotLabel(s.slot)}: ${why}`);
    prices[s.slot] = price;
  }
  return { blockers, prices };
}

// Record checked prices for a plan version or pack (inside the caller's transaction).
export async function saveLinks(client, target, slots, prices) {
  const col = target.kind === 'pack' ? 'pack_id' : 'plan_version_id';
  for (const s of slots) {
    const p = prices[s.slot];
    if (!p) continue;
    await client.query(`DELETE FROM billing.stripe_price WHERE ${col} = $1 AND slot = $2`, [target.row.id, s.slot]);
    await client.query(
      `INSERT INTO billing.stripe_price (${col}, slot, shape, stripe_price_id, stripe_product_id, currency, billing_interval,
                                         amount_cents, minimum_cents, band_up_to, tiers)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [target.row.id, s.slot, s.shape, p.id, typeof p.product === 'string' ? p.product : p.product?.id, p.currency, s.interval,
        s.amountCents ?? s.unitCents ?? null, s.minimumCents ?? null, s.bandUpTo ?? null, p.tiers ? JSON.stringify(p.tiers) : null]);
  }
}

// What an account has today, as plans count it: the land its zones cover, in acres, and
// its supplier farms. The whole account, whoever asks. `client` is the platform
// connection, or a customer connection inside acrossAccount().
// Land is counted once however many zones are drawn over it (a test plot inside a field,
// a barn drawn on a field): the outlines are merged before measuring. Every zone type
// counts, because every zone is watched (docs/core/pay-sell.md).
export const ACRES_SQL = `SELECT COALESCE(ST_Area(ST_Union(ST_MakeValid(geom::geometry))::geography), 0) / 4046.8564
                            FROM farm.zone WHERE tenant_id = $1`;
export async function usageOf(tenantId, client = { query: q }) {
  const { rows: [u] } = await client.query(
    `SELECT (${ACRES_SQL})::float8 AS acres,
            (SELECT count(*)::int FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id IS NOT NULL) AS supplier_farms`,
    [tenantId]);
  return { acres: u.acres, supplierFarms: u.supplier_farms };
}
