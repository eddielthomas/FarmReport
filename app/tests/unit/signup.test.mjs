// Sign-up: the form check and the short account name. Pure: nothing connects.
import { test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'x', PGDATABASE: 'x' });
const { checkSignup, slugFor, signupOn } = await import('../../api/v1/auth-signup.mjs');

test('a good form passes, tidied', () => {
  const s = checkSignup({ name: '  Ann   Bee ', email: ' Ann@Example.COM ', company: 'Bee Farms' });
  assert.equal(s.valid, true);
  assert.deepEqual([s.name, s.email, s.company], ['Ann Bee', 'ann@example.com', 'Bee Farms']);
});

test('each field is checked, and says what is wrong', () => {
  const s = checkSignup({ name: 'A', email: 'not-an-email', company: '' });
  assert.equal(s.valid, false);
  assert.deepEqual(Object.keys(s.errors).sort(), ['company', 'email', 'name']);
});

test('odd input is refused, never thrown', () => {
  for (const body of [null, undefined, 42, 'text', [], { name: ['a'], email: {}, company: 7 }]) {
    assert.equal(checkSignup(body).valid, false);
  }
  assert.equal(checkSignup({ name: 'A'.repeat(101), email: 'a@b.co', company: 'Farm' }).valid, false);
  assert.equal(checkSignup({ name: 'Ann', email: 'a@b.co', company: 'F'.repeat(121) }).valid, false);
  assert.equal(checkSignup({ name: 'Ann', email: `${'a'.repeat(65)}@b.co`, company: 'Farm' }).valid, false);
  assert.equal(checkSignup({ name: 'Ann', email: 'a@b', company: 'Farm' }).valid, false);
  assert.equal(checkSignup({ name: 'Ann', email: 'a b@c.co', company: 'Farm' }).valid, false);
  assert.equal(checkSignup({ name: 'Ann', email: '<a>@c.co', company: 'Farm' }).valid, false);
});

test('control characters become spaces', () => {
  const s = checkSignup({ name: 'Ann\u0000\nBee', email: 'a@b.co', company: 'Bee\tFarms' });
  assert.deepEqual([s.name, s.company], ['Ann Bee', 'Bee Farms']);
});

test('the short name is safe for addresses and never collides on the same company', () => {
  assert.equal(slugFor('Ñandú Farms & Co.', Buffer.from('abcdef01', 'hex')), 'nandu-farms-co-abcdef');
  assert.equal(slugFor('!!!', Buffer.from('00112233', 'hex')), 'farm-001122');
  assert.match(slugFor('A'.repeat(80)), /^a{32}-[0-9a-f]{6}$/);
  assert.notEqual(slugFor('Same Farm'), slugFor('Same Farm'));
});

test('sign-up is off on a public server without the bot check, and off when asked', () => {
  const keep = { ...process.env };
  try {
    Object.assign(process.env, { OIDC_ISSUER_URL: 'http://kc/realms/x', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's', APP_ORIGIN: 'http://app' });
    delete process.env.TURNSTILE_SECRET_KEY; delete process.env.SELF_SIGNUP;
    // The trial card check can run here (card-gate: without it sign-up is off; tests/unit/card-gate.test.mjs).
    Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_x', TRIAL_CARD_SECRET: 'k'.repeat(32) }); delete process.env.STRIPE_API_BASE;
    process.env.NODE_ENV = 'development'; assert.equal(signupOn(), true);
    process.env.NODE_ENV = 'production'; assert.equal(signupOn(), false);
    process.env.NODE_ENV = 'staging'; assert.equal(signupOn(), false, 'any server not in development or test is public');
    delete process.env.NODE_ENV; assert.equal(signupOn(), false, 'unset is public too');
    process.env.TURNSTILE_SECRET_KEY = 'x'; assert.equal(signupOn(), true);
    process.env.SELF_SIGNUP = '0'; assert.equal(signupOn(), false);
    delete process.env.SELF_SIGNUP; delete process.env.OIDC_CLIENT_SECRET; assert.equal(signupOn(), false);
  } finally { process.env = keep; }
});
