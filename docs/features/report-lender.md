# Lender field report (`report-lender`)

Written 2026-12-19, and revised the same day after review (see "Review, 2026-12-19" below). Not switched on. Catalogue capability `report.lender` (1490 credits each, a draft price). It depends on `reports` and `crop-health`. The land part needs `land-profile` (and so `scan.land`) and the alerts part needs `change-alerts` (and so `zone-rules`); without them those parts are left out and the report says so.

The migration `505_feat_report-lender.sql` marks the catalogue row as built, gives it its wording and records the tests as evidence. It never sets `state`.

## What it does

A manager or owner picks one field (a zone) on a farm and makes a report a lender can read. It holds:

- **Where it is**: the outline drawn small (simplified to about five metres), acres measured from the outline, the outline's middle rounded to two decimals, and the farm's name.
- **The land**: soil and drainage class, slope, and up to ten years of crop history, from the field's stored land profile, each with its source, the date it was read and the accuracy the source states.
- **Greenness this year against earlier years**: for this calendar year up to the moment the report is made, and for every earlier year we hold any reading in (up to ten): the highest clear greenness reading and the number of clear passes up to the same date, and the highest over that whole year. One sentence per earlier year compares it with this year. A year whose readings all fall after today's date (a report made in winter or spring) is still listed, with its whole-year highest, and the report says it cannot be compared to the same date. Only when we hold no reading at all before this year does it say there are no earlier seasons. A chart and a table show every reading this year, and whether each one was used.
- **Alerts this year**: the crop alerts on this field (`greenness-drop`, `below-minimum`) raised this year or still open from before, and how each was closed. Every line says who closed it: "Closed by the account holder as dealt with", "Closed by the account holder, who marked it a false alarm", "Closed by Report.Farm: greenness came back". A reason the account holder chose is never printed as our finding. The person's close note is never included. At most the 100 most recent are listed; when there are more, the true count is given and the cut is said under "What is missing".
- **What it is not**, in a box at the top: not a valuation or appraisal, not a yield, production or income estimate, not a credit opinion, not an inspection, nothing about ownership, title, lease, lien or insurance, the outline is not a survey boundary, greenness is not yield. These sentences are stored in each report, so they are covered by its fingerprint.
- **Checking this report**: a report number, when it was made, and a SHA-256 fingerprint of its stored content, at the end. The page works the fingerprint out again in the reader's browser and says whether the content behind it matches. A button downloads the sealed content: the exact text that was hashed, so anyone can check the fingerprint with their own SHA-256 tool. The words on how to use the fingerprint are sealed into the report (`CHECKING` in `rules.mjs`). They say plainly what it proves and what it does not: it proves the content behind the shared link has not changed since the report was made. It does **not** prove that a printed or forwarded copy is unchanged, because whoever edits a copy can leave the fingerprint line as it was. A copy is checked by opening the shared link, seeing that the page says it matches, that the fingerprint is the same, and then comparing the copy with that page.
- What is missing, and where every fact comes from (`ReportDoc`'s footer).

Made with `POST /farm/reports/generate { farm_id, type: 'lender', input: { zone_id }, period: { start } }`. The report is always **as of the moment it is made**: this season is 1 January of that year to that moment, and alerts closed after it are shown as still open. We do not keep how a field's land profile or alerts stood on an earlier day, so a report "as of" another date cannot be made honestly. A `period.end` more than a day ago or more than five minutes ahead is refused (422 `nothing_to_report`, nothing stored or charged), as `report-command` and `attention` do; a few minutes of slack allow for a caller's clock. The screen sends no end, so the server's clock is used, and sends 1 January as the start only so the stored period reads sensibly in lists. `period.start` changes nothing in the report.

The report reads only what is stored; nothing is fetched from any outside service while making it. The make form asks for the farm's land list (the same one the Land tab uses), which starts any lookup that is due. While this field's soil, slope and crop history are still being looked up, the button waits and says why, so nobody pays the full price for a report that would miss them only because it was made a minute too early. If they have not been looked up and nothing is looking, the form says the report will name the missing parts.

No routes, tables, workers or emails of its own.

## How each number is made

- **Acres**: `ST_Area` of the zone's outline (geography, WGS84 spheroid) divided by 4046.8564, one decimal. It is the area of what the account holder drew, not of a deed or survey; the report says so.
- **Location**: `ST_Centroid` of the outline, latitude and longitude each rounded to two decimals (about half a mile).
- **Soil, drainage, slope, crop history**: copied from the stored land profile for that zone (`landOf` in the kit), as `farm/land/sources.mjs` read them. Soil shares are shares of the outline; the five slope classes are copied in words, so an old report keeps its words if the classes change.
- **Greenness**: the zone's stored NDVI readings (`farm.observation`, measurement `ndvi`) from 1 January ten years before this one to the moment the report is made, newest first and at most 5000 (so if there were ever more, it is the oldest that are cut, and the report says so), checked by the platform's `checkSeries` (a sharp drop is not used until a second clear pass agrees; one that bounces straight back is set aside as haze). For each year: the clear passes from 1 January to the same moment of that year; the highest is that year's "highest to the same date". For earlier years, also the highest clear pass over the whole calendar year. Values rounded to two places.
- **The comparison**: this year's highest minus that year's highest, both rounded. Under 0.05 apart is "about the same". If either year has fewer than three clear passes, no comparison is made and the sentence says there were too few.
- **Alerts**: as stored, the 100 most recent (with the true count when there are more). An alert closed after the moment the report was made (only possible with a clock a little off) is shown as still open. An alert marked closed with no close time says "who closed it and why is not recorded".
- **Fingerprint**: `rules.mjs` `seal()`. The body is first turned into plain JSON (as the database stores it), the `seal` key is left out, the rest is written as canonical JSON and hashed with SHA-256. Canonical JSON here follows RFC 8785 for data like ours: object keys sorted by UTF-16 code unit at every depth, no spaces, strings and numbers exactly as `JSON.stringify` writes them. The screen has the same function (`seal.ts`); a unit test checks that both give the same text and the same answer.
- **Report number**: a random number in the form `LR-XXXX-XXXX-XXXX` (12 hex digits), made for this report and stored inside it, so it is covered by the fingerprint. It is not the database id of the report (that is created by the platform after the content is sealed, and is not shown on shared links). It cannot be used to look the report up, and the report says so; it is a label that tells two reports apart.
- **Made**: the moment the content was put together, in UTC, also inside the sealed content. It is also the end of "this season". The report's row has its own `created_at` a moment later.
- **The sealed content download**: `sealedText()` in `seal.ts`: the stored content without the `seal` key, as canonical JSON, UTF-8, nothing added. A unit test checks that its SHA-256 is the fingerprint.

A number we do not have is `null` and the page says it is missing. Nothing is filled in.

## When there is no report

If the field has no land profile part, no greenness reading in the eleven years, and no alert this year, there is nothing to report: the answer is 422 `nothing_to_report`, nothing is stored and nothing is charged. The same answer is given for a `period.end` that is not about now (above). A field id that is missing, malformed, or not on this customer's farm answers 404, like a farm that is not theirs, and nothing is charged. A schedule cannot pick a field, so a scheduled lender report is skipped (`not_available`) and charges nothing; the page does not offer schedules for it.

## Outside sources

The report fetches nothing. It shows what the platform already stored from these sources, with each one's citation and limits in the report's source lines:

| Source | Terms | Commercial use |
|---|---|---|
| Copernicus Sentinel-2 (greenness), [legal notice](https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice) | As quoted in `docs/features/report-change.md`: free, full and open access, including "distribution" and "adaptation, modification and combination with other data". "Where the Copernicus Sentinel Data and Service Information have been adapted or modified, the user shall provide the following notice: 'Contains modified Copernicus Sentinel data [Year]'". The source line ends with that notice and the years used. | Allowed |
| USDA NASS Cropland Data Layer, [FAQ](https://www.nass.usda.gov/Research_and_Science/Cropland/sarsfaqs2.php) | "The USDA NASS Cropland Data Layer is considered public domain and free to redistribute." Accuracy, quoted in the report: "The major crop types for a CDL state will normally have a classification accuracy of 85% to 95%." | Allowed |
| USGS 3DEP 1/3 arc-second elevation, [terms](https://www.usgs.gov/faqs/what-are-terms-uselicensing-map-services-and-data-national-map) | "Map services and data downloaded from The National Map are free and in the public domain." The requested acknowledgment is in the source line. | Allowed |
| USDA NRCS SSURGO soil survey, [citation page](https://sdmdataaccess.sc.egov.usda.gov/Citation.htm) | The citation it asks for is in the source line, with the date read. | **Unclear**, as `docs/12` and `docs/features/report-land.md` already say: to be confirmed with USDA before launch. |

These terms were read and quoted by the features that fetch the data (crop health, land profile, `report-change`, `report-land`); this feature fetched nothing and did not re-read them.

## Thresholds, and where they came from

All are starting points, in `rules.mjs`.

| Value | Where it came from |
|---|---|
| Season = calendar year, as of the moment made | Ours, the plainest rule. Wrong for winter wheat and for the southern hemisphere; the data we hold is US only. Earlier years' whole-year highest is given so a winter or spring report still shows the history. |
| Period end: at most a day past, five minutes ahead | The same day of slack as `report-command` and `attention`; five minutes ahead allows for a caller's clock. |
| At most 100 alerts and 5000 readings | Ours, to bound the work. Far above what one field has today; when hit, the report says so. |
| 0.05: "about the same" | The same steady band as the field report and `report-change`. Not checked against yields or field visits. |
| 3 clear passes before comparing years | Ours. With fewer, the highest reading of the year may simply have been missed by cloud. |
| 10 earlier years | To match the ten years of crop history. We hold far fewer greenness years today: the demo field has one season. |
| Alerts: `greenness-drop` and `below-minimum` | The platform's own crop alert kinds (`farm/alerts.mjs`). Weather warnings are about the farm, not the field, and are left out. |

## What was left out, and why

- **County and state.** The land profile does not hold them. The report says so and gives rounded coordinates. Adding them needs the platform to keep the soil survey's area symbol or a county lookup in the land profile.
- **Any value, yield, income, rent or risk figure.** No source we hold supports one honestly, and the task forbids it.
- **Ownership, title, leases, liens, insurance, farming practices.** No source.
- **Weather.** A forecast is not evidence about a field's past; weather warnings are about the farm.
- **Alerts raised by other features** (their own alert kinds). Mapping each kind to its capability needs the platform's feature registry; only the platform's crop alert kinds are included.
- **A schedule.** It cannot carry a field.
- **The database id of the report.** It is created after the content is sealed. The report carries its own number instead, and says that it cannot be used to look the report up.
- **A report as of an earlier date.** We do not keep how land profiles or alerts stood on an earlier day.
- **The shared link's address on the printed copy.** The link is made after the report and its token is secret; printing it inside the sealed content is not possible.

## For the owner to decide

1. **Wording.** The "what it is not" sentences and the source lines are what a lender will read. They are cautious, but a lawyer should read them before launch. They live in `NOT` and `SOURCE` in `rules.mjs`.
2. **Price.** 1490 credits is the catalogue's draft price. A report made from one land part and no greenness is charged the same as a full one. A report made through the API, not the page, while the land lookup is still running is charged in full and names the missing parts; the page waits for the lookup.
3. **The farm and field names are in the report**, and anyone with a shared link sees them. The form says so.

## Wanted from the platform

- County and state per outline in the land profile.
- A way for a scheduled report to carry input (the field), if lender reports should ever be scheduled.
- The report list shows only the kind's label, so two lender reports for different fields look alike there; the title (`Lender field report: <field>`) is stored but not shown in the list.
- `landReady(tenantId, farmId, ms)` in the kit (the platform's `land.ready`, which `report-field.mjs` uses), so the server itself can wait for a field's land lookup, not only the page.
- A way for a report's `build` to refuse with 400 and a reason (for example `invalid_period`). Today it can only answer 404 (null) or 422 (`{ empty: true }`), so a period that is not about now is answered 422 `nothing_to_report`.
- A way for `build` to know the report's row id before sealing, or an indexed lookup by report number that leads to the shared page, so the printed number could be used to find the report.

## Review, 2026-12-19

Independent reviewers tried to break it. What they found and what was done:

- **Fixed.** The page told a lender that comparing a copy's fingerprint with the shared link's catches any change. It does not: a printed copy carries the fingerprint as plain text. The wording now says what the fingerprint proves and what it does not, how to check a copy, and offers the sealed content as a download. The words are sealed into each report. Tests: `what the fingerprint can and cannot prove`, `the downloaded sealed content hashes to the fingerprint`.
- **Fixed.** A report made before this year's readings start (winter, spring) dropped every earlier year and then said we held none. Every earlier year we hold is now listed, with its whole-year highest, and "no earlier seasons" is said only when true. Tests: `a report made before this season's readings start`, and through the API `earlier years held only after today's date are still listed`.
- **Fixed.** `period.end` was not checked: a 2030 end made a charged "2030" report, and a past end made alert outcomes false. The report is now always as of the moment it is made, and an end not about now is refused for free. Tests: `the period, and lists that are cut`, `an end in the future or long past is refused`, `another customer still gets 404 whatever the period`.
- **Fixed.** Close reasons the account holder chose were printed as fact ("Closed: nothing was wrong"). Every line now says who closed it. Tests: `a reason the account holder chose is said to be theirs`, and through the API.
- **Partly fixed.** A field whose land profile had not been looked up yet gave a full-price report without its land. The page now waits for a lookup in progress. The server cannot wait without a kit function; that is asked for above.
- **Fixed.** Alerts and readings were cut silently, newest first. Now the newest are kept, the true count is given and the cut is said.
- **Fixed.** Tests: the "this season" readings no longer fall into last year on 1 January; the schedule test asserts what happens; the check with no `crypto.subtle` is tested.
- **Fixed.** The chart's label promised a table of every reading; there now is one.
- **Said, not fixed.** The report number cannot be looked up; the report now says so.

## Tests

- `node --test tests/unit/report-lender.test.mjs`: canonical JSON and the fingerprint (key order, escaping, what JSON leaves out, a known SHA-256, a changed copy fails), seasons cut at the same date with whole years, the comparison words, the stored report (all parts, parts left out by plan, missing said part by part, nothing to report, no ids), close wording, reports made before this season's readings, the period check, cut lists, the fingerprint wording, the download's hash, and the screen's check (including a page with no `crypto.subtle`). 32 tests.
- `node scripts/dev/test.mjs --features report-lender tests/integration/report-lender.test.mjs`: the migration, what is in it, the fingerprint checked on the content read back from the database and through a shared link, no ids or notes, never changes, twice changes nothing else, plan limits also for staff, nothing to report is free and a made one is charged 1490, another customer gets 404 (farm, field through either farm, report, share), viewer cannot make or share, off, paused, not in plan, bad input, an end in the future or past refused for free, close wording, the true alert count, earlier years held only after today's date, schedule accepted but makes nothing (`not_available`). 21 tests.

Not verified: the screens in a browser (not allowed in this run): the layout at 390 px, printing, the download button, the make form waiting for the land lookup; the check on a page served over plain http from another host (`crypto.subtle` needs a secure page; the page then says it could not check and points to the download; tested in Node with `crypto` removed, not in a browser).
