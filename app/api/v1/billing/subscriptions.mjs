// =============================================================================
// billing/subscriptions.mjs — account billing endpoints (self-serve Stripe).
// -----------------------------------------------------------------------------
//   GET  /billing/plans           the plans, with what THIS account would pay and why
//   GET  /billing/subscription    the tenant's current subscription + status
//   GET  /billing/invoices        the tenant's invoices (from Stripe; our copy if it fails)
//   POST /billing/checkout        {plan_key, interval?} → hosted Stripe Checkout URL
//   POST /billing/portal          → hosted Stripe Customer Portal URL
//   POST /billing/change-plan     {plan_key, interval?, confirm?} → what a switch to that
//                                 plan would charge now or when it starts; with confirm,
//                                 makes it (docs/core/pay-proration.md)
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
import { planChange, applyChange, quantityOutlook, STRIPE_CALL } from './plan-change.mjs';
import { decodeQuote } from './proration.mjs';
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
              cancel_at_period_end, canceled_at, trial_end, stripe_subscription_id,
              (SELECT p.billing_interval FROM billing.stripe_price p WHERE p.stripe_price_id = billing.subscription.stripe_price_id) AS billing_interval
         FROM billing.subscription
        WHERE tenant_id = $1
        -- The live one first (as plan_for); then one that still exists at Stripe and
        -- blocks checkout (unpaid, paused), so the screen explains it; then the newest.
        ORDER BY (status IN ('active','trialing','past_due')) DESC,
                 (status NOT IN ('canceled','incomplete','incomplete_expired')) DESC,
                 created_at DESC LIMIT 1`, [req.tenant.id]);
    const cust = await c.query('SELECT stripe_customer_id, email FROM billing.customer WHERE tenant_id = $1', [req.tenant.id]);
    const all = await c.query('SELECT status FROM billing.subscription WHERE tenant_id = $1', [req.tenant.id]);
    // A switch to a cheaper plan waiting for the renewal (billing/plan-change.mjs).
    const sw = await c.query(
      `SELECT w.plan_key, w.takes_effect FROM billing.plan_switch w
         JOIN billing.subscription s ON s.stripe_subscription_id = w.stripe_subscription_id AND s.tenant_id = w.tenant_id
        WHERE w.tenant_id = $1 AND w.status = 'scheduled' AND s.status IN ('active','trialing','past_due')
        ORDER BY w.created_at DESC LIMIT 1`, [req.tenant.id]);
    return { subscription: sub.rows[0] ?? null, customer: cust.rows[0] ?? null,
      blocksCheckout: all.rows.some((r) => blocksNewCheckout(r.status)), pendingSwitch: sw.rows[0] ?? null };
  });
  const active = data.subscription && ['active', 'trialing', 'past_due'].includes(data.subscription.status);
  // What a change of land or supplier farms will do (charged now, or from the renewal):
  // only for the people who may pay, and not for someone limited to one supplier (it
  // would tell them the whole account's size).
  const outlook = active && canManageBilling(req) && !scopeOf(req) ? await outlookFor(req, data.subscription.stripe_subscription_id) : null;
  ok(res, {
    pendingSwitch: data.pendingSwitch,
    outlook,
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

// Asked of Stripe (the subscription, and an invoice preview only when more land would be
// charged), and kept a minute per account, so reloading the screen (or asking in a loop)
// does not use up the platform's Stripe request allowance, which webhooks and checkouts
// share. The answer is kept against what it depends on, read from our own tables: the
// subscription as last synced, what was paid this period (raised by every pro-rata charge),
// a waiting plan switch, and the account's land and supplier farms. When any of these
// changes, Stripe is asked again, so a charge once made is never shown as still to come.
// If Stripe does not answer, the last good answer for the same state is shown; otherwise
// no outlook (never an error). Only owners' billing screens ask.
const OUTLOOK_CACHE_MS = 60_000;
const outlookCache = new Map();   // tenant id → { at, key, value }
export const forgetOutlook = (tenantId) => outlookCache.delete(tenantId);
async function outlookFor(req, subId) {
  const stripe = stripeConfigured() ? await getStripe() : null;
  if (!stripe || !subId) return null;
  const tenantId = req.tenant.id;
  // Our own tables, on the platform connection (billing.quantity_peak is not readable by
  // the customer's), always filtered by the account from the session.
  const { rows: [st] } = await q(
    `SELECT s.stripe_price_id, s.quantity, s.status, s.cancel_at_period_end, s.current_period_start, s.updated_at,
            (SELECT p.peak_cents FROM billing.quantity_peak p
              WHERE p.stripe_subscription_id = s.stripe_subscription_id AND p.period_start = s.current_period_start)::text AS peak,
            (SELECT string_agg(w.status || ':' || w.stripe_price_id || 'x' || w.quantity, ',' ORDER BY w.created_at)
               FROM billing.plan_switch w WHERE w.stripe_subscription_id = s.stripe_subscription_id) AS switches
       FROM billing.subscription s WHERE s.stripe_subscription_id = $1 AND s.tenant_id = $2`, [subId, tenantId]);
  const usage = await usageFor(req);
  const key = JSON.stringify([subId, st ?? null, Math.round(usage.acres ?? 0), usage.supplierFarms ?? 0]);
  const kept = outlookCache.get(tenantId);
  if (kept && kept.key === key && Date.now() - kept.at < OUTLOOK_CACHE_MS) return kept.value;
  try {
    const value = await quantityOutlook(stripe, await stripe.subscriptions.retrieve(subId, {}, { timeout: 5_000, maxNetworkRetries: 0 }),
      { timeout: 5_000, maxNetworkRetries: 0 });
    if (outlookCache.size > 5000) outlookCache.clear();
    outlookCache.set(tenantId, { at: Date.now(), key, value });
    return value;
  } catch (err) {
    console.error('[billing] outlook from Stripe failed:', err?.message ?? err);
    return kept && kept.key === key ? kept.value : null;
  }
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

// POST /billing/change-plan {plan_key, interval?, confirm?}
// Switching plans is done here, not in the portal (its plan list is off), because only the
// app knows the right quantity (acres, supplier farms) and Pro band for the new plan.
// The owner's rule of 2026-12-21 (billing/plan-change.mjs, docs/core/pay-proration.md):
//   without `confirm`: a preview, nothing changed. { kind: 'now', charge, quote,
//     periodRestarts } (a dearer plan: what Stripe will charge now, pro-rata, with tax; on
//     another renewal schedule a new period starts today, periodRestarts true),
//     { kind: 'at_renewal', takesEffect, quote } (cheaper: from the renewal, nothing
//     charged or credited), or { kind: 'keep', quote } (back to the current plan: the
//     switch waiting for the renewal is dropped).
//   with `confirm: <quote>`: makes exactly that change, or 409 change_differs when anything
//     changed since (the screen shows the new preview).
// Owner of this account only. At most CHANGE_PLAN_PER_MINUTE requests a minute per account
// (each asks Stripe; the allowance is shared with webhooks and checkouts): 429 above that.
// The count is kept by each API process.
export const CHANGE_PLAN_PER_MINUTE = 30;
const changeCalls = new Map();   // tenant id → { start, n }
function overChangeLimit(tenantId, nowMs = Date.now()) {
  const w = changeCalls.get(tenantId);
  if (!w || nowMs - w.start >= 60_000) {
    if (changeCalls.size > 5000) changeCalls.clear();
    changeCalls.set(tenantId, { start: nowMs, n: 1 });
    return false;
  }
  w.n += 1;
  return w.n > CHANGE_PLAN_PER_MINUTE;
}
export async function changePlan(req, res) {
  // Someone limited to one supplier's farms sees list prices only (GET /billing/plans): a
  // preview here would tell them the whole account's acres and farms.
  if (!canManageBilling(req) || scopeOf(req)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (overChangeLimit(req.tenant.id)) return send(res, 429, { success: false, error: 'too_many_requests' });
  if (!stripeConfigured()) return notConfigured(res);
  const stripe = await getStripe();
  if (!stripe) return notConfigured(res);

  const body = (await readBody(req)) || {};
  if (typeof body.plan_key !== 'string' || body.plan_key.length > 40) return badReq(res, 'plan_key_invalid');
  if (body.interval !== undefined && body.interval !== 'month' && body.interval !== 'year') return badReq(res, 'interval_invalid');
  let confirm = null;
  if (body.confirm !== undefined) {
    confirm = decodeQuote(body.confirm);
    if (!confirm) return badReq(res, 'confirm_invalid');
    if (confirm.expired) return send(res, 409, { success: false, error: 'quote_expired' });
  }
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
  const target = { priceId: sale.links[quoted.slot].stripe_price_id, quantity: quoted.quantity,
    interval: quoted.interval, totalCents: quoted.totalCents };

  try {
    let sub;
    try { sub = await stripe.subscriptions.retrieve(live[0].id, {}, STRIPE_CALL); }
    catch (err) { if (err?.code === 'resource_missing') return send(res, 409, { success: false, error: 'no_subscription_to_change' }); throw err; }
    if (!['active', 'trialing'].includes(sub.status)) return send(res, 409, { success: false, error: 'no_subscription_to_change' });
    if (sub.cancel_at_period_end) return send(res, 409, { success: false, error: 'subscription_ending' });
    // One item per subscription is all the app sells.
    if ((sub.items?.data ?? []).length !== 1) return send(res, 409, { success: false, error: 'subscription_needs_staff' });

    if (!confirm) {
      const p = await planChange(stripe, sub, target, { tenantId: req.tenant.id });
      if (p.error) return send(res, 409, { success: false, error: p.error });
      return ok(res, { plan_key: planKey, interval: quoted.interval, quantity: quoted.quantity, ...p });
    }
    const r = await applyChange(stripe, sub, target, confirm, { tenantId: req.tenant.id, planKey });
    forgetOutlook(req.tenant.id);
    if (r.error) return send(res, r.error === 'confirm_invalid' ? 400 : 409, { success: false, error: r.error });
    recordAudit({ req, action: r.done === 'scheduled' ? 'billing.plan.change_scheduled' : r.done === 'kept' ? 'billing.plan.change_dropped'
      : 'billing.plan.changed', resource: 'billing.subscription', resourceId: null,
      payload: { plan_key: planKey, version: sale.version.version, slot: quoted.slot, quantity: quoted.quantity, outcome: r.done,
        charged_cents: r.charge?.totalCents ?? null, takes_effect: r.takesEffect ?? null } });
    ok(res, { plan_key: planKey, ...r });
  } catch (err) {
    if (confirm) forgetOutlook(req.tenant.id);
    console.error('[billing] plan change error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}
