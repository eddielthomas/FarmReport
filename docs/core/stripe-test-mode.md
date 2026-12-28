# Stripe test mode: one sitting that proves what the stand-in cannot

Written 2026-12-28 (`wave11/stripe-guide`). For the owner, the day a Stripe **test** account
exists. Nothing here sells anything, approves a plan, or touches live mode. Everything is
done with test keys and Stripe's published test cards; no real card is ever used.

The app's tests run against a stand-in Stripe (`app/tests/fixtures/fake-stripe.mjs`). It copies
what Stripe's documentation says, but only real Stripe can prove these:

1. A monthly-to-yearly upgrade charged now: Stripe's preview equals the invoice, to the cent,
   with Stripe Tax on.
2. Cancelling in the portal while a cheaper plan is waiting for the renewal.
3. Webhooks from the Stripe CLI: the signature, events out of order, retries.
4. A refused card and a 3-D Secure card on an upgrade.
5. Promotion codes, including a 100%-off credit pack.
6. Card fingerprints across test cards; no Link button on the card-check page.

Most of it is one command (`stripe-test-check.mjs`, part B). The portal, the 3-D Secure
challenge and the CLI are clicks (part C).

Plan about an hour. Settings below are named, never shown: put the values in
`app/.env.local` yourself and never paste them anywhere else.

---

## A. Set up (once)

### A1. In the Stripe dashboard

1. Create the Stripe account, or sign in. Use **test mode**. Stripe now calls it a
   **Sandbox**: top left, pick or create a sandbox. Every key it gives starts `sk_test_` /
   `pk_test_`. If a key starts `sk_live_`, stop: it is the wrong one.
2. **Developers → API version**: note the account's default. The app pins
   `2026-06-24.dahlia` on every call it makes, so the default does not change what the app
   sends. Stripe's current docs show newer versions (`2026-09-30.endive`,
   `2026-12-16.endive`). Leave the default alone.
3. **Developers → API keys**: reveal the **secret key** of the sandbox. It goes in
   `STRIPE_SECRET_KEY` (A2). The publishable key is not needed.
4. **Settings → Tax** (Stripe Tax):
   - Turn Stripe Tax on, and give the business's origin address.
   - **Default product tax code**: *Software as a service (SaaS) – business use*.
     The app's prices do not set their own code, so this one applies.
   - **Registrations → Add**: United States, **Washington**. This is a test registration
     only. The check's throwaway customers live in Seattle, and Washington taxes software
     services, so tax shows up on the invoice. Without a registration Stripe adds $0 tax.
     The check then fails `upgrade_now` with "Stripe Tax added no tax".
5. **Settings → Payments → Payment methods**: leave **Link** as it is. The card-check page
   hides Link itself (`wallet_options.link.display = never`); check B shows it. Apple Pay and
   Google Pay can only be switched off here. The app refuses them on the card check with a
   plain message, so you can leave them on.
6. **Settings → Billing → Customer portal**: change nothing. The app writes its own portal
   configuration in A3.

### A2. Settings in `app/.env.local` (names only)

| Setting | Value |
|---|---|
| `STRIPE_SECRET_KEY` | the sandbox's secret key (`sk_test_…`) |
| `STRIPE_WEBHOOK_SECRET` | the `whsec_…` that `stripe listen` prints (A4). It changes when you log the CLI in again: update it then. |
| `STRIPE_PROMOTION_CODES` | `1` (or leave out): promotion code box on checkout |
| `TRIAL_CARD_SECRET` | 32+ random characters, if not already set (card check) |
| `APP_ORIGIN` | as it is now (`http://localhost:5275` in development) |

**Do not set `STRIPE_API_BASE`.** It points the app at the stand-in Stripe used by tests.
The app refuses it with a live key anyway.

### A3. Make the test prices and the portal (needs the local Report.Farm database)

From `app/`, with the API stopped or running (either works):

```
node --env-file=.env.local scripts/billing/stripe-setup.mjs prices
node --env-file=.env.local scripts/billing/stripe-setup.mjs portal
```

- `prices` makes a Stripe test price for every **draft** plan and credit pack and links it.
  It never approves anything. Expected: `N price(s) made and linked.`
- To buy in the app, a plan must be **approved** on the control page. Approving here only
  affects this local database, but it is your decision. Approve the plans you want to try
  (at least Basic monthly, Pro yearly, a cheaper plan, and a credit pack). Then run
  `portal` again. Expected: `Portal configuration bpc_…: card, invoices, cancel at period end; …`.
- Test prices exist only in the sandbox. When you go live, `prices` is run again with the
  live key.

### A4. The Stripe CLI

1. Install the Stripe CLI (docs.stripe.com/stripe-cli), then `stripe login` and choose the
   same sandbox.
2. Start the API (`node --env-file=.env.local api/server.mjs`, port 5180 by default). In
   another window, run:

```
stripe listen --forward-to http://localhost:5180/api/v1/billing/webhook --events checkout.session.completed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,customer.subscription.paused,customer.subscription.resumed,invoice.upcoming,invoice.paid,invoice.payment_failed,invoice.finalized,invoice.updated
```

   These are the events the app acts on (`api/v1/billing/handlers.mjs`). Current CLIs need
   `--events` (or `--all-snapshot`) with `--forward-to`.
3. It prints `Ready! Your webhook signing secret is whsec_…`. Put that value in
   `STRIPE_WEBHOOK_SECRET`, then **restart the API** so it reads it.
4. The CLI sends events in the account's default API version (`--latest` for the newest).
   The app reads each subscription and invoice again from Stripe, in its pinned version,
   before acting on it. So the shape of an event's body does not matter. Later, a real
   webhook endpoint in the dashboard is set to `2026-06-24.dahlia` (pay-foundation.md).

---

## B. The check script (about 5 minutes)

From `app/`, with the API and `stripe listen` running:

```
node --env-file=.env.local scripts/billing/stripe-test-check.mjs --webhook-url http://localhost:5180/api/v1/billing/webhook
```

What it does:

- It refuses to start without a test secret key. It refuses any live key, and stops if
  Stripe says the account is live. It never prints the key.
- It makes a throwaway product and four prices: $19/month, $9/month, $420/year and a $25
  pack. Each check runs on its own throwaway customers, each on a Stripe **test clock**. A
  test clock is a fake calendar, so "half the month later" takes seconds.
- It prints one line per check, then `N passed, N failed, N skipped`.
- Then it cleans up. Deleting a test clock deletes its customers and their subscriptions.
  The prices and the product are archived (Stripe never deletes a price). The coupon is
  deleted and the promotion code switched off. Add `--keep` to leave it all in place and look
  at it in the dashboard (`--keep` also prints the 3-D Secure invoice page and the card-check
  page for part C).
- `--only upgrade_now,cancel_with_schedule` runs some checks only.
- If a clock is slow, add `--clock-wait 300`.
- It never touches the database or the app's own prices. The webhook checks post to the
  running app.

| Check | What it proves | Expected line |
|---|---|---|
| `upgrade_now` | $19/month, half the month gone, to $420/year, made **exactly as the app makes it** (`billing_cycle_anchor: now`, `proration_behavior: always_invoice`, `payment_behavior: pending_if_incomplete`, the preview's `proration_date`). Test card `pm_card_visa` (4242 4242 4242 4242). | `PASS … preview $X = invoice $X (tax $T); a year from <today>`. $X is about $410.50 plus Washington tax. Before tax it must be the same to the cent; tax must be above $0. |
| `upgrade_declined` | The same upgrade with `pm_card_chargeCustomerFail` (4000 0000 0000 0341: the card attaches, every charge fails) | `PASS card refused: plan kept, invoice open with a pay page` |
| `upgrade_3ds` | The same with `pm_card_authenticationRequired` (4000 0027 6000 3184: every payment needs 3-D Secure) | `PASS card needing a 3-D Secure check: plan kept, invoice open with a pay page` |
| `cancel_with_schedule` | A cheaper plan waiting in the app's schedule (as the billing screen makes it), then a cancel at the period end (what the portal's Cancel does), then the clock past the period end | `PASS cancel accepted with the schedule attached; ended at the period end …, not renewed on the cheaper plan` |
| `promo_codes` | A pack checkout page with the promotion code box, made as the app makes it | `PASS checkout page offers a promotion code box` |
| `promo_100_pack` | A 100%-off once coupon and promotion code on the $25 pack | `PASS a $25.00 pack with the 100%-off code costs $0.00 (no-cost order; code RFCHECK…)` |
| `card_fingerprint` | `pm_card_visa` on two customers, `pm_card_mastercard` (5555 5555 5555 4444) on one | `PASS the same card on two customers has one fingerprint; another card has its own` |
| `setup_page_no_link` | The card-check page, made as `billing/trial-card.mjs` makes it | `PASS setup page: cards only, Link display never` |
| `webhook_signed` | An event signed with `STRIPE_WEBHOOK_SECRET` reaches the app | `PASS taken (…)`. `unknown_customer` or `not_found_at_stripe` is expected: the throwaway customer is not an app account. |
| `webhook_duplicate` | The same event id again | `PASS the same event again is acknowledged and not run twice` |
| `webhook_bad_signature` | Signed with another secret | `PASS a wrong signature is refused (400)` |
| `webhook_stale` | Signed 10 minutes ago (the app allows 5) | `PASS a signature 10 minutes old is refused (400)` |

**If a line says FAIL**, copy the whole output (it contains no key) and pass it on. The FAILs
that matter most:

- `upgrade_now` with "preview … but invoice …": Stripe charges a different amount from the
  one the screen shows. The app refuses such a switch (`change_differs`), so nobody is
  overcharged. But a customer could never complete the upgrade.
- `upgrade_declined` / `upgrade_3ds` with "Stripe answered with an error": `plan-change.mjs`
  expects a waiting change (`pending_update`), not an error. It needs changing.
- `cancel_with_schedule` with "Stripe refused cancelling while the downgrade waits": the app
  must release its schedule before a cancel (see "Cancel while a downgrade waits" below). The
  line also says whether releasing first worked.
- `promo_100_pack` not $0.00: a 100%-off pack cannot go through Checkout.

---

## C. By hand (about 30 minutes)

Use the app at `http://localhost:5275`, signed in as the owner of a test account. Keep
`stripe listen` running and watch its window: every event should show `[200]`.

### C1. Upgrade charged now, in the app (Stripe Tax on)

1. Buy **Basic monthly** at checkout with card **4242 4242 4242 4242**, any future expiry,
   any CVC. Use a Washington billing address (for example, Seattle, WA 98101) so tax shows.
2. Billing screen → switch to **Pro yearly**. Write down the amount the preview shows.
3. Confirm. **Expected:** "switched", and the invoice in the dashboard (Customers → the
   customer → Invoices) has **exactly** the amount the preview showed, tax included. The plan
   renews yearly from today. A `customer.subscription.updated` event and an `invoice.paid`
   event come through `[200]`.

### C2. Refused card and 3-D Secure on an upgrade

1. In **Manage billing** (the portal), change the card to **4000 0000 0000 0341**. Try an
   upgrade. **Expected:** the screen says payment is needed and links to Stripe's invoice
   page. The plan is unchanged. A second upgrade attempt answers "payment pending".
   `invoice.payment_failed` comes through.
2. Change the card to **4000 0027 6000 3184** and try again. **Expected:** the same. Open the
   invoice page from the screen and complete the 3-D Secure test window with **Complete**.
   **Expected:** the invoice is paid, Stripe applies the waiting change, and the billing
   screen shows Pro yearly after the `customer.subscription.updated` event.
3. Put **4242 4242 4242 4242** back as the card.

### C3. Cancel in the portal while a downgrade waits

1. On a yearly plan (or the Pro yearly from C1), switch to a cheaper plan. **Expected:**
   "You keep … until <date>, then the new plan starts". The dashboard shows a subscription
   schedule on the subscription.
2. Open **Manage billing** and choose **Cancel plan**.
   - **Expected (Stripe's docs):** Cancel is offered and works. The subscription shows
     "Cancels <date>", and the account keeps its plan to that date.
   - **If Cancel is missing or Stripe shows an error:** write down exactly what it says.
     Then, as a workaround, choose **Keep my current plan** on the billing screen (this drops
     the waiting switch) and cancel in the portal again. Report it: the app would then need
     to release its schedule before sending people to cancel.
3. To see the end without waiting a year: in the dashboard, open the customer's **test clock**
   (Billing → Test clocks) if the customer was made on one. A customer made by checkout in
   the app is not on a clock, so for that part rely on `cancel_with_schedule` in part B.

### C4. Webhooks: out of order and retries

1. **Retry:** stop the API (leave `stripe listen` running) and make any change, for example
   update the card in the portal. The CLI shows the delivery failing. Start the API again,
   copy the event id (`evt_…`) from the CLI window and run `stripe events resend evt_…`.
   **Expected:** `[200]`, and the billing screen is up to date.
2. **Twice:** run `stripe events resend evt_…` again for the same event. **Expected:** `[200]`;
   the app answers `deduped` (it is not run twice).
3. **Out of order:** take an *older* `customer.subscription.updated` event id from C1 (from
   before the switch) and resend it after the newer ones. **Expected:** `[200]`, and the
   billing screen still shows the *current* plan. The app reads the subscription again from
   Stripe instead of trusting the old event.
4. **Signature:** part B's `webhook_bad_signature` covers it. Optionally, put a wrong value in
   `STRIPE_WEBHOOK_SECRET`, restart the API, and make a change. **Expected:** the CLI shows
   `[400]`. Put the right value back and restart.

### C5. Promotion codes and a 100%-off pack

1. Dashboard → **Product catalog → Coupons → New**: 100% off, **Once**. Add a **promotion
   code**, for example `FREEPACK`.
2. In the app, buy a credit pack. On Stripe's page, choose **Add promotion code**, enter
   `FREEPACK`. **Expected:** the total is $0.00 and Stripe asks for no card. After
   **Complete**, the credits are granted. The app accepts `no_payment_required` as paid.
3. A plan checkout also shows the code box (on unless `STRIPE_PROMOTION_CODES=0`).
4. Switch the code off in the dashboard afterwards.

### C6. Card fingerprints and Link on the card-check page

1. Sign up a new trial account and start the card check. **Expected:** Stripe's page shows
   card fields only. There is **no Link button** and no "Save with Link" box.
2. Finish it with **4242 4242 4242 4242**. **Expected:** checked. Sign up a second trial
   account and use the same card number. **Expected:** refused, "This card can't start a free
   trial. …" (one card, one trial). Part B's `card_fingerprint` proves Stripe gives the
   same test card the same fingerprint across customers.
3. On the second account, use **5555 5555 5555 4444**. **Expected:** checked. A different card
   is a different fingerprint.

---

## Afterwards

- `stripe listen` can be stopped. Its `whsec_…` stays valid for that CLI login.
- Test data can stay. To wipe a sandbox completely, use Developers → *Delete all test data*
  (or delete the sandbox). The check script already removed what it made unless `--keep`
  was used.
- Report back: part B's output, and for each part C step, "as expected" or what happened
  instead.

---

## Cancel while a downgrade waits: what Stripe's docs say

Sources, read 2026-12-28 through Context7 (docs.stripe.com was not reachable directly from
this machine that day):

- https://docs.stripe.com/customer-management, *Limitations*: "Customers can't update
  subscriptions that have an update scheduled with a subscription schedule while the scheduled
  update is in place. If the scheduled update also disables cancellation, customers must
  remove it before canceling. If your portal configuration allows updates at the end of the
  billing period, customers can remove the scheduled update in the portal."
- https://docs.stripe.com/billing/subscriptions/subscription-schedules: "If a subscription has
  a subscription schedule attached, use the Subscription Schedule API to modify the
  subscription, instead of the Subscriptions API."
- https://docs.stripe.com/api/subscription_schedules/release: releasing "removes the
  schedule and its remaining phases without canceling an existing subscription".

What this means for us:

- The portal blocks *updates* (plan changes) while a schedule waits. It blocks *cancel* only
  when "the scheduled update also disables cancellation". The app's schedule does not do
  that: it is two phases, `proration_behavior: none`, `end_behavior: release`, with nothing
  about cancelling. So by the docs, Cancel stays available.
- The docs do **not** say a release is needed first. So **no code was changed**. Part B's
  `cancel_with_schedule` and step C3 test it on real Stripe. The script already reports the
  fix to make if Stripe refuses ("the app must release its schedule before a cancel") and
  checks that releasing first works.
- Our portal configuration has plan updates off, so the docs' "remove the scheduled update in
  the portal" route does not exist for our customers. The way to drop a waiting switch is the
  billing screen's **Keep my current plan**.
- Not checked in the docs, and left open: after a cancel at the period end, the app's daily
  pass leaves a cancelling subscription alone (`refreshQuantity` stops at
  `cancel_at_period_end`). The `billing.plan_switch` row then stays `scheduled` until the
  subscription ends. The billing screen may still mention the waiting switch next to "cancels
  on <date>". This is cosmetic: `cancel_with_schedule` shows the subscription ends and is not
  renewed cheaper. Worth tidying once C3 shows what Stripe really does.

## Version notes (pinned `2026-06-24.dahlia`, stripe-node 22.3.0, against the docs of 2026-12)

- Stripe's current docs and examples use newer API versions (`2026-09-30.endive`,
  `2026-12-16.endive`). Every call from the app and from the check script sends
  `2026-06-24.dahlia` (`billing/rules.mjs`). The integration test checks that every call the
  script makes carries it.
- Promotion codes name their coupon under `promotion: { type: 'coupon', coupon }` (not the
  older top-level `coupon`). This is checked against stripe-node 22.3.0's types; the script
  uses it.
- Invoices give tax as `total_taxes` (the old single `tax` field is gone). The app's
  `chargeOf` uses `total − subtotal`, which works in both.
- Flexible billing mode is the default: a change of interval does not reset the period by
  itself, hence `billing_cycle_anchor: 'now'` (pay-proration.md).
- Test mode is now called a **Sandbox** in the dashboard and CLI docs. Keys are still
  `sk_test_…`.
- Stripe CLI: `--forward-to` now needs `--events` or `--all-snapshot` (A4).
- Checkout no-cost orders: a 100%-off coupon or promotion code makes a payment-mode page free
  (docs.stripe.com/payments/checkout/no-cost-orders). The session then completes with
  `payment_status: no_payment_required`, which `billing/packs.mjs` accepts.

## Files

- `app/scripts/billing/stripe-test-check.mjs`: the check (part B).
- `app/tests/integration/stripe-test-check.test.mjs`: runs the check against the stand-in and
  the app's webhook. It covers every check passing, clean-up, refusal of live, publishable,
  missing and malformed keys (nothing sent, key never printed), a "live" account answer, a
  Stripe that refuses cancel-with-schedule, zero tax, and skipped webhook checks.
- `app/tests/fixtures/fake-stripe.mjs`: the stand-in now also has test clocks, customers
  (update, delete, on a clock), subscriptions made directly, Stripe's test cards by name
  (fingerprints, refused and 3-D Secure charges), coupons, promotion codes, checkout discounts,
  archiving, `cancel_at_period_end`, and `fake.refuseCancelWithSchedule`.
