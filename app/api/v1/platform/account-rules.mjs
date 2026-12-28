// platform/account-rules.mjs: what the lifecycle worker does for an account, and the words
// a read-only account is refused with. Pure: no database, no clock of its own
// (tests/unit/account-lifecycle.test.mjs). The account's state itself is worked out in one
// place, platform.account_status() (620_account_lifecycle.sql); account-state.mjs reads it.
//
// Owner decisions 1, 4 and 8 (2026-12-20):
//   trial        14 days from sign-up; an email 3 days before it ends, one when it ends.
//   trial_ended  read-only until the account subscribes.
//   past_due     Stripe is retrying: full access, an email on each failed attempt.
//   lapsed       cancelled (after the paid period) or unpaid after Stripe's retries:
//                read-only for 30 days, an email when it lapses and 7 days before closing,
//                then closed through the owner's own close path and erased the same day
//                (owner decision of 2026-12-28; backups within a further 35 days).

export const STATES = Object.freeze(['trial', 'trial_ended', 'active', 'past_due', 'lapsed', 'closed']);
export const READ_ONLY_STATES = Object.freeze(['trial_ended', 'lapsed']);
export const isReadOnly = (state) => READ_ONLY_STATES.includes(state);

export const TRIAL_WARN_DAYS = 3;   // "your trial ends in 3 days"
export const LAPSE_DAYS = 30;       // read-only this long after lapsing, then closed and erased (same as 620)
export const CLOSE_WARN_DAYS = 7;   // "your account closes in 7 days"

const DAY = 86_400_000;
const ms = (x) => (x == null ? null : new Date(x).getTime());
const key = (x) => new Date(x).toISOString();

// What to do for one account now.
//   s     { state, trial_ends_at, lapsed_at, closes_at, recorded_lapsed_at }
//         (platform.account_status, plus platform.account_lifecycle.lapsed_at as recorded)
//   sent  Map of `${kind} ${event_key}` → sent_at, the notices already sent
// → [{ do: 'record_lapse', at } | { do: 'clear_lapse' } | { do: 'notice', kind, key } | { do: 'close' }]
// Each notice has a key that is the same every time the same thing is seen, so the
// database (platform.account_notice) lets it go out once however often this runs.
export function stepsFor(s, now = new Date(), sent = new Map()) {
  const n = ms(now);
  const out = [];
  const notice = (kind, k) => { if (!sent.has(`${kind} ${k}`)) out.push({ do: 'notice', kind, key: k }); };
  if (!s || !STATES.includes(s.state)) return out;

  if (s.state === 'lapsed' && !s.recorded_lapsed_at && s.lapsed_at) out.push({ do: 'record_lapse', at: key(s.lapsed_at) });
  if (s.state !== 'lapsed' && s.state !== 'closed' && s.recorded_lapsed_at) out.push({ do: 'clear_lapse' });

  if (s.state === 'trial' && s.trial_ends_at) {
    const end = ms(s.trial_ends_at);
    if (n >= end - TRIAL_WARN_DAYS * DAY && n < end) notice('trial_ending', key(s.trial_ends_at));
  }
  if (s.state === 'trial_ended' && s.trial_ends_at) notice('trial_ended', key(s.trial_ends_at));

  if (s.state === 'lapsed' && s.lapsed_at && s.closes_at) {
    const lapse = key(s.lapsed_at);
    const closes = ms(s.closes_at);
    notice('lapsed', lapse);
    if (n >= closes - CLOSE_WARN_DAYS * DAY) {
      const warned = sent.get(`closing_soon ${lapse}`);
      if (!warned) notice('closing_soon', lapse);
      // Never closed without the 7-day warning: if it went out late (the worker was down),
      // closing waits until 7 days after it.
      else if (n >= Math.max(closes, ms(warned) + CLOSE_WARN_DAYS * DAY)) out.push({ do: 'close' });
    }
  }
  return out;
}

// Whole days left until `until`, rounded up; 0 once it has passed.
export function daysLeft(until, now = new Date()) {
  if (until == null) return null;
  const d = ms(until) - ms(now);
  return Number.isFinite(d) ? Math.max(0, Math.ceil(d / DAY)) : null;
}

// "Dec 18, 2026", as the screens and emails say dates.
export const dayLabel = (x) => new Date(x).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

// The plain words a read-only account is refused with (HTTP 402).
export function readOnlyDetail(status) {
  const keep = 'You can still sign in, see everything, open and share your reports, and export your data.';
  if (status?.state === 'trial_ended') {
    return `Your free trial has ended, so your account is read-only. ${keep} Choose a plan to add farms and zones, run checks and make new reports.`;
  }
  if (status?.state === 'lapsed') {
    const when = status.closes_at ? ` until ${dayLabel(status.closes_at)}, when it will be closed and its data erased` : '';
    return `Your plan has ended, so your account is read-only${when}. ${keep} Choose a plan to start again.`;
  }
  return `Your account is read-only. ${keep}`;
}

// Said when a trial whose card is not checked tries to draw a zone, run a check, or use
// anything that asks an outside service (weather, soil, maps, the assistant: 625_card_gate.sql).
export const CARD_REQUIRED_DETAIL = 'Add a card to start your free trial. It is checked, not charged. Then you can draw zones, run checks, and see what we fetch for your farm, such as weather, soil and maps.';
// When this server cannot run the card check (no Stripe, or no usable TRIAL_CARD_SECRET), the
// refusal still holds (owner's decision 2) but must not tell the customer to add a card they
// have nowhere to add (docs/core/join-pay.md). Such a server also takes no new sign-ups
// (signupOn() in auth-signup.mjs), so this reaches only trials opened before.
export const CARD_CHECK_UNAVAILABLE_DETAIL = "Your free trial needs a card check before you can draw zones, run checks, or see what we fetch for your farm, and card checks aren't working right now. Please try again later, or tell us.";
// Someone who cannot start the check (a manager or viewer: billing/rules.mjs mayPay) is told
// who can, as the card step itself says (TrialCardStep.tsx).
export const CARD_REQUIRED_OTHERS_DETAIL = "This free trial needs a card check first, and an owner of this account needs to do it. The card is checked, not charged. Then you can draw zones, run checks, and see what we fetch for your farm, such as weather, soil and maps. You can look around meanwhile.";
export const cardRequiredDetail = (configured, { canStart = true } = {}) =>
  (!configured ? CARD_CHECK_UNAVAILABLE_DETAIL : canStart ? CARD_REQUIRED_DETAIL : CARD_REQUIRED_OTHERS_DETAIL);
