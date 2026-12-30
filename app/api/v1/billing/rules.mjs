// billing/rules.mjs: the payment decisions, as pure functions (tests/unit/billing-rules.test.mjs).
// No database, no network. stripe.mjs, webhook.mjs and subscriptions.mjs use them.
import { createHash } from 'node:crypto';

// The one Stripe API version. It is the version stripe-node 22.3.0 was built for
// (node_modules/stripe/esm/apiVersion.js). The webhook endpoint in the Stripe dashboard
// must be set to the same version, or event payloads arrive in another shape.
export const STRIPE_API_VERSION = '2026-06-24.dahlia';

// Statuses that give the customer their plan.
export const LIVE_STATUSES = ['active', 'trialing', 'past_due'];

// Where the Stripe client sends requests. STRIPE_API_BASE points it at a stand-in in
// tests (tests/fixtures/fake-stripe.mjs). Plain http is allowed only to a stand-in on
// this computer (127.0.0.1, localhost, ::1), never when NODE_ENV=production, and a live
// key (sk_live_) may only ever go to Stripe itself. So a secret key never travels
// unencrypted, whatever NODE_ENV says. Throws on a bad setting.
//
// Timeouts: 10 s and one network retry by default (checkout carries idempotency keys, so a
// retry is safe). The webhook's own calls use WEBHOOK_STRIPE_CALL instead, so the webhook
// answers well within the time Stripe waits for it.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
export function stripeClientOptions(env = process.env) {
  const opts = { apiVersion: STRIPE_API_VERSION, timeout: 10_000, maxNetworkRetries: 1 };
  const base = String(env.STRIPE_API_BASE ?? '').trim();
  if (!base) return opts;
  if (String(env.STRIPE_SECRET_KEY ?? '').startsWith('sk_live_')) throw new Error('STRIPE_API_BASE must not be set with a live key');
  let u;
  try { u = new URL(base); } catch { throw new Error('STRIPE_API_BASE is not an address'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('STRIPE_API_BASE must be http or https');
  if (u.protocol === 'http:' && env.NODE_ENV === 'production') throw new Error('STRIPE_API_BASE must use https in production');
  if (u.protocol === 'http:' && !LOOPBACK.has(u.hostname)) throw new Error('STRIPE_API_BASE may use http only for a stand-in on this computer');
  if (u.pathname !== '/' || u.search || u.hash || u.username) throw new Error('STRIPE_API_BASE must be only a scheme, host and port');
  return { ...opts, protocol: u.protocol.slice(0, -1), host: u.hostname, port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)) };
}

// Per-request options for the Stripe calls a webhook makes: short, and no retry of its
// own (Stripe retries the whole event).
export const WEBHOOK_STRIPE_CALL = Object.freeze({ timeout: 8_000, maxNetworkRetries: 0 });

// How long a webhook delivery may hold an event before another delivery may take it over
// (a crash mid-way). Far longer than the handlers take with WEBHOOK_STRIPE_CALL.
export const WEBHOOK_LEASE_SECONDS = 120;

// What a Stripe subscription says, in the shape billing.subscription keeps. Billing
// periods are read from the items (Stripe moved them there); with several items the
// subscription's period is the latest start and the earliest end, as Stripe defines it.
export function subscriptionFields(sub) {
  const items = Array.isArray(sub?.items?.data) ? sub.items.data : [];
  const nums = (k) => items.map((i) => i?.[k]).filter((n) => Number.isFinite(n));
  const starts = nums('current_period_start'); const ends = nums('current_period_end');
  const date = (unix) => (Number.isFinite(unix) ? new Date(unix * 1000).toISOString() : null);
  return {
    priceId: items[0]?.price?.id ?? null,
    quantity: Number.isInteger(items[0]?.quantity) ? items[0].quantity : 1,
    periodStart: starts.length ? date(Math.max(...starts)) : null,
    periodEnd: ends.length ? date(Math.min(...ends)) : null,
    cancelAtPeriodEnd: !!sub?.cancel_at_period_end,
    canceledAt: date(sub?.canceled_at),
    trialEnd: date(sub?.trial_end),
  };
}

// A subscription in one of these states still exists at Stripe and may bill again, so
// a second checkout would charge twice. Incomplete ones (payment never finished) and
// ended ones do not block.
export const blocksNewCheckout = (status) => !['canceled', 'incomplete', 'incomplete_expired'].includes(status);

// Who may start a checkout or open the billing portal: an owner of THIS account. Staff
// (platform:admin) never buy for a customer, even when they can see the account.
export function mayPay(user, tenantId) {
  if (!user || !tenantId || user.tenant_id !== tenantId) return false;
  const roles = user.roles ?? [];
  if (roles.includes('platform:admin')) return false;
  return roles.includes('account:owner') || !!user.permissions?.has?.('billing.manage');
}

// Same tenant, same price, same ten minutes, same sessions closed before it: the same
// key, so a double click or a retry gets the session already made instead of a second one.
// `closed` names the open sessions this checkout expired first, so a later checkout for a
// plan chosen earlier gets a new session rather than the expired one. Stripe keeps keys
// for 24 hours.
export const checkoutIdempotencyKey = (tenantId, priceId, nowMs, closed = []) =>
  `checkout:${tenantId}:${priceId}:${Math.floor(nowMs / 600_000)}` +
  (closed.length ? `:${createHash('sha256').update([...closed].sort().join(',')).digest('hex').slice(0, 16)}` : '');
export const customerIdempotencyKey = (tenantId) => `customer:${tenantId}`;

// Promotion codes are on at checkout unless the owner turns them off (decision 7,
// 2026-12-20): STRIPE_PROMOTION_CODES=0 (or false, off, no).
export const promotionCodesAllowed = (env = process.env) =>
  !['0', 'false', 'off', 'no'].includes(String(env.STRIPE_PROMOTION_CODES ?? '').trim().toLowerCase());

// What to do with a webhook event, given its stored row (null: never seen).
// 'done': handled before, acknowledge and do nothing. 'process': handle it now,
// including an event that failed or never finished before.
export const webhookStep = (row) => (row?.handled ? 'done' : 'process');
