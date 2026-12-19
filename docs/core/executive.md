# Executive summary (report kind `executive-monthly`, capability `report.executive`)

Rebuilt 2026-12-19 in the same form as the field report. Its state (`testing`), price and
plans were not changed.

## What it does

One farm on a page, made for a buyer who watches many supplier farms:

- **The farm:** name, supplier, acres, crops, and the account it was made for.
- **Open crop alerts** (greenness drop, below minimum), whenever they were raised, and
  **weather warnings** raised in the period or still open.
- **Greenness in each field** over the period: the first and last trusted satellite pass
  inside the period and the change between them, with a small chart.
- **Your other farms:** for each crop the farm grows, how many other farms in the same
  account grow it, how many of them have an open crop alert, and, only when at least five
  of them have readings for the period, where this farm's change in greenness sits among
  theirs ("the 3rd largest fall of 12 corn farms in your account"). Otherwise it says
  there are too few to compare. **No scores of any kind.**

It is stored whole and never recalculated, can be shared by link (7, 30 or 90 days), and
can be scheduled weekly or monthly from the farm's Reports tab, exactly like the field
report. A report with nothing about the farm in it (no readings, no alerts, no warnings)
is refused and costs nothing.

## How each number is made

- **A field's change:** the newest trusted reading in the period minus the oldest trusted
  reading in the period. Readings are checked with `checkSeries` (crop-series.mjs): a sharp
  drop on the newest pass is not counted until a second clear pass agrees. Readings from up
  to 30 days before the period are read too, only so a drop on the first pass can be judged.
  Fewer than two trusted passes in the period: no change.
- **A farm's change:** the fields' changes averaged by acres (plain average if any field has
  no area). Other farms' changes are made the same way, by the same code (`changeOfZones`).
- **Where the farm sits:** compared at two decimals, the precision shown. A fall is placed
  among falls ("largest fall" = 1st), a rise among rises; ties share a place. A farm-wide
  change smaller than `STEADY` (0.05) is "held steady", in the highlights and here alike:
  it is not placed, and the page says how many other farms fell or rose by 0.05 or more.
  So a noise-sized move is never called "the largest fall".
- **Other farms:** active farms of the same customer, other than this one, whose recorded
  crops include the crop (case and spaces ignored). At most 2000 are read; when there are
  more, the report says so in its "missing" notes.
- **Open alert:** status open or acknowledged. This farm: crop alerts (greenness drop,
  below minimum) in its own section, weather warnings in theirs. Other farms: **crop alerts
  only**, so one regional frost forecast cannot mark every farm. When crop alerts are not
  in the customer's plan, the other farms' count is unknown: stored as `null`, shown as
  "Not in your plan", and the report says crop alerts are not shown or counted. Never 0.
- **Weather:** when weather alerts are in the plan, the report asks for a fresh forecast
  (as the field report). If one was read in the last 12 hours and there are no warnings,
  it says "No weather warnings in this period."; if none could be read, it says warnings
  may be missing.

## Thresholds (starting points, chosen by us, not measured)

- `MIN_PEERS = 5` other farms with readings before placing the farm (set by the product brief).
  With fewer, a place says little. In `api/v1/farm/report-executive-rules.mjs`.
- `STEADY = 0.05`: a farm-wide change smaller than this is called "held steady", the same
  figure the field report uses.

## Where it lives

| What | File |
|---|---|
| Rules (pure) | `app/api/v1/farm/report-executive-rules.mjs` |
| Reading the database | `app/api/v1/farm/report-executive.mjs` |
| Kind registration | `app/api/v1/farm/reports.mjs` (`buildExecutive`) |
| Catalogue wording | `app/api/v1/db/sql/360_executive_report.sql` |
| Page | `app/src/crm/pages/farm/ExecutiveReport.tsx`, chosen in `ReportView.tsx` |
| Make and schedule | `app/src/crm/components/farm/ReportPanel.tsx` (farm page, Reports tab) |
| Tests | `app/tests/unit/report-executive.test.mjs`, `app/tests/integration/executive-report.test.mjs` |

## Sharing

A shared link shows the whole report, including the counts of the account's other farms
and this farm's place among them (no other farm is named). The person sharing is told this
in the Share box (`ShareReport` `note`, set in `ReportView.tsx`). Taking the comparison out
of shared copies instead is the owner's call; it would be a filter in `report-share.mjs`.

## Older executive reports

Reports made before this change have no `version` in their body. They still open, drawn by
the old plain view in `ReportView.tsx`, and still cannot be shared by link (409), since
they hold internal details. Nothing in the database was changed for them.

## What was left out, and why

- **Risk scores, revenue at risk, supplier rollups.** The old form showed `v_buyer_rollup`
  risk figures that were always empty. Nothing in the app calculates them honestly yet.
- **The AlphaGeo Meridian section.** The old form asked the gateway to render the farm's
  area when `gateway-scan` was allowed. The field report never did; the new form does not
  either, so a report is made only from what is stored. `farm/meridian.mjs` is now unused
  by reports; it was left in place.
- **Observation counts, zone intent and the farm's map box** from the old form: internal
  details, not for outsiders.
- **Soil, crop history and slope**: in the field report; not repeated here.
- **Comparison beyond crop**: no comparison by region, supplier or farm size.

## Outside services

None new. Weather warnings come from alerts already raised from National Weather Service
forecasts (`farm/weather/`); the report asks for a fresh forecast like the field report.

## For the owner to decide

- Whether five other farms is the right minimum before a farm is placed among them.
- Whether "farms in the account growing the same crop" is the right group, or whether it
  should be narrowed (same region, same supplier).
- When to move `report.executive` out of testing. Nothing was switched on.
- Whether a shared executive report should keep the comparison with the account's other
  farms. Today it does, and the person sharing is warned.
- Whether `STEADY = 0.05` is also the right line for "too small to rank".

## Not verified

- The page was type-checked but not opened in a browser (not allowed here), so layout,
  printing and the 390 px width are not seen.
- The old view's drawing of an old executive report was not seen in a browser; the API
  returns old reports unchanged (tested).
- The peer query (up to 2000 farms, all their zones' readings for the period) was not
  timed on a large account. If it is slow, compute each zone's first and last trusted pass
  in SQL.
- The "No weather warnings in this period." line with a real forecast was tested only in
  the unit tests; the integration tests have no forecast service.

## Review fixes (2026-12-19)

- Other farms' open-alert count was 0 when crop alerts were not in the plan: now unknown.
- Other farms' open-alert count included weather warnings: now crop alerts only.
- A farm "held steady" could also be "the largest fall": steady changes are no longer ranked.
- No word on weather when there were no warnings or no forecast: now said either way.
- Empty highlights said "No change to report": now "Not enough satellite passes...".
- The 2000-farm cut is now stated in the report.
- Share box warns that the comparison is included.
