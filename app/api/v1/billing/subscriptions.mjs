// =============================================================================
// billing/subscriptions.mjs — account billing endpoints (self-serve Stripe).
// -----------------------------------------------------------------------------
//   GET  /billing/plans           public plan catalog (auth'd)
//   GET  /billing/subscription    the tenant's current subscription + status
//   GET  /billing/invoices        the tenant's invoices (mirrored from Stripe)
//   POST /billing/checkout        {plan_key} → hosted Stripe Checkout URL
//   POST /billing/portal          → hosted Stripe Customer Portal URL
// Reads: any authenticated tenant user. Mutations (checkout/portal): an owner of
// this account (account:owner or billing.manage). Staff never pay for a customer.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { priceIdFor } from './plans.mjs';
import { sellablePlans } from '../platform/catalogue.mjs';
import { getStripe, stripeConfigured, createCheckoutSession, createPortalSession } from './stripe.mjs';
import { mayPay, blocksNewCheckout } from './rules.mjs';

const canManageBilling = (req) => mayPay(req.user, req.tenant?.id);
const notConfigured = (res) =>
  send(res, 503, { success: false, error: 'stripe_not_configured',
    detail: 'Set STRIPE_SECRET_KEY (and STRIPE_PRICE_* + STRIPE_WEBHOOK_SECRET) and run `npm install stripe`.' });

// GET /billing/plans
export async function plans(req, res) {
  const rows = await sellablePlans({ includeDrafts: true });
  ok(res, { configured: stripeConfigured(),
    plans: rows.map((p) => ({ ...p, purchasable: p.status === 'approved' && !!priceIdFor(p.key) })) });
}

// GET /billing/subscription
export async function current(req, res) {
  const data = await withTenantConn(req, async (c) => {
    const sub = await c.query(
      `SELECT plan_key, status, quantity, current_period_start, current_period_end,
              cancel_at_period_end, canceled_at, trial_end, stripe_subscription_id
         FROM billing.subscription
        WHERE tenant_id = $1
        -- The live one first (as plan_for); then one that still exists at Stripe and
        -- blocks checkout (unpaid, paused), so the screen explains it; then the newest.
        ORDER BY (status IN ('active','trialing','past_due')) DESC,
                 (status NOT IN ('canceled','incomplete','incomplete_expired')) DESC,
                 created_at DESC LIMIT 1`, [req.tenant.id]);
    const cust = await c.query('SELECT stripe_customer_id, email FROM billing.customer WHERE tenant_id = $1', [req.tenant.id]);
    const all = await c.query('SELECT status FROM billing.subscription WHERE tenant_id = $1', [req.tenant.id]);
    return { subscription: sub.rows[0] ?? null, customer: cust.rows[0] ?? null,
      blocksCheckout: all.rows.some((r) => blocksNewCheckout(r.status)) };
  });
  const active = data.subscription && ['active', 'trialing', 'past_due'].includes(data.subscription.status);
  ok(res, {
    configured: stripeConfigured(),
    hasCustomer: !!data.customer,
    subscription: data.subscription,
    activePlanKey: active ? data.subscription.plan_key : null,
    // The same rule checkout uses: true while a subscription still exists at Stripe
    // (including unpaid or paused ones, which give no plan). The screen then offers
    // Manage billing, not Subscribe.
    blocksCheckout: data.blocksCheckout,
    canManage: canManageBilling(req),
  });
}

// GET /billing/invoices
export async function invoices(req, res) {
  const rows = await withTenantConn(req, async (c) => {
    const r = await c.query(
      `SELECT stripe_invoice_id, number, status, amount_due, amount_paid, currency,
              hosted_invoice_url, invoice_pdf, period_start, period_end, created_at
         FROM billing.invoice
        WHERE tenant_id = $1
        ORDER BY created_at DESC LIMIT 100`, [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}

// POST /billing/checkout  {plan_key}
export async function checkout(req, res) {
  if (!canManageBilling(req)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (!stripeConfigured()) return notConfigured(res);
  const stripe = await getStripe();
  if (!stripe) return notConfigured(res);

  const body = (await readBody(req)) || {};
  if (typeof body.plan_key !== 'string' || body.plan_key.length > 40) return badReq(res, 'plan_key_invalid');
  const planKey = body.plan_key.trim();
  // Only an approved plan can be sold.
  const plan = (await sellablePlans()).find((p) => p.key === planKey);
  if (!plan) return badReq(res, 'plan_not_for_sale');
  const priceId = priceIdFor(planKey);
  if (!priceId) return send(res, 503, { success: false, error: 'plan_price_not_configured' });
  // One subscription per account: a second would bill twice. Plan changes go
  // through the billing portal. This is the quick check on what we already know;
  // createCheckoutSession asks Stripe too, which knows of subscriptions whose
  // webhook has not arrived (or failed).
  const subs = await withTenantConn(req, (c) => c.query(
    'SELECT status FROM billing.subscription WHERE tenant_id = $1', [req.tenant.id]));
  if (subs.rows.some((r) => blocksNewCheckout(r.status))) {
    return send(res, 409, { success: false, error: 'already_subscribed' });
  }

  try {
    const made = await createCheckoutSession(req, stripe, { priceId, planKey });
    if (made.blocked) return send(res, 409, { success: false, error: 'already_subscribed' });
    const { session } = made;
    recordAudit({ req, action: 'billing.checkout.start', resource: 'billing.subscription', resourceId: null, payload: { plan_key: planKey } });
    ok(res, { url: session.url, id: session.id });
  } catch (err) {
    // Stripe's own message stays in the server log; the screen words 'stripe_error' itself.
    console.error('[billing] checkout error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}

// POST /billing/portal
export async function portal(req, res) {
  if (!canManageBilling(req)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (!stripeConfigured()) return notConfigured(res);
  const stripe = await getStripe();
  if (!stripe) return notConfigured(res);
  try {
    const session = await createPortalSession(req, stripe);
    recordAudit({ req, action: 'billing.portal.open', resource: 'billing.customer', resourceId: null, payload: {} });
    ok(res, { url: session.url });
  } catch (err) {
    console.error('[billing] portal error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}
