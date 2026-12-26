// billing/setup.mjs: one-off Stripe set-up, run by scripts/billing/stripe-setup.mjs (never
// during a customer's request). Both steps are safe to run again.
//
//   makeDraftPrices(stripe)  For every DRAFT plan version and credit pack, a Stripe Price
//                            per slot that charges exactly what the draft says, linked to
//                            it (billing.stripe_price). Slots already linked to a price that
//                            still matches are left alone. Nothing is approved or sold: the
//                            owner approves on the control page, which checks again.
//   setupPortal(stripe)      The customer portal configuration, made or brought up to date:
//                            update the card, see invoices, cancel at the end of the paid
//                            period; no refunds, no proration. Its own plan list is off:
//                            switching plans is done on the billing screen, which works out
//                            the price and quantity (acres, supplier farms, Pro band), shows
//                            what is charged now or when it starts, and makes the change
//                            itself (billing/plan-change.mjs, docs/core/pay-proration.md).
import { createHash } from 'node:crypto';
import { q, withTx } from '../db/pool.mjs';
import { slotsFor, linksOf, checkWithStripe, saveLinks, slotLabel } from './plans.mjs';
import { tiersFor } from './pricing.mjs';

const APP_ORIGIN = () => process.env.APP_ORIGIN || 'http://localhost:5275';
export const PORTAL_NAME = 'Report.Farm customer portal';

const productOf = (t, s) => (t.kind === 'pack' ? `rf_pack_${t.row.pack_key}`
  : s.shape === 'acre_band' ? `rf_${t.row.plan_key}_${s.bandUpTo}` : `rf_${t.row.plan_key}`);
const productName = (t, s) => (t.kind === 'pack' ? `Report.Farm ${t.row.name}`
  : s.shape === 'acre_band' ? `Report.Farm ${t.row.name}, up to ${s.bandUpTo.toLocaleString('en-US')} acres` : `Report.Farm ${t.row.name}`);
const lookupKey = (t, s) => (t.kind === 'pack' ? `rf_pack_${t.row.pack_key}_v${t.row.version}`
  : `rf_${t.row.plan_key}_v${t.row.version}_${s.slot.replace(':', '_')}`);

async function ensureProduct(stripe, id, name) {
  try { return await stripe.products.retrieve(id); }
  catch (err) { if (err?.code !== 'resource_missing') throw err; }
  return stripe.products.create({ id, name }, { idempotencyKey: `product:${id}` });
}

function priceSpec(t, s, product) {
  const spec = { product, currency: 'usd', tax_behavior: 'exclusive', lookup_key: lookupKey(t, s), transfer_lookup_key: true,
    nickname: `${t.row.name} v${t.row.version}: ${slotLabel(s.slot)}`,
    metadata: t.kind === 'pack' ? { pack_key: t.row.pack_key, version: String(t.row.version) }
      : { plan_key: t.row.plan_key, version: String(t.row.version), slot: s.slot } };
  if (s.interval) spec.recurring = { interval: s.interval, usage_type: 'licensed' };
  if (s.shape === 'per_acre' || s.shape === 'per_supplier_farm') {
    Object.assign(spec, { billing_scheme: 'tiered', tiers_mode: 'graduated', tiers: tiersFor(s) });
  } else spec.unit_amount = s.amountCents;
  return spec;
}

export async function makeDraftPrices(stripe, log = console.log) {
  const drafts = [
    ...(await q(`SELECT * FROM platform.plan_version WHERE status = 'draft' ORDER BY sort`)).rows.map((row) => ({ kind: 'plan', row })),
    ...(await q(`SELECT * FROM platform.credit_pack WHERE status = 'draft' ORDER BY sort`)).rows.map((row) => ({ kind: 'pack', row })),
  ];
  let made = 0;
  for (const t of drafts) {
    let slots;
    try { slots = slotsFor(t); } catch { log(`${t.row.name}: its price has a shape this code cannot sell; skipped`); continue; }
    const links = await linksOf(t);
    const prices = {};
    for (const s of slots) {
      if (links[s.slot] && !(await checkWithStripe(stripe, [s], { [s.slot]: links[s.slot].stripe_price_id })).blockers.length) continue;
      const product = (await ensureProduct(stripe, productOf(t, s), productName(t, s))).id;
      const spec = priceSpec(t, s, product);
      // The same draft and amounts give the same key: a run that stopped half way does
      // not make a second price when run again.
      const key = `price:${createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 32)}`;
      const created = await stripe.prices.create(spec, { idempotencyKey: key });
      const checked = await checkWithStripe(stripe, [s], { [s.slot]: created.id });
      if (checked.blockers.length) throw new Error(`the price made for ${t.row.name} does not match: ${checked.blockers.join('; ')}`);
      prices[s.slot] = checked.prices[s.slot];
      log(`${t.row.name} v${t.row.version}, ${slotLabel(s.slot)}: ${created.id}`);
      made += 1;
    }
    if (Object.keys(prices).length) {
      await withTx(async (c) => {
        const { rows: [now] } = await c.query(`SELECT status FROM ${t.kind === 'pack' ? 'platform.credit_pack' : 'platform.plan_version'} WHERE id = $1 FOR UPDATE`, [t.row.id]);
        if (now?.status === 'draft') await saveLinks(c, t, slots, prices);
      });
    }
  }
  return made;
}

// Every approved plan's linked prices, grouped the way a portal configuration lists them
// (one price per product and interval, ten products). Not given to the portal any more
// (see setupPortal); kept for the setup script's report of what is on sale.
export async function portalProducts(log = console.log) {
  const { rows } = await q(
    `SELECT s.stripe_product_id AS product, s.stripe_price_id AS price, s.billing_interval AS interval
       FROM billing.stripe_price s JOIN platform.plan_version p ON p.id = s.plan_version_id
      WHERE p.status = 'approved' ORDER BY p.sort, s.slot`);
  const by = new Map();
  for (const r of rows) {
    const e = by.get(r.product) ?? { product: r.product, prices: [], intervals: new Set() };
    if (e.intervals.has(r.interval)) { log(`Left out of the portal: ${r.price} (its product already has a ${r.interval}ly price there)`); continue; }
    e.intervals.add(r.interval); e.prices.push(r.price); by.set(r.product, e);
  }
  const all = [...by.values()].map(({ product, prices }) => ({ product, prices }));
  if (all.length > 10) log(`Only the first 10 products can be in the portal; ${all.length - 10} left out`);
  return all.slice(0, 10);
}

export async function setupPortal(stripe, log = console.log) {
  const products = await portalProducts(() => {});
  const params = {
    name: PORTAL_NAME,
    default_return_url: `${APP_ORIGIN()}/operations.html?billing=portal`,
    features: {
      customer_update: { enabled: true, allowed_updates: ['email', 'address', 'tax_id', 'name'] },
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true },
      // No refunds (decision 4): cancelling stops the renewal and access runs to the end
      // of the paid period.
      subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
      // The portal's own plan list stays off. A switch chosen there would keep the old
      // quantity: Basic (1) to Business would bill one acre's minimum for a whole year,
      // and a Pro customer could pick a smaller band than their land; and it could not
      // follow the owner's rule (dearer now, cheaper at the renewal, never a credit). The
      // billing screen works out and makes every switch (billing/plan-change.mjs).
      subscription_update: { enabled: false, proration_behavior: 'none' },
    },
    metadata: { made_by: 'scripts/billing/stripe-setup.mjs' },
  };
  const { rows: [saved] } = await q(`SELECT value->>'id' AS id FROM platform.setting WHERE key = 'stripe_portal_configuration'`);
  let config;
  if (saved?.id) {
    try { config = await stripe.billingPortal.configurations.update(saved.id, params); }
    catch (err) { if (err?.code !== 'resource_missing') throw err; }
  }
  if (!config) {
    config = await stripe.billingPortal.configurations.create(params, { idempotencyKey: `portal:${createHash('sha256').update(JSON.stringify(params)).digest('hex').slice(0, 32)}` });
    await q(`INSERT INTO platform.setting (key, value) VALUES ('stripe_portal_configuration', $1)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`, [JSON.stringify({ id: config.id })]);
  }
  log(`Portal configuration ${config.id}: card, invoices, cancel at period end; plan switches start on the billing screen (${products.length} approved product(s))`);
  return { id: config.id, products };
}
