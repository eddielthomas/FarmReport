# Card check at trial sign-up (one card, one trial)

Built 2026-12-21, wave 4, on its own branch (`pay-trial-card`). Owner's decision 2: a trial
checks a card; Stripe verifies it, nothing is charged, the card is not kept; only a scrambled
fingerprint is stored; one card, one trial for 12 months, alongside one trial per piece of
land (`platform.trial_land`).

## How it works

1. **Sign-up** is unchanged (name, email, farm name; a link to choose a password). When the
   server runs the check (`GET /auth/config` → `card_check: true`: sign-up on, Stripe and
   `TRIAL_CARD_SECRET` set), the sign-up page says: "Before you add your first farm, we ask you
   to check a card. We check your card so each farm gets one free trial. Nothing is charged and
   we don't keep the card." Otherwise it says nothing about a card. The public price of the
   trial plan reads "Free for 14 days · Card checked, never charged" (`src/crm/lib/plan-price.ts`,
   used by the public pricing section and the app).
2. **First run.** When a trial account opens *Add a farm* (`/operations.html?view=onboard`),
   the card step (`src/crm/components/farm/TrialCardStep.tsx`) replaces the wizard until the
   card is checked. An owner presses *Check my card*; other roles are told an owner must do it.
   Everyone may still look around. While the status is loading the page says "Loading…"; if
   the status cannot be read, the wizard shows with a `role=alert` note to reload.
   Coming back from Stripe (`?card=checking&session=cs_…`, Stripe fills in the id), the step
   waits for Stripe's message about *that* page (`sessionHandled`), polling every 2 s for up
   to a minute; an older refusal still saved is hidden meanwhile, so a new card is never shown
   the old card's answer.
3. **`POST /billing/trial/card`** (owner of the account only, never staff; 403 otherwise).
   Refuses with 409 `not_on_trial` when the plan in force is not the trial, 409
   `already_checked` when done, 503 `card_check_not_configured` without Stripe or
   `TRIAL_CARD_SECRET`. Otherwise it opens a Stripe Checkout page in **setup mode**: cards only
   (`payment_method_types: ['card']`), Link hidden, no line items, so nothing can be charged.
   An open page is reused. Only one start runs at a time per account in a process (a burst of
   clicks shares one answer: one Stripe customer, one page). Each page gets its own
   idempotency key, so a page already completed is never handed out again. At most
   `TRIAL_CARD_DAILY_PAGES` (10) new pages per account per day (`platform.trial_card_page`):
   then 429 `too_many_attempts` with plain words. This caps card testing from one account and
   the Stripe calls one account can cause.
4. **Webhook** `checkout.session.completed` (handler in `billing/trial-card.mjs`, `events`,
   already read by `billing/handlers.mjs`; `webhook.mjs` is unchanged). Only sessions with
   `mode: 'setup'` and `metadata.purpose = 'trial_card'` are ours. The account comes from our
   record of the Stripe customer (`billing.customer`), never from metadata. It reads the
   SetupIntent, then its PaymentMethod, and:
   - a typed card: `platform.trial_card_claim(tenant, hmac)` claims it, or answers `card_used`
     when another trial claimed it in the last 12 months;
   - a wallet card (Apple Pay, Google Pay, Link) or not a card: refused, the owner may try a
     typed card;
   - an account no longer on the trial when the page finishes (upgraded meanwhile): nothing
     is claimed (`trial_card_not_on_trial`), so that card stays free for a trial;
   - in every case the PaymentMethod is **detached** from the Stripe customer, so no card is
     kept and nothing can be charged later;
   - then the page is marked handled (`platform.trial_card_page.handled_at`) so the screen
     stops waiting.
   Outcomes recorded on the event: `trial_card_checked`, `trial_card_card_used`,
   `trial_card_wallet`, `trial_card_not_card`, `trial_card_already_checked`,
   `trial_card_not_on_trial`, `unknown_customer`, `trial_card_no_card`, `trial_card_not_done`. Without `TRIAL_CARD_SECRET` the handler fails
   (kept as failed; Stripe retries) rather than store a weak value.
5. **`GET /billing/trial/card[?session=cs_…]`** (anyone signed in): `{ required, checked,
   state, message, why, sessionHandled, configured, canStart }`. `required` is true when the
   plan in force (`platform.plan_for`) is `trial`. `sessionHandled` is true/false for a page of
   this account named in `?session=`, null otherwise. The refusal for a card another trial
   holds does not say the card is known to us: "This card can't start a free trial. Try
   another card, choose a paid plan, or tell us if you think this is a mistake."
6. **Clean-up.** Claims last 12 months (`platform.trial_card_months()`, the one place) and are
   then **deleted**: by `platform.trial_card_prune()` at the start of every claim, and once a
   day from `api/v1/index.mjs` (`repeat('trial-card-prune', …)` → `pruneClaims()`).

## What is stored (migration `610_trial_card.sql`)

- `platform.trial_card (card_hash PK, account, claimed_at)`: HMAC-SHA256 of Stripe's card
  fingerprint keyed with `TRIAL_CARD_SECRET`. Never the fingerprint, never card details.
  The column is `account`, not `tenant_id`, and there is no foreign key, so erasing an account
  (`iam/close-account.mjs`) leaves it, like `platform.trial_land`. It is deleted 12 months
  after the claim (above), so nothing about an erased account is kept longer than that.
  Claims for one account are serialised (an advisory lock per account, then per card), so two
  cards completed at once for one account give one claim.
- `platform.trial_card_check (tenant_id PK → iam.tenant, state checked|refused, reason)`: this
  account's own result. Erased with the account.
- `platform.trial_card_page (session_id PK, tenant_id → iam.tenant, created_at, handled_at)`:
  pages opened (for the daily cap and the screen's wait). Rows older than two days are
  deleted when the account opens a page; erased with the account.
- None of these tables is readable by customer connections (`farm_app`).
- Stripe itself still has the SetupIntent and the detached PaymentMethod in its records (as the
  card processor); we cannot use it again.

## For the lifecycle engineer (owner of `platform/catalogue.mjs`)

**MERGE BLOCKER: enforcement is not wired yet; that is your change.** On this branch alone a
trial can still draw zones and run scans without a checked card (only the onboarding wizard
is gated). Decision 2 holds only once your change calls the function below. Call, inside the customer transaction
where the trial-land check runs today (`catalogue.mjs`, `plan.plan_key === 'trial'`):

    SELECT platform.trial_card_checked($1) AS ok   -- $1 = req.tenant.id

`false` → refuse drawing zones and running scans with **402 `card_check_required`** and
`detail: cardRequiredDetail(configured)` (from `platform/account-rules.mjs`). The wizard already
shows that code in words (`farm-words.ts` `createProblemText`, which uses `detail` when sent). Inside a customer transaction
the function answers only for that account (it raises otherwise); on the platform connection
(workers) it answers for any account. It says only whether a check is done: you decide that
the account is on a trial.

Enforcement is **always on** (owner's decision 2: the card check is required; it is never
treated as done when the server cannot run it). Only the refusal's words and the card step's
button depend on `cardCheckOn()` (`billing/trial-card.mjs`: Stripe and `TRIAL_CARD_SECRET`
set): when the check can run, the words say "Add a card..." and the card step offers its
button; when it cannot, both say card checks aren't working right now (see
`docs/core/join-pay.md`). Trial accounts that exist before this ships have no check and are
held at the card step too.

## Apple Pay and Google Pay

Stripe's docs: for wallets that tokenize the card (Apple Pay always uses a device token, DPAN;
Google Pay usually does), `card.fingerprint` is of the token, not of the card number, and
wallet cards do not share a fingerprint with the same card typed in. So the same card on
another phone, or typed in, would look new: the check cannot work for them, and they are
refused for it with a plain message ("Please type in your card number. Cards from Apple Pay,
Google Pay or other wallets can't be checked this way, so they can't start a trial."). The card
step says so before the owner opens the page. Checkout cannot hide Apple Pay or Google Pay per
session (only Link, which is hidden); the owner may turn them off in the Stripe dashboard, but
that also hides them from paid checkouts. Google Pay with a real card number (`fpan`) could be
accepted later; not done (rare, and cannot be told apart before the page).

## Settings

| Setting | For |
|---|---|
| `TRIAL_CARD_SECRET` | 32+ characters. Keys the hash. Without it the check is off (start answers 503; the card step is not shown). **Set once**: changing it forgets every earlier claim. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE` | As in `pay-foundation.md`. |
| `APP_ORIGIN` | Where Stripe returns (`/operations.html?view=onboard&card=checking`). |

## Decisions taken (cautious, easy to change)

- Wallet cards are refused for the check (above).
- The card step shows only when the server can run it (`configured`); the GET failing never
  blocks the wizard.
- A refused account may try another card at once, up to 10 new pages a day (each card it
  uses is detached; a card held by another trial is refused each time, in words that do not
  say the card is known to us).
- The daily page cap and the one-start-at-a-time rule: the cap is in the database (holds
  across processes); one-start-at-a-time is per process (two API processes could each make
  a page in the same instant; the second completed page then gives `already_checked` and is
  detached, so no harm).
- An account that is checked cannot check a second card; a second page completed anyway (rare)
  is detached and changes nothing (`already_checked`).
- The privacy notice should mention the scrambled card fingerprint, kept with the account id
  for 12 months after the trial started and then deleted (true since the clean-up above). Not
  edited here (not my files); for the owner.

## Tests

    node --test tests/unit/trial-card-rules.test.mjs
    node scripts/dev/test.mjs tests/integration/trial-card.test.mjs

The integration test: two accounts with the same card, the second refused; a different card
works; the stored value is not the fingerprint and no card detail is stored; the card is
detached; a replayed event and a re-run of the same session do nothing twice; a wallet card is
refused; after a refusal the screen waits for its new page (`sessionHandled`) instead of the
old answer; a page completed before the webhook is not handed out again; a page finished after
leaving the trial claims nothing; a burst of 20 clicks makes one customer and one page; the
daily page cap answers 429; two cards for one account at once give one claim; the claim
survives erasing the account and is deleted after 12 months (daily clean-up and at a claim);
an unknown customer changes nothing; customer connections can ask only about their own account
and cannot read the claims. The stand-in Stripe (`tests/fixtures/fake-stripe.mjs`) gained
setup intents (read), payment methods (read, detach), `completeSetup()`, and fills
`{CHECKOUT_SESSION_ID}` into `success_url` as Stripe does.

## Review round (2026-12-21)

Fixed after the general and security reviews: stale refusal shown on a new card (major); claims
never deleted (major); an idempotency key that could hand back a completed page; claims made
after leaving the trial; no limit on starts (burst and card testing); refusal words that said
the card was known; sign-up wording that was wrong (asked "after you sign in") and shown even
when the check is off; no loading or failure state on the onboarding gate; a word lookup
without an own-property guard; claims for one account not serialised; no words for 402
`trial_card_needed` (the refusal is now `card_check_required`). Enforcement in `catalogue.mjs`:
**done** (pay-lifecycle, always on; `docs/core/join-pay.md`).

## Left out

- ~~Enforcement in the access rules~~: done in `catalogue.mjs` by pay-lifecycle (always on).
- A staff page to clear a wrongly refused card (by hand today: delete the row in
  `platform.trial_card` whose `account` is the first trial).
- A test that the screens render (no browser runs here); the screens were type-checked only.
