// =============================================================================
// billing/subscriptions.mjs — account billing endpoints (self-serve Stripe).
// -----------------------------------------------------------------------------
//   GET  /billing/plans           the plans, with what THIS account would pay and why
//   GET  /billing/subscription    the tenant's current subscription + status
//   GET  /billing/invoices        the tenant's invoices (from Stripe; our copy if it fails)
//   POST /billing/checkout        {plan_key, interval?} → hosted Stripe Checkout URL
//   POST /billing/portal          → hosted Stripe Customer Portal URL
//   POST /billing/change-plan     {plan_key, interval?} → the portal's page confirming a
//                                 switch to that plan, at the price and quantity THIS
//                                 account should pay (the portal itself offers no switch)
// Reads: any authenticated tenant user. Mutations (checkout/portal): an owner of
// this account (account:owner or billing.manage). Staff never pay for a customer.
// =============================================================================

import { withTenantConn, acrossAccount, q } from '../db/pool.mjs';
import { readBody, ok, badReq, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { linksOf, usageOf } from './plans.mjs';
import { planSlots, quote } from './pricing.mjs';
import { sellablePlans } from '../platform/catalogue.mjs';
import { getStripe, stripeConfigured, createCheckoutSession, createPortalSession, portalConfiguration } from './stripe.mjs';
import { mayPay, blocksNewCheckout } from './rules.mjs';
import { scopeOf } from '../farm/supplier-scope.mjs';

const canManageBilling = (req) => mayPay(req.user, req.tenant?.id);
const notConfigured = (res) =>
  send(res, 503, { success: false, error: 'stripe_not_configured',
    detail: 'Set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, and link each plan to its Stripe prices (docs/core/pay-sell.md).' });

// What the account has today (the whole account, whoever asks).
const usageFor = (req) => withTenantConn(req, (c) => acrossAccount(c, () => usageOf(req.tenant.id, c)));

// The approved version of a plan and its linked prices, or null when it is not for sale.
async function onSale(planKey) {
  const { rows: [v] } = await q(`SELECT * FROM platform.plan_version WHERE plan_key = $1 AND status = 'approved'`, [planKey]);
  if (!v) return null;
  let slots;
  try { slots = planSlots(v.price); } catch { return null; }
  if (!slots.length) return null;
  const links = await linksOf({ kind: 'plan', row: v });
  return { version: v, slots, links, linked: slots.every((s) => links[s.slot]) };
}

// Each choice the plan offers this account (monthly or yearly where both exist):
// what it would pay today and why. Prices before tax.
function choicesFor(price, usage) {
  let slots;
  try { slots = planSlots(price); } catch { return []; }
  const intervals = [...new Set(slots.map((s) => s.interval))];
  return intervals.map((i) => quote(slots, usage, i));
}

// GET /billing/plans
// The account's own figures (acres, supplier farms) and what it would pay are for the
// people who may buy. Someone limited to one supplier's farms must not learn the size of
// the rest of the account (docs/14), and someone who cannot buy does not need it: both
// see the list prices only (usage null, no choices).
export async function plans(req, res) {
  const rows = await sellablePlans({ includeDrafts: true });
  const usage = canManageBilling(req) && !scopeOf(req) ? await usageFor(req) : null;
  const out = [];
  for (const p of rows) {
    const sale = p.status === 'approved' ? await onSale(p.key) : null;
    out.push({ ...p, choices: usage ? choicesFor(p.price, usage) : [], purchasable: !!sale?.linked });
  }
  ok(res, { configured: stripeConfigured(),
    usage: usage ? { acres: Math.round(usage.acres), supplierFarms: usage.supplierFarms } : null, plans: out });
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

// GET /billing/invoices: Stripe's own list when it answers, so an invoice whose webhook
// has not arrived is still shown; otherwise the copy the webhook keeps.
// Stripe's list is kept a minute per account, so reloading the screen (or anyone asking
// in a loop) does not use up the platform's Stripe request allowance, which webhooks and
// checkouts share. Within the minute, the same list is answered again.
const INVOICE_CACHE_MS = 60_000;
const invoiceCache = new Map();   // tenant id → { at, rows }
export async function invoices(req, res) {
  const saved = await withTenantConn(req, async (c) => {
    const r = await c.query(
      `SELECT stripe_invoice_id, number, status, amount_due, amount_paid, currency,
              hosted_invoice_url, invoice_pdf, period_start, period_end, created_at
         FROM billing.invoice
        WHERE tenant_id = $1
        ORDER BY created_at DESC LIMIT 100`, [req.tenant.id]);
    const cust = await c.query('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [req.tenant.id]);
    return { rows: r.rows, customer: cust.rows[0]?.stripe_customer_id ?? null };
  });
  const cached = invoiceCache.get(req.tenant.id);
  if (cached && cached.customer === saved.customer && Date.now() - cached.at < INVOICE_CACHE_MS) return ok(res, cached.rows);
  const stripe = saved.customer && stripeConfigured() ? await getStripe() : null;
  if (stripe) {
    try {
      const list = await stripe.invoices.list({ customer: saved.customer, limit: 100 });
      const at = (unix) => (unix ? new Date(unix * 1000).toISOString() : null);
      const rows = list.data.filter((i) => i.status !== 'draft').map((i) => ({
        stripe_invoice_id: i.id, number: i.number ?? null, status: i.status ?? null,
        amount_due: i.amount_due ?? null, amount_paid: i.amount_paid ?? null, currency: i.currency ?? 'usd',
        hosted_invoice_url: i.hosted_invoice_url ?? null, invoice_pdf: i.invoice_pdf ?? null,
        period_start: at(i.period_start), period_end: at(i.period_end), created_at: at(i.created),
      }));
      if (invoiceCache.size > 5000) invoiceCache.clear();
      invoiceCache.set(req.tenant.id, { at: Date.now(), customer: saved.customer, rows });
      return ok(res, rows);
    } catch (err) {
      console.error('[billing] invoice list from Stripe failed, showing our copy:', err?.message ?? err);
    }
  }
  ok(res, saved.rows);
}

// POST /billing/checkout  {plan_key}
export async function checkout(req, res) {
  if (!canManageBilling(req)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (!stripeConfigured()) return notConfigured(res);
  const stripe = await getStripe();
  if (!stripe) return notConfigured(res);

  const body = (await readBody(req)) || {};
  if (typeof body.plan_key !== 'string' || body.plan_key.length > 40) return badReq(res, 'plan_key_invalid');
  if (body.interval !== undefined && body.interval !== 'month' && body.interval !== 'year') return badReq(res, 'interval_invalid');
  const planKey = body.plan_key.trim();
  // Only an approved plan can be sold, and only through its own checked Stripe prices.
  const sale = await onSale(planKey);
  if (!sale) return badReq(res, 'plan_not_for_sale');
  if (!sale.linked) return send(res, 503, { success: false, error: 'plan_price_not_configured' });
  // One subscription per account: a second would bill twice. Plan changes go
  // through the billing portal. This is the quick check on what we already know;
  // createCheckoutSession asks Stripe too, which knows of subscriptions whose
  // webhook has not arrived (or failed).
  const subs = await withTenantConn(req, (c) => c.query(
    'SELECT status FROM billing.subscription WHERE tenant_id = $1', [req.tenant.id]));
  if (subs.rows.some((r) => blocksNewCheckout(r.status))) {
    return send(res, 409, { success: false, error: 'already_subscribed' });
  }
  // The quantity (acres, supplier farms) or band comes from the account, never the body.
  const quoted = quote(sale.slots, await usageFor(req), body.interval ?? null);
  if (quoted.error === 'too_large_for_plan') return send(res, 409, { success: false, error: 'too_large_for_plan' });
  if (quoted.error) return badReq(res, quoted.error);
  const priceId = sale.links[quoted.slot].stripe_price_id;

  try {
    const made = await createCheckoutSession(req, stripe, { priceId, quantity: quoted.quantity, planKey });
    if (made.blocked) return send(res, 409, { success: false, error: 'already_subscribed' });
    const { session } = made;
    recordAudit({ req, action: 'billing.checkout.start', resource: 'billing.subscription', resourceId: null,
      payload: { plan_key: planKey, version: sale.version.version, slot: quoted.slot, quantity: quoted.quantity } });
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
  const configuration = await portalConfiguration();
  if (!configuration) return send(res, 503, { success: false, error: 'portal_not_set_up' });
  try {
    const session = await createPortalSession(req, stripe, configuration);
    recordAudit({ req, action: 'billing.portal.open', resource: 'billing.customer', resourceId: null, payload: {} });
    ok(res, { url: session.url });
  } catch (err) {
    console.error('[billing] portal error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}

// POST /billing/change-plan {plan_key, interval?}
// Switching plans is done here, not in the portal's own plan list, because only the app
// knows the right quantity (acres, supplier farms) and Pro band for the new plan: the
// portal would carry over the old quantity, or let a customer pick a smaller band. The
// change is worked out here and the customer confirms it on Stripe's portal page, which
// shows what will be charged and handles card checks. No proration: the portal
// configuration says none (billing/setup.mjs). Owner of this account only.
export async function changePlan(req, res) {
  if (!canManageBilling(req)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (!stripeConfigured()) return notConfigured(res);
  const stripe = await getStripe();
  if (!stripe) return notConfigured(res);
  const configuration = await portalConfiguration();
  if (!configuration) return send(res, 503, { success: false, error: 'portal_not_set_up' });

  const body = (await readBody(req)) || {};
  if (typeof body.plan_key !== 'string' || body.plan_key.length > 40) return badReq(res, 'plan_key_invalid');
  if (body.interval !== undefined && body.interval !== 'month' && body.interval !== 'year') return badReq(res, 'interval_invalid');
  const planKey = body.plan_key.trim();
  const sale = await onSale(planKey);
  if (!sale) return badReq(res, 'plan_not_for_sale');
  if (!sale.linked) return send(res, 503, { success: false, error: 'plan_price_not_configured' });

  const { rows: live } = await withTenantConn(req, (c) => c.query(
    `SELECT stripe_subscription_id AS id FROM billing.subscription
      WHERE tenant_id = $1 AND status IN ('active', 'trialing') ORDER BY created_at DESC`, [req.tenant.id]));
  if (!live.length) return send(res, 409, { success: false, error: 'no_subscription_to_change' });
  // Two live subscriptions are for staff to sort out (syncSubscription logs them).
  if (live.length > 1) return send(res, 409, { success: false, error: 'subscription_needs_staff' });

  const quoted = quote(sale.slots, await usageFor(req), body.interval ?? null);
  if (quoted.error === 'too_large_for_plan') return send(res, 409, { success: false, error: 'too_large_for_plan' });
  if (quoted.error) return badReq(res, quoted.error);
  const priceId = sale.links[quoted.slot].stripe_price_id;

  try {
    let sub;
    try { sub = await stripe.subscriptions.retrieve(live[0].id); }
    catch (err) { if (err?.code === 'resource_missing') return send(res, 409, { success: false, error: 'no_subscription_to_change' }); throw err; }
    if (!['active', 'trialing'].includes(sub.status)) return send(res, 409, { success: false, error: 'no_subscription_to_change' });
    if (sub.cancel_at_period_end) return send(res, 409, { success: false, error: 'subscription_ending' });
    const items = sub.items?.data ?? [];
    // Stripe's confirm page changes one item, on a subscription with one item.
    if (items.length !== 1) return send(res, 409, { success: false, error: 'subscription_needs_staff' });
    if (items[0].price?.id === priceId && items[0].quantity === quoted.quantity) {
      return send(res, 409, { success: false, error: 'already_on_this_plan' });
    }
    const session = await createPortalSession(req, stripe, configuration, {
      type: 'subscription_update_confirm',
      subscription_update_confirm: { subscription: sub.id, items: [{ id: items[0].id, price: priceId, quantity: quoted.quantity }] },
    });
    recordAudit({ req, action: 'billing.plan.change_start', resource: 'billing.subscription', resourceId: null,
      payload: { plan_key: planKey, version: sale.version.version, slot: quoted.slot, quantity: quoted.quantity } });
    ok(res, { url: session.url });
  } catch (err) {
    console.error('[billing] plan change error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}
