// billing/trial-card-rules.mjs: the card check at the start of a trial, as pure functions
// (tests/unit/trial-card-rules.test.mjs). No database, no network. trial-card.mjs uses them.
//
// One card, one free trial (owner's decision 2, 2026-12-20). Stripe checks the card in a
// Checkout page in setup mode: nothing is charged. We keep only a keyed hash of Stripe's
// card fingerprint, never the fingerprint or any card detail, and the card is detached
// from the Stripe customer at once, so it cannot be charged later.
import { createHmac } from 'node:crypto';
import { stripeClientOptions } from './rules.mjs';

// What the screens say. The first sentence is the owner's wording.
export const TRIAL_CARD_WORDS = Object.freeze({
  why: "We check your card so each farm gets one free trial. Nothing is charged and we don't keep the card.",
  // Says nothing about whether we know the card, so it cannot be used to test cards.
  card_used: "This card can't start a free trial. Try another card, choose a paid plan, or tell us if you think this is a mistake.",
  wallet: "Please type in your card number. Cards from Apple Pay, Google Pay or other wallets can't be checked this way, so they can't start a trial.",
  not_card: 'Please use a credit or debit card.',
  // For the access rules' refusal while a trial's card is not checked (platform/catalogue.mjs).
  needed: "Check a card to start your trial: open Add a farm. Nothing is charged and we don't keep the card.",
  too_many: "You've tried several cards today. Please try again tomorrow, or tell us if you think this is a mistake.",
});

// How many check pages one account may open in a day. Each page lets someone try a card,
// so this also stops one account testing card after card, and flooding Stripe.
export const TRIAL_CARD_DAILY_PAGES = 10;

// Only the refusal reasons the database allows (610) have words; anything else is "not a card".
const REFUSALS = new Set(['card_used', 'wallet', 'not_card']);
const refusalWords = (reason) => (REFUSALS.has(reason) ? TRIAL_CARD_WORDS[reason] : TRIAL_CARD_WORDS.not_card);

// A Stripe Checkout session id, as the screen sends it back (?session=cs_...).
export const isCheckoutSessionId = (v) => typeof v === 'string' && /^cs_[A-Za-z0-9_]{1,250}$/.test(v);

// The secret the hash is keyed with (TRIAL_CARD_SECRET). Without one, or with one too
// short to be a secret, the check is off: the start route answers 503 and the webhook
// fails (and Stripe retries) rather than store a weak hash. Changing the secret makes
// every earlier claim unrecognisable, so set it once.
export function cardSecret(env = process.env) {
  const s = String(env.TRIAL_CARD_SECRET ?? '');
  return s.length >= 32 ? s : null;
}

// Can this server run the check at all? Stripe set up (a key, and a valid stand-in address
// if any) and a usable secret. The card step (trial-card.mjs cardCheckOn), the start-up
// warning (lib/hardening.mjs), the access rules' refusal words (platform/catalogue.mjs)
// and self sign-up (auth-signup.mjs signupOn: off when this is false) all ask this one
// rule. The check itself is enforced whether or not this is true (owner's decision 2;
// docs/core/join-pay.md, docs/core/card-gate.md).
// A key of '', spaces or '0' counts as not set, the same as the start-up warning's isSet
// (lib/hardening.mjs), so the warning and sign-up always agree.
const stripeKeySet = (v) => v != null && String(v).trim() !== '' && String(v).trim() !== '0';
export function cardCheckConfigured(env = process.env) {
  if (!stripeKeySet(env.STRIPE_SECRET_KEY) || !cardSecret(env)) return false;
  try { stripeClientOptions(env); return true; } catch { return false; }
}

// The stored value: HMAC-SHA256 of Stripe's fingerprint. Without the secret it cannot be
// turned back into the fingerprint, nor matched against another Stripe account's.
export function cardHash(fingerprint, secret) {
  if (typeof fingerprint !== 'string' || !fingerprint) throw new Error('cardHash: no fingerprint');
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('cardHash: no secret');
  return createHmac('sha256', secret).update(`trial-card:${fingerprint}`).digest('hex');
}

// Can this Stripe PaymentMethod be checked?
//   { ok: true, fingerprint } or { ok: false, reason: 'wallet' | 'not_card' }.
// Wallets are refused. Apple Pay always gives Stripe a device token (DPAN), and Google
// Pay usually does: the fingerprint is then of that token, not of the card, so the same
// card on another phone (or typed in) looks new, and one card could start many trials.
// Link and other wallets are refused for the same reason (we cannot tell what was used).
export function cardVerdict(pm) {
  if (pm?.type !== 'card' || !pm.card) return { ok: false, reason: 'not_card' };
  if (pm.card.wallet) return { ok: false, reason: 'wallet' };
  if (typeof pm.card.fingerprint !== 'string' || !pm.card.fingerprint) return { ok: false, reason: 'not_card' };
  return { ok: true, fingerprint: pm.card.fingerprint };
}

// A Checkout session this check made (other work shares checkout.session.completed).
export const isTrialCardSession = (s) => s?.mode === 'setup' && s?.metadata?.purpose === 'trial_card';

// One key per page made, so the SDK's own retries of that one call never make two pages.
// A double click is handled before this (one start at a time per account, and an open page
// is reused); a key shared across clicks could hand back a page already completed.
export const trialCardIdempotencyKey = (tenantId, nonce) => `trial-card:${tenantId}:${nonce}`;

// What GET /billing/trial/card answers, from the plan in force and this account's row.
// sessionHandled: for the page the screen came back from, whether Stripe's message about
// it has been handled (true/false), or null when no page was named or it is not this account's.
export function trialCardStatus({ planKey, row, sessionHandled = null }) {
  const state = row?.state ?? 'none';
  return {
    required: planKey === 'trial',
    checked: state === 'checked',
    state,
    message: state === 'refused' ? refusalWords(row.reason) : null,
    why: TRIAL_CARD_WORDS.why,
    sessionHandled,
  };
}
