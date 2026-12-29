# Soil and land profile of another farm (`report-land`)

Written 2026-12-18, reviewed and fixed the same day. Not switched on. Catalogue capability `report.land` (190 credits each, a draft price). It depends on `reports`, `land-profile` and `scan.land`, so those must be on first.

The migration marks the catalogue row as built and gives it its wording. It records **no "tests" evidence**: the owner records that on the control page after reading the test run under "Tests". Until then the control page refuses to switch it on.

**Do not switch it on** before the report list can show a report's title (see "Wanted from the platform"): until then every land report looks the same in the list.

## What it does

A person with the right to make reports gives a name and an outline of land they do not run: a supplier's field, a farm for sale, a neighbour's quarter. They get a stored report with that land's soil, drainage, ten years of crop history and slope, read from the same three public maps as the land profile. The report can be read by everyone in the account, printed, and shared by link like any other report.

- **Report kind** `land`, about the account (no farm). Made with `POST /farm/reports/generate { type: 'land', input: { name, outline } }`.
- **`POST /farm/report-land/check { outline }`** answers `{ acres, points, joined }`, or 400 with the reason the outline will not do. Managers and owners only. It stores nothing and asks no map.
- **The screen** is on the Reports page (`/operations.html?view=reports`): name the land, draw the outline on the map or paste GeoJSON, see its size in acres, make the report.

## Checking the outline

The outline must be a GeoJSON `Polygon` or `MultiPolygon`. It is checked roughly in this order, and the first failure is the reason given:

| Reason | What it means |
|---|---|
| `outline_required`, `outline_not_polygon` | Missing, or not one of the two types. A Feature is not accepted by the server; the screen unwraps one before sending. |
| `outline_bad_coordinates` | A corner is not two (or three) finite numbers. A third number, a height, is dropped. |
| `outline_too_many_points` | More than 5,000 corners in all. |
| `outline_off_the_map` | Longitude outside -180 to 180 or latitude outside -90 to 90. This catches swapped coordinates and metres. |
| `outline_ring_open` | A ring has fewer than three corners or does not end where it starts. |
| `outline_too_spread_out` | Wider or taller than 0.37 degrees (about 20 to 25 miles), the most the slope reader reads. |
| `outline_outside_us` | Its box touches none of the places the maps could cover: the lower 48 states, Alaska (with the western Aleutians), Hawaii, Puerto Rico and the US Virgin Islands, Guam and the Northern Mariana Islands, American Samoa. The boxes are generous, so land just over a border is allowed and the report then says which map does not cover it. |
| `outline_not_valid` | PostGIS says it is not a valid shape, and it is not just pieces that touch: it, or one of its pieces, crosses itself, or has a hole outside it. Not repaired, refused. |
| `outline_too_small`, `outline_too_large` | Under 0.1 acre or over 60,000 acres. |

**Pieces that touch or overlap are joined, not refused.** A MultiPolygon whose pieces are each valid but share an edge or overlap (neighbouring fields from a boundary file, which the screen merges into one MultiPolygon) is joined into one outline (`ST_Union` of its pieces) and measured after joining, so shared ground is counted once. `/check` then answers `joined: true` and the screen says "Pieces that touch or overlap were joined into one outline, and measured once."

Everything down to `outline_outside_us` is a pure rule in `rules.mjs`. Validity and acres come from PostGIS (`ST_IsValid`, `ST_Area` on the spheroid), the same way farm and zone outlines are checked.

A report's `build` cannot answer "bad outline": the platform only knows "made", "empty" and "no such farm". So a bad outline or name sent straight to `generate` answers 422 `nothing_to_report`, makes nothing, asks no map and costs nothing. The screen always asks `/check` first and shows the reason in words.

The **name** has control characters and invisible format characters (zero-width spaces, direction overrides) taken out, spaces squeezed, and must have at least one letter or number and at most 80 characters. Otherwise there is no report (422 `nothing_to_report`, no charge); the screen does not offer "Make report" until the name has a letter or number.

## How each number is made

Nothing is calculated here beyond acres. Everything else is what the source said, arranged.

- **Acres**: area of the outline as given (after joining pieces that touch or overlap), on the WGS84 spheroid, in PostGIS. One decimal.
- **"near 42.01° N, 93.50° W"**: the middle of the outline, rounded to two decimals.
- **Soil, drainage, flooding**: `land/sources.mjs` `soil()`. Share of the outline under each soil map unit; soils with the same name are added together. Drainage is the survey's drainage class per soil, summed by class. Flooding is the survey's flooding frequency, shown only where it gives one.
- **Crop history**: `crops()`. For each of the ten newest years the map has, the largest covers as shares of the pixels inside the outline. A year with fewer than 25 pixels is left out.
- **Slope and height**: `terrain()`, read by `services/land-reader`. Lowest and highest point in feet, average slope, and the share of the outline in each of five slope classes. The class names are stored in the report, so an old report keeps its words if the classes change.
- **"In short"**: the largest soil, the most common drainage class the survey rated, the newest crop year, the average slope. Then what is not in the report.

The outline sent to the maps is tidied exactly as the land profile does it: simplified to about a metre and written with six decimals. The outline kept in the report for the small map is simplified a little more (about five metres).

A number a source left blank stays `null` and is not shown.

## What is missing, and when there is no report

Each of the three parts stands alone. For each one the report either has it, or says in "What is missing" which map it was and why: the map does not cover the place; we do not read it for an outline this small or large (these are our readers' limits, not the map's: crop history needs 25 of the map's squares a year, slope at most 4,000 pixels a side); or it could not be reached. When a map cannot be reached but we kept an earlier answer, that answer is used with its date, including an earlier "does not cover this place". It also says when the soil survey covers only part of the outline, and when fewer than ten crop years could be read.

If not one of the three gave anything, there is no report: the answer is 422 `nothing_to_report` and nothing is charged.

## What it costs

190 credits (a draft price), **only when all three parts came back.** A part came back when its map answered this time, or when an earlier answer was used with its date. A map's own answer that it has nothing here (it does not cover this place, or the outline is outside our reader's limits) is an answer too, and is said as such. A part whose map could not be reached and had no earlier answer did not come back.

When a part did not come back, the report is still made and stored, with what the other maps gave, and costs nothing (owner's decision of 2026-12-29). It says so plainly: "What is missing" names the map that could not be reached, and the last line of "In short" (also in the report's summary) says, for example, "Not charged: soil and drainage could not be reached, so this report cost no credits. Make it again later for the whole report." The stored body has `charged: false`. Making it again later asks only the map that failed and, if every part then comes back, is charged as usual.

How: `compose()` in `rules.mjs` sets `charged` (and `unreached()` says which parts did not come back); `build()` in `feature.mjs` returns `free: true` with the report when `charged` is false; `buildPaidReport()` in `farm/reports.mjs` then settles the credit hold with 0, so the hold is let go and every credit set aside goes back (`billing/credits.mjs` `settle`). The `free` mark is not stored and not sent. Any report kind can use it; only this one does.

## Asking the maps once

`farm.report_land_lookup` keeps, per customer and outline, the last answer each map gave. The outline itself is not in that table, only its fingerprint. Rows are never shared between customers.

- What to ask and what to keep is decided by `gather()` in `rules.mjs`, a pure function with unit tests.
- The same outline is not asked for again within **180 days**. Making the report again makes a second report from what was kept.
- A part that failed is asked for again next time; the others are not.
- After 180 days a part is asked for again. If the map cannot be reached then, the old answer is used, the source line carries its date, and "What is missing" says so. An old "does not cover this place" is kept the same way and said with its date ("When we last asked, on Jun 1, 2026, it did not cover this place"), not turned into "could not be reached".
- **One report at a time asks about an outline.** A report claims the outline (`working_since`) before asking. A second report for the same outline made at the same moment (a double press, two tabs, a script) waits for the first one's answers, checking every quarter second, for as long as it would have waited for the maps, and asks nothing itself. The claim is let go when every question has ended, late ones included. A claim older than five minutes is taken to be from a report that died. If the first report's answers still have not come when the second stops waiting, the second leaves those parts out as "could not be reached".
- A report waits **45 seconds** for each map. One that is slower is left out of that report, but its answer is kept when it arrives, so the next report for the same outline has it.

## Outside sources

Only the outline leaves us, to USDA (soil, crops). The elevation map is read without telling anyone which field. Not the name of the land, and nothing about the customer. The client name is `ReportFarm`. All three are reached through `land/sources.mjs`, whose base addresses are environment variables, so a source can be swapped.

| Source | Terms | Commercial use |
|---|---|---|
| **USDA NASS Cropland Data Layer**, [FAQ](https://www.nass.usda.gov/Research_and_Science/Cropland/sarsfaqs2.php) | "The USDA NASS Cropland Data Layer is considered public domain and free to redistribute." "The CDL is provided 'as is' and the USDA NASS does not warrant results you may obtain using the Cropland Data Layer." | Allowed (public domain). The image server address is the one behind CroplandCROS and is not formally documented, so it could move. |
| **USGS 3DEP 1/3 arc-second elevation**, [The National Map terms](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | "Map services and data downloaded from The National Map are free and in the public domain." "There are no restrictions; however, we request that the following acknowledgment statement of the originating agency be included": "Map services and data available from U.S. Geological Survey, National Geospatial Program." | Allowed. The acknowledgment is in the report's source line. |
| **USDA NRCS SSURGO soil survey**, through [Soil Data Access](https://sdmdataaccess.sc.egov.usda.gov/) | The [citation page](https://sdmdataaccess.sc.egov.usda.gov/Citation.htm) asks for: "Soil Survey Staff, Natural Resources Conservation Service, United States Department of Agriculture. Soil Survey Geographic (SSURGO) Database. Available online at https://sdmdataaccess.sc.egov.usda.gov. Accessed [month/day/year]." [data.gov](https://catalog.data.gov/dataset/soil-survey-geographic-database-ssurgo) lists its license as the U.S. public domain label. | **Unclear.** No page I could read says anything about commercial use either way; the NRCS page for SSURGO refused the request (403). `docs/12` already asks for this to be confirmed with USDA before launch. The report's source line follows the requested citation, with the date it was read. |

Also read on 2026-12-18: Soil Data Access says "soil survey data is updated each night from approximately 12:00 AM to 2:00 AM Mountain time. The Soil Data Access website and web services will be unavailable during this time". A report made in those hours will have no soil unless we kept an earlier answer.

Accuracy wording comes from USDA, not from us: "The major crop types for a CDL state will normally have a classification accuracy of 85% to 95%." We have measured nothing. USDA also says "Beginning in 2024, the CDL spatial resolution has increased to 10-meters" and "The 2008 to 2023 CDLs have a spatial resolution of 30-meters"; `sources.mjs` reads every year at 30 m.

The map on the Make screen is the shared `BoundaryEditorMap`, whose background is Esri World Imagery tiles loaded by the browser. Its terms were not read for this feature (the page needs a browser). That is a question for the platform, since onboarding uses the same map.

## Thresholds, and where they came from

All are starting points, in `rules.mjs` and `feature.mjs`.

| Value | Where it came from |
|---|---|
| 60,000 acres at most | Given in the task; the same ceiling as the land profile (`MAX_ACRES` in `land/land.mjs`). |
| 0.1 acre at least | Ours. Below this the outline rounds away when written with six decimals. Not checked against the sources. |
| 5,000 corners at most | Ours. A traced field has tens to hundreds. **Not checked** against what Soil Data Access accepts: the outline goes into its query three times. |
| 0.37 degrees wide and tall | The slope reader reads at most 4,000 pixels of 1/10800 degree a side (`MAX_SIDE` in `services/land-reader/land_reader.py`), 0.370 degrees. Wider outlines would always come back without slope, so they are refused. 60,000 acres as a square is about 0.14 degrees a side, so this still allows long and scattered shapes. |
| Boxes around the United States | Ours, generous on purpose (`US_BOXES` in `rules.mjs`). A rough coverage check, not a coverage map: within them the report says which map has nothing. |
| Five minutes before a claim on an outline is taken over | Ours. Each map gives up on a question after a minute (`land/sources.mjs`); the soil survey asks three. |
| Name up to 80 characters | Ours. |
| 180 days before asking again | The land profile looks again twice a year for new map editions (`land/land.mjs`). |
| 45 seconds per map | The same wait the field report gives these maps (`report-field.mjs`). |
| Crop accuracy "85 to 95%" | USDA NASS, quoted above. |
| Slope classes 2, 5, 9, 14% | `CLASSES` in `services/land-reader/land_reader.py`; the words are copied from `LandPanel.tsx`. |

## What was left out, and why

- **Water flow, flood zones, tile drains and ditches.** "Drainage" here is only the soil survey's drainage class and flooding frequency. No stored source gives the rest.
- **Anything outside the United States.** The three maps stop at the border. An outline wholly outside the United States and its territories is refused up front (`outline_outside_us`), so nobody presses "Make report" to learn that; one just over a border is made, and the report says which map does not cover it.
- **Who owns or farms the land, yields, practices.** No source.
- **Finding the land on the map by address or name.** The shared map has no search. People zoom by hand or paste an outline.
- **A regular schedule.** Land does not change week to week, and a schedule has no outline. One set up through the API makes nothing and costs nothing.
- **A lower price for a partial report.** There is none: a report with a part that could not be reached is free, and one whose maps all answered is charged in full, even when a map answered that it does not cover the place. See "What it costs".
- **A stop on making the same report twice.** Each press of "Make report" makes and charges a report; two at the same moment make and charge two. The button is disabled while one is being made, and the maps are asked only once, even for two reports at the same moment.

## For the owner to decide

1. **Partial reports.** Decided 2026-12-29 and done: a report costs nothing unless all three parts came back. A report made while a map cannot be reached (the soil survey is down every night for about two hours) is still made, says which part failed and that it was not charged, and the credit hold is let go instead of taken. See "What it costs". Plans are still drafts, so nothing is charged yet either way.
2. **The name of the land is in the report**, and anyone with a shared link sees it. The form says so.
3. **Confirm with USDA** that SSURGO may be used in a paid product, before switching this on.

## Wanted from the platform

- **The three map readers through `kit.mjs`**, for example `export { soil as soilOf, crops as cropsOf, terrain as terrainOf } from './land/sources.mjs'`. Today `feature.mjs` imports `land/sources.mjs` directly. The task allowed it, but docs/14 says features import from the kit only: if `sources.mjs` changes shape, this feature breaks without anyone being told.
- **The report list should show the title for account reports** (this is a blocker for switching on; see the top).
- A way for a report's `build` to refuse with a reason (for example `{ refused: 'outline_too_large' }` answered as 400). Then `/farm/report-land/check` would only be for the live size readout.
- `ReportDoc` and the report list always print a period. A land report has none, so the form sends "today to today" and the page shows the day it was made twice.
- Today the report list shows the kind and the period, not the title, so every land report reads "Soil and land profile of another farm, Dec 18 to Dec 18". The title holds the land's name.
- `BoundaryEditorMap` shows hectares and has no place search. This screen hides its hectare readout (by position, which is fragile) and shows acres itself.
- `sources.terrain()` could return its slope class bounds, so the labels are not copied in three places.

## Settings

None of its own. Through `land/sources.mjs`: `SOIL_DATA_URL`, `CROP_MAP_URL`, `LAND_READER_SCRIPT`, `PYTHON_BIN`, and in the reader `ELEVATION_TILES`.

## Files

- `app/api/v1/farm/features/report-land/feature.mjs`, `rules.mjs`
- `app/api/v1/db/sql/455_feat_report-land.sql`
- `app/src/crm/features/report-land/index.tsx`, `LandReport.tsx`, `MakeLandReport.tsx`
- `app/tests/unit/report-land.test.mjs` (the rules), `app/tests/unit/report-land-sources.test.mjs` (the real source readers against stand-ins, feeding the report; no database), `app/tests/integration/report-land.test.mjs` (through the API), `app/tests/fixtures/report-land-usda.mjs` (stands in for the two USDA services)

## Tests

Run on 2026-12-18 after the review fixes:

- `node --test tests/unit/report-land.test.mjs tests/unit/report-land-sources.test.mjs`: 35 of 35 passed.
- `node scripts/dev/test.mjs --features report-land tests/integration/report-land.test.mjs`: 27 of 27 passed, about 26 s, on a throwaway database. They cover: the report's contents; only the outline leaving us; no ids in the body and the shared link; each part missing with its reason; nothing at all making no report and no charge; asking once, asking again only what failed, the 180-day renewal with old answers dated (also an old "does not cover"); the slow map; every refused outline (also outside the United States, too wide for slope, one piece crossing itself); fields that touch or overlap being joined; two reports at once asking once; viewer, another customer, off, paused, not in plan; schedules; running the migration twice.
- `node scripts/dev/typecheck.mjs src/crm/features/report-land`: no new type errors.

## Not verified

- No request was made to the real USDA or USGS services. Tests use stand-ins. Not checked: whether Soil Data Access accepts a long outline (5,000 corners is about 16 KB of text, and it goes into the query three times), and how long a real report takes, so whether 45 seconds per map is enough.
- The screens were type-checked but never opened in a browser: drawing, pasting, the 390 px layout, printing, and hiding the map's hectare readout by position are unseen. Drawing on a phone is doubtful, because the shared map finishes an outline with a double-click.
- Pieces that overlap only slightly, as hand-traced neighbours often do, are joined the same way as touching ones; only exact touching and full overlap were tested.
- When the land profile is reading slope for a customer's own farms, slope readings wait their turn (one at a time). A land report made then may leave slope out as "could not be reached" (it is then free). Not reproduced.
- The free partial report was tested with draft plans only, where a hold records what was used (190 or 0) but takes no credits. With an approved plan, settling with 0 gives back every credit set aside; that is `settle()`'s own tested behaviour, not re-run here with a land report.
- The USDA accuracy wording and the SSURGO citation were read on 2026-12-18 and not re-read since.
- The US boxes were drawn from general knowledge of where the states and territories are, not checked against each map's coverage.
