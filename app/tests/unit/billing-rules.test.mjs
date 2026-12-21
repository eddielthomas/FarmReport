// The payment decisions in api/v1/billing/rules.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STRIPE_API_VERSION, stripeClientOptions, subscriptionFields, blocksNewCheckout, mayPay,
  checkoutIdempotencyKey, customerIdempotencyKey, promotionCodesAllowed, webhookStep, WEBHOOK_STRIPE_CALL,
} from '../../api/v1/billing/rules.mjs';

test('the pinned API version is the one the installed stripe package was built for', () => {
  const src = readFileSync(new URL('../../node_modules/stripe/esm/apiVersion.js', import.meta.url), 'utf8');
  assert.match(src, new RegExp(`ApiVersion = '${STRIPE_API_VERSION.replace('.', '\\.')}'`));
});

test('the client goes to Stripe unless a base is set', () => {
  assert.deepEqual(stripeClientOptions({}), { apiVersion: STRIPE_API_VERSION, timeout: 10_000, maxNetworkRetries: 1 });
  assert.deepEqual(stripeClientOptions({ STRIPE_API_BASE: 'http://127.0.0.1:5601', NODE_ENV: 'development' }),
    { apiVersion: STRIPE_API_VERSION, timeout: 10_000, maxNetworkRetries: 1, protocol: 'http', host: '127.0.0.1', port: 5601 });
  assert.equal(stripeClientOptions({ STRIPE_API_BASE: 'http://localhost:5601' }).host, 'localhost');
  assert.equal(stripeClientOptions({ STRIPE_API_BASE: 'https://stripe.example.com', NODE_ENV: 'production' }).port, 443);
});

test('plain http is refused in production, and so is anything odd', () => {
  assert.throws(() => stripeClientOptions({ STRIPE_API_BASE: 'http://127.0.0.1:5601', NODE_ENV: 'production' }), /https in production/);
  // Whatever NODE_ENV says (unset, staging, prod), http never leaves this computer.
  for (const NODE_ENV of [undefined, 'staging', 'prod', 'development']) {
    assert.throws(() => stripeClientOptions({ STRIPE_API_BASE: 'http://stripe.example.com', NODE_ENV }), /only for a stand-in/, String(NODE_ENV));
  }
  // A live key goes to Stripe itself, never to a stand-in or another host.
  for (const base of ['http://127.0.0.1:5601', 'https://stripe.example.com']) {
    assert.throws(() => stripeClientOptions({ STRIPE_API_BASE: base, STRIPE_SECRET_KEY: 'sk_live_x' }), /live key/, base);
  }
  assert.equal(stripeClientOptions({ STRIPE_SECRET_KEY: 'sk_live_x' }).host, undefined);
  for (const bad of ['not a url', 'ftp://x', 'https://x/v1', 'https://u:p@x', 'https://x/?a=1']) {
    assert.throws(() => stripeClientOptions({ STRIPE_API_BASE: bad }), /STRIPE_API_BASE/, bad);
  }
});

test('billing periods come from the items: latest start, earliest end', () => {
  const sub = { status: 'active', cancel_at_period_end: true, canceled_at: null, trial_end: 1_700_000_000,
    current_period_start: 1, current_period_end: 2,   // old top-level fields are not read
    items: { data: [
      { price: { id: 'price_a' }, quantity: 3, current_period_start: 1_000_000, current_period_end: 4_000_000 },
      { price: { id: 'price_b' }, quantity: 1, current_period_start: 2_000_000, current_period_end: 3_000_000 },
    ] } };
  assert.deepEqual(subscriptionFields(sub), {
    priceId: 'price_a', quantity: 3,
    periodStart: new Date(2_000_000_000).toISOString(), periodEnd: new Date(3_000_000_000).toISOString(),
    cancelAtPeriodEnd: true, canceledAt: null, trialEnd: new Date(1_700_000_000_000).toISOString(),
  });
});

test('missing items mean missing periods, never made up', () => {
  const f = subscriptionFields({ id: 'sub', items: { data: [] } });
  assert.deepEqual([f.priceId, f.periodStart, f.periodEnd, f.quantity], [null, null, null, 1]);
  assert.equal(subscriptionFields({}).periodEnd, null);
});

test('only an ended or never-paid subscription lets a new checkout start', () => {
  for (const s of ['active', 'trialing', 'past_due', 'unpaid', 'paused']) assert.equal(blocksNewCheckout(s), true, s);
  for (const s of ['canceled', 'incomplete', 'incomplete_expired']) assert.equal(blocksNewCheckout(s), false, s);
});

test('only an owner of this account may pay; staff never do', () => {
  const T = 'tenant-1';
  assert.equal(mayPay({ tenant_id: T, roles: ['account:owner'] }, T), true);
  assert.equal(mayPay({ tenant_id: T, roles: [], permissions: new Set(['billing.manage']) }, T), true);
  assert.equal(mayPay({ tenant_id: T, roles: ['farm:onboard'] }, T), false, 'a manager');
  assert.equal(mayPay({ tenant_id: 'other', roles: ['account:owner'] }, T), false, 'an owner of another account');
  assert.equal(mayPay({ tenant_id: T, roles: ['platform:admin'] }, T), false, 'staff in the account');
  assert.equal(mayPay({ tenant_id: T, roles: ['platform:admin', 'account:owner'] }, T), false, 'staff who is also owner');
  assert.equal(mayPay(null, T), false);
});

test('the same checkout within ten minutes reuses its key', () => {
  const t0 = 1_800_000_000_000;
  assert.equal(checkoutIdempotencyKey('t', 'p', t0), checkoutIdempotencyKey('t', 'p', t0 + 1000));
  assert.notEqual(checkoutIdempotencyKey('t', 'p', t0), checkoutIdempotencyKey('t', 'p', t0 + 600_000));
  assert.notEqual(checkoutIdempotencyKey('t', 'p', t0), checkoutIdempotencyKey('t', 'q', t0));
  assert.notEqual(checkoutIdempotencyKey('t', 'p', t0), checkoutIdempotencyKey('u', 'p', t0));
  assert.equal(customerIdempotencyKey('t'), 'customer:t');
  // After closing other open checkout pages, a new key: never the page just closed.
  assert.notEqual(checkoutIdempotencyKey('t', 'p', t0, ['cs_1']), checkoutIdempotencyKey('t', 'p', t0));
  assert.equal(checkoutIdempotencyKey('t', 'p', t0, ['cs_2', 'cs_1']), checkoutIdempotencyKey('t', 'p', t0, ['cs_1', 'cs_2']));
  assert.ok(checkoutIdempotencyKey('t'.repeat(36), 'p'.repeat(40), t0, Array(500).fill('cs_x')).length <= 255);
});

test('promotion codes are on unless switched off (decision 7)', () => {
  assert.equal(promotionCodesAllowed({}), true);
  assert.equal(promotionCodesAllowed({ STRIPE_PROMOTION_CODES: '1' }), true);
  assert.equal(promotionCodesAllowed({ STRIPE_PROMOTION_CODES: '0' }), false);
});

test('webhook calls to Stripe are short and leave retrying to Stripe', () => {
  assert.deepEqual({ ...WEBHOOK_STRIPE_CALL }, { timeout: 8_000, maxNetworkRetries: 0 });
});

test('an event is done only once it was handled', () => {
  assert.equal(webhookStep(null), 'process');
  assert.equal(webhookStep({ handled: false }), 'process');
  assert.equal(webhookStep({ handled: true }), 'done');
});
