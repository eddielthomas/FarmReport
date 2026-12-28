# Changes in the middle of a paid period (proration)

Built 2026-12-21, wave 4 (`pay-proration`), on the local branch; finished the same day after
two reviews (see "Review" below). Follows the owner's decision
of 2026-12-21 and the payment decisions of 2026-12-20 (decision 4: no refunds). Supersedes the
"never prorated" parts of `docs/core/pay-sell.md`.

**Nothing is for sale yet.** Every plan is still a draft; nothing here approves a plan, changes
a price or switches a capability on. Only prices linked to an approved plan version are ever
charged (the same check as checkout).

## The rule

- **More is charged now.** A dearer plan, more acres (Business, or a higher Pro band) or more
  supplier farms (Buyer): the subscription changes at once and Stripe invoices the difference
  for the rest of the period, pro-rata, and collects it straight away.
- **Less waits for the renewal**, with no credit. A cheaper plan, land or supplier farms
  removed: nothing changes until the renewal, and the renewal invoice charges the new amount.
  Never a refund, never a credit on the customer's balance.
- **Never charged twice.** The most each subscription has been billed at in a period is kept
  (`billing.quantity_peak`). Only the part above it is charged. A zone deleted and drawn again
  in the same period costs nothing more.

## What it does

### Plan switches (`billing/plan-change.mjs`, `POST /billing/change-plan`)

`POST /billing/change-plan {plan_key, interval?}` is now a **preview**; nothing changes:

| Answer | When | Shown on the billing screen |
|---|---|---|
| `{kind: 'now', charge, quote, periodRestarts: false}` | the new plan costs this account more a year, on the same renewal schedule | "$X is charged today for the rest of this period (… plus … tax)" |
| `{kind: 'now', charge, quote, periodRestarts: true}` | the new plan costs this account more a year, on **another** renewal schedule (Basic monthly to Pro yearly; owner decision of 2026-12-28) | "$X is charged today: the new plan's first year, starting today, less what is left of …. It then renews yearly from today." |
| `{kind: 'at_renewal', takesEffect, quote}` | cheaper or the same price, on either schedule (yearly to a cheaper monthly plan included); or a dearer plan Stripe would charge nothing for now | "You keep … until <date>, then the new plan starts. Nothing is charged or refunded now." |
| `{kind: 'keep', quote}` | back to the current plan while a switch is waiting | "Keep my current plan" (drops the waiting switch) |

`charge` is Stripe's own invoice preview (`invoices.createPreview` with
`proration_behavior: always_invoice` and a fixed `proration_date`, plus
`billing_cycle_anchor: 'now'` for a change of schedule): before tax, tax, total.

**A dearer plan on another schedule** (owner decision of 2026-12-28) is charged now like any
upgrade. The switch is made with `billing_cycle_anchor: 'now'` (Stripe's documented way to
start a new period at once; in flexible billing mode, the default for the pinned API version
`2026-06-24.dahlia`, an interval change does not reset the period by itself), with
`proration_behavior: always_invoice` and the preview's `proration_date`. The invoice is the new
plan's whole first period less the unused part of the current one; the new period starts at
the switch. Example (the journey test): Basic monthly, $19, half the month gone, to Pro yearly,
$420: $420 − $9.50 = **$410.50** charged today, renewing yearly from today. "Dearer" is the
same rule as before: the yearly equivalent of the new plan is above the current one's
(12 × $19 = $228 < $420). A move to a cheaper plan, on either schedule, still waits for the
renewal with no credit. A dearer monthly plan from a yearly one usually waits too: the unused
yearly months are worth more than the new plan's first month, so Stripe's preview is not
positive and nothing is credited (no negative invoice, nothing left on the balance).

`POST /billing/change-plan {plan_key, interval?, confirm: <quote>}` makes exactly that change.
The server works it all out again first; if anything differs (land, plan, price, or the amount
Stripe would now charge), it answers 409 `change_differs` and the screen asks for the new
amount by itself. A quote is good for 30 minutes (`quote_expired`).

The quote is `<kind>.<time>.<price>.<quantity>.<cents shown>.<signature>`. The signature is an
HMAC-SHA256 over those fields, the account and the subscription, with a key derived from
`STRIPE_SECRET_KEY` (no new setting). A quote edited by the client (an earlier proration date,
another quantity or amount) or taken to another account is refused with 400 `confirm_invalid`
before Stripe is asked. So the proration date and the amount charged are the ones the server
worked out and showed.

A dearer plan **waits for the renewal** when the subscription was lowered for the renewal
below what was paid this period (`billing.quantity_peak`; `classifyChange(…, { belowPeak })`):
charging now would credit only the lowered amount and charge part of the period again. This
can only happen in the last few days before a renewal.

- **Now:** `subscriptions.update` with the new price and quantity,
  `proration_behavior: always_invoice` (prorations invoiced and collected at once; Stripe's
  `create_prorations` would leave them for the next renewal invoice),
  `proration_date` = the preview's, so Stripe charges exactly what was shown, and
  `payment_behavior: pending_if_incomplete`, so the new plan takes hold only once that invoice
  is paid. A card that fails or needs a check: the old plan stays, the answer is
  `payment_needed` with Stripe's invoice page (or "pay the open invoice in Manage billing" when
  Stripe gives no page), and further switches answer `payment_pending` until it is paid or
  lapses. A switch that was waiting for the renewal is dropped before the upgrade is tried
  (Stripe's docs: a subscription changed while a schedule is attached may be overwritten when
  the next phase starts); if the card is then refused, the answer says `switchDropped: true`
  and the screen tells the owner.
  A "dearer" plan whose preview charges nothing waits for the renewal instead.
- **At the renewal:** a Stripe **subscription schedule** made from the subscription
  (`from_subscription`), then updated to two phases: the current period exactly as it is, and
  the new plan from the period end (`duration` one interval), `proration_behavior: none` on
  each phase and on the update, `end_behavior: release`. Entering the next phase at the
  period boundary bills the new plan's full amount and creates no proration, so nothing is
  credited. The subscription itself is not touched now. The schedule is recorded in
  `billing.plan_switch` (migration 605) and shown on the billing screen ("Switching to Basic
  on …"). When the new phase has started, the next subscription event (or the daily pass)
  releases the schedule, so the subscription follows the account again.
  Why a schedule, not a pending update: Stripe's pending updates apply when an invoice is
  paid, not at a date; a schedule is Stripe's way to change at the period end.
- Only schedules listed in `billing.plan_switch` are changed. One made by staff in the Stripe
  dashboard is left alone (`subscription_needs_staff`).
- The current phase keeps what Stripe copied from the subscription: automatic tax and any
  discounts (also carried to the new phase).

### Land and supplier farms (`refreshQuantity` in `billing/stripe.mjs`)

Runs as before: after each subscription event, before each renewal (`invoice.upcoming`) and in
the daily pass. Now (pure rule `quantityStep` in `billing/proration.mjs`):

| Account now vs billed | What happens |
|---|---|
| costs more than the peak this period | changed now with `always_invoice`: Stripe charges the difference pro-rata; the peak is raised |
| up to the peak (already paid this period) | changed with `none`: nothing charged |
| costs less | nothing until the renewal (`decrease_waits_for_renewal`) |
| costs less, renewal close | changed with `none` so the renewal invoice uses it |

"Renewal close": the `invoice.upcoming` event, or the daily pass within 3 days of the period
end (`RENEWAL_WINDOW_DAYS`), in case that event is late or switched off in the dashboard.
If the item was lowered for the renewal and more land then goes past the peak, it is first put
back to the peak (no charge), so the charge starts there, never from below what was paid.
Each charge carries an idempotency key (subscription, period, price, quantity): a retried
event or pass gets Stripe's first answer back. If Stripe made the change but its answer was
lost, the retry finds the subscription already right and charges nothing.
While a plan switch waits for the renewal, the current period is left as it is (nothing
charged or credited now), and the **new plan's phase follows the account**: on every
subscription event, on `invoice.upcoming` and in the daily pass, the quantity or Pro band for
the switch's plan is worked out again from the land and supplier farms the account has
(`switchTarget`), and if it differs the schedule's next phase is rewritten (proration `none`,
still starting at the period end) and `billing.plan_switch` updated (`switch_updated`). So
land removed while a switch waits is not billed for the whole next period, and land added is
billed from the switch. Only prices linked to the same approved plan version are used.
Land charges use Stripe's default payment behaviour: if the card fails, the change stays, the
invoice stays open and Stripe's retries and the lifecycle rules (past due) take over.

### The billing screen (`BillingPanel.tsx`)

- "Switch to this plan" shows the preview first: the amount charged today with tax, or the date
  the switch starts; then "Switch and pay $X" / "Switch at my renewal" / "Not now".
- After: "Your plan has changed. $X was charged…", "Your plan changes on …", or "Your card
  needs attention… Pay the invoice".
- A waiting switch is shown under the current plan with "Keep my current plan".
- When the account's land or supplier farms differ from what is billed (owners only, and not
  people limited to one supplier): "Your zones now measure N acres. The difference for the rest
  of this period, $X with tax, is charged within a day." or "…The lower amount starts at your
  renewal on <date>. Nothing is refunded for this period.", or while a switch waits "…Your new
  plan starts on <date> at N acres." (`GET /billing/subscription` `outlook`: kinds `increase`,
  `decrease`, `at_switch`).
- The outlook is asked of Stripe and kept a minute per account, against what it depends on in
  our own tables (the subscription as synced, this period's peak, the plan switches, the
  account's acres and supplier farms). When any of them changes, for example a pro-rata charge
  raising the peak, Stripe is asked again, so a charge once made is not shown as still to come.
  If Stripe does not answer, the last good answer for the same state is shown. Stripe calls
  here wait 5 seconds at most.
- After a refused confirmation the screen shows the subscription as it is now; an out-of-date
  amount is worked out again at once. A confirmation that failed for another reason says
  "We couldn't confirm the switch. Reload this page to see whether your plan changed…", since
  Stripe may have made it. A preview that fails clears the old offer.
- The plans note now says: more is charged straight away for the rest of the period, less
  starts at the renewal, removing and redrawing land in the same period is not charged twice.

### The customer portal

Unchanged: card, invoices, cancel at the period end; its own plan list stays **off**. Every
switch is made by the billing screen.

### Limits on asking Stripe

`POST /billing/change-plan` answers 429 `too_many_requests` above `CHANGE_PLAN_PER_MINUTE` (30)
requests a minute per account (`billing/subscriptions.mjs`); a normal switch uses two or three.
The count is kept by each API process. Its Stripe calls wait at most 10 seconds with one retry
(`STRIPE_CALL` in `billing/plan-change.mjs`); calls that change something carry an idempotency
key, so the retry is safe.

## Settings

None new. `RENEWAL_WINDOW_DAYS` (3) and `QUOTE_VALID_SECONDS` (30 minutes) are constants in
`billing/proration.mjs`; `CHANGE_PLAN_PER_MINUTE` (30) in `billing/subscriptions.mjs`. The
quote key is derived from `STRIPE_SECRET_KEY`: rotating that key makes open quotes invalid
(the screen asks for the amount again).

## Decisions taken here (cautious, easy to change)

- **A dearer plan on another renewal schedule is charged now** (owner decision of
  2026-12-28, replacing "a change of schedule always waits for the renewal"): the new period
  starts today and the unused part of the current one is taken off the first charge (a
  proration line inside one positive invoice, never a refund). Change: `classifyChange` and
  `restartsPeriod` in `proration.mjs`.
- **"Dearer" is compared per year** for this account (quantity and band included).
- **Increases are charged within a day** (the daily pass), or at once on any subscription
  event. There is no smallest charge: one added acre on Business mid-year is about $0.50, and
  how Stripe treats an invoice below its card minimum was not checked. Change: add a floor in
  `quantityStep`.
- **Land added while a plan switch waits is not charged for the current period**; it is
  written into the waiting switch and billed from the renewal (the customer's favour, for the
  rest of one period). Land removed is written into the switch too, so the renewal bills less.
- **A dearer plan waits for the renewal** in the few days after the subscription was lowered
  for the renewal (see above), rather than charging part of the period twice.
- **The upgrade invoice has two proration lines** (Stripe's way): the unused part of the old
  plan (negative) and the rest of the period on the new one; the invoice total is always
  positive and nothing is left on the balance. Downgrades and decreases never have a negative
  line.
- **Switch previews are refused** to someone limited to one supplier (they would show the whole
  account's size), as `/billing/plans` already hides it from them.
- **Re-confirming the same waiting switch** answers `already_switching`; re-confirming an
  upgrade already made answers `already_on_this_plan`. Neither charges again.

## Left out

- The zone-drawing screens do not show the charge before a zone is saved (not this package's
  files). The billing screen says what will be charged, and the endpoint is there:
  `GET /billing/subscription` → `outlook`.
- Land removed after the last check before the renewal (after `invoice.upcoming`, or within
  the hours before the renewal) waits for the following renewal, exactly as without a switch.
- Refunds of pro-rata charges (by hand in the Stripe dashboard only, as decision 4 says).

## Not verified

- Everything ran against the stand-in Stripe (`tests/fixtures/fake-stripe.mjs`), which
  prorates as Stripe documents it (unused time credited, remaining time charged, per changed
  item, to the second) and makes schedules as documented. Not tried against real Stripe:
  proration of graduated tiered prices with a minimum, `pending_if_incomplete` with tiered
  prices and Stripe Tax, carrying discounts into the next phase, and whether the portal's
  "cancel at period end" works while a switch schedule is attached (if not, "Keep my current
  plan" first). Run each once in a Stripe test account before approving real prices.
- Rewriting a waiting schedule's next phase was checked against the stand-in only (Stripe's
  docs say all current and future phases must be passed, which `renewalPhases` does).
- The minute-long outlook copy and the 429 limit are per API process: with several processes,
  each keeps its own.

## Tests

    node --test tests/unit/pay-proration.test.mjs
    node scripts/dev/test.mjs tests/integration/pay-proration.test.mjs tests/integration/billing-sell.test.mjs tests/integration/billing-stripe.test.mjs

`pay-proration.test.mjs` covers: more land charged now, pro-rata, once, as the screen said; a
retry after a lost answer charges nothing more; a zone deleted and drawn again not charged
twice; less land written just before the renewal with no credit and not charged again when
redrawn; the renewal invoice in full with no proration lines; charging again in the new
period; a dearer plan previewed then charged exactly the preview, once, even when the answer
is lost; a refused card leaving the old plan with the invoice link; stale, made-up or changed
confirmations refused; a cheaper plan scheduled for the renewal with proration none and no
invoice; dropping the waiting switch; the switch taking effect at renewal and the schedule
released; land removed while a switch waits written into the switch so the renewal bills the
smaller band (not the one set when it was confirmed); a staff-made schedule left alone; no
credit on any customer balance throughout; the outlook answered from its minute-long copy;
edited, forged or another account's quotes refused before Stripe is asked; the 429 limit per
account. The unit test adds the signed quote and the peak rule for plan switches.
`billing-sell.test.mjs` was changed where the rule changed (increases now `always_invoice`; quotes now signed;
switches are previews, no portal page).

## Review (2026-12-21)

Two reviews (general and security) tried to break this. Fixed:

- **Blocker:** a switch waiting for the renewal kept the quantity or Pro band worked out when it
  was confirmed, so land removed meanwhile was billed for the whole next period. The waiting
  phase now follows the account (`followSwitch` in `billing/stripe.mjs`), the screen says what
  the new plan will start at, and a test covers it.
- **Major:** the outlook and the switch previews asked Stripe on every request with no limit;
  now the outlook is kept a minute (last good answer kept), change-plan is limited per account,
  and its Stripe calls have a timeout.
- The quote is signed (see above); a plan switch made just after the subscription was lowered
  for the renewal waits instead of charging part of the period twice; the screen's wording
  after a failed confirmation, a stale offer, a missing invoice page and a dropped waiting
  switch.
