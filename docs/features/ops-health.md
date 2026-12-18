# Health page (ops-health)

A page for Report.Farm staff that shows whether the machinery is working, so a problem is seen before a customer reports it. Built 2026-12-18. Staff only: it has no catalogue row, no price and nothing to switch on.

- Page: `/operations.html?view=ops-health`, with a "Health" link in the top bar for staff (`platform:admin`).
- The list behind a number: `/operations.html?view=ops-health&list=<check>&kind=<kind>`.
- Server: `GET /farm/ops-health` and `GET /farm/ops-health/<check>?kind=&limit=`. Both need `operator`. There is no route that writes.

## What it does

Seven checks, each a card with its numbers and the first five rows. A number that means trouble is marked "Needs a look", in words. A number above zero that has a list links to it. When every check ran and found nothing, the page says "Nothing wrong". It checks again every minute while it is open, and on "Check again".

It only looks. Nothing on it retries, repairs, dismisses or changes anything.

## How each number is made

Each check is one query in `app/api/v1/farm/features/ops-health/feature.mjs`. The query gives every row that could matter a `kind`. The numbers are counts of those kinds and a list is the same rows, so a number and its list cannot disagree. Which numbers count as wrong is decided in `rules.mjs`.

| Check | Number | What is counted | Wrong when |
|---|---|---|---|
| Scans | Finished, Failed, Skipped, Started and not finished | Rows of `farm.scan` by `status`, started in the last day and the last seven days | A run failed or was skipped in the last day |
| | Running for more than 6 hours | `status = 'running'` and started over 6 hours ago | Any |
| Forecasts | No usable forecast | `farm.weather_forecast` where the place is covered and the forecast is over 12 hours old, or was never fetched and either an error is recorded or the next try is overdue | Any |
| | Last refresh failed | The place is covered, an error is recorded, and the forecast before it is under 12 hours old | Any |
| Soil and land lookups | Lookups with no answer | `farm.land_profile` where soil, crop history or slope is `{failed: true}` | Any |
| | Lookups that never finished | `working_since` is over 10 minutes old | Any |
| Emails | Waiting to be sent | `email.outbox` rows that are `queued` and never tried, or `sending` | Not by itself |
| | Failed, will be tried again | `queued` with at least one failed try | Not by itself |
| | Set aside | `dead_letter` (or the unused status `failed`), changed in the last 7 days. Older set-aside mail is not read at all | Any |
| | The oldest has waited | Now minus the oldest `created_at` among waiting and failed mail. Empty when nothing is waiting | Over 20 minutes |
| Event subscribers | Failing | `platform.event_cursor.failures > 0` | Any |
| | Behind | The oldest event of its type that it has not handled is over 5 minutes old | Any |
| | Subscribers in all | Rows of `platform.event_cursor` | Never |
| Scheduled reports | Skipped, someone can put it right | Active `farm.report_schedule` rows, not late, with a skip reason other than "nothing to report" | Any |
| | Skipped, nothing to report | Not late, and skip reason `nothing_to_report` | Never |
| | Late | Either it was due (`next_run_at`) more than 1 hour ago, whatever its last run said: the scheduler moves `next_run_at` forward when it takes a schedule, so a past time means nothing is taking it. Or there is no skip reason and the last report (or, if none, the day it was set up) is older than its day, week or month plus 1 hour | Any |
| Credits set aside | Never settled | `billing.credit_hold` with `status = 'held'`, over 6 hours old | Any |
| | For work still running | The same, 6 hours old or less | Never |
| | Customers' credits tied up | Sum of `held` over the never-settled rows that were really charged | Shown, not judged |

Lateness is checked before the skip reason, so a schedule whose last run had nothing to report cannot hide a scheduler that has stopped. A late row says which kind of late it is: "nothing has picked it up, the report scheduler may not be running", or "no report was made and no reason was recorded, building it may be failing".

A place the forecast source does not cover (`supported = false`) is never a fault, even when looking its address up again failed: `weather.mjs` records that error but leaves the place marked as not covered.

Rows carry the customer's and the farm's name so staff can act. Skip reasons are shown as the scheduler recorded them: not enough credits, not in the plan, paused, not switched on, withdrawn, kind no longer exists.

**Who is counted.** Scans, emails and credits: every customer, because these are things that happened. Forecasts and land lookups: only active farms of active or trial customers who may use the feature right now (`platform.access`), so a forecast that went old because weather was switched off, or because the customer was suspended, is not shown as a fault. Scheduled reports: active schedules of active or trial customers. Land rows for a zone that was deleted, or for a farm's own outline once it has zones, are ignored.

**Order.** Scans newest first. Forecasts and reports longest without one first. Emails and credits oldest first. Subscribers most waiting first.

## What staff never see

`rules.mjs` builds every row field by field, so a column added to a query later does not reach the page by accident.

- No message bodies: the email payload is never read.
- No code names on the page: mail is described in words (an alert, a scheduled report, a message from a feature, a notice that an account is closing). Any other kind, such as the older sales mail, reads "Another kind of message". The template's name is not sent.
- No internal ids: no customer, farm, run, user or message id is sent.
- Recipient addresses are shortened to the first letter and the domain (`j…@example.com`).
- Error text is cleaned by `scrub()`: email addresses, `Bearer` values, anything after the `?` of a link, a name and password inside an address, `token=…`, `key=…`, `password=…` and the like, signed tokens, the usual shapes of API keys, the path of a webhook link (Slack, Discord, or any `/webhook/` path), Slack tokens (`xox…-`), AWS access keys (`AKIA…`, `ASIA…`), a long value after the words token, secret, key or password with only a space between, any run of 24 or more letters and digits that has a digit in it, and any run of 32 or more of them at all are replaced with `[hidden]`. It is cut at 240 characters.

`scrub()` is a net, not a proof. It works on patterns, so a secret in a shape nobody thought of would pass. The lasting fix is for the code that records errors not to put secrets in them.

When a check's query fails, the page says "Not checked" for that check and cannot say "Nothing wrong". The database's own error goes to the server log, not to the page.

## Limits, and where they came from

All are starting points, in `LIMITS` in `rules.mjs`. Each follows how the platform's own code behaves today. None has been tuned against real running, because there has been none.

| Limit | Value | From |
|---|---|---|
| Scan stuck | 6 hours | `scans/engine.mjs` calls a run abandoned after six hours |
| Forecast old | 12 hours | `weather/weather.mjs` stops using a forecast after 12 hours (`STALE_H`) |
| Land lookup stuck | 10 minutes | `land/land.mjs` lets another lookup take over after ten minutes |
| Email waiting too long | 20 minutes | `email/drain.mjs` tries up to five times with waits of 1, 2, 4 and 8 minutes, about 15 in all, then sets the mail aside. It sets mail aside sooner, after the second try, when the mail service refuses it outright. The number of tries can be changed with `EMAIL_DRAIN_MAX_ATTEMPTS`. Still waiting after 20 means the sender is not running |
| Set-aside mail shown for | 7 days | Our choice. The page cannot dismiss anything, so old trouble has to age out |
| Subscriber behind | 5 minutes | `platform/events.mjs` hands events over every five seconds. Our choice of slack |
| Report late | 1 hour past when it was due, or past its cadence | The scheduler runs every minute and retries a failed report after 15 minutes. Our choice of slack |
| Credits never settled | 6 hours | `billing/credits.mjs` gives a hold back after six hours |
| Scan failures count as wrong for | 1 day | Our choice. A failed farm is tried again after six hours, so a lasting fault keeps showing |

If one of those files changes its number, change it here too: nothing ties them together.

## Decisions taken

- **Staff read across customers on the platform's own connection** (`q`), as `platform/admin.mjs` does, not inside `withTenantConn`. The rule "every query carries `tenant_id`" cannot hold for a page whose purpose is to see every customer. Both routes need `operator`, and neither takes a customer or a farm from the caller.
- **Addresses are shortened**, not shown whole. Staff can still tell a typo or a dead domain. To show them whole, change `maskEmail` in `rules.mjs`.
- **A scan skipped for lack of credits counts as wrong.** Nothing is broken, but the customer's fields stop updating and they will ask why.
- **"Nothing to report" is not wrong.** It is the report working as designed, for example after cloudy weeks. It is still counted and listed.
- **Mail that failed and will be tried again is not wrong by itself.** It becomes wrong when it is set aside, or when the oldest has waited over 20 minutes.
- **No database change.** An earlier version added two indexes to shared tables (`farm.scan`, `email.outbox`). A feature changes only its own places, so they were taken out on 2026-12-18; `475_feat_ops-health.sql` now adds nothing. The email check reads only waiting mail and mail set aside in the last 7 days, which the outbox's own partial indexes cover. A database where the earlier file already ran keeps the two indexes; they are harmless, and dropping them is the platform's call.

## Left out, and why

- **Farms that should have a forecast and have no row at all.** A row appears the first time someone looks or the worker runs. Telling "nobody looked yet" from "the worker is off" needs the farm's position rules from `weather.mjs`, which the kit does not give.
- **A land lookup that failed but kept its earlier answer.** `land.mjs` leaves no trace of it, only an earlier retry time. Only lookups with no answer at all are counted.
- **Events a subscriber gave up on.** After eight failed tries the event is skipped and only logged. The cursor then looks healthy.
- **A scheduled report that fails to build.** The scheduler retries it every 15 minutes and records nothing, and leaves the last skip reason as it was. With no skip reason it shows as "late" after its whole cadence has passed. If its last run was skipped (for example "nothing to report"), the failures cannot be told from more skips, so it keeps showing that skip. A stopped scheduler is caught either way, by the due time.
- **Whether each worker is running.** Nothing records a heartbeat. The page shows the symptoms instead: old forecasts, mail waiting, subscribers behind, reports late, credits not returned.
- **Sign-in mail.** Welcome, invite and password-reset mail is sent directly, not through the outbox, so it is not on this page.
- **Subscribers of a removed feature.** Its cursor stays and will show as behind for good. The database cannot tell it from a live one.
- **Anything outside this app:** the AlphaGeo gateway, the sign-in service, payments.
- **History, charts, and telling staff by email or phone.** The page has to be opened. It also cannot acknowledge or dismiss anything.

## Needs from the platform

- **An index on `farm.scan (started_at)`.** The scans check reads a week of runs for every customer, and the indexes that exist start with the customer or the farm. Not timed: ask for it when `farm.scan` grows past tens of thousands of rows, or when the page feels slow.
- Optional: a worker heartbeat table; a record of events a subscriber skipped after its retries ran out; a record of report build failures in `farm.report_schedule`.
- The limits copy numbers from `scans/engine.mjs`, `weather.mjs`, `land.mjs`, `email/drain.mjs` and `billing/credits.mjs`. If those files exported them, this page would stay in step.

## Settings

None. The feature reads no environment variable and calls no outside service.

## Not verified yet

On 2026-12-18, after the review fixes, the unit tests (23), the integration tests (22, on a throwaway database, all seven queries run against rows put in by hand) and the type-check all passed. Still not verified:

- **The page has not been opened in a browser**, so how it looks at 390 px wide and the top-bar link are checked only by reading the code and the type-check.
- **Speed on real volumes.** The queries were run on a handful of rows. The events check counts waiting events per subscriber, and the scans check reads a week of runs for every customer. Both should be cheap at today's size, but nobody has timed them on a large database, and the scans check has no index of its own (see "Needs from the platform").
- **Customers on a dedicated database.** The page reads the shared database only. If a customer is ever given its own database, their rows would be missing from every check. No customer was checked for this.
- **The limits** have not been tested against real running (see above).

## Tests

- `node --test tests/unit/ops-health.test.mjs`: the rules for what is wrong, what a list may be asked for, and what is removed from a row.
- `node scripts/dev/test.mjs --features ops-health tests/integration/ops-health.test.mjs`: who may look, each check against rows put in by hand, numbers against their lists, bad requests, that nothing secret leaves, that looking changes nothing, and a check that cannot run.
- `node scripts/dev/typecheck.mjs src/crm/features/ops-health`.

The usual feature tests that do not apply here: there is no capability, so nothing to switch off or pause; and no customer may use these routes at all, so "another customer gets 404" becomes "every customer gets 403".
