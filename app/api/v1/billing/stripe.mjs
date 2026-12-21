// =============================================================================
// billing/stripe.mjs — Stripe client + core billing operations.
// -----------------------------------------------------------------------------
// The Stripe SDK is imported lazily so the app boots fine WITHOUT keys (billing
// endpoints then return a clear 503 'stripe_not_configured' instead of crashing).
// Requires: `npm install stripe`, and env STRIPE_SECRET_KEY (sk_test_… / sk_live_…).
// Optional: STRIPE_WEBHOOK_SECRET (whsec_…), BILLING_SUCCESS_URL / BILLING_CANCEL_URL,
// STRIPE_API_BASE (tests: a stand-in Stripe), STRIPE_PROMOTION_CODES=1.
// The API version is pinned in rules.mjs; docs/core/pay-foundation.md has the rest.
//
// Stripe is the source of truth; syncSubscription / syncInvoice mirror the
// objects we render into billing.* so the UI needs no live round-trip.
// =============================================================================

import { withTenantConn, q } from '../db/pool.mjs';
import { repeat } from '../ops/lifecycle.mjs';
import { linkOfPrice, linksOf, usageOf } from './plans.mjs';
import { planSlots, wantedItem } from './pricing.mjs';
import { quantityStep, inRenewalWindow, costOf, renewalPhases } from './proration.mjs';
import { stripeClientOptions, subscriptionFields, promotionCodesAllowed, blocksNewCheckout,
  checkoutIdempotencyKey, customerIdempotencyKey, LIVE_STATUSES, WEBHOOK_STRIPE_CALL } from './rules.mjs';

let _stripe = null;
let _loadErr = null;

/** Lazily construct the Stripe client. Returns null if unconfigured/unavailable. */
export async function getStripe() {
  if (_stripe) return _stripe;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  let opts;
  try { opts = stripeClientOptions(); }
  catch (err) { console.error('[billing] Stripe not started:', err.message); return null; }
  try {
    const { default: Stripe } = await import('stripe');
    _stripe = new Stripe(key, opts);
    return _stripe;
  } catch (err) {
    _loadErr = err;
    console.error('[billing] stripe SDK not installed — run `npm install stripe`:', err?.message ?? err);
    return null;
  }
}

// Configured means a key AND settings the client accepts: a refused STRIPE_API_BASE
// says "not connected" on the screen, the same as getStripe() refusing to start.
export function stripeConfigured() {
  if (!process.env.STRIPE_SECRET_KEY) return false;
  try { stripeClientOptions(); return true; } catch { return false; }
}

const APP_ORIGIN = () => process.env.APP_ORIGIN || 'http://localhost:5275';
const toDate = (unix) => (unix ? new Date(unix * 1000).toISOString() : null);
const idOf = (x) => (typeof x === 'string' ? x : x?.id ?? null);

// ---- customer ---------------------------------------------------------------
// Ensure a Stripe Customer exists for this tenant; upsert billing.customer.
export async function ensureCustomer(req, stripe) {
  const tenantId = req.tenant.id;
  const existing = await withTenantConn(req, async (c) => {
    const r = await c.query('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [tenantId]);
    return r.rows[0]?.stripe_customer_id ?? null;
  });
  if (existing) return existing;

  const email = req.user?.email ?? null;
  // The key makes two checkouts at once get one Stripe customer, not two.
  const cust = await stripe.customers.create({
    email: email ?? undefined,
    name: req.tenant.slug ?? undefined,
    metadata: { tenant_id: tenantId, tenant_slug: req.tenant.slug ?? '' },
  }, { idempotencyKey: customerIdempotencyKey(tenantId) });
  // Customer connections may only read billing.* (390_billing_hardening.sql): the
  // platform connection writes, with the tenant id taken from the session, never the body.
  const r = await q(
    `INSERT INTO billing.customer (tenant_id, stripe_customer_id, email)
     VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO NOTHING
     RETURNING stripe_customer_id`,
    [tenantId, cust.id, email]);
  if (r.rows[0]) return r.rows[0].stripe_customer_id;
  // Another request saved one first: use that.
  return (await q('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [tenantId])).rows[0].stripe_customer_id;
}

// ---- checkout / portal ------------------------------------------------------
// Every checkout: tax worked out by Stripe Tax on the billing address it collects,
// business tax ids accepted, promotion codes unless switched off (owner's decisions 5, 7).
// customer_update keeps the address and name typed at checkout on the Stripe customer,
// which Stripe Tax needs for later invoices.
const checkoutCommon = () => ({
  allow_promotion_codes: promotionCodesAllowed(),
  automatic_tax: { enabled: true },
  billing_address_collection: 'required',
  tax_id_collection: { enabled: true },
  customer_update: { address: 'auto', name: 'auto' },
  success_url: (process.env.BILLING_SUCCESS_URL || `${APP_ORIGIN()}/operations.html?billing=success&session_id={CHECKOUT_SESSION_ID}`),
  cancel_url: (process.env.BILLING_CANCEL_URL || `${APP_ORIGIN()}/operations.html?billing=cancelled`),
});

// One subscription per account. billing.subscription only learns of a subscription
// once its webhook ran, so Stripe itself is asked: a subscription that still exists
// there refuses the checkout ({ blocked: true }). Open checkout pages for this customer
// are closed first (or reused, if one is for the same price and quantity), so two plans
// chosen one after the other can never both be paid.
export async function createCheckoutSession(req, stripe, { priceId, quantity, planKey }) {
  const customerId = await ensureCustomer(req, stripe);
  const subs = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
  if (subs.data.some((x) => blocksNewCheckout(x.status))) return { blocked: true };

  const open = (await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 }))
    .data.filter((x) => x.mode === 'subscription');
  const same = open.find((x) => x.metadata?.price_id === priceId && x.metadata?.quantity === String(quantity));
  const closed = [];
  for (const x of open) {
    if (x === same) continue;
    await stripe.checkout.sessions.expire(x.id);
    closed.push(x.id);
  }
  if (same) return { session: same };

  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: customerId,
    line_items: [{ price: priceId, quantity }],
    ...checkoutCommon(),
    subscription_data: { metadata: { tenant_id: req.tenant.id, plan_key: planKey } },
    metadata: { tenant_id: req.tenant.id, plan_key: planKey, price_id: priceId, quantity: String(quantity) },
  }, { idempotencyKey: checkoutIdempotencyKey(req.tenant.id, `${priceId}x${quantity}`, Date.now(), closed) });
  return { session };
}

// A credit pack: a one-time payment. An open page for the same pack is reused; pages for
// other packs are left alone (each grants its own credits, once, when paid).
// `bought` (how many packs the account has had granted) is part of the key, so buying
// the same pack again soon after the first one was paid makes a new page.
export async function createPackCheckout(req, stripe, { priceId, packId, bought }) {
  const customerId = await ensureCustomer(req, stripe);
  const open = (await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 }))
    .data.filter((x) => x.mode === 'payment' && x.metadata?.price_id === priceId);
  if (open[0]) return { session: open[0] };
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer: customerId,
    line_items: [{ price: priceId, quantity: 1 }],
    ...checkoutCommon(),
    metadata: { tenant_id: req.tenant.id, pack_id: packId, price_id: priceId },
  }, { idempotencyKey: checkoutIdempotencyKey(req.tenant.id, `pack:${priceId}:${bought}`, Date.now()) });
  return { session };
}

// The portal runs on the configuration the setup script made (scripts/billing/stripe-setup.mjs
// portal): card, invoices, cancel at the period end, no refunds or prorations. Plan
// switches are made by the app (billing/plan-change.mjs), never in the portal.
// Without it, no portal: Stripe's default could allow more.
export async function portalConfiguration() {
  const { rows: [r] } = await q(`SELECT value->>'id' AS id FROM platform.setting WHERE key = 'stripe_portal_configuration'`);
  return r?.id ?? null;
}

// flowData: a portal page for one task, which returns to the billing screen when done.
export async function createPortalSession(req, stripe, configuration, flowData = null) {
  const customerId = await ensureCustomer(req, stripe);
  const back = `${APP_ORIGIN()}/operations.html?billing=portal`;
  return stripe.billingPortal.sessions.create({
    customer: customerId,
    configuration,
    return_url: back,
    ...(flowData ? { flow_data: { ...flowData, after_completion: { type: 'redirect', redirect: { return_url: back } } } } : {}),
  });
}

// ---- sync (mirror Stripe → billing.*) --------------------------------------
// The webhook has no tenant session, so this runs on the platform pool `q`. The
// customer is found from OUR record of which Stripe customer belongs to which account
// (made by ensureCustomer), never from metadata, which anyone with dashboard access
// can edit. Each returns an outcome that webhook.mjs records with the event.
export async function tenantForCustomer(customerId) {
  if (!customerId) return null;
  const r = await q('SELECT tenant_id FROM billing.customer WHERE stripe_customer_id = $1', [customerId]);
  return r.rows[0]?.tenant_id ?? null;
}

// Read the subscription as it is now at Stripe and keep that. Events arrive out of
// order and in the endpoint's API version; the fresh copy is in ours and is current.
export async function syncSubscriptionById(stripe, subscriptionId) {
  let sub;
  try { sub = await stripe.subscriptions.retrieve(subscriptionId, {}, WEBHOOK_STRIPE_CALL); }
  catch (err) {
    if (err?.code === 'resource_missing') return 'not_found_at_stripe';
    throw err;
  }
  return syncSubscription(sub);
}

export async function syncSubscription(sub) {
  const customerId = idOf(sub.customer);
  const tenantId = await tenantForCustomer(customerId);
  // An account that was erased, or a customer made outside this app: recorded on the
  // event, nothing else written.
  if (!tenantId) return 'unknown_customer';
  const f = subscriptionFields(sub);
  // The plan, and its version, are what the price sells (billing.stripe_price), never what
  // metadata says. Each price belongs to one version: the customer keeps the version they
  // bought until their price changes.
  const link = await linkOfPrice(f.priceId);
  // A price we do not know would leave a paying customer with no plan. Fail, so the
  // event is kept with the error and retried after the price is linked.
  if (!link?.plan_version_id) throw new Error(`unknown_price ${f.priceId ?? '(none)'}`);
  await q(
    `INSERT INTO billing.subscription
       (tenant_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, plan_key,
        status, quantity, current_period_start, current_period_end, cancel_at_period_end,
        canceled_at, trial_end, metadata, plan_version_id, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14, now())
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET
       stripe_price_id = EXCLUDED.stripe_price_id, plan_key = EXCLUDED.plan_key,
       plan_version_id = EXCLUDED.plan_version_id,
       status = EXCLUDED.status, quantity = EXCLUDED.quantity,
       current_period_start = EXCLUDED.current_period_start,
       current_period_end = EXCLUDED.current_period_end,
       cancel_at_period_end = EXCLUDED.cancel_at_period_end,
       canceled_at = EXCLUDED.canceled_at, trial_end = EXCLUDED.trial_end, updated_at = now()
     WHERE billing.subscription.tenant_id = EXCLUDED.tenant_id`,
    [tenantId, customerId, sub.id, f.priceId, link.plan_key, sub.status, f.quantity,
     f.periodStart, f.periodEnd, f.cancelAtPeriodEnd, f.canceledAt, f.trialEnd,
     JSON.stringify(sub.metadata ?? {}), link.plan_version_id]);
  // A second live subscription for one account bills it twice. The checkout guard should
  // make this impossible; if it happens anyway (a subscription made in the dashboard, a
  // race), it is kept as it is at Stripe, recorded on the event and logged for staff.
  // Cancelling or refunding is left to a person (docs/core/pay-foundation.md).
  if (LIVE_STATUSES.includes(sub.status)) {
    const others = await q(
      `SELECT count(*)::int AS n FROM billing.subscription
        WHERE tenant_id = $1 AND stripe_subscription_id <> $2 AND status = ANY($3)`,
      [tenantId, sub.id, LIVE_STATUSES]);
    if (others.rows[0].n > 0) {
      console.error('[billing] account', tenantId, 'has more than one live subscription; newest', sub.id);
      return 'duplicate_subscription';
    }
  }
  return 'synced';
}

// Invoices too are read again from Stripe: an older invoice.finalized arriving after
// invoice.paid must not show a paid invoice as open.
export async function syncInvoiceById(stripe, invoiceId) {
  let inv;
  try { inv = await stripe.invoices.retrieve(invoiceId, {}, WEBHOOK_STRIPE_CALL); }
  catch (err) {
    if (err?.code === 'resource_missing') return 'not_found_at_stripe';
    throw err;
  }
  return syncInvoice(inv);
}

export async function syncInvoice(inv) {
  const customerId = idOf(inv.customer);
  const tenantId = await tenantForCustomer(customerId);
  if (!tenantId) return 'unknown_customer';
  await q(
    `INSERT INTO billing.invoice
       (tenant_id, stripe_invoice_id, stripe_customer_id, number, status,
        amount_due, amount_paid, currency, hosted_invoice_url, invoice_pdf,
        period_start, period_end)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (stripe_invoice_id) DO UPDATE SET
       status = EXCLUDED.status, amount_due = EXCLUDED.amount_due,
       amount_paid = EXCLUDED.amount_paid, hosted_invoice_url = EXCLUDED.hosted_invoice_url,
       invoice_pdf = EXCLUDED.invoice_pdf
     WHERE billing.invoice.tenant_id = EXCLUDED.tenant_id`,
    [tenantId, inv.id, customerId, inv.number, inv.status,
     inv.amount_due, inv.amount_paid, inv.currency,
     inv.hosted_invoice_url, inv.invoice_pdf,
     toDate(inv.period_start), toDate(inv.period_end)]);
  return 'synced';
}

// ---- quantity follows the account --------------------------------------------------
// A per-acre or per-farm subscription is billed for what the account has; a Pro one for
// the acre band its zones fall in. The owner's rule of 2026-12-21 (billing/proration.mjs,
// docs/core/pay-proration.md): more than this period was ever billed at is charged now,
// pro-rata, on an invoice Stripe collects at once; less waits for the renewal and is
// written then with no proration, so nothing is ever credited. Runs after every
// subscription sync, before each renewal (invoice.upcoming, renewal: true) and once a day
// (startQuantityWorker). Safe to run again: it only writes when something differs, and a
// charge carries an idempotency key. Returns an outcome for the webhook record.

const unix = (iso) => Math.floor(Date.parse(iso) / 1000);

// What the account should be billed at against what the subscription bills now, or null
// when the app has nothing to do with this subscription (unknown price or customer, a
// second live subscription left for staff, a plan shape this code cannot sell).
export async function quantityState(sub) {
  const item = sub.items?.data?.[0];
  const link = await linkOfPrice(item?.price?.id);
  if (!link?.plan_version_id || !item) return null;
  const tenantId = await tenantForCustomer(idOf(sub.customer));
  if (!tenantId) return null;
  // A second live subscription for the account is left as it is for staff to sort out
  // (syncSubscription records it as duplicate_subscription).
  const { rows: [dup] } = await q(
    `SELECT 1 AS x FROM billing.subscription WHERE tenant_id = $1 AND stripe_subscription_id <> $2 AND status = ANY($3) LIMIT 1`,
    [tenantId, sub.id, LIVE_STATUSES]);
  if (dup) return null;
  let slots;
  try { slots = planSlots(link.plan_price); } catch { return null; }
  const want = wantedItem(slots, link.slot, await usageOf(tenantId));
  const links = await linksOf({ kind: 'plan', row: { id: link.plan_version_id } });
  const price = links[want.slot]?.stripe_price_id;
  if (!price) return null;
  const f = subscriptionFields(sub);
  return { tenantId, item, link, slots, links, want, price, f,
    same: price === item.price.id && want.quantity === item.quantity,
    itemCents: costOf(slots, link.slot, item.quantity), wantCents: costOf(slots, want.slot, want.quantity) };
}

// The most this period has been billed at, raised to `cents` if that is more. Whatever
// the subscription item has been seen to bill this period was paid for this period (at
// the renewal, or by a pro-rata charge), so it counts.
export async function raisePeak(subId, st, priceId, quantity, cents) {
  await q(
    `INSERT INTO billing.quantity_peak (stripe_subscription_id, period_start, tenant_id, stripe_price_id, quantity, peak_cents)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (stripe_subscription_id, period_start) DO UPDATE SET
       stripe_price_id = EXCLUDED.stripe_price_id, quantity = EXCLUDED.quantity, peak_cents = EXCLUDED.peak_cents, updated_at = now()
     WHERE billing.quantity_peak.peak_cents < EXCLUDED.peak_cents`,
    [subId, st.f.periodStart, st.tenantId, priceId, quantity, cents]);
  const { rows: [r] } = await q(
    `SELECT stripe_price_id, quantity, peak_cents::float8 AS peak_cents FROM billing.quantity_peak
      WHERE stripe_subscription_id = $1 AND period_start = $2`, [subId, st.f.periodStart]);
  return r;
}

// What a plan switch waiting for the renewal should start at, for the land or supplier
// farms the account has now: the same plan version as the switch's price (`priceId`), with
// the quantity or Pro band worked out again. Only a price linked to that approved version
// is ever used. → { priceId, quantity, interval, slot } or null.
export async function switchTarget(priceId, tenantId) {
  const link = await linkOfPrice(priceId);
  if (!link?.plan_version_id) return null;
  let slots;
  try { slots = planSlots(link.plan_price); } catch { return null; }
  const want = wantedItem(slots, link.slot, await usageOf(tenantId));
  const s = slots.find((x) => x.slot === want.slot);
  const links = await linksOf({ kind: 'plan', row: { id: link.plan_version_id } });
  const price = links[want.slot]?.stripe_price_id;
  return price && s ? { priceId: price, quantity: want.quantity, interval: s.interval, slot: s } : null;
}

// A switch to a cheaper plan waits in a Stripe subscription schedule this app made
// (billing.plan_switch). 'pending': it has not started; the subscription is left as it
// is until then. 'released': it has started (or the schedule is over), so the schedule is
// let go and the subscription follows the account again. 'foreign': a schedule this app
// did not make (staff's): left alone.
async function scheduleState(stripe, sub, opts) {
  const id = idOf(sub.schedule);
  if (!id) return { state: 'released' };
  const { rows: [mine] } = await q('SELECT * FROM billing.plan_switch WHERE stripe_schedule_id = $1', [id]);
  if (!mine) return { state: 'foreign' };
  const sch = await stripe.subscriptionSchedules.retrieve(id, {}, opts);
  const last = sch.phases?.at(-1);
  const started = !['active', 'not_started'].includes(sch.status)
    || (sch.current_phase && last && sch.current_phase.start_date >= last.start_date);
  if (!started) return { state: 'pending', sch, mine };
  if (['active', 'not_started'].includes(sch.status)) {
    await stripe.subscriptionSchedules.release(id, {}, { ...opts, idempotencyKey: `release:${id}` });
  }
  await q(`UPDATE billing.plan_switch SET status = 'done', updated_at = now() WHERE stripe_schedule_id = $1 AND status = 'scheduled'`, [id]);
  return { state: 'released' };
}
export async function settleSchedule(stripe, sub, opts = WEBHOOK_STRIPE_CALL) {
  return (await scheduleState(stripe, sub, opts)).state;
}

// While a switch waits, the account's land or supplier farms may change. The new plan's
// phase is kept at what the account has, so the renewal invoice charges that: land removed
// meanwhile is not billed for the whole next period, land added is billed from the switch.
// Written with proration none (the phase starts at the period end; nothing is charged or
// credited now). Runs on every subscription event, before the renewal (invoice.upcoming)
// and in the daily pass. → 'switch_updated', or 'change_scheduled' when nothing differs.
async function followSwitch(stripe, sch, mine, opts) {
  if (mine.status !== 'scheduled') return 'change_scheduled';
  const next = sch.phases?.at(-1);
  const item = next?.items?.[0];
  if (!item) return 'change_scheduled';
  const t = await switchTarget(idOf(item.price), mine.tenant_id);
  if (!t || (t.priceId === idOf(item.price) && t.quantity === (item.quantity ?? 1))) return 'change_scheduled';
  const phases = renewalPhases(sch, t);
  // Setting the phases twice gives the same result: no key needed.
  await stripe.subscriptionSchedules.update(sch.id, { phases, proration_behavior: 'none', end_behavior: 'release' }, opts);
  await q(`UPDATE billing.plan_switch SET stripe_price_id = $2, quantity = $3, updated_at = now()
            WHERE stripe_schedule_id = $1 AND status = 'scheduled'`, [sch.id, t.priceId, t.quantity]);
  return 'switch_updated';
}

export async function refreshQuantity(stripe, subscriptionId, opts = WEBHOOK_STRIPE_CALL, { renewal = false } = {}) {
  let sub;
  try { sub = await stripe.subscriptions.retrieve(subscriptionId, {}, opts); }
  catch (err) { if (err?.code === 'resource_missing') return 'not_found_at_stripe'; throw err; }
  if (!LIVE_STATUSES.includes(sub.status) || sub.cancel_at_period_end) return undefined;
  if (sub.schedule) {
    const s = await scheduleState(stripe, sub, opts);
    if (s.state === 'pending') return followSwitch(stripe, s.sch, s.mine, opts);
    if (s.state === 'foreign') return undefined;
  }
  // A switch to a dearer plan waiting for its payment: Stripe applies it once paid.
  if (sub.pending_update) return undefined;
  const st = await quantityState(sub);
  if (!st || st.same || !st.f.periodStart || st.itemCents == null || st.wantCents == null) return undefined;
  const peak = await raisePeak(sub.id, st, st.item.price.id, st.item.quantity, st.itemCents);
  let { step, restore } = quantityStep({ itemCents: st.itemCents, peakCents: peak?.peak_cents ?? null, wantCents: st.wantCents,
    renewal: renewal || inRenewalWindow(st.f.periodEnd) });
  if (step === 'wait') return 'decrease_waits_for_renewal';
  // The price paid at the peak must still be one of this plan's: otherwise the charge
  // cannot start from it, and nothing is charged (the customer's favour, never twice).
  const peakSlot = restore ? Object.values(st.links).find((l) => l.stripe_price_id === peak.stripe_price_id) : null;
  if (restore && !peakSlot) step = 'set';
  const item = (price, quantity) => [{ id: st.item.id, price, quantity }];
  if (step === 'set') {
    await stripe.subscriptions.update(sub.id, { items: item(st.price, st.want.quantity), proration_behavior: 'none' }, opts);
    return 'quantity_updated';
  }
  const period = unix(st.f.periodStart);
  if (restore) {
    await stripe.subscriptions.update(sub.id, { items: item(peak.stripe_price_id, peak.quantity), proration_behavior: 'none' },
      { ...opts, idempotencyKey: `quantity-restore:${sub.id}:${period}:${peak.stripe_price_id}x${peak.quantity}` });
  }
  // Stripe prorates from what the item bills now to the new amount, for the rest of the
  // period, and invoices it at once (always_invoice). The key: a retry is the same charge.
  await stripe.subscriptions.update(sub.id, { items: item(st.price, st.want.quantity), proration_behavior: 'always_invoice' },
    { ...opts, idempotencyKey: `quantity:${sub.id}:${period}:${st.price}x${st.want.quantity}` });
  await raisePeak(sub.id, st, st.price, st.want.quantity, st.wantCents);
  return 'quantity_charged';
}

// Every live subscription billed by acres or farms (or with a plan switch waiting), once
// a day. One that fails does not stop the rest.
export async function refreshAllQuantities() {
  const stripe = await getStripe();
  if (!stripe) return 0;
  const { rows } = await q(
    `SELECT s.stripe_subscription_id AS id FROM billing.subscription s
       JOIN billing.stripe_price p ON p.stripe_price_id = s.stripe_price_id
      WHERE s.status = ANY($1) AND NOT s.cancel_at_period_end
        AND (p.shape <> 'flat' OR EXISTS (SELECT 1 FROM billing.plan_switch w
                                           WHERE w.stripe_subscription_id = s.stripe_subscription_id AND w.status = 'scheduled'))`, [LIVE_STATUSES]);
  let changed = 0;
  for (const r of rows) {
    try { if (['quantity_updated', 'quantity_charged', 'switch_updated'].includes(await refreshQuantity(stripe, r.id, { timeout: 10_000 }))) changed += 1; }
    catch (err) { console.error('[billing] quantity refresh failed for', r.id, ':', err?.message ?? err); }
  }
  return changed;
}

// The daily pass is claimed in the database (platform.setting 'billing_quantity_pass'),
// so however many API processes run, and however often they restart, it runs about once
// a day: each process looks every hour, from ten minutes after it starts, and only the
// one that moves the date on runs it. No connection is held while Stripe is called.
export async function claimDailyPass() {
  const { rows } = await q(
    `INSERT INTO platform.setting (key, value) VALUES ('billing_quantity_pass', jsonb_build_object('at', now()))
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
      WHERE (platform.setting.value->>'at')::timestamptz < now() - interval '23 hours'
     RETURNING key`);
  return rows.length > 0;
}

export function startQuantityWorker() {
  if (!process.env.STRIPE_SECRET_KEY) return;
  repeat('billing-quantity', async () => {
    if (!(await claimDailyPass())) return;
    const n = await refreshAllQuantities();
    if (n) console.log(`[billing] ${n} subscription quantit${n === 1 ? 'y' : 'ies'} brought up to date`);
  }, 3600_000, { firstInMs: 10 * 60_000 });
}
