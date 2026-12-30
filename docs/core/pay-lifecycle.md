# Payments: what an account may do as its payment state changes

Built 2026-12-21, wave 4, on its own branch (`wave4/pay-lifecycle`). Owner decisions 1, 4 and 8
of 2026-12-20. Nothing is charged by this work, no price or plan was changed, and no capability
was switched on. It builds on the wave 3 groundwork (`docs/core/pay-foundation.md`).

## What customers get

| State | When | What works |
|---|---|---|
| `trial` | On the trial plan, for 14 days from sign-up | Everything the trial plan has. A banner shows the days left. |
| `trial_ended` | The 14 days are over and no plan was bought | **Read-only** (below). |
| `active` | A live subscription (Stripe `active` or `trialing`); an account marked `billing_by_agreement` by staff; or an account that never had a Stripe subscription and is not on the trial | Everything in the plan. |
| `past_due` | Stripe is retrying a failed payment | Everything in the plan, with a banner and an email per failed attempt. |
| `lapsed` | Cancelled (after the paid period) or unpaid after Stripe's retries | **Read-only for 30 days**, then closed **and erased** automatically on day 30. |
| `closed` | Closed by an owner, or on day 30 after lapsing (or suspended by staff) | Nobody can sign in. An owner's close: erased 30 days later. A lapsed account: erased the day it closes (owner decision of 2026-12-28). Backup copies are deleted within a further 35 days either way. If staff reopen it, the old lapse is forgotten (below). |

**The timeline of a lapsed paid account** (owner decision of 2026-12-28, which replaced
"closed at day 30, erased at day 60"):

| Day | What happens |
|---|---|
| 0 | The plan ends (cancelled at the period end, or unpaid after Stripe's retries): read-only; "plan ended" email naming the day it closes and is erased |
| 23 | "Closes and is erased on …" email (7 days before; if it goes out late, the close waits 7 days after it) |
| 30 | Closed through the owner's close path (subscriptions cancelled, everyone signed out, the "closed" email), and erased on the eraser's next hourly run once that email has left the outbox (it waits at most 24 hours for it: the outbox is erased with the account) |
| 30 + 35 | Backup copies gone (the backup keep time, `BACKUP_KEEP_DAYS`, default 35) |

Where it is set: `closeIn(…, { graceDays })` in `iam/close-account.mjs` writes
`iam.tenant.erase_grace_days` (migration `672_lapsed_erase_at_close.sql`): 30 for an owner's
close (`GRACE_DAYS`), 0 for a lapsed one (`LAPSED_GRACE_DAYS`). `eraseClosed()` erases an
account once `deleted_at + erase_grace_days` has passed (30 when the column is empty: accounts
closed before 672 keep the date their owners were sent), and no email of the account is still
queued or sending (`EMAIL_WAIT_HOURS`, 24). The eraser now runs hourly (it ran every 6 hours).
Reopening a closed account clears `erase_grace_days`. Trial accounts are not affected: a trial
that ends without a plan stays `trial_ended` (read-only) and is never closed by the worker, so it
does not use this path.

**Read-only** means: sign in, see everything (under the last plan's history limit), open and
share existing reports, close share links, delete schedules, close alerts, export data. Refused
with **402 `account_read_only`** and plain words (`detail`): new farms or zones, edits to
outlines, scans (manual and scheduled), new reports, new schedules, schedules running, paid
features, and so credit spending. Staff inside a read-only account may look and are refused
the same way (nothing new happens in a read-only account, whoever asks).

The first successful payment (an `invoice.paid` for a subscription invoice) moves a trial
account to `iam.tenant.status = 'active'`; its state follows the live subscription.

Cancelling in the Stripe portal keeps the account `active` to the end of the paid period
(Stripe keeps the subscription `active` with `cancel_at_period_end`; `/account/status` says
`cancels_at_period_end: true`). When Stripe ends it, the account is `lapsed`.

Closing (owner or automatic) now **cancels every Stripe subscription of the account at once**
(no final invoice, no proration, no refund), then suspends the account, revokes every session
and emails the owners, through the same code (`closeIn` in `iam/close-account.mjs`). If Stripe
cannot be reached the owner's close is refused (502 `subscription_not_cancelled`, words on the
close screen) and nothing is closed: an account is never closed while it can still be charged.
The automatic close leaves an account alone when Stripe shows a paying subscription that our
copy has not heard of yet (its webhook is late), and tries again on the next run.

## Where it lives

| What | Where |
|---|---|
| The state, the one place it is worked out | `platform.account_status(tenant, now)` in `app/api/v1/db/sql/620_account_lifecycle.sql`; JS wrapper `accountStatus()` in `app/api/v1/platform/account-state.mjs` |
| Pure rules (which email when, when to close, refusal words) | `app/api/v1/platform/account-rules.mjs`, tests in `app/tests/unit/account-lifecycle.test.mjs` |
| Enforcement | `platform.access()` (620) and `app/api/v1/platform/catalogue.mjs` |
| The worker | `advanceAccounts()` in `platform/account-state.mjs`, started beside the account eraser (`startEraser` in `iam/close-account.mjs`) through the lifecycle registry (`repeat('account-lifecycle', …)`, hourly, first run 90 s after start) |
| Stripe events | `app/api/v1/billing/lifecycle-handlers.mjs`, registered last in `billing/handlers.mjs` |
| Emails | `email/templates.mjs` (`accountTrialEnding`, `accountTrialEnded`, `accountPaymentFailed`, `accountLapsed`, `accountClosingSoon`; `accountClosed` now says why and whether a subscription was stopped), listed in `email/drain.mjs` |
| Banner | `app/src/crm/components/shell/AccountBanner.tsx`, shown above the farm screens (`App.tsx`, page `operations`); data from `GET /api/v1/account/status` |
| Integration tests | `app/tests/integration/account-lifecycle.test.mjs` |

### How `platform.access()` changed

It takes a sixth argument, `p_looking` (the request only shows something: a GET). The
five-argument form still exists and means `p_looking = false`, so every worker and the report
scheduler, which ask with five, are refused for read-only accounts without any change to them.
`requireCapability()` passes `looking = true` for GET requests (the farm route gate and the
feature route gate both go through it), unless the route says otherwise: the AlphaGeo gateway
routes (`/farm/gw/*`, auto-trace and gateway-scan) are marked `looking: false` in `ROUTES`
(`catalogue.mjs`), because even their GETs ask an outside service (a field outline lookup, a
twin, signals). A read-only account gets 402 `account_read_only` there before the gateway is
asked. A new platform route that does new work on a GET must be marked the same way. Internal checks that do work (`access(req, …)` in the
weather, land, scan and change-alert code) still pass `looking = false`, so a GET of a
read-only account's weather page shows what is stored and fetches nothing new.

Order of the answer: the capability's own state (off, testing, paused) first, as before; then
the account (`account_closed`, `read_only`); then the plan (for read-only accounts the plan
they last had, `platform.history_plan`); then, for a trial and a capability of kind `scan`,
`platform.trial_card_checked()` (`card_required`).

`GET /farm/catalogue` shows status `read_only` for what a read-only account may still look at;
the screens treat it like `paused` (readable, not usable) with its own words.

## Emails (each once per event, to the account's owners, never staff)

| Kind | When | Key that makes it once |
|---|---|---|
| Trial ends in 3 days | from 3 days before `trial_ends_at` | the end date |
| Trial ended | first run after the end | the end date |
| Payment failed | each `invoice.payment_failed` whose invoice is not paid or void when the event is handled | invoice id + attempt number |
| Account lapsed (with the day it closes and is erased) | when the lapse is first seen (webhook, worker, or the banner's `GET /account/status`) | the lapse time as recorded |
| Closing soon (with the real day it closes and is erased) | from 7 days before closing | the lapse time as recorded |
| Account closed | when closed (a lapsed account: "erased today"; an owner's close: "kept until …") | (the close itself happens once) |

The worker handles each account under its own lock (`pg_advisory_xact_lock` on
`account-lifecycle:<tenant>`) and, once it holds it, reads the state, the recorded lapse and the
sent notices again. The lapse is recorded first and every email key and closing date comes from
the stored time. The lapse record, the notice rows (`platform.account_notice`) and the emails
are written in that one transaction. So two runs at once (two Stripe webhooks for one
subscription, a webhook and the hourly worker, two server processes) take turns, and a second
run, a second process or a repeated Stripe event sends nothing more. The close itself (which
asks Stripe) runs after the lock is let go, and checks the state again in its own transaction.

`GET /account/status` (and the 402 refusal words) record a lapse no run has recorded yet,
through the same locked path, so the closing date shown never moves between requests. The
"trial ends" email names the end day, not a number of days (the worker may first see it later
than 3 days before the end). **Never closed
without the 7-day warning**: if the worker was down and the warning went out late, the closing
waits until 7 days after it.

## Decisions taken here (cautious, easy to change)

1. **Existing trial accounts** get 14 days **from the moment migration 620 runs**, not from
   their sign-up, so nobody's trial ends the day this ships. (`UPDATE` near the top of 620.)
2. **A trial is an account on the `trial` plan** (`iam.tenant.plan`), which is what decides its
   access; `iam.tenant.status` alone does not make a trial. Trial length is the trial plan's
   `price.free_days` (14), read by `platform.trial_days()`.
3. **When a lapse starts** is when the app first sees it (the webhook, or the hourly worker if
   the webhook was missed), not Stripe's `ended_at` (not mirrored, and the billing files were
   not this package's). So the 30 days are never shorter than the customer could know.
4. **Payment-failed email per attempt** (Stripe's retries each email once), not only the first.
5. **Staff inside a read-only account** cannot make anything new either.
6. **Card check before zones** is asked only once the account would have a zone (`overLimit`):
   a trial may add a farm by name without a card. It also applies to changing an outline while
   the account has zones.
7. **`card_required` shows as `available`** in the catalogue: the server answers 402
   `card_check_required` with words when it is tried. The card package owns the screen for it.
8. **Paused/unpaid at Stripe count as lapsed**, like cancelled (they give no plan already).
9. **Billing by agreement** is a flag on the account (`iam.tenant.billing_by_agreement`,
   default false, set by staff by hand: there is no screen for it). Such an account is `active`
   whatever ended Stripe subscriptions it has, so it is never made read-only or closed by the
   worker. Without the flag, an account with any ended Stripe subscription and no live one is
   `lapsed`, whatever `iam.tenant.plan` says. Its plan still comes from `platform.plan_for()`
   (390, billing's), which gives *no plan* to an account whose Stripe subscription ended (as
   before this work): if the owner wants such accounts to use `iam.tenant.plan`, `plan_for`
   must honour the flag too. Not changed here, to stay out of the billing files.
10. **A reopened account starts afresh**: when staff reactivate a closed or suspended account
   (status leaves `suspended`, or `deleted_at` is cleared), a trigger deletes its
   `platform.account_lifecycle` row. If it still has no live subscription, it lapses again
   from the moment the worker sees it: a new 30 days, a new "lapsed" email and a new 7-day
   warning. Reopening also clears `erase_grace_days` (672), so a lapsed account reopened
   before the eraser's run is not erased. To keep it open for good, staff set `billing_by_agreement` or it subscribes.
11. **The banner** shows for the whole trial (days left), and for `trial_ended`, `past_due` and
   `lapsed`. Nothing for `active`. Owners get "Choose a plan" / "Update your card" (to
   `/operations.html?view=billing`); others read "An account owner can change this."
   `GET /account/status` gives `paid_until` and `cancels_at_period_end` to owners only.

## For the next engineer (merge notes)

- **`619_trial_card_stub.sql` is a stand-in** for `platform.trial_card_checked(uuid)`. It is
  created only when no function of that name exists, so it never replaces the card package's
  real one, whatever the order. Signature assumed: `(p_tenant uuid) RETURNS boolean`. If the
  real one differs, change the two calls (620's `platform.access`, `overLimit` in
  `catalogue.mjs`). The real one should be callable by the migration owner role (the platform
  connection asks it; `access()` also runs inside the scan worker's and the scheduler's queries).
  Once the card package is merged, 619 can stay (it does nothing) or be deleted together with a
  ledger entry clean-up; do not edit it in place.
- `tests/integration/catalogue.test.mjs` changed in two places: the "cancelled customer keeps
  nothing" test is now "can only look" (decision 8), and the "check fails" test renames the
  six-argument `platform.access`.
- `tests/fixtures/fake-stripe.mjs` now cancels subscriptions (`DELETE /v1/subscriptions/:id`,
  what stripe-node's `subscriptions.cancel` sends). Note `failNext` keys strip only ids of the
  form `xxx_yyy`; an id with two underscores keeps its id in the key.
- `billing/handlers.mjs` gained one import and one name in the "later work" list. The other
  payment packages add theirs to the same list: a trivial merge.
- The lifecycle handlers return nothing, so the webhook's recorded `outcome` stays the sync's.

## Settings

None new. The worker runs wherever the account eraser runs (on unless `ACCOUNT_ERASER=0`,
which now stops both). Stripe settings are the wave 3 ones.

## Left out

- `billing/credits.mjs` `hold()` does not itself check the account state: every credit
  spending path found goes through `requireCapability` (non-GET) or a worker's `access()` first,
  which refuse read-only accounts. A future path that holds credits without either would not be
  refused.
- Buying credit packs while read-only is not refused here (billing package's decision).
- `GET /billing/entitlements` still lists only what can be *used*; it is empty for a read-only
  account. Nothing on screen reads it today.
- Screens other than the banner do not hide their "make" buttons for read-only accounts; the
  server refuses with words. The onboarding wizard shows those words (`farm-words.ts`), and so
  do the report panel's "Make report" and schedule "Save" errors (`ReportPanel.tsx`, for
  `account_read_only` and `card_check_required`); the schedule lists say `read_only` in their
  reason maps.
- Feature pages that fetch something new when opened (water map, structures, season weather,
  regional outlook) decide that with their own `access(req, CAP, …)` (looking = false), which
  says `read_only` for a read-only account, so they show what is stored and fetch nothing. Read
  in the code, not tested one by one.
- No staff page lists accounts by state (the data is one query: `SELECT t.slug, s.* FROM
  iam.tenant t, platform.account_status(t.id) s`).
- The worker looks at up to 5,000 accounts per run (trial, read-only, or with a lapse on
  record). Enough for now; page it when there are more.
- An owner who closes the account at the very moment Stripe's cancellation webhook arrives
  could also get a "your plan has ended" email (the webhook sees a lapse before the close
  commits). Harmless, rare.

## Not verified

- The banner was type-checked, not seen in a browser (no browser in this task).
- Real Stripe: only the stand-in. `subscriptions.cancel` with `invoice_now: false, prorate:
  false` and `invoice.parent.subscription_details.subscription` follow the installed
  stripe-node 22.3.0 types and Stripe's docs (pinned API `2026-06-24.dahlia`).
- The migration's `UPDATE` for existing trial accounts was read, not run against a copy of the
  development data.
- **Before release, check real data for accounts that will lapse when this ships**: every
  account with an ended Stripe subscription and no live one becomes `lapsed` at once, and is
  closed and erased 30 days later unless it pays or staff set `billing_by_agreement`. Run
  `SELECT t.slug, t.plan, s.* FROM iam.tenant t, platform.account_status(t.id) s WHERE s.state = 'lapsed'`
  on a copy of production and have the owner confirm each one. (They already had no plan
  before this work: `plan_for` gives none.) Not done: no access to real data here.
- Two server processes running the worker at once: covered by the per-account lock and tested
  with concurrent calls in one process, not with two processes.
- The worker's SIGTERM shutdown (registered with `repeat()` like the other loops).

## Review (2026-12-21) and what was done

Two reviews (general, security) tried to break this. Fixed, each with a test in
`tests/integration/account-lifecycle.test.mjs` (or the unit file):

- Two runs that saw the same unrecorded lapse each sent a "lapsed" email (keyed on their own
  clocks): now one locked path per account, keys from the stored lapse ("two runs at once").
- Staff reopening an account closed after a lapse saw it closed again on the next hourly run:
  a trigger now forgets the old lapse on reopen ("reopened by staff after the close").
- An account billed by agreement with an old ended Stripe subscription was lapsed and would be
  closed: `billing_by_agreement` flag ("billed by agreement"). See decision 9 for its limit.
- GETs to the AlphaGeo gateway (field outline lookup and the rest) went through for read-only
  accounts: those routes now refuse them (in the "once ended: read-only" test).
- The closing date moved on every `GET /account/status` until a run recorded the lapse: the
  status call now records it ("the closing date does not move").
- `paid_until` and `cancels_at_period_end` went to viewers: owners only now.
- "3 days left in your trial" could be false: the title now names the end day.
- The report panel said "Try again" to a read-only account: it shows the server's words.
- The closing-soon email now gives the real closing day when the warning went out late.

## Tests

    node --test tests/unit/account-lifecycle.test.mjs
    node scripts/dev/test.mjs tests/integration/account-lifecycle.test.mjs

The integration test covers: the 14-day end and the days left; the card check before zones and
scans (the real platform.trial_card_checked, with no row and then a checked row in platform.trial_card_check); "ends in 3 days" and "ended" once each with a moved
clock; read-only (look, share, export work; new farms, zones, reports, schedules refused with
words; workers and the scheduler refused; the catalogue says `read_only`); the first payment
making a trial active; past due keeping full access and one email per failed attempt (repeated
and duplicate events send nothing more); unpaid → lapsed with the closing date; the 7-day
warning; the automatic close on day 30 through the close path (Stripe subscription cancelled,
sessions revoked, owners told) and the erase the same day once the closing email is sent
(`pay-journey.test.mjs`, "30 days on"); cancel-at-period-end keeping access, then lapse; a late
resubscription stopping the automatic close and clearing the lapse; an owner's close cancelling
the subscription, refused when Stripe fails; a close with no Stripe customer asking nothing;
and a "restarted" worker sending nothing twice.
