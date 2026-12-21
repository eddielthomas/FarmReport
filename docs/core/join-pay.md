# Joining the three payment packages (join-pay)

2026-12-21. After wave four merged pay-sell, pay-trial-card and pay-lifecycle, 11 integration
tests failed where the packages meet. Each was decided; the seams nobody had tested together
are now tested in `app/tests/integration/join-pay.test.mjs`. No price, plan or capability
state was changed.

## The 11 failures, and what each was

All were **test setup that predated another package**. The product code agreed with itself.

| Tests | Cause | Fix |
|---|---|---|
| `account-lifecycle.test.mjs`: paying (5), "two subscription webhooks", "cancelled through the portal" | They subscribed with `price_starter` and set `STRIPE_PRICE_STARTER`, which pay-sell no longer reads. An unlinked price makes the subscription sync fail on purpose (`unknown_price`, so the event is kept and retried), so the webhook answered 500 and no subscription was recorded; the later tests then saw `trial` instead of `past_due`/`lapsed`, no lapse row, and no `cancels_at_period_end`. | `before()` links `price_starter` to Basic v1 in `billing.stripe_price`, as `billing-stripe.test.mjs` does. The `STRIPE_PRICE_*` settings were removed from the test. |
| `catalogue.test.mjs` "limits hold" | A trial drawing a zone now meets the real card check (402 `card_check_required`). | The test's `customer()` helper records a checked card for trial accounts in `platform.trial_card_check` (the table the real function reads; the webhook path itself is tested in `trial-card.test.mjs`). |
| `signup.test.mjs` land tests (3) | Same. Two more tests ("a slightly different outline", "closing does not free the land") were passing for the wrong reason (402 from the card check, not the land rule). | The `trial()` helper records a checked card; those two tests now also assert `trial_land_taken`. |

Also: the lifecycle test replaced the real `platform.trial_card_checked` with `SELECT false` /
`SELECT true`. It now uses the real function: no row means refused, a `checked` row means
allowed. Its documentation line in `pay-lifecycle.md` ("with the stub switched to no") is out
of date for that reason.

## The seams, now tested (`join-pay.test.mjs`)

- **One `checkout.session.completed`, three handlers.** A card-check page records
  `trial_card_checked` and nothing else; a subscription page records `synced` (plan and
  version from the linked price) and nothing else; a pack page records `pack_granted` and
  nothing else. The recorded outcome is the set of handler outcomes, so an exact outcome
  proves the other two returned nothing. They are told apart by `mode` (setup with
  `metadata.purpose = trial_card`, subscription, payment).
- **First payment.** A trial with no checked card cannot draw a zone; it buys Basic through
  checkout (linked price), `invoice.paid` makes `iam.tenant.status` active, the state is
  `active`, `plan_for` is the approved Basic version, and it then draws zones with no card
  check and claims no trial land (paid plans are never checked).
- **Quantity and read-only agree.** Both treat `active`, `trialing`, `past_due` as live
  (`LIVE_STATUSES` and `account_status`). A lapsed (unpaid) Business subscription is
  read-only and its quantity is not touched, by the event (counted from before the event) or the daily pass; past due keeps
  full access and the quantity follows the acres.
- **Closing cancels the subscription** with the stand-in's `DELETE /v1/subscriptions/:id`
  (also covered by `account-lifecycle.test.mjs`, which now passes).
- **The 619 stand-in never shadows the real check.** On a fresh database (610, then 619) the
  function is the real one (plpgsql, security definer, executable by `farm_app`), running
  619 again changes nothing, and it answers false for an unchecked account. Migrated the other
  way (stand-in first, then 610), `CREATE OR REPLACE` in 610 replaces it with the real one.
  The migration runner applies files by name, so a database that had 619/620 before 610 still
  gets 610. Cosmetic leftover in that order only: the function keeps 619's comment
  "Stand-in (619)". Not fixed (it would need a new migration); harmless.

## One defect where the packages disagreed, and the choice taken

pay-trial-card suggested enforcing the card check only while the server can run it
(`cardCheckOn()`: Stripe and `TRIAL_CARD_SECRET` set). pay-lifecycle enforces it always.
**Kept: always** (owner's decision 2 says the check is required; never make it always true).

On a server that cannot run the check, that used to be a dead end: onboarding hid the card
step, and the refusal told the customer to "Add a card", which nothing let them do. Now
(after review):

- **One rule** says whether the server can run the check: `cardCheckConfigured(env)` in
  `api/v1/billing/trial-card-rules.mjs` (Stripe key and a valid stand-in address if any, and a
  `TRIAL_CARD_SECRET` of at least 32 characters). `cardCheckOn()`, the start-up warning and the
  refusal words all use it.
- **Start-up warning** outside development when `TRIAL_CARD_SECRET` is unset *or shorter than
  32 characters* (`lib/hardening.mjs`), and the `STRIPE_SECRET_KEY` warning now says trials
  cannot be used either.
- **The card step always shows** for a trial whose card is not checked
  (`OnboardingCopilot.tsx`). When the server cannot run the check, it says "Card checks aren't
  working right now. Please try again later, or tell us." instead of offering the button
  (`TrialCardStep.tsx`).
- **The refusal words follow the server**: `card_check_required` keeps its code and status
  (402), but its `detail` is `cardRequiredDetail(configured)` (`platform/account-rules.mjs`):
  "Add a card..." when the check can run, "card checks aren't working right now" when not.

To make it stricter (refuse to start, or switch self sign-up off without the check), change
`startupProblems()` in `hardening.mjs` or `signupOn()` in `auth-signup.mjs`. Not done: that is
an owner's call.

## Settings

| Setting | For |
|---|---|
| `TRIAL_CARD_SECRET` | At least 32 characters. Named in the start-up warnings outside development when missing or short: without it no trial can draw a zone or run a scan. |
| `STRIPE_SECRET_KEY` | Its start-up warning now also says no trial can be used without it. |

## Tests

    node --test tests/unit/join-pay.test.mjs tests/unit/boot-hardening.test.mjs tests/unit/trial-card-rules.test.mjs
    node scripts/dev/test.mjs tests/integration/join-pay.test.mjs tests/integration/account-lifecycle.test.mjs tests/integration/catalogue.test.mjs tests/integration/signup.test.mjs tests/integration/trial-card.test.mjs

## Left for others

- `docs/core/pay-trial-card.md` (not this package's file) is out of date: line 93 names the
  refusal `trial_card_needed`, line 101 says enforcement follows `cardCheckOn()` ("the same rule
  the card step uses"), and line 170 lists `trial_card_needed` enforcement as left. The code
  always enforces, answers `card_check_required`, and only the words depend on `cardCheckOn()`.
- `docs/core/pay-lifecycle.md` line 233 says its test switches the stub to "no"; it now uses
  the real function and `platform.trial_card_check`.
- `platform.access()` (620) asks for a checked card only for capabilities of kind `scan`.
  `auto-trace` (kind `feature`, in the trial plan, calls the outside gateway) answers `ok` for an
  unchecked trial once switched on. It is in `testing` today, so no customer reaches it. Before
  switching it on, the owner should decide whether every capability that calls an outside
  service needs the card (a new migration redefining `platform.access`).
- `app/.env.example` already lists `TRIAL_CARD_SECRET`; nothing to change there.
