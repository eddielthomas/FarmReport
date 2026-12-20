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
import { planKeyForPrice } from './plans.mjs';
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
// One subscription per account. billing.subscription only learns of a subscription
// once its webhook ran, so Stripe itself is asked: a subscription that still exists
// there refuses the checkout ({ blocked: true }). Open checkout pages for this customer
// are closed first (or reused, if one is for the same price), so two plans chosen one
// after the other can never both be paid.
export async function createCheckoutSession(req, stripe, { priceId, planKey }) {
  const customerId = await ensureCustomer(req, stripe);
  const subs = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
  if (subs.data.some((x) => blocksNewCheckout(x.status))) return { blocked: true };

  const open = (await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 }))
    .data.filter((x) => x.mode === 'subscription');
  const same = open.find((x) => x.metadata?.price_id === priceId);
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
    line_items: [{ price: priceId, quantity: 1 }],
    allow_promotion_codes: promotionCodesAllowed(),
    success_url: (process.env.BILLING_SUCCESS_URL || `${APP_ORIGIN()}/operations.html?billing=success&session_id={CHECKOUT_SESSION_ID}`),
    cancel_url: (process.env.BILLING_CANCEL_URL || `${APP_ORIGIN()}/operations.html?billing=cancelled`),
    subscription_data: { metadata: { tenant_id: req.tenant.id, plan_key: planKey } },
    metadata: { tenant_id: req.tenant.id, plan_key: planKey, price_id: priceId },
  }, { idempotencyKey: checkoutIdempotencyKey(req.tenant.id, priceId, Date.now(), closed) });
  return { session };
}

export async function createPortalSession(req, stripe) {
  const customerId = await ensureCustomer(req, stripe);
  return stripe.billingPortal.sessions.create({
    customer: customerId,
    return_url: `${APP_ORIGIN()}/operations.html?billing=portal`,
  });
}

// ---- sync (mirror Stripe → billing.*) --------------------------------------
// The webhook has no tenant session, so this runs on the platform pool `q`. The
// customer is found from OUR record of which Stripe customer belongs to which account
// (made by ensureCustomer), never from metadata, which anyone with dashboard access
// can edit. Each returns an outcome that webhook.mjs records with the event.
async function tenantForCustomer(customerId) {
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
  // The plan is what the price is for, never what metadata says.
  const planKey = planKeyForPrice(f.priceId);
  // A price we do not know would leave a paying customer with no plan. Fail, so the
  // event is kept with the error and retried after the price settings are fixed.
  if (!planKey) throw new Error(`unknown_price ${f.priceId ?? '(none)'}`);
  await q(
    `INSERT INTO billing.subscription
       (tenant_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, plan_key,
        status, quantity, current_period_start, current_period_end, cancel_at_period_end,
        canceled_at, trial_end, metadata, plan_version_id, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
             (SELECT id FROM platform.plan_version WHERE plan_key = $5 AND status = 'approved'), now())
     ON CONFLICT (stripe_subscription_id) DO UPDATE SET
       stripe_price_id = EXCLUDED.stripe_price_id, plan_key = EXCLUDED.plan_key,
       -- A customer keeps the version they bought until they change plan.
       plan_version_id = CASE WHEN billing.subscription.plan_key IS DISTINCT FROM EXCLUDED.plan_key
                                OR billing.subscription.plan_version_id IS NULL
                              THEN EXCLUDED.plan_version_id ELSE billing.subscription.plan_version_id END,
       status = EXCLUDED.status, quantity = EXCLUDED.quantity,
       current_period_start = EXCLUDED.current_period_start,
       current_period_end = EXCLUDED.current_period_end,
       cancel_at_period_end = EXCLUDED.cancel_at_period_end,
       canceled_at = EXCLUDED.canceled_at, trial_end = EXCLUDED.trial_end, updated_at = now()
     WHERE billing.subscription.tenant_id = EXCLUDED.tenant_id`,
    [tenantId, customerId, sub.id, f.priceId, planKey, sub.status, f.quantity,
     f.periodStart, f.periodEnd, f.cancelAtPeriodEnd, f.canceledAt, f.trialEnd,
     JSON.stringify(sub.metadata ?? {})]);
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
