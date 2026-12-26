# Attention

Built 2026-12-18, reviewed and finished the same day, not switched on. Which farms, suppliers and sourcing regions need a look first, and the report "Fields requiring attention".

All tests pass: 35 unit tests and 27 through the API (see "Tests"). The screens have not been opened in a browser.

## What it does

- Gives every farm one of four levels, in words: **needs attention**, **watch**, **no recent reading**, **steady**. Every level comes with its reasons, in words.
- Counts the farms at each level for the whole account, for each supplier and for each sourcing region.
- Shows this on the portfolio page: a card with the counts (where "Portfolio Risk, coming soon" was), a panel "What needs attention" that lists the farms to look at first with links to them, and a panel "Suppliers and regions".
- Makes a report, kind `attention`, for the whole account: every field, the most pressing first, with reasons. It can be scheduled and shared by link like any report.

It is **not** a risk score, a yield forecast or a dollar figure. No number stands for a farm as a whole. "Yield at Risk" and "Revenue at Risk" on the portfolio page still say "coming soon": we cannot calculate them. The tables `farm.risk_score`, `farm.yield_at_risk`, `farm.disruption_alert` and the rollup views of `207_farm_rollup.sql` are untouched and stay empty. Nothing is stored at all: the levels are worked out from the alerts and readings each time someone asks.

## Where the code is

| What | Where |
|---|---|
| The rule (pure) | `app/api/v1/farm/features/attention/rules.mjs` |
| Reading the facts for an account | `…/attention/gather.mjs` |
| The report's contents (pure) | `…/attention/report.mjs` |
| Routes and the report kind | `…/attention/feature.mjs` |
| Catalogue wording | `app/api/v1/db/sql/400_feat_attention.sql` (no table) |
| Screens | `app/src/crm/features/attention/` |
| The card on the portfolio page | `AttentionKpi.tsx`, used by `app/src/crm/pages/farm/PortfolioDashboard.tsx` |
| Tests | `app/tests/unit/attention.test.mjs`, `app/tests/integration/attention.test.mjs` |

## The four facts it reads

1. **Open crop alerts** on a field (`greenness-drop`, `below-minimum`; status open or seen). An alert already means two clear passes agreed and the field's own rule was passed.
2. **Open weather warnings** on a farm (`frost`, `heat`, `wind`, `rain`). A warning whose forecast time has passed is not counted, even if the next forecast has not closed it yet. A warning is described by the first part of its title ("Freeze forecast") and its days as dates from the alert's record ("for Dec 19 to Dec 20"), in the farm's time zone from its forecast, or in UTC marked "(UTC)" when that is not known. The alert's own title says "tomorrow" or a weekday, which stops being true once a report is stored.
3. **How far greenness fell.** The newest trusted reading of a field against the highest trusted reading in the 35 days before it. "Trusted" is decided by the platform (`crop-series.mjs`): a sharp drop is held back until a second clear pass agrees, and one that bounced back is thrown out.
4. **How old the newest clear reading is.**

Alerts raised by other features are not counted. Also read, only where crop alerts are available: each field's alert rule (switched off, or quiet until a day) and the newest crop alert closed on it. They decide only whether a big fall with no open alert is held back to "watch" (below).

## The rule

For one field:

| Level | When |
|---|---|
| Needs attention | An open crop alert. Or a confirmed fall of 0.25 or more with no open alert, unless the customer held back on that field (next row). |
| Watch | A fall of 0.10 or more, under 0.25, with no open alert. A fall of 0.25 or more on a field whose alerts are switched off, that was set to stay quiet until a day on or after the fall began, or whose crop alert was closed on or after the fall began; the reason says which. Or the newest pass shows a sharp drop that no second pass has confirmed yet. |
| No recent reading | No clear pass in the last 21 days. Or only one clear reading in five weeks, so there is nothing to compare. |
| Steady | A recent reading, something to compare it with, and none of the above. |

For one farm: the most pressing level among its fields, or among its weather warnings (a serious warning needs attention; any other is one to watch). A farm is "no recent reading" only when none of its fields can be compared, when it has no fields drawn, or when the customer has no greenness readings for it. A farm with some fields steady and some unread is steady, and its reason says how many fields could not be read.

Why a big fall needs attention even with crop alerts on (changed after review): the alert rule raises an alert at 0.25 at every level except "off", so a confirmed fall that big with no alert most likely means the alert check has not reached the newest pass yet. The reason then says only "No alert has been raised for it yet." and does not claim that the field's rule let it pass. Where the customer did tell us to hold back (alerts off for the field, a quiet date over the fall, or an alert they closed after the fall began), we do not contradict them: the field is "watch" and the reason says which. A fall of 0.10 to 0.25 with no alert is "watch", with "No alert is open for it." where alerts are available.

Order ("what needs action first"): by level, then the larger fall, then by name.

## How each number is made

- **Counts** are whole farms (or fields, in the report) at each level. All four are always given.
- **`drop`** on a farm or field is the size of the fall in greenness units (NDVI, 0 to 1): from an open alert, the reading before the drop minus the milder of the two confirming passes, as the alert rule counts it; otherwise the highest trusted reading of the 35 days before the newest, minus the newest. It is `null` when it cannot be told (no reading, a stale one, only one reading, or an alert whose record holds no numbers). It is `0` when greenness did not fall. A farm's `drop` is the largest among its fields. It is used for ordering and shown only inside the reasons.
- **`as_of`** is the moment the levels are for: always now, on the page and in a report. An alert counts if it was open at that moment.
- **`inactive`** on a supplier or region row: how many of its farms are not active (paused or archived) and so not counted in it. `missing` says how many there are on the account.

## Limits and thresholds

All four are **starting points, not field-tested values**. They are copied from the alert rules (`farm/change-rules.mjs`) so the two say the same thing, and they are in one place, `LIMITS` in `rules.mjs`.

| Limit | Value | Where it came from |
|---|---|---|
| Smallest fall counted | 0.10 | The "small" alert level, and the size of drop the platform already distrusts (`crop-series.mjs`: passes a day apart never differed by more than 0.021 in the December 2026 probe; eight pairs). |
| Big fall | 0.25 | The "big" alert level, which is also where an alert is marked "big drop". |
| "Where the field was" | 35 days | The alert rule's five weeks. |
| A reading is no longer news | 21 days | The alert rule's own limit for raising an alert. |
| How far back readings are read | 120 days | The same window the alert check uses. |

Nobody has measured how often a level turns out to be right. Greenness falling does not say why: a crop ripening at the end of its season, harvest, mowing, dry soil, pests and disease all look the same from above. In autumn many ripening fields will show "watch" for that reason. The screens and the report say this.

## Only what the customer has

Each farm is checked, as the customer and never as staff, for `crop-health`, `change-alerts` and `weather-alerts` (reading is enough, so paused still counts). What is not available is not counted, and `missing` says so in words ("Weather warnings are not available on this account, so none are counted there."). Staff looking at a customer's account see exactly what the customer sees.

Farms whose status is not `active` are left out of the levels and counts. They are counted separately: `missing` says "N farms are not active (paused or archived) and not counted.", each supplier and region row has `inactive`, and the panel shows it under the group's name.

## Routes

All three need the capability `buyer-portfolio`, are read-only (they keep working while it is paused) and are open to everyone in the account. There is nothing to change, so there are no other methods and no input to check.

| Route | Answer |
|---|---|
| `GET /farm/attention` | `{ as_of, counts, farms: [{ id, name, supplier_id, supplier, region_id, region, level, reasons, drop, fields }], missing, limits }`, the most pressing farm first |
| `GET /farm/attention/suppliers` | `{ as_of, suppliers: [{ id, name, region_id, region, farms, inactive, counts }], missing }`. Suppliers with no farms are listed. Farms with no supplier are one row with `id: null`, present only when there are such farms. |
| `GET /farm/attention/regions` | `{ as_of, regions: [{ id, name, suppliers, farms, inactive, counts }], missing }`. Farms in no region: one row with `id: null`. |

The portfolio page asks all three at once; they share one reading of the database.

## The report

Kind `attention`, scope account, capability `report.attention` (which depends on `reports` and `change-alerts`). The stored body:

`{ version, kind, account, as_of, farms, counts, wide, fields: [{ farm, name, acres, level, reasons, greenness, read_on }], method, missing, sources }`

- `fields` is every field, the most pressing first, up to 500; `counts` covers all of them, and `missing` says how many were not listed.
- `wide` is what applies to a whole farm: weather warnings.
- `method` is the rule as it was that day, so an old report still explains itself if the limits change.
- It holds no ids, no people, no notes and no supplier names: outsiders read reports through shared links.
- With no fields and no warnings there is nothing to say: the report is refused (422) and costs nothing.
- It is always about the moment it is made. We do not keep how farms, fields, statuses and plans stood on an earlier day, so a period that ended more than a day before now is refused the same way (422 `nothing_to_report`, nothing stored, nothing charged) rather than answered with today's farms under a past date. The reports page and schedules always end the period now; the day of slack allows for a browser's clock. The period's start changes nothing.

## Decisions taken without the owner

1. **Weather: a serious warning needs attention, any other is "watch".** Cautious both ways; one line in `farmLevel()` to change.
2. **A confirmed fall of 0.25 or more needs attention even with crop alerts on**, unless the customer held back on that field (alerts off, quiet, or an alert closed after the fall began), when it is "watch" (see above). Changed after review; the builder had made every unalerted fall "watch". The owner may prefer either; it is one line in `fieldLevel()`.
3. **One reading in five weeks is "no recent reading", not "steady".** One reading says where a field is, not whether it moved. The reason says so.
4. **Supplier names stay out of the report**, because reports are shared by link. Farm and field names are in, as in the field report.
5. **The report is always about the day it is made.** A period ending more than a day ago is refused (422, not charged). The period's start is not used. The report says this in its first lines, and its description on the reports page says "on the day it is made, whatever period you pick". Changed after review: before, it claimed to show how things stood at the end of a past period while listing today's farms.
6. **Other features' alerts are not counted.** Only crop alerts and weather warnings were asked for.
7. **Up to 500 farms** are looked at; beyond that `missing` says so. There is no paging.
8. **Weather warnings are given with dates**, in the farm's time zone when its forecast has one, else in UTC and marked so.
9. **A past period gives 422 `nothing_to_report`.** A feature's report cannot answer 400 from `build()`; the error name is not exact, but nothing is made or charged and the reports page never asks for a past period.

## Left out, and why

- **A risk score, yield at risk, revenue at risk, any dollar figure.** We do not hold what they would need (yields, prices, contracts).
- **The supplier table's "Risk" column** on the portfolio page still shows "Unmonitored". The task was the card; the counts by supplier are in the new panel below.
- **A page of its own, filters, paging, history of levels.** Not asked for. Levels are not stored, so there is no "last week it was steady".
- **Emails or alerts about a level.** A level only repeats what alerts and warnings already told people.
- **Levels on a past day.** Not kept, so a report for a past period is refused.

## Tests

| What | Command | State on 2026-12-18 |
|---|---|---|
| The rule, the rollup and the report's contents (pure) | `node --test tests/unit/attention.test.mjs` | 35 of 35 pass |
| Routes, roles, switches, other customers, the stored report, a schedule | `node scripts/dev/test.mjs --features attention tests/integration/attention.test.mjs` | 27 of 27 pass |
| Screens | `node scripts/dev/typecheck.mjs src/crm/features/attention src/crm/pages/farm/PortfolioDashboard.tsx` | No new type errors |

The migration records the 'tests' evidence for `report.attention`. A run on real farms and approved wording of its limits are still owed before it can be switched on.

The API tests show: levels and reasons from stored alerts and readings; missing data stays missing (`drop` is `null`, not zero); closed alerts and past warnings do not count; weather warnings are given with dates, not "tomorrow"; a big confirmed fall with no alert needs attention (0.85 to 0.33 is not "watch"), and is "watch" only when the field's alert was closed, it was quiet, or its alerts are off; only the customer's own features are counted, also for staff; rollups by supplier and region; a paused farm is not counted and every answer says so; another customer sees nothing of this account; every role can read and there is nothing to change; off is refused, out of plan is refused, paused still reads; asking twice writes nothing and the risk and yield tables stay empty; the report's form, that it holds no ids, people, notes or supplier names, a shared link, that a past period (300, 5 and 1.5 days ago) is refused and not charged while a period ending now or later is made as of now, bad periods refused, an empty account is refused and not charged, and a schedule with nobody signed in.

The screens have not been opened in a browser: layout at 390 px, printing of the report and the look of the card are unchecked.

## Settings

None. No environment variables, no outside service, no worker, no table.

## Wanted from the platform

- A report kind that is a snapshot should be able to say so, so the reports page does not offer a period and `ReportDoc` does not print one. Today the period is shown although only its end matters here.
- `buyer-portfolio`'s catalogue text still says "Risk scores are not calculated yet." That is still true; the owner may want it to mention attention levels. This feature did not change it.
- When an alert is closed, the alert list refreshes queries whose key starts with `['farm', 'alerts']`. These screens use keys that start the same way so they refresh too. A named event for "alerts changed" would be cleaner.
