# Selling plans and credit packs (Stripe)

Built 2026-12-21, wave 4, on its own branch (`wave4/pay-sell`). Builds on the Stripe
groundwork in `docs/core/pay-foundation.md`. Follows the owner's payment decisions of
2026-12-20: every plan can be bought by card (3), no refunds (4), Stripe Tax (5), credit
packs expire 12 months after purchase (6), promotion codes on (7).

**Nothing is for sale yet.** Every plan and pack is still a draft. Nothing here approves a
plan or pack, changes a price, or switches a capability on. A plan or pack can be bought
only after the owner approves it on the control page, and approval is refused unless its
Stripe prices charge exactly the approved amounts (checked with Stripe at that moment).

## What it does

### Plans are linked to Stripe prices (`billing.stripe_price`, migration 600)

- Each plan version needs one Stripe Price per **slot**, from the shape of its price
  (`api/v1/billing/pricing.mjs`, `planSlots`):

  | Plan price | Slots | Quantity at checkout |
  |---|---|---|
  | Basic `{monthly, yearly}` | `monthly`, `yearly` (flat) | 1; the customer chooses monthly or yearly |
  | Pro `{yearly_by_acres: [...]}` | `band:160`, `band:640`, `band:2000` (flat, yearly) | 1; the band is chosen by the land the account's zones cover |
  | Business `{yearly_per_acre, yearly_minimum}` | `per_acre` (yearly) | the land the zones cover, in acres (nearest whole acre, at least 1) |
  | Buyer `{yearly_per_supplier_farm, first_farms, yearly_per_farm_after, yearly_minimum}` | `per_supplier_farm` (yearly) | the account's supplier farms (at least 1) |
  | Trial `{free_days, card_required}` | none: never sold | |

  A price with any other key is refused (`price_shape_unknown`), so a new shape can never
  be approved by accident.
- **Minimums are exact.** A per-acre or per-farm price with a minimum is a graduated
  tiered Stripe Price whose first unit costs the minimum and each later unit what it adds
  (`tiersFor`). Stripe then charges exactly `max(minimum, units × price)` (and $60 a farm
  past the first 250 for Buyer) for every quantity. Example, Business:
  `[{up_to 1: $2,400}, {up_to 2,400: $0}, {inf: $1}]`.
- **The check** (`priceMismatch`): the price must be active, in US dollars, with tax added
  on top (`tax_behavior: exclusive`), renew every month or year as the slot says (or be
  one-time, for packs), licensed, interval count 1, and charge the same as the plan at
  every quantity where either could change (both are straight lines between those points,
  so agreeing there means agreeing everywhere). Any difference is refused in words
  ("For 1 acres Stripe would charge $1; the plan says $2,400").
- **Each price sells one version only** (`stripe_price_id` is unique). So the price on a
  subscription names the exact version the customer bought, and they keep it:
  `syncSubscription` takes the plan **and version** from the price. A new version needs
  new Stripe prices, even when the amounts are the same (the setup script makes them).
- **Approval** (`platform/admin.mjs` `approvePlan`, `approvePack`): asks for the name, asks
  Stripe about every linked price at that moment (an archived or changed price refuses),
  and refuses if the draft or its links changed while Stripe was being asked. The trial,
  which sells nothing, needs no prices.
- **STRIPE_PRICE_STARTER / STRIPE_PRICE_GROWTH are no longer read**, not even as a
  fallback. The existing tests were changed to link prices instead (direct inserts in
  `billing-stripe.test.mjs`; the control-page route in the others).

### Checkout for every plan (`billing/subscriptions.mjs`, `billing/stripe.mjs`)

- `GET /billing/plans` returns, for each plan, `choices`: what **this account** would pay
  today and why (acres measured, the band, supplier farms, the price per farm and the
  lower price after the first ones, whether the minimum applies). The screen says it in
  words, before tax. **Only to people who may pay** (an owner, not limited to one
  supplier): anyone else gets `usage: null` and no `choices`, list prices only, because
  a person limited to one supplier's farms could otherwise work out the other suppliers'
  land from the account total (docs/14; tested in `suppliers.test.mjs`).
- **Acres are measured once.** The zones' outlines are merged before measuring
  (`ST_Union`, `ACRES_SQL` in `plans.mjs`), so a test plot or barn drawn over a field is
  not billed twice. Every zone type counts. The plan-limit check in
  `platform/catalogue.mjs` (not this package's file) still adds zones up; it only refuses
  new land, so it errs towards refusing, never towards charging.
- `POST /billing/checkout {plan_key, interval?}`: only an approved plan with all its slots
  linked. The quantity and band come from the account, never from the request. Pro over
  2,000 acres is refused (`too_large_for_plan`) and the screen points to Business. The
  existing guards stay: owners only, never staff, one subscription per account (asked of
  Stripe too), other open pages closed.
- Every checkout (plans and packs): **automatic tax on**, billing address required, business
  tax ids accepted, `customer_update {address, name: auto}` so Stripe Tax has the address
  for later invoices, **promotion codes on** unless `STRIPE_PROMOTION_CODES=0`.

### The quantity follows the account, never prorated

`refreshQuantity` (`billing/stripe.mjs`) sets the subscription item to the quantity (acres,
supplier farms) or Pro band the account has now, with `proration_behavior: none`: nothing
is charged or credited now, and the next invoice uses the new amount. A Pro account past
the top band stays on the top band (the plan's limits stop more land). It runs:
- after every subscription change Stripe tells us of (a new subscription, a plan switch),
  as a handler in `handlers.mjs`;
- on `invoice.upcoming`, a few days before each renewal (the number of days is a Stripe
  dashboard setting: Billing → Subscriptions → "Upcoming renewal events");
- once a day for every such live subscription (`startQuantityWorker`, started in
  `api/server.mjs` when `STRIPE_SECRET_KEY` is set). Every API process looks each hour,
  from ten minutes after it starts; the pass is claimed in `platform.setting
  'billing_quantity_pass'` (at most once in 23 hours), so it runs once a day whatever the
  number of processes or restarts.
It writes only when something differs, skips subscriptions being cancelled, and leaves a
second (duplicate) live subscription alone for staff.

### Credit packs (`billing/packs.mjs`, `platform.credit_pack`)

- Packs are versioned like plans (draft, approved, superseded), seeded as **drafts** from the
  amounts already in `platform.setting 'credit_packs'` (500 for $50, 2,500 for $225, 10,000
  for $800). Control page: approve (type the name), start a new draft. API also:
  `PUT /platform/packs/:id {credits, usd}` (drafts only; unlinks its price),
  `PUT /platform/packs/:id/stripe-prices {prices: {pack: price_…}}`.
- `GET /billing/packs`: approved packs with a linked price, whether this account's plan
  charges credits, and the date credits bought today would expire.
- `POST /billing/packs/checkout {pack_id}`: owners only (never staff), an approved pack only,
  and only for an account whose plan charges credits (`packs_need_a_paid_plan`): on a trial
  or draft plan nothing is charged, so a pack would buy nothing. One-time payment with tax.
- The webhook (`checkout.session.completed`, `checkout.session.async_payment_succeeded`)
  re-reads the session from Stripe, takes the account from our customer record and the pack
  from the price (never metadata), and grants one lot `pack:<session id>`, once
  (`grantPack` in `credits.mjs`). A checkout paid in full by a promotion code
  (`payment_status: no_payment_required`) is granted like a paid one. Unpaid yet:
  nothing (`pack_awaiting_payment`). A paid pack
  whose price is not linked **fails and is kept**, so the credits are not lost.
- **Expiry:** 12 months after the purchase (the event's time). Shown before buying and on
  the billing screen with the purchase date.
- **Order of use:** the credits that expire soonest go first. Among packs (all 12 months)
  that is oldest first. Monthly plan credits expire sooner, so they go before packs; this
  wastes the fewest credits. Expired lots stop counting: they cannot be held, are not in the
  balance, and credits a hold returns to a lot after it expired stay expired.

### The customer portal

- `scripts/billing/stripe-setup.mjs portal` makes (or brings up to date) a portal
  configuration named "Report.Farm customer portal" and stores its id in
  `platform.setting 'stripe_portal_configuration'`. It allows: updating the card, invoice
  history, cancelling **at the end of the paid period** (no refunds, no proration). Its
  own plan list is **off** (`subscription_update.enabled: false`, proration `none`).
- **Switching plans starts on the billing screen** (`POST /billing/change-plan
  {plan_key, interval?}`, owners only). The server works out the new price and the
  quantity or Pro band from the account, then opens the portal's
  `subscription_update_confirm` page for exactly that change; Stripe shows the customer
  the amount and handles card checks, and returns to the billing screen. Why not the
  portal's own list: a switch there keeps the old quantity, so Basic (1) to Business would
  invoice one acre's minimum for a whole year, Business (acres) to Basic could invoice
  acres x Basic, and a Pro customer could pick a smaller band. Refused: no active
  subscription, one set to end (`subscription_ending`), more than one item or more than
  one live subscription (`subscription_needs_staff`), the same price and quantity
  (`already_on_this_plan`).
- What a switch costs, with no proration (as Stripe documents it; not tried against real
  Stripe): the same renewal schedule (yearly to yearly) changes the price from the next
  renewal, nothing charged now; a different schedule (monthly to yearly or back) starts a
  new period at once and its first payment is taken then, with nothing refunded for the
  rest of the old period. The screen says this. **Money exposure for the owner to know:**
  a yearly Basic customer switching to Business mid-year gets Business at the Basic price
  until renewal. Change: the confirm page follows the configuration's proration setting
  (`setup.mjs`); `always_invoice` would charge the difference now but would also credit
  downgrades, which decision 4 rules out.
- Without the stored configuration, `POST /billing/portal` answers 503 `portal_not_set_up`
  rather than using Stripe's default configuration, which could allow more.

### Setting prices up in Stripe

`scripts/billing/stripe-setup.mjs prices` makes a Stripe product and price for every slot
of every **draft** plan and pack that is not linked to a matching price, and links them
(checked like any link). Run again: nothing new. Product ids are fixed (`rf_starter`,
`rf_growth_160`, `rf_enterprise`, `rf_buyer`, `rf_pack_credits-500`); prices carry a lookup
key per version and slot. The owner can instead make prices in the Stripe dashboard and
link them with `PUT /platform/plans/:id/stripe-prices {prices: {slot: price_…}}`.

### The billing screen (`BillingPanel.tsx`)

Plan names (not keys); each plan's amount for this account with the reason, "plus tax";
Subscribe buttons per way of paying (monthly or yearly for Basic); a cancelled
subscription says it ends on its date with no refund; credits with purchase and use-by
dates and the order they are used; "Buy credits" with the expiry date before buying;
invoices from Stripe (our webhook copy if Stripe does not answer; drafts left out). The
invoice list from Stripe is kept a minute per account (per API process), so reloading
does not use up the platform's Stripe request allowance. Statuses are in words (Paid,
Due, Not paid, Cancelled; Active, Trial, Payment failed, retrying, ...); a paid invoice
shows what was paid, any other what is owed. Loading and failure are said for the
subscription, credits and invoices. Credits bought in a pack are listed with their use-by
date even when the account's plan is no longer active. For an active subscriber, each
other plan has a "Switch to this plan" button (see the portal section).

## Settings

| Setting | For |
|---|---|
| `STRIPE_PROMOTION_CODES` | Promotion codes at checkout. On unless `0` (or `false`, `off`, `no`). |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_API_BASE` | As in pay-foundation. With the key set, the daily quantity check runs. |
| `APP_ORIGIN` | Where the portal returns to (unchanged). |

`STRIPE_PRICE_STARTER` and `STRIPE_PRICE_GROWTH` are gone; remove them from deployments.

## Launch checklist (owner)

1. In Stripe: turn on Stripe Tax and add the states where you are registered (an accountant's
   call). Prices are made "tax added on top".
2. Set the webhook endpoint to listen for, besides the foundation's events:
   `checkout.session.async_payment_succeeded` and `invoice.upcoming`. Set "Upcoming renewal
   events" to a few days.
3. Approve plans and packs on the control page when the prices are final:
   `stripe-setup.mjs prices`, then approve each, then `stripe-setup.mjs portal`.
4. Terms of service: say there are no refunds, that cancelling ends at the period end, that
   bought credits expire after 12 months, and that per-acre and per-farm plans follow the
   account from the next renewal.

## Decisions taken here (cautious, easy to change)

- **Packs only for accounts whose plan charges credits.** A trial or draft-plan account is
  never charged credits, so a pack would be money for nothing. Change: `charging()` in
  `packs.mjs`.
- **Acres are the land the zones cover**, each acre once however many zones overlap it,
  every zone type included (a barn or wetland zone is watched like a field), rounded to
  the nearest acre, for Business and for choosing the Pro band (not the farm's stated
  size). Change: `ACRES_SQL` / `usageOf` in `plans.mjs` (for example, to leave some zone
  types out).
- **The account's acres and farm count are shown only to people who may pay.**
- **Plan switches go through the app, not the portal's own plan list** (see above).
- **Pro over 2,000 acres** is refused at checkout and kept on the top band if it grows
  later (limits stop it growing past 2,000 in practice).
- **Changes follow from the next invoice only**, also upward. A Business customer who doubles
  their acres the day after renewing pays for them at the following renewal.
- **Draft plan edits do not unlink prices**; approval re-checks the amounts, so a stale link
  refuses approval with the reason. Draft pack edits do unlink (the pack has one price).
- **Prices are "tax exclusive"** (tax added on top); a price set "inclusive" or
  "unspecified" is refused.
- **Packs bought are not on the invoices list** (Checkout one-time payments make no invoice
  unless invoice creation is switched on, which Stripe charges for); Stripe emails a receipt.

## Left out, for the next engineer

- **Refunds and disputes of packs:** no handler. A refund made by hand in the Stripe
  dashboard does not take the credits back. A `revoke` ledger entry would be needed.
- The control page has no form to edit a draft pack's size or price, or to link a price by
  hand (the API routes exist; the setup script does the linking).
- `platform/admin.mjs` `cheapestCredit` (the margin check when switching a capability on)
  still reads `platform.setting 'credit_packs'`, not the approved packs.
- The lifecycle engineer's status rules: `refreshQuantity` and `refreshAllQuantities` are
  exported from `billing/stripe.mjs` if they need to re-bill after a status change. Nothing
  else was needed from or for them.
- `docs/core/pay-foundation.md` still describes `STRIPE_PRICE_*` and promotion codes off;
  this page supersedes those two points.
- An account on Basic monthly cannot switch to Basic yearly from the screen (the current
  plan shows "Current plan"); it can in Stripe only through staff.
- The `STRIPE_PROMOTION_CODES=0` setting is unit-tested (`billing-rules.test.mjs`) but not
  end to end (the test server would need restarting with it).
- The real Stripe API was not called: everything is tested against the stand-in
  (`tests/fixtures/fake-stripe.mjs`), which computes tiers as Stripe's docs describe. Run
  the setup script against a Stripe **test** account once, and buy one plan of each shape
  and one pack with a test card, before approving real prices.

## Review fixes (2026-12-21)

Two reviewers tried to break this. Fixed: zones that overlap were billed twice (now
merged); `/billing/plans` told a person limited to one supplier the whole account's acres
and farms (now owners only, unlimited); the portal's own plan switch kept the old quantity
(now off; switches go through `change-plan`); a pack paid in full by a promotion code
granted nothing (now granted); an unpaid invoice showed $0.00 (now the amount owed, in
words); raw Stripe status codes on the screen; no loading or failure messages for the
subscription, credits and invoices; the Buyer reason did not say the price per farm; a
malformed id on the control-page pack and plan routes gave 500 and an unknown pack's
"new draft" gave 409 (now 400 and 404); the daily quantity pass never ran if the server
restarted daily and ran once per process (now hourly checks, one claim a day); bought
credits were hidden when the plan stopped charging; every invoices request called Stripe
(now kept a minute). Tests cover each: Pro band checkout and move at renewal, Buyer
checkout by farm count, Basic monthly or yearly, plan switches with the right quantity.

## Tests

    node --test tests/unit/billing-pricing.test.mjs tests/unit/billing-rules.test.mjs
    node scripts/dev/test.mjs tests/integration/billing-sell.test.mjs tests/integration/billing-stripe.test.mjs
    node scripts/dev/test.mjs tests/integration/catalogue.test.mjs tests/integration/credits.test.mjs tests/integration/suppliers.test.mjs
    node scripts/dev/test.mjs tests/integration/tenant-isolation.test.mjs tests/integration/lifecycle.test.mjs tests/integration/sign-in.test.mjs

`tests/fixtures/stripe-plans.mjs` approves a plan the owner's way (matching stand-in prices,
linked and approved on the control page); tests that approve a plan now need the stand-in
Stripe running.
