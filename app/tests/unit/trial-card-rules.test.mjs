// The card check at the start of a trial: api/v1/billing/trial-card-rules.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  TRIAL_CARD_WORDS, TRIAL_CARD_DAILY_PAGES, cardSecret, cardHash, cardVerdict, isCheckoutSessionId, isTrialCardSession,
  trialCardIdempotencyKey, trialCardStatus,
} from '../../api/v1/billing/trial-card-rules.mjs';

const SECRET = 's'.repeat(32);

test('the owner\'s sentence, word for word', () => {
  assert.equal(TRIAL_CARD_WORDS.why, "We check your card so each farm gets one free trial. Nothing is charged and we don't keep the card.");
});

test('no secret, or a short one, turns the check off', () => {
  assert.equal(cardSecret({}), null);
  assert.equal(cardSecret({ TRIAL_CARD_SECRET: 'short' }), null);
  assert.equal(cardSecret({ TRIAL_CARD_SECRET: SECRET }), SECRET);
});

test('the stored value is a keyed hash, never the fingerprint', () => {
  const h = cardHash('fp_abc123', SECRET);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.ok(!h.includes('fp_abc123'));
  assert.equal(cardHash('fp_abc123', SECRET), h, 'the same card gives the same value');
  assert.notEqual(cardHash('fp_other', SECRET), h, 'another card gives another');
  assert.notEqual(cardHash('fp_abc123', 't'.repeat(32)), h, 'another secret gives another');
  assert.throws(() => cardHash('', SECRET));
  assert.throws(() => cardHash('fp_abc123', 'short'));
  assert.throws(() => cardHash(undefined, SECRET));
});

test('a typed card can be checked; wallets and other methods cannot', () => {
  assert.deepEqual(cardVerdict({ type: 'card', card: { fingerprint: 'fp1', wallet: null } }), { ok: true, fingerprint: 'fp1' });
  for (const w of ['apple_pay', 'google_pay', 'link']) {
    assert.deepEqual(cardVerdict({ type: 'card', card: { fingerprint: 'fp1', wallet: { type: w } } }), { ok: false, reason: 'wallet' }, w);
  }
  assert.deepEqual(cardVerdict({ type: 'us_bank_account' }), { ok: false, reason: 'not_card' });
  assert.deepEqual(cardVerdict({ type: 'card', card: { fingerprint: null } }), { ok: false, reason: 'not_card' });
  assert.deepEqual(cardVerdict(null), { ok: false, reason: 'not_card' });
});

test('only our own setup sessions are ours', () => {
  assert.equal(isTrialCardSession({ mode: 'setup', metadata: { purpose: 'trial_card' } }), true);
  assert.equal(isTrialCardSession({ mode: 'setup', metadata: {} }), false);
  assert.equal(isTrialCardSession({ mode: 'subscription', metadata: { purpose: 'trial_card' } }), false);
  assert.equal(isTrialCardSession(undefined), false);
});

test('each page made has its own key, so a key never hands back a finished page', () => {
  const t = '00000000-0000-0000-0000-000000000001';
  assert.equal(trialCardIdempotencyKey(t, 'n1'), `trial-card:${t}:n1`);
  assert.notEqual(trialCardIdempotencyKey(t, 'n1'), trialCardIdempotencyKey(t, 'n2'));
});

test('only a Stripe session id is asked about', () => {
  assert.equal(isCheckoutSessionId('cs_test_a1B2c3'), true);
  for (const v of ['', 'cs_', 'pi_123', "cs_1' OR 1=1", 'cs_a/b', null, undefined, 42, 'cs_' + 'a'.repeat(300)]) {
    assert.equal(isCheckoutSessionId(v), false, String(v));
  }
});

test('a refused card is not said to be known to us, and a cap on pages a day exists', () => {
  assert.doesNotMatch(TRIAL_CARD_WORDS.card_used, /already|used|last year/i);
  assert.match(TRIAL_CARD_WORDS.card_used, /can't start a free trial/);
  assert.ok(Number.isInteger(TRIAL_CARD_DAILY_PAGES) && TRIAL_CARD_DAILY_PAGES > 0);
});

test('a refusal reason without words of its own never reaches an inherited property', () => {
  for (const reason of ['constructor', 'toString', '__proto__', 'why', 'needed', undefined]) {
    assert.equal(trialCardStatus({ planKey: 'trial', row: { state: 'refused', reason } }).message, TRIAL_CARD_WORDS.not_card, String(reason));
  }
});

test('the status says what is needed and why, in words', () => {
  assert.deepEqual(trialCardStatus({ planKey: 'trial', row: null }),
    { required: true, checked: false, state: 'none', message: null, why: TRIAL_CARD_WORDS.why, sessionHandled: null });
  assert.equal(trialCardStatus({ planKey: 'trial', row: null, sessionHandled: false }).sessionHandled, false);
  assert.equal(trialCardStatus({ planKey: 'starter', row: null }).required, false);
  assert.equal(trialCardStatus({ planKey: 'trial', row: { state: 'checked' } }).checked, true);
  assert.equal(trialCardStatus({ planKey: 'trial', row: { state: 'refused', reason: 'card_used' } }).message, TRIAL_CARD_WORDS.card_used);
  assert.equal(trialCardStatus({ planKey: 'trial', row: { state: 'refused', reason: 'wallet' } }).message, TRIAL_CARD_WORDS.wallet);
});
