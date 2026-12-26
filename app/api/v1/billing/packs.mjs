// billing/packs.mjs: buying credit packs.
//   GET  /billing/packs            the packs on sale, with their price and when bought credits expire
//   POST /billing/packs/checkout   {pack_id} → a one-time Stripe Checkout for an approved pack
// Only packs the owner approved are sold, each through its own Stripe price, checked with
// Stripe when it was approved (platform/admin.mjs). The credits arrive through the webhook
// (`events` below), once, and expire 12 months after the purchase (decision 6).
// Packs are sold only to accounts whose plan charges credits: on a draft plan or a trial
// nothing is charged, so a pack would buy nothing.
import { q, withTenantConn } from '../db/pool.mjs';
import { ok, badReq, send, readBody } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { UUID_RE } from '../farm/gate.mjs';
import { planFor } from '../platform/catalogue.mjs';
import { mayPay, WEBHOOK_STRIPE_CALL } from './rules.mjs';
import { PACK_VALID_MONTHS } from './pricing.mjs';
import { linkOfPrice } from './plans.mjs';
import { getStripe, stripeConfigured, createPackCheckout, tenantForCustomer } from './stripe.mjs';
import { grantPack } from './credits.mjs';

const charging = (plan) => plan?.status === 'approved' || plan?.status === 'superseded';

// Approved packs with a linked price.
const onSale = async () => (await q(
  `SELECT k.id, k.name, k.credits, k.usd::float8 AS usd, s.stripe_price_id
     FROM platform.credit_pack k JOIN billing.stripe_price s ON s.pack_id = k.id
    WHERE k.status = 'approved' ORDER BY k.sort, k.credits`)).rows;

// GET /billing/packs
export async function list(req, res) {
  const plan = await withTenantConn(req, (c) => planFor(c, req.tenant.id));
  const { rows: [{ until }] } = await q(`SELECT now() + make_interval(months => $1) AS until`, [PACK_VALID_MONTHS]);
  ok(res, {
    configured: stripeConfigured(),
    // Whether this account's plan charges credits, so a pack is any use to it.
    charging: charging(plan),
    validMonths: PACK_VALID_MONTHS,
    expiresIfBoughtToday: until,
    packs: (await onSale()).map(({ stripe_price_id: _, ...p }) => p),
  });
}

// POST /billing/packs/checkout {pack_id}
// Buying: an owner of this account only, never staff (tests/integration/billing-stripe.test.mjs).
export async function checkout(req, res) {
  if (!mayPay(req.user, req.tenant?.id)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  if (!stripeConfigured()) return send(res, 503, { success: false, error: 'stripe_not_configured' });
  const stripe = await getStripe();
  if (!stripe) return send(res, 503, { success: false, error: 'stripe_not_configured' });
  const body = (await readBody(req)) || {};
  if (typeof body.pack_id !== 'string' || !UUID_RE.test(body.pack_id)) return badReq(res, 'pack_id_invalid');
  const pack = (await onSale()).find((p) => p.id === body.pack_id);
  if (!pack) return badReq(res, 'pack_not_for_sale');
  const { plan, bought } = await withTenantConn(req, async (c) => ({
    plan: await planFor(c, req.tenant.id),
    bought: (await c.query(`SELECT count(*)::int AS n FROM billing.credit_lot WHERE tenant_id = $1 AND source = 'pack'`, [req.tenant.id])).rows[0].n,
  }));
  if (!charging(plan)) return send(res, 409, { success: false, error: 'packs_need_a_paid_plan' });
  try {
    const { session } = await createPackCheckout(req, stripe, { priceId: pack.stripe_price_id, packId: pack.id, bought });
    recordAudit({ req, action: 'billing.pack.checkout', resource: 'platform.credit_pack', resourceId: pack.id, payload: { credits: pack.credits } });
    ok(res, { url: session.url, id: session.id });
  } catch (err) {
    console.error('[billing] pack checkout error:', err?.message ?? err);
    send(res, 502, { success: false, error: 'stripe_error' });
  }
}

// ---- webhook: a paid pack checkout grants its credits, once -------------------------
// The session is read again from Stripe (with its lines): the event's copy may be old.
// The account comes from our record of its Stripe customer, the pack from the price,
// never from metadata. A card payment is paid on completion; a slower method (a bank
// debit) is paid later and arrives as checkout.session.async_payment_succeeded.
async function grantForSession(event, { stripe }) {
  const s0 = event.data.object;
  if (s0?.mode !== 'payment') return undefined;
  let s;
  try { s = await stripe.checkout.sessions.retrieve(s0.id, { expand: ['line_items'] }, WEBHOOK_STRIPE_CALL); }
  catch (err) { if (err?.code === 'resource_missing') return 'not_found_at_stripe'; throw err; }
  const line = s.line_items?.data?.[0];
  const link = await linkOfPrice(line?.price?.id);
  if (!link?.pack_id) {
    // A one-time payment for a price that is not a pack: not ours to handle.
    if (!line?.price?.id) return undefined;
    // A pack price we do not know: the customer paid, so fail and keep the event until
    // it is linked, rather than lose their credits.
    if (s.metadata?.pack_id) throw new Error(`unknown_pack_price ${line.price.id}`);
    return undefined;
  }
  // 'no_payment_required': the whole price was taken off by a promotion code (on by
  // default, decision 7). The checkout is complete and nothing more will come, so the
  // credits are granted now, as for a paid one.
  if (s.status !== 'complete' || !['paid', 'no_payment_required'].includes(s.payment_status)) return 'pack_awaiting_payment';
  const tenantId = await tenantForCustomer(typeof s.customer === 'string' ? s.customer : s.customer?.id);
  if (!tenantId) return 'unknown_customer';
  const quantity = Number.isInteger(line.quantity) && line.quantity > 0 ? line.quantity : 1;
  const granted = await grantPack(tenantId, { ref: `pack:${s.id}`, credits: link.pack_credits * quantity, boughtAt: event.created });
  return granted ? 'pack_granted' : 'pack_already_granted';
}

// Stripe event type → handler (see handlers.mjs).
export const events = {
  'checkout.session.completed': grantForSession,
  'checkout.session.async_payment_succeeded': grantForSession,
};
