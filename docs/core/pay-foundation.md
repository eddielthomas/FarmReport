# Payments groundwork (Stripe)

Built 2026-12-20, wave 3, on its own branch. Nothing is charged: plan prices are still
drafts, and a draft plan cannot be bought. This work makes Stripe safe to switch on and
testable without the network, and leaves hooks the next wave plugs into without editing
shared files.

## What it does

- **Stripe client** (`app/api/v1/billing/stripe.mjs`, rules in `billing/rules.mjs`).
  Pinned to API version **`2026-06-24.dahlia`**, the version the installed `stripe` package
  (22.3.0) was built for (`node_modules/stripe/esm/apiVersion.js`; a unit test fails if the
  package changes). **Set the webhook endpoint in the Stripe dashboard to the same
  version**, or events arrive in another shape. `STRIPE_API_BASE` points the client at a
  stand-in. Plain http is allowed only to this computer (127.0.0.1, localhost) and never
  when `NODE_ENV=production`, whatever else NODE_ENV says; with a live key (`sk_live_`)
  `STRIPE_API_BASE` must not be set at all. A refused setting makes billing say "not
  connected", on the screen too. Requests time out after 10 seconds with one retry; the
  webhook's own calls use 8 seconds and no retry (Stripe retries the whole event).
- **Webhook** (`billing/webhook.mjs`), audit R20. Signature and timestamp (5 minutes) are
  checked. Each event is recorded once, then claimed in one short statement that sets a
  two-minute lease (`claimed_until`), so two deliveries at once never both run it (the
  second gets 409 and Stripe retries), and one that crashed mid-way is taken over when the
  lease runs out. **No database connection is held while the handlers run**: the first
  version held a transaction open while its handlers asked the pool for a second
  connection, and ten events at once (one month-end renewal run) deadlocked the whole API.
  A test now sends more events at once than the pool has connections. An event counts as
  done only when every handler succeeded (`handled = true`). On a failure it keeps
  `attempts`, `last_attempt_at` and the last `error`, answers 500, and Stripe's retry runs
  it again. `outcome` says what happened: `synced`, `ignored` (no handler for that type),
  `unknown_customer`, `not_found_at_stripe`, `duplicate_subscription`.
- **Handler registry** (`billing/handlers.mjs`). Which code runs for which event type. Several
  handlers may share a type. `packs.mjs` and `trial-card.mjs` export `events = {}`, already
  read by the registry: fill those in and nothing else changes. Handlers must be safe to run
  twice (a failed event is run again in full), must not hold a database connection while
  calling Stripe, and pass `WEBHOOK_STRIPE_CALL` (rules.mjs) as the options of each Stripe
  call.
- **Subscription sync.** On every subscription event (and a completed subscription checkout)
  the subscription is fetched again from Stripe and that copy is kept. This fixes events
  arriving out of order and payloads in another API version. Billing periods come from the
  subscription items (latest start, earliest end). The plan comes from the **price**
  (`STRIPE_PRICE_*`), never from metadata. The account comes from our own record of which
  Stripe customer belongs to which account (`billing.customer`), never from metadata.
  - A customer we do not know (an erased account, or one made outside the app): the event is
    recorded with `unknown_customer` and handled; nothing else is written.
  - A price we do not know: the event **fails** and is kept with `unknown_price …`, so a
    paying customer is never left without a plan by a settings mistake. Fix the price
    settings and Stripe's retry (or a resend from the dashboard) completes it.
  - A second live subscription for an account that already has one: kept as Stripe has it,
    the event's outcome is `duplicate_subscription`, and the server log says so. Nothing is
    cancelled or refunded automatically (decision 12 below).
- **Invoice sync.** Invoice events are also read again from Stripe, so an older
  `invoice.finalized` arriving after `invoice.paid` cannot show a paid invoice as open. An
  invoice Stripe no longer has (a deleted draft) is recorded as `not_found_at_stripe`.
- **Checkout** (`billing/subscriptions.mjs`, `createCheckoutSession` in `stripe.mjs`).
  Refused (409 `already_subscribed`) while the account has a subscription that still exists
  (anything but `canceled`, `incomplete`, `incomplete_expired`). Two checks: our own table
  (quick), then **Stripe itself** (`subscriptions.list`), because our table only learns of a
  subscription when its webhook has run, or never if the webhook fails. Before a new
  checkout page is made, the customer's other open checkout pages are **closed**
  (`checkout.sessions.expire`); an open page for the same price is reused. So choosing
  Starter and then Growth can never leave two payable pages. Customer creation and the
  checkout session carry idempotency keys (one customer per account; the same plan within
  ten minutes reuses the session, and a key never brings back a page that was closed).
  `plan_key` must be a string of at most 40 characters. A Stripe failure answers 502
  `stripe_error` only; Stripe's own message stays in the server log. Promotion codes are
  off unless `STRIPE_PROMOTION_CODES=1`. Only an owner of the account itself may start a
  checkout or open the billing portal; **staff (`platform:admin`) never can**, even inside a
  customer's account.
- **Which plan an account is on** (`platform.plan_for`, migration 390). The live
  subscription (active, trialing, past_due) decides, newest first, even if a newer row is
  not live. A subscription that really began and ended (canceled, unpaid, paused) leaves no
  plan, as before. A checkout that was never paid (incomplete) no longer takes away the
  plan the account had.
- **Database rights** (migration 390, PAY-20). Customer connections (`farm_app`) may read
  `billing.customer`, `billing.subscription` and `billing.invoice` and never write them, and
  cannot read `billing.webhook_event` at all. The webhook and `ensureCustomer` write on the
  platform connection, with the account taken from the session or from `billing.customer`.
  **New billing tables are read-only for customer connections by default** (390 reverses
  the default 330 set, which made every future billing table writable). A migration that
  adds a billing table customers must write grants it itself, and adds it to
  `WRITABLE_BILLING` in `tests/integration/billing-stripe.test.mjs` (today: `credit_entry`,
  `credit_hold`, `credit_lot`, and `stream`, the CRM's revenue streams). The test fails on
  any other writable billing table.
- **Routes for the next wave**, answering 501 `not_available_yet` until built, already
  wired in `app/api/v1/index.mjs`:
  `GET /billing/packs`, `POST /billing/packs/checkout` (in `billing/packs.mjs`);
  `GET /billing/trial/card`, `POST /billing/trial/card` (in `billing/trial-card.mjs`).
  Everyone signed in reaches the GETs. The two POSTs (buying) already refuse anyone but an
  owner of the account (403 `billing_admin_required`, staff included), and a test checks
  that: keep the check when filling them in.
- **Screen** (`BillingPanel.tsx`). `GET /billing/subscription` returns `blocksCheckout`,
  the same rule checkout uses. With a plan, or with a subscription that gives no plan but
  still exists (`unpaid`, `paused`), Subscribe is not offered; the other plans say "To
  change plans, open Manage billing. If this plan isn't offered there, contact us." An
  unpaid or paused subscription is explained in words ("Your last payment didn't go
  through, so your plan is on hold. Use Manage billing to update your card or restart it.").
  Refusals are said in words; the 409 no longer claims the customer has a plan.

## Testing without the network

`app/tests/fixtures/fake-stripe.mjs` is a stand-in Stripe on `fakePort(k)`: customers,
checkout sessions (create, list, expire), billing portal sessions, subscriptions (read,
list), invoices (read), Stripe's idempotent replay, `failNext` to make calls fail, `delayMs`
to make them slow, and `postEvent()` which signs an event exactly as Stripe does
(the `stripe` package's own `generateTestHeaderString`) and posts it. Set `STRIPE_API_BASE`,
`STRIPE_SECRET_KEY=sk_test_…` and `STRIPE_WEBHOOK_SECRET` before importing the harness.
Add what new work calls (setup intents, payment methods, prices, refunds) to the fixture.

    node --test tests/unit/billing-rules.test.mjs
    node scripts/dev/test.mjs tests/integration/billing-stripe.test.mjs

## Settings

| Setting | For |
|---|---|
| `STRIPE_SECRET_KEY` | Turns billing on. Test keys until prices are approved. |
| `STRIPE_WEBHOOK_SECRET` | Webhook signing secret. Without it the webhook answers 503. |
| `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH` | The Stripe Price each plan sells through; also how a subscription's plan is found. |
| `STRIPE_PROMOTION_CODES` | `1` lets customers type promotion codes. Off otherwise. |
| `STRIPE_API_BASE` | Tests: the stand-in. Plain http only to this computer and never in production; never with a live key. |
| `BILLING_SUCCESS_URL`, `BILLING_CANCEL_URL` | Where checkout returns (unchanged). |

## Decisions the owner must make (cautious default in place)

1. **Prices.** All plan versions are drafts; nothing can be bought until one is approved on
   the control page and a Stripe Price is set for it. *Default: nothing for sale.*
2. **Which plans are sold through Stripe.** Only `starter` and `growth` have a price setting.
   The `buyer` plan (the first wedge) and `enterprise` cannot be bought by card.
   *Default: sold by agreement, not checkout.* Adding one is a line in `billing/plans.mjs`.
3. **Trial length, and what happens when it ends.** Not touched. The account's own plan
   (`iam.tenant.plan`) still decides until a subscription exists. Nothing moves an account
   from `trial` to `active` after payment yet. *Default: unchanged.*
4. **Card check at the start of a trial.** Stubbed (501). *Default: no card check.*
5. **Credit packs:** sizes, prices, expiry. Stubbed (501). *Default: none on sale.*
6. **Refunds and disputes.** No handler; such events are recorded as `ignored`.
   *Default: handled by hand in the Stripe dashboard.* A refund does not take a plan away.
7. **Promotion codes.** *Default: off.*
8. **Late payment.** `past_due` keeps the plan (unchanged). Stripe's retry schedule and when
   it gives up (`unpaid` or `canceled`, which remove the plan) are set in the Stripe
   dashboard. *Default: keep access while Stripe retries.*
9. **Cancelling and changing plans.** Through the Stripe billing portal; the plan stays until
   the period ends (Stripe keeps the subscription active until then). The portal's settings
   are made in the Stripe dashboard. **Launch checklist: turn on plan switching in the
   portal, with the Starter and Growth prices**, or customers who already pay cannot change
   plan by themselves (the screen tells them to contact us if the portal doesn't offer it).
   *Default: portal as Stripe sets it up.*
10. **Staff and billing.** Staff can neither start a checkout nor open a customer's billing
    portal. *Default: the customer does it; staff use the Stripe dashboard.*
11. **Tax and currency.** No Stripe Tax; prices in USD. *Default: decide before launch.*
12. **A second subscription by mistake.** Checkout now prevents it, but one made in the Stripe
    dashboard or in a race would bill twice. *Default: recorded (`duplicate_subscription`)
    and logged; staff cancel and refund it by hand in the Stripe dashboard.* Automatic
    cancel and refund is possible later.
13. **Unpaid and paused subscriptions.** They give no plan (as before) and block a new
    checkout; the customer is sent to Manage billing. *Default: as described.*

## Left out, for the next engineer

- A staff page listing failed webhook events (`SELECT * FROM billing.webhook_event WHERE NOT
  handled`) and duplicate subscriptions (`outcome = 'duplicate_subscription'`). The data is
  kept; no page and no staff alert yet.
- The pool (`db/pool.mjs`) still has no `connectionTimeoutMillis`, so any code that holds a
  connection while asking for another can still stall it. Not changed here (shared code).
- Marking an account `active` on its first paid subscription (PAY-08).
- Handlers for packs, card checks, trial lifecycle, refunds, disputes, `trial_will_end`.
- `platform.history_plan` (370) still falls back to the newest subscription row when
  `plan_for` gives no plan. Unchanged.
- The customer idempotency key is per account for 24 hours: two different owners starting
  a first checkout at the same moment would see one of them refused (502). Rare; retry works.
- `GET /billing/subscription` now shows the live subscription first, the same rule as
  `plan_for`.
- `STRIPE_PROMOTION_CODES=1` is covered by a unit test of the rule, not end to end (the API
  reads it at start-up of the test server, and the test runs with it off).
- Expiring another open checkout page and a customer paying that page at the same moment is
  a race of a second or so; if it happens, the webhook records `duplicate_subscription`.

## Review fixes (2026-12-20)

Two reviews (general, security) found and these were fixed, each with a test: the webhook
deadlocking the pool under a burst; two checkout pages for two plans both payable (and no
guard when the webhook failed); unpaid/paused accounts told "you already have a plan";
invoices overwritten by older events; http to any host unless `NODE_ENV` was exactly
`production`; the buy stubs open to every role; `plan_key` not type-checked; Stripe's
message passed to the browser; `configured: true` shown when `STRIPE_API_BASE` was refused;
new billing tables writable by customer connections by default; webhook calls able to take
60 s or more with retries.

## Trying it on a Stripe test account

`docs/core/stripe-test-mode.md`: the owner's checklist for a Stripe sandbox, and
`app/scripts/billing/stripe-test-check.mjs`, which checks on real Stripe (test keys only) what
the stand-in cannot.
