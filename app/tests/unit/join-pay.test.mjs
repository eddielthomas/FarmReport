// Where the payment packages meet (docs/core/join-pay.md): the pure rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startupProblems } from '../../api/v1/lib/hardening.mjs';
import { isTrialCardSession, cardCheckConfigured } from '../../api/v1/billing/trial-card-rules.mjs';
import { cardRequiredDetail, CARD_REQUIRED_DETAIL, CARD_CHECK_UNAVAILABLE_DETAIL } from '../../api/v1/platform/account-rules.mjs';

const GOOD = Object.freeze({
  NODE_ENV: 'production', APP_ORIGIN: 'https://app.report.farm', OIDC_ISSUER_URL: 'https://auth.report.farm/realms/report-farm',
  OIDC_CLIENT_ID: 'report-farm', OIDC_CLIENT_SECRET: 's', RWR_VERTICAL: 'farm', TRUST_PROXY: '1',
  RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.c', TURNSTILE_SECRET_KEY: 't', TURNSTILE_SITE_KEY: 't', NWS_CONTACT: 'ops@b.c',
  RWR_LOCAL_KEK: 'k', WEBHOOKS_SECRET_KEY: 'k'.repeat(32), STRIPE_SECRET_KEY: 'k', TRIAL_CARD_SECRET: 'k'.repeat(32),
  EOX_TILE_CACHE_DIR: '/srv/eox-tiles',
});

// Since card-gate (docs/core/card-gate.md) the warnings also say self sign-up is off.
const CARD_OFF = 'trials cannot check a card, so self sign-up is switched off (invited people, existing accounts and paid plans are unaffected; a trial already open cannot draw zones, run checks or use anything that asks an outside service)';
const CARD_WARNING = `TRIAL_CARD_SECRET is not set or shorter than 32 characters: ${CARD_OFF}`;

test('a public server without a usable card key is told no trial can be used', () => {
  assert.deepEqual(startupProblems(GOOD), { errors: [], warnings: [] });
  // Unset, empty, or set but too short for the check (cardSecret): all three switch the check off.
  for (const TRIAL_CARD_SECRET of [undefined, '', 'short', 'k'.repeat(31)]) {
    const env = { ...GOOD, TRIAL_CARD_SECRET };
    const { errors, warnings } = startupProblems(env);
    assert.deepEqual(errors, [], 'it still starts: paid accounts work');
    assert.deepEqual(warnings, [CARD_WARNING], String(TRIAL_CARD_SECRET));
    assert.equal(cardCheckConfigured(env), false, 'the warning and the check follow one rule');
  }
  assert.equal(cardCheckConfigured(GOOD), true);
  assert.deepEqual(startupProblems({ NODE_ENV: 'development' }).warnings, [], 'development is not warned');
});

test('a public server without Stripe is told trials cannot be used either', () => {
  const env = { ...GOOD, STRIPE_SECRET_KEY: undefined };
  assert.deepEqual(startupProblems(env).warnings,
    [`STRIPE_SECRET_KEY is not set: billing is switched off, and ${CARD_OFF}`]);
  assert.equal(cardCheckConfigured(env), false);
  assert.equal(cardCheckConfigured({ ...GOOD, STRIPE_API_BASE: 'not an address' }), false, 'a broken Stripe address is not configured');
});

test('a trial refused for its card is told the truth about whether it can add one', () => {
  assert.equal(cardRequiredDetail(true), CARD_REQUIRED_DETAIL);
  assert.match(cardRequiredDetail(true), /Add a card/);
  assert.equal(cardRequiredDetail(false), CARD_CHECK_UNAVAILABLE_DETAIL);
  assert.doesNotMatch(cardRequiredDetail(false), /Add a card/, 'never told to add a card it has nowhere to add');
  assert.match(cardRequiredDetail(false), /aren't working right now/);
});

test('the card step is shown whenever a trial needs it, and says so when checks cannot run', async () => {
  const { readFile } = await import('node:fs/promises');
  const onboarding = await readFile(new URL('../../src/crm/pages/farm/OnboardingCopilot.tsx', import.meta.url), 'utf8');
  assert.match(onboarding, /if \(!result && card\.data\?\.required && !card\.data\.checked\) \{/);
  assert.doesNotMatch(onboarding, /card\.data\.configured &&/, 'the step is not hidden when the check cannot run');
  const step = await readFile(new URL('../../src/crm/components/farm/TrialCardStep.tsx', import.meta.url), 'utf8');
  assert.match(step, /!status\.configured \? \(/);
  assert.match(step, /Card checks aren't working right now/);
});

test('of the three checkout kinds, only a setup page marked for the trial is the card check', () => {
  assert.equal(isTrialCardSession({ mode: 'setup', metadata: { purpose: 'trial_card' } }), true);
  for (const s of [{ mode: 'subscription', metadata: { purpose: 'trial_card' } }, { mode: 'payment', metadata: { purpose: 'trial_card' } },
    { mode: 'setup', metadata: {} }, { mode: 'setup' }, null]) {
    assert.equal(isTrialCardSession(s), false, JSON.stringify(s));
  }
});
