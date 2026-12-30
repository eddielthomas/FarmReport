// card-gate (docs/core/card-gate.md): a server that cannot run the trial card check takes no
// self sign-ups, and says so when it starts. The pure rules; nothing connects.
import { test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'x', PGDATABASE: 'x' });
const { signupOn } = await import('../../api/v1/auth-signup.mjs');
const { startupProblems } = await import('../../api/v1/lib/hardening.mjs');
const { cardCheckConfigured } = await import('../../api/v1/billing/trial-card-rules.mjs');
const { cardRequiredDetail } = await import('../../api/v1/platform/account-rules.mjs');

const SIGN_IN = { OIDC_ISSUER_URL: 'http://kc/realms/x', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's', APP_ORIGIN: 'http://app' };
const CARD = { STRIPE_SECRET_KEY: 'sk_test_x', TRIAL_CARD_SECRET: 'k'.repeat(32) };
const CARD_KEYS = ['STRIPE_SECRET_KEY', 'STRIPE_API_BASE', 'TRIAL_CARD_SECRET', 'SELF_SIGNUP', 'TURNSTILE_SECRET_KEY'];

// signupOn() reads process.env; each case sets exactly what it says and puts it all back.
function signupWith(env) {
  const keep = { ...process.env };
  try {
    for (const k of CARD_KEYS) delete process.env[k];
    Object.assign(process.env, SIGN_IN, env);
    return signupOn();
  } finally { process.env = keep; }
}

test('sign-up is on where the card check can run', () => {
  assert.equal(signupWith({ NODE_ENV: 'development', ...CARD }), true);
  assert.equal(signupWith({ NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 't', ...CARD }), true);
  assert.equal(signupWith({ NODE_ENV: 'development', ...CARD, STRIPE_API_BASE: 'http://127.0.0.1:9' }), true, 'a stand-in on this computer is fine');
});

test('sign-up is off wherever the card check cannot run, development included', () => {
  for (const [why, env] of [
    ['no Stripe key', { TRIAL_CARD_SECRET: CARD.TRIAL_CARD_SECRET }],
    ['no card secret', { STRIPE_SECRET_KEY: CARD.STRIPE_SECRET_KEY }],
    ['a short card secret', { ...CARD, TRIAL_CARD_SECRET: 'k'.repeat(31) }],
    ['a Stripe address the client refuses', { ...CARD, STRIPE_API_BASE: 'http://stripe.example.com' }],
    ['nothing at all', {}],
  ]) {
    assert.equal(signupWith({ NODE_ENV: 'development', ...env }), false, `development: ${why}`);
    assert.equal(signupWith({ NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 't', ...env }), false, `production: ${why}`);
    assert.equal(cardCheckConfigured(env), false, `one rule: ${why}`);
  }
});

test('the other switches still hold with the card check set up', () => {
  assert.equal(signupWith({ NODE_ENV: 'development', ...CARD, SELF_SIGNUP: '0' }), false);
  assert.equal(signupWith({ NODE_ENV: 'production', ...CARD }), false, 'a public server still needs the bot check');
});

const GOOD = Object.freeze({
  NODE_ENV: 'production', APP_ORIGIN: 'https://app.report.farm', OIDC_ISSUER_URL: 'https://auth.report.farm/realms/report-farm',
  OIDC_CLIENT_ID: 'report-farm', OIDC_CLIENT_SECRET: 's', RWR_VERTICAL: 'farm', TRUST_PROXY: '1',
  RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.c', TURNSTILE_SECRET_KEY: 't', TURNSTILE_SITE_KEY: 't', NWS_CONTACT: 'ops@b.c',
  RWR_LOCAL_KEK: 'k', WEBHOOKS_SECRET_KEY: 'k'.repeat(32), EOX_TILE_CACHE_DIR: '/srv/eox-tiles', ...CARD,
});

test('a public server that cannot run the check starts, and its warning says sign-up is off', () => {
  assert.deepEqual(startupProblems(GOOD), { errors: [], warnings: [] });
  for (const [why, over, name] of [
    ['no Stripe key', { STRIPE_SECRET_KEY: undefined }, /^STRIPE_SECRET_KEY is not set/],
    ['no card secret', { TRIAL_CARD_SECRET: undefined }, /^TRIAL_CARD_SECRET is not set or shorter/],
    ['a short card secret', { TRIAL_CARD_SECRET: 'short' }, /^TRIAL_CARD_SECRET is not set or shorter/],
    ['a Stripe address the client refuses', { STRIPE_API_BASE: 'http://127.0.0.1:9' }, /^STRIPE_API_BASE is not an address/],
  ]) {
    const env = { ...GOOD, ...over };
    const { errors, warnings } = startupProblems(env);
    assert.deepEqual(errors, [], `${why}: it still starts, for invited and paying accounts`);
    assert.equal(warnings.length, 1, `${why}: one warning, ${warnings.join(' | ')}`);
    assert.match(warnings[0], name, why);
    assert.match(warnings[0], /self sign-up is switched off/, why);
    assert.match(warnings[0], /invited people, existing accounts and paid plans are unaffected/, why);
    assert.equal(cardCheckConfigured(env), false, `${why}: the warning follows the same rule`);
  }
  assert.deepEqual(startupProblems({ NODE_ENV: 'development' }).warnings, [], 'development is not warned');
});

test('the refusal names what the card opens, and never asks for a card that cannot be added', () => {
  assert.match(cardRequiredDetail(true), /Add a card/);
  assert.match(cardRequiredDetail(true), /weather, soil and maps/);
  assert.doesNotMatch(cardRequiredDetail(false), /Add a card/);
  assert.match(cardRequiredDetail(false), /aren't working right now/);
});

test("a Stripe key of '0' or spaces is not set, for sign-up and the warning alike", () => {
  for (const key of ['0', '  ', '', ' 0 ']) {
    const env = { ...GOOD, STRIPE_SECRET_KEY: key };
    assert.equal(cardCheckConfigured(env), false, JSON.stringify(key));
    assert.equal(signupWith({ NODE_ENV: 'production', TURNSTILE_SECRET_KEY: 't', ...CARD, STRIPE_SECRET_KEY: key }), false, JSON.stringify(key));
    const { warnings } = startupProblems(env);
    assert.equal(warnings.length, 1, warnings.join(' | '));
    assert.match(warnings[0], /^STRIPE_SECRET_KEY is not set.*self sign-up is switched off/);
  }
});

test('someone who cannot check the card is told an owner must', () => {
  const others = cardRequiredDetail(true, { canStart: false });
  assert.match(others, /an owner of this account needs to do it/);
  assert.doesNotMatch(others, /^Add a card/);
  assert.match(others, /weather, soil and maps/);
  assert.equal(cardRequiredDetail(true, { canStart: true }), cardRequiredDetail(true));
  assert.equal(cardRequiredDetail(false, { canStart: false }), cardRequiredDetail(false), 'when nobody can, everyone is told the same');
});

test('the catalogue calls a marked capability card_required, and leaves an unmarked scan available', async () => {
  const { statusOf } = await import('../../api/v1/platform/catalogue.mjs');
  assert.equal(statusOf('card_required', true), 'card_required');
  assert.equal(statusOf('card_required', false), 'available', 'only running it needs the card; its history may be looked at');
  assert.equal(statusOf('ok', true), 'available');
  assert.equal(statusOf('read_only', true), 'read_only');
  assert.equal(statusOf('something new', false), 'unavailable');
});
