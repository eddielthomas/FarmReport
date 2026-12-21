// billing/trial-card.mjs: the card check at the start of a trial (owner's decision 2).
//   GET  /billing/trial/card   whether this account's card check is needed and done
//   POST /billing/trial/card   start the check: a Stripe Checkout page in setup mode
// After the page, Stripe sends checkout.session.completed. The handler below reads the
// card's fingerprint from the SetupIntent's payment method, keeps only a keyed hash of it
// (platform.trial_card, 610), and detaches the card, so nothing can be charged and no card
// is kept. One card, one trial for twelve months. Until the check is done, a trial account
// may sign in and look around but not draw zones or run scans: the access rules call
// platform.trial_card_checked(tenant) (610). The rules themselves: trial-card-rules.mjs.
// Notes: docs/core/pay-trial-card.md.
import { randomUUID } from 'node:crypto';
import { q } from '../db/pool.mjs';
import { send, ok } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { mayPay, WEBHOOK_STRIPE_CALL } from './rules.mjs';
import { getStripe, stripeConfigured, ensureCustomer } from './stripe.mjs';
import {
  cardSecret, cardHash, cardVerdict, isTrialCardSession, isCheckoutSessionId, trialCardIdempotencyKey, trialCardStatus,
  TRIAL_CARD_DAILY_PAGES, TRIAL_CARD_WORDS,
} from './trial-card-rules.mjs';

const APP_ORIGIN = () => process.env.APP_ORIGIN || 'http://localhost:5275';
const idOf = (x) => (typeof x === 'string' ? x : x?.id ?? null);
// Can this server run the check? (Stripe, and a secret to key the hash with.) The card step,
// the sign-up page (auth-oidc.mjs config) and the access rules all ask this.
export const cardCheckOn = () => stripeConfigured() && !!cardSecret();

// The plan in force (a subscription, else the account's own plan), as the access rules see it.
const planKeyOf = async (tenantId) =>
  (await q('SELECT plan_key FROM platform.plan_version WHERE id = platform.plan_for($1)', [tenantId])).rows[0]?.plan_key ?? null;
const checkRow = async (tenantId) =>
  (await q('SELECT state, reason, checked_at, updated_at FROM platform.trial_card_check WHERE tenant_id = $1', [tenantId])).rows[0] ?? null;
// For ?session=cs_...: has Stripe's message about that page of this account been handled?
const sessionHandledOf = async (tenantId, sessionId) => {
  if (!isCheckoutSessionId(sessionId)) return null;
  const r = (await q('SELECT handled_at FROM platform.trial_card_page WHERE session_id = $1 AND tenant_id = $2', [sessionId, tenantId])).rows[0];
  return r ? r.handled_at !== null : null;
};

export async function status(req, res) {
  const tenantId = req.tenant.id;
  const sessionId = new URL(req.url, 'http://x').searchParams.get('session');
  const [planKey, row, sessionHandled] = await Promise.all([planKeyOf(tenantId), checkRow(tenantId), sessionHandledOf(tenantId, sessionId)]);
  ok(res, { ...trialCardStatus({ planKey, row, sessionHandled }), configured: cardCheckOn(), canStart: mayPay(req.user, tenantId) });
}

// One start at a time per account in this process: a burst of clicks shares one answer
// (and one Stripe customer, one page) instead of calling Stripe for each.
const inFlight = new Map();

// Buying-side route: an owner of this account only, never staff
// (tests/integration/billing-stripe.test.mjs checks it).
export async function start(req, res) {
  if (!mayPay(req.user, req.tenant?.id)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  const tenantId = req.tenant.id;
  let run = inFlight.get(tenantId);
  if (!run) {
    run = openPage(req).finally(() => inFlight.delete(tenantId));
    inFlight.set(tenantId, run);
  }
  const { code, body } = await run;
  return code === 200 ? ok(res, body) : send(res, code, body);
}

// → { code, body }
async function openPage(req) {
  const tenantId = req.tenant.id;
  const stripe = cardCheckOn() ? await getStripe() : null;
  if (!stripe) return { code: 503, body: { success: false, error: 'card_check_not_configured' } };
  const [planKey, row] = await Promise.all([planKeyOf(tenantId), checkRow(tenantId)]);
  if (planKey !== 'trial') return { code: 409, body: { success: false, error: 'not_on_trial' } };
  if (row?.state === 'checked') return { code: 409, body: { success: false, error: 'already_checked' } };

  try {
    const customer = await ensureCustomer(req, stripe);
    // An open page from a moment ago is reused, so two cards are never in flight at once.
    const open = (await stripe.checkout.sessions.list({ customer, status: 'open', limit: 100 })).data.find(isTrialCardSession);
    if (open) return { code: 200, body: { url: open.url, id: open.id } };
    // A new page: at most TRIAL_CARD_DAILY_PAGES a day for one account.
    const today = (await q(`SELECT count(*)::int AS n FROM platform.trial_card_page
                             WHERE tenant_id = $1 AND created_at > now() - interval '1 day'`, [tenantId])).rows[0].n;
    if (today >= TRIAL_CARD_DAILY_PAGES) {
      return { code: 429, body: { success: false, error: 'too_many_attempts', detail: TRIAL_CARD_WORDS.too_many } };
    }
    const back = `${APP_ORIGIN()}/operations.html?view=onboard&card=`;
    const session = await stripe.checkout.sessions.create({
      mode: 'setup',
      customer,
      payment_method_types: ['card'],
      // Link is a wallet too. Apple Pay and Google Pay cannot be hidden here (only in the
      // Stripe dashboard), so the handler refuses them with a plain message.
      wallet_options: { link: { display: 'never' } },
      // Stripe fills in the page's id, so the screen waits for this page's answer.
      success_url: `${back}checking&session={CHECKOUT_SESSION_ID}`,
      cancel_url: `${back}cancelled`,
      metadata: { purpose: 'trial_card', tenant_id: tenantId },
    }, { idempotencyKey: trialCardIdempotencyKey(tenantId, randomUUID()) });
    await q(`INSERT INTO platform.trial_card_page (session_id, tenant_id) VALUES ($1, $2) ON CONFLICT (session_id) DO NOTHING`,
      [session.id, tenantId]);
    // Pages older than a day no longer count; nothing else needs them.
    await q(`DELETE FROM platform.trial_card_page WHERE tenant_id = $1 AND created_at < now() - interval '2 days'`, [tenantId]);
    recordAudit({ req, action: 'billing.trial_card.start', resource: 'platform.trial_card_check', resourceId: null, payload: {} });
    return { code: 200, body: { url: session.url, id: session.id } };
  } catch (err) {
    console.error('[billing] trial card check error:', err?.message ?? err);
    return { code: 502, body: { success: false, error: 'stripe_error' } };
  }
}

// checkout.session.completed for one of our setup pages. Safe to run twice: the claim is
// made once per account (platform.trial_card_claim answers 'already_checked'), and a card
// already detached is not detached again. No database connection is held while Stripe is
// called: each query below is its own short statement.
async function cardChecked(event, { stripe }) {
  const s = event.data.object;
  if (!isTrialCardSession(s)) return undefined;
  // The account comes from our own record of the Stripe customer, never from metadata.
  const customerId = idOf(s.customer);
  const tenantId = customerId
    ? (await q('SELECT tenant_id FROM billing.customer WHERE stripe_customer_id = $1', [customerId])).rows[0]?.tenant_id
    : null;
  if (!tenantId) return 'unknown_customer';
  const secret = cardSecret();
  if (!secret) throw new Error('TRIAL_CARD_SECRET is not set'); // kept as failed; Stripe retries
  const outcome = await checkSession(s, tenantId, secret, stripe);
  // The screen that came back from this page stops waiting.
  if (isCheckoutSessionId(s.id)) {
    await q('UPDATE platform.trial_card_page SET handled_at = coalesce(handled_at, now()) WHERE session_id = $1 AND tenant_id = $2', [s.id, tenantId]);
  }
  return outcome;
}

async function checkSession(s, tenantId, secret, stripe) {
  const siId = idOf(s.setup_intent);
  if (!siId) return 'trial_card_no_card';
  const si = await stripe.setupIntents.retrieve(siId, {}, WEBHOOK_STRIPE_CALL);
  const pmId = idOf(si.payment_method);
  if (si.status !== 'succeeded' || !pmId) return 'trial_card_not_done';
  const pm = await stripe.paymentMethods.retrieve(pmId, {}, WEBHOOK_STRIPE_CALL);

  // A page finished after the account left the trial (upgraded meanwhile) claims nothing,
  // so the card stays free for a trial of its own.
  const onTrial = (await planKeyOf(tenantId)) === 'trial';
  const v = cardVerdict(pm);
  const outcome = !onTrial ? 'not_on_trial'
    : v.ok
      ? (await q('SELECT platform.trial_card_claim($1, $2) AS r', [tenantId, cardHash(v.fingerprint, secret)])).rows[0].r
      : ((await q('SELECT platform.trial_card_refuse($1, $2) AS r', [tenantId, v.reason])).rows[0].r ? v.reason : 'already_checked');

  // No card is kept, whatever the answer.
  if (pm.customer) {
    try { await stripe.paymentMethods.detach(pm.id, {}, WEBHOOK_STRIPE_CALL); }
    catch (err) {
      // Detached meanwhile (another delivery): nothing left to do. Anything else fails
      // the event, and Stripe's retry detaches it.
      if (!/not attached/i.test(err?.message ?? '')) throw err;
    }
  }
  return `trial_card_${outcome}`;
}

// Deletes card claims that have run out (twelve months). Run daily (api/v1/index.mjs);
// a claim also deletes them first.
export async function pruneClaims() {
  return (await q('SELECT platform.trial_card_prune() AS n')).rows[0].n;
}

// Stripe event type → handler (read by handlers.mjs).
export const events = { 'checkout.session.completed': cardChecked };
