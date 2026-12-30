# How far back greenness goes ("history")

Built 2026-12-19 on branch `wave2/history`. Two linked parts: the plan's `history_years` limit, and reading past seasons in the background.

## 1. The plan limit

`platform.plan_version.limits.history_years` (starter 2, growth 5; a plan without it has no limit).

- **The rule** (decision taken, easy to change): whole calendar years, in UTC. A plan with `history_years = N` shows this year and the N whole years before it. On Dec 19 2026, starter (2) shows 2024, 2025 and 2026; growth (5) shows 2021 onward. So a customer always gets at least N years, and the page can say "2023 and earlier are not in your plan". A rolling "N years back from today" would be a one-line change in both places below.
- **Where it lives:** in SQL as `platform.history_from(tenant)` (`app/api/v1/db/sql/370_history.sql`), and in JS as `firstShownYear()` (`app/api/v1/farm/history-rules.mjs`). The integration test checks they agree. A plan without `history_years` is `-infinity` (no limit).
- **No current plan** (subscription cancelled, unpaid or incomplete): `platform.history_plan()` falls back to the plan of the customer's latest subscription, so letting a plan lapse never shows more than the plan did (the data export needs no capability, so this mattered). If no plan can be found at all, only this calendar year is shown. Decision for the owner (see below).
- **Hidden, not deleted.** Nothing is removed. A larger plan shows the older readings again at once; a smaller one hides them again.
- Odd values are made safe: negative counts as 0, fractions round down, more than 1000 counts as 1000.

### Where it is enforced

Once, in the shared read path, plus the few places that read `farm.observation` themselves:

| Path | How |
|---|---|
| `farm/crop-readings.mjs` `cropHealthByZone()` | `acquired_at >= (SELECT platform.history_from($2))`. Covers the crop-health page, field and executive reports, alerts, and every feature that uses `kit.cropHealthByZone` (assistant, certainty-labels, fix-check, livestock, orchard, report-change, stewardship evidence). |
| `farm/observations.mjs` (`GET /farm/observations`) | same filter |
| `farm/reports.mjs` (executive report's reading counts) | same filter |
| `features/data-export/files.mjs` (`greenness-readings.csv`, its count and rows) | same filter |
| `features/stewardship/feature.mjs` (which seasons can be picked) | same filter |
| `kit.historyFrom(c, tenantId)` | new helper: the earliest date a feature may show, `'YYYY-MM-DD'` or null |

Alerts look back 120 days and attention 120 days, so they are not affected by any real plan (every plan shows at least all of this year and last year).

### What the platform cannot cover

- **Features that query `farm.observation` themselves.** `report-season`, `report-growth`, `report-passport` and `report-lender` are being built elsewhere; if they use `kit.cropHealthByZone` they are covered, if they query `farm.observation` directly they must add `AND acquired_at >= (SELECT platform.history_from($n))` or use `kit.historyFrom`. `docs/14_BUILDING_FEATURES.md` now says so. Row-level security could enforce it everywhere, but it would also hide readings from the scan engine and the backfill, so it was not used.
- **Reports already made.** A report is stored whole and never recalculated, so one made on a larger plan keeps its older readings, including through its share link.
- **Files already downloaded.**
- **The gateway relay** (`/farm/gw/*`, AlphaGeo scans and twins): those results are not `farm.observation` rows and are not limited here.

## 2. Reading past seasons (backfill)

`app/api/v1/farm/history.mjs`, table `farm.history_chunk` (370).

- **When:** a zone counts as measured once it has a greenness reading (normally from the daily scan's first run, which reads 120 days). The worker then puts its past seasons in a line: one row per zone and calendar year, from January 1 to the day before the zone's first reading, back to the plan's first year, never before 2017.
- **How:** one farm, one season, up to 5 zones of it that share the same dates, read through the same reader (`scans/adapters.mjs`, `services/crop-reader`) and stored by the same step as the daily scan (`storeReading()` in `scans/engine.mjs`), in the same one-at-a-time line, inside the customer's own transaction.
- **Lowest priority:** a history job starts only when no scan is waiting or running in that line (`scanIdle()` in `scans/engine.mjs`); otherwise the worker stops and tries again at the next tick. A job holds at most 5 zones, so a customer's scan that arrives while one runs waits behind one small job only.
- **What the reader says went wrong is never called read.** A zone whose search failed (an error row without a date) goes back in the line. A season with passes that could not be read (error rows with a date) is tried again; on the last of 3 tries it is kept as read with `errors` set, and the page names it ("some passes in 2022 could not be read"). A reading dated outside the season asked for is not stored. A season that gave no clear pass at all is named too ("no clear pass in 2017"). Only the zones asked for are stored; a reading for any other zone stops the run.
- **Never twice:** `(zone_id, season)` is unique, and a `done` row is never taken again. A claim takes rows with `FOR UPDATE SKIP LOCKED` under a lock shared by every process.
- **Survives restarts:** a row left `running` for two hours goes back in the line. The two hours count from when the reader actually starts, not from the claim, and the reader is killed after 45 minutes, so a live run is not taken twice. Each claim carries a token (its attempts count): a run only finishes rows it still owns, so a stale process cannot overwrite a newer claim. A season that fails waits six hours; after three tries it is marked failed and the page names it.
- **Bounded:** `HISTORY_BACKFILL_PER_HOUR` zone-seasons may start in any hour, for all customers together (default 20; 0 stops it). Counted from the database, so it holds across restarts and processes. The customer served longest ago goes first, then its farm served longest ago, so one large account does not hold up the rest. Newest season first.
- **Planning** takes zones oldest first, and leaves out zones with nothing to read (first reading on or before Jan 1 of the oldest year wanted), so they never fill the batch of 5000.
- **Plan changes:** a larger plan adds the older seasons on the next pass; a smaller plan leaves the hidden ones waiting, unread, until it grows again.
- **Who may:** only farms whose customer may use `scan.optical` now (switched on, in the plan, active account), checked with `platform.access` when planning and when claiming.
- Runs only where `SCAN_WORKER=1`, every five minutes, first a minute after start.
- Past readings do not raise alerts: alerts are checked only after the daily scan, and look back 120 days.
- Readings from the backfill have no `scan_id`. The store step now keeps an existing reading's `scan_id` when the backfill touches it, so the daily scan's "last reading" (which decides what is charged) is never moved.

### The imagery: how far back it goes

The crop reader searches Element 84's Earth Search STAC (`https://earth-search.aws.element84.com/v1`, collection `sentinel-2-l2a`). Checked 2026-12-19:

- The collection's own extent says it starts **2015-06-27**.
- Asked for the oldest items, sorted by date, over two US farm points (central Iowa and California's Central Valley), it answers **2017-01-07** and **2017-01-17**. Between 2016 and 2017 at the Iowa point it held 37 items, the oldest from January 2017.
- So the floor is **2017-01-01** (`EARLIEST_IMAGERY` in `history-rules.mjs`). Earlier L2A for some places may exist elsewhere but not through this catalogue. The terms of the data are the Copernicus Sentinel data legal notice the collection links to (free and open, commercial use allowed), the same as the daily scan already relies on.

### The page

The crop tab's crop-health panel shows one line under the zones, e.g. "History: 2021 to 2026 read, 2020 in progress. 2019 and earlier are not in your plan." It also says when seasons are waiting their turn or could not be read. `GET /farm/farms/:id/crop-health` returns it as `history`: `{ read_from, read_to, some_from, some_to, in_progress, waiting, failed, partial, no_clear, hidden_through }`, or null before anything is planned. `read_*` is the run of years read for every field; `some_*` counts a year read for at least one field, so a new field does not wipe the line ("2021 to 2026 read for some fields"). The panel refreshes every two minutes while seasons are waiting or in progress. "2019 and earlier are not in your plan" appears only when the plan's first year is after 2017.

## Decisions for the owner

1. **Backfill is free to the customer.** No credits are held or charged; the cost is ours (reader time and Earth Search/AWS requests, which are free to us today). It is bounded by `HISTORY_BACKFILL_PER_HOUR` for the whole platform. Charging would need a price on the catalogue and a `hold`/`settle` in `history.mjs read()`.
2. **Trial, Business and Buyer portfolio have no `history_years`**, so the backfill reads them back to 2017 (up to ten seasons per zone) and nothing is hidden. If trials should get less, add `history_years` to the trial plan (a new plan version: approved versions never change).
3. **The year rule** above (this year plus N whole years) may be more generous than a reading of "2 years". Change it in `history_from()` and `firstShownYear()` together.
4. **No plan at all shows this year only.** A customer whose subscription lapsed keeps the limit of their last plan; one with no recognisable plan sees only this calendar year (in the export; other pages already refuse without a plan). The alternative is to show nothing. Change it in `platform.history_from()`.
5. **The default budget of 20 zone-seasons an hour** is a cautious starting point, not measured. One season for one zone is one reader run over a year of passes; about 480 zone-seasons a day. A new 10-zone farm on an unlimited plan takes about five hours.

## Settings

- `HISTORY_BACKFILL_PER_HOUR`: zone-seasons that may start in any hour, all customers together. Default 20. 0 stops it.
- `SCAN_WORKER=1`: as for the daily scan.

## Tests

- `tests/unit/history.test.mjs`: the year rule, the seasons to read, the budget, the progress line.
- `tests/integration/history.test.mjs`: the limit hides and shows again on plan changes (page, readings list, export count, field and executive reports), a cancelled or unknown subscription shows no more than the plan did, kit helper equals the database, another customer gets 404; backfill keeps the hourly budget, goes on after the hour, stops at the plan limit, back to 2017 with no limit, each job is one customer's farm, every zone-season read once, a second run reads nothing, nothing charged, progress on the page, a larger plan reads only the older seasons, an abandoned claim is taken up again, a failed season waits, a suspended customer gets nothing read; a failed search is not called read, a season with unreadable passes is retried then named, readings outside the season are not stored, history waits while a scan is in the line, a stale run cannot finish a newer claim.
- The stand-in reader (`tests/fixtures/fake-reader.mjs`) has `history`, `history-search-error`, `history-day-error` and `history-outside` modes, and writes each job to `FAKE_READER_LOG` when set. No network.

## Left out

- No per-customer pause or priority for the backfill, and no screen for staff to watch it: `farm.history_chunk` shows everything.
- Already-stored reports are not changed when a plan shrinks (see above).
- Not run against the real crop reader or real farms: a year of passes per run has only been seen through the stand-in. How long a real season takes is not measured.

## Review round (2026-12-19)

Fixed after two reviews: reader error rows were taken as "read" (blocker); a lapsed subscription removed the limit in the export; free backfill held up paid scans in the shared line; a stale claim could overwrite a newer one; readings outside the season were stored; the planner's batch had no order and kept re-selecting zones with nothing to read; fairness was per farm, not per customer; the panel line dropped the read years when a new field was added, said "older seasons" for this year, called empty seasons read and never refreshed; the executive report's counts were untested; the report test broke on Jan 1-2; the stand-in reader's line endings were changed. Not changed: `historyLine` stays exported next to the component.

Known test fragility: the "what the reader could not read" tests expect a season for the current year, which does not exist on January 1 (the first reading is then on Jan 1).
