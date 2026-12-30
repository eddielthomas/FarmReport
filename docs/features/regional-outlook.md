# Regional outlook

Built 2026-12-18, not switched on. Catalogue capability: `scan.regional`. It depends on nothing else and has no credit price.

## What it does

A buyer's start page gets a panel, "Regional outlook". For each sourcing region (`farm.sourcing_region`) it shows:

- **Drought now:** the share of the region in each U.S. Drought Monitor class, from "no drought or dryness" to D4, with the date of the map.
- **Change in a month:** the same shares from the map four weeks earlier.
- **The month ahead:** NOAA's official one-month outlook for temperature and for precipitation, read at the region's centre.

Regions with the most drought come first. The first five are shown, with a button for the rest. United States only: a region elsewhere says it is not covered.

One route, read-only: `GET /farm/regional-outlook`. Everyone in the account may read it. There is nothing to change, so there is no other route.

## How each number is made

**Which counties a region lies in.** We ask NOAA's county map for the county outlines inside the region's bounding box, then work out in our own database how much of the region's outline lies in each county. A county the box reaches but the outline does not gets nothing. This is done once per outline and again after 30 days.

**Drought shares.** For those counties we ask the Drought Monitor's statistics service for the weekly "percent of area" numbers, in the categorical form (`statisticsType=2`: each class on its own, the six adding up to the whole county). The region's share in a class is the counties' shares in that class, each weighted by how much of the region lies in that county.

- This assumes drought is spread evenly inside a county. It is the one thing these numbers cannot see past. A region smaller than a county gets that county's numbers.
- "In drought" is D1 to D4 together. D0 is "abnormally dry", which the Drought Monitor does not count as drought, and we show it separately.
- Shares are rounded to one decimal.

**Change.** The newest map is compared with the map exactly four weeks (28 days) before it. If that map, or any one county in it, is missing, there is no comparison: another week never stands in, and two different areas are never compared. The panel says which it was: "There is no map from four weeks earlier" when that week is not there at all, or "numbers for part of this region are missing in one of the two weeks" when the map is there but a county is missing in one of the two weeks (`no_compare`: `no_map` or `part_missing`).

**Unmeasured.** A county with no usable numbers is left out, and the panel says what part of the region the numbers cover. It is never counted as "no drought".

**Headline.** The shares are of the part of the region we have numbers for. When that is the whole region, the panel says "20% of this region is in drought". When it is not (less than 98% of the outline in US counties, or a county with no numbers), it says "Of the part of this region we have numbers for (56%), 100% is in drought", so a reader of the headline alone is not told a figure for the whole region that we do not have. The part measured is the measured share of the counted area multiplied by the share of the outline in US counties. The wording is in `src/crm/features/regional-outlook/words.ts` and is unit-tested. A county-week is unusable when it is not the categorical kind, when a value is not a number, or when its six classes do not add up to 100 within half a point.

**Outside US counties.** If less than 98% of the outline lies in US counties, the panel says how much is outside and not counted. The county outlines are thinned to about 500 m before they are sent to us, so the last percent or two is not meaningful; that is why the note starts at 2%.

**The outlook.** NOAA's map is made of shaded bands. We ask which band the region's centre is in, once for temperature and once for precipitation, and show:

- which way the month leans: warmer or colder (wetter or drier) than normal, close to normal, or no lean ("equal chances");
- the edge of the band, as "a 40% chance or more". NOAA's bands start at 33, 40, 50, 60, 70, 80 and 90%.

It is a forecast of a lean for the whole calendar month, at one point. It does not say by how much, and it can be wrong. The panel says so. Nothing is averaged over the region: a very large region can lie in more than one band, and we show only the centre's.

## Outside sources

Three questions are asked, of two organisations. Both are free and allow commercial use.

### U.S. Drought Monitor statistics service (National Drought Mitigation Center)

- Address: `https://usdmdataservices.unl.edu/api/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent`, described at <https://droughtmonitor.unl.edu/DmData/DataDownload/WebServiceInfo.aspx>: "The U.S. Drought Monitor statistics are available through a set of REST services."
- Terms, <https://droughtmonitor.unl.edu/About/Permission.aspx>, in full:

  > The U.S. Drought Monitor map and associated data are available and authorized for use by third parties, including by commercial and non-commercial entities. Credit must be properly attributed using the following:
  >
  > The U.S. Drought Monitor is jointly produced by the National Drought Mitigation Center at the University of Nebraska-Lincoln, the U.S. Department of Agriculture, the National Oceanic and Atmospheric Administration and NASA. [Map / Data] courtesy of NDMC, via https://droughtmonitor.unl.edu.

  The panel carries that credit, word for word, with "Data".
- What we send: the five-digit codes of the counties, and a date range of seven weeks. Nothing else.
- Why counties and not the region's own outline: the service answers only for fixed areas (states, counties, river basins and so on). The Drought Monitor also publishes its map as a file, which would let us measure any outline exactly, but that file is 14 MB a week and sits under `/data/`, which the site's `robots.txt` closes to automated clients. We did not build on it.

### NOAA National Weather Service map services

- County outlines: `https://mapservices.weather.noaa.gov/static/rest/services/nws_reference_maps/nws_reference_map/MapServer/2` ("NWS County Borders").
- One-month outlook: `…/vector/rest/services/outlooks/cpc_mthly_temp_outlk/MapServer/0` and `…/cpc_mthly_precip_outlk/MapServer/0`, from the Climate Prediction Center. Its metadata (<https://www.weather.gov/source/gis/Geodata/cpc_mthly_temp_outlk.xml>) says:

  > A CPC forecaster creates the monthly temperature outlooks. Shading starts at 33%, with contours at 33%, 40%, 50%, 60%, 70%, 80% and 90%. The shaded areas in outlooks are of probabilities of above or below normal temperature. Any area not specifically colored on the map delineate areas where there is little no climate signal, so the chances for above, near, and below are equal (formally termed Equal Chances). The forecast valid period is the next calendar month.

  The service says it is updated on the third Thursday of the month and again at 3 PM on the last day of the month.
- Terms, <https://www.weather.gov/disclaimer>:

  > The information on National Weather Service (NWS) Web pages are in the public domain, unless specifically noted otherwise, and may be used without charge for any lawful purpose so long as you do not: 1) claim it is your own (e.g., by claiming copyright for NWS information -- see below), 2) use it in a manner that implies an endorsement or affiliation with NOAA/NWS, or 3) modify its content and then present it as official government material.

  The panel names NOAA as the source and says NOAA does not endorse Report.Farm. The same page asks users to "know your data refresh frequency" and "request only the data that you need"; we ask once a day per region at most.
- What we send: for the counties, the region's bounding box pushed outward to two decimals (about a kilometre). For the outlook, the region's centre rounded to two decimals. The outline itself never leaves us.

We identify as `ReportFarm` to both. No name, id, email or anything else about a customer is sent. Requests time out after 15 seconds.

## Keeping, and failing

- What we know about a region is stored in `farm.region_outlook`, one row per region. It is asked for again after 24 hours.
- Drought and outlook fail on their own. One that fails keeps what it had, with its date, and is tried again in an hour. An answer older than the one we hold never replaces it.
- A drought map more than 14 days old is marked as old on the panel, with its date. An outlook whose month is over is marked as old and its leans are no longer shown.
- If the county map cannot be reached for a region we have never looked up, the panel says we could not look it up. Nothing is shown in its place.
- If the county map finds no county at all for a region whose `country` is the United States ("US", "USA", "United States" and the like), that is a failed lookup, not "outside the United States": it is tried again in an hour. Only a region whose country is something else, or not given, is told it is outside. The region's own country field decides, not its position: a box around the US would also take in parts of Canada and Mexico.
- While the first lookup of a region is still running (the counties are known, the drought and outlook answers are not, and nothing has failed), the region says "we are looking this region up", and the panel keeps asking every minute. It does not say a source failed.
- A region whose outline or centre changes loses what was stored about the old one, at once.
- A region outside the United States is asked about again after 7 days.
- An answer we cannot read is a failure, not a number. That covers a county list whose codes are not county codes (so that a renamed field cannot make every region look like it is "outside the United States"), a county outline that is not made of positions on the globe, drought numbers of the wrong kind, an outlook word we do not know, temperature and precipitation outlooks for different months, and more than two outlook bands under one point (the service answers with the whole country when it cannot read a point).
- County outlines are checked point by point before the database is given them.
- The page itself looks up at most three due regions when someone opens it; the rest say "we are looking this region up" and are done by the worker, which runs every 30 minutes where `SCAN_WORKER=1`.
- The page waits at most 8 seconds for those lookups. A source that hangs does not hold it: the lookup carries on behind it, and meanwhile the panel shows what was stored, or "we are looking this region up".
- Switched off: every request is refused and nothing is fetched. Paused: what is stored stays readable and nothing is fetched.

## Thresholds, and where they came from

All are starting points of ours, not findings.

| What | Value | Why |
|---|---|---|
| Drought map is "old" | more than 14 days | The map comes out every Thursday for the Tuesday before, so it is normally at most 9 days old. Past 14 a release was missed. |
| Comparison | the map 28 days earlier | "Over the last month", in the Drought Monitor's weekly steps. |
| Ask again | 24 hours; 1 hour after a failure; 7 days outside the US | The sources change weekly and twice a month. |
| County lookup again | 30 days | County lines almost never change. |
| "Outside US counties" note | below 98% covered | The thinned county outlines are only good to a percent or two. |
| "Numbers were missing" note | below 99.5% measured | Any missing county is said. |
| Regions a page view looks up | 3 | Keeps the first visit to a few seconds. |
| Longest a page view waits | 8 seconds | Each request may take 15 seconds and a lookup can make several; the start page should not wait for them. |
| Regions listed | 100, by name | A start-page panel, not an export. The panel says so only when there are more than 100. |
| Headline qualified | under 98% in US counties, or under 99.5% measured | The same thresholds as the two notes, so the headline and the notes agree. |
| An empty county answer is a failure | region's country is the US | See "Keeping, and failing". |

## Left out, and why

- **The region's own outline measured exactly.** Not possible through the statistics service; see above. County weighting is the honest second best, and the panel says how it was done.
- **A region with no outline.** It says so and shows nothing. A centre point alone does not say which counties a region covers.
- **Regions outside the United States.** Neither source covers them.
- **The outlook for Hawaii** (and any other place the outlook map does not reach): the panel says the outlook does not cover the area, and still shows drought.
- **Alerts and emails** when a region's drought gets worse. Not asked for. The stored numbers would support it.
- **A report kind.** Not asked for.
- **NOAA's three-month outlook and its drought outlook.** The same map service has them; not asked for.
- **Adding or drawing regions.** There is no screen for it anywhere in the app yet. Regions exist only from the seed data, so today the panel shows the one demo region.
- **Hiding the panel from farm customers.** `scan.regional` is in the Business plan as well as Buyer, and start-page panels can only be limited by capability. A Business customer with no sourcing regions sees the panel with "No sourcing regions are set up for your account yet. If you buy from supplier farms, ask us to add the regions you source from". Hiding the card needs the platform: an audience gate on start-page panels, or a way for a panel to hide its own card. Returning nothing from the panel would leave an empty card with a title.

## Before it can be switched on

These are for the platform and the owner; nothing here was changed to get around them.

- **The control page will refuse it.** `scan.regional` is of kind `scan` in the catalogue, and `platform/admin.mjs` will not start testing or switch on a scan that has no reader in `farm/scans/adapters.mjs` ("Its reader is not installed on this server"). This feature has no such reader and should not: a reader measures a farm's zones, and this measures regions. `scan.weather` and `scan.land` are in the same position. Either the check lets through scans that a feature provides, or the row's kind changes.
- **It needs a credit price.** For anything that is not of kind `feature`, the control page asks for one ("use 0 if it is free"). The row has none. Both sources are free and one refresh is four small requests, so 0 would be honest.
- **A run on real regions**, and the owner's approval of the wording of its limits, as for every capability.
- **A way to add regions.** There is no screen or route that creates a sourcing region or draws its outline. Until there is, only the seeded demo region exists.
- **Start-page panels limited to buyers**, or a way for a panel to hide its card (see "Left out").
- **The privacy notice** should say that a rounded bounding box and centre point of each sourcing region go to NOAA, and the codes of the counties it lies in go to the National Drought Mitigation Center.

## Settings

| Variable | Default | For |
|---|---|---|
| `USDM_BASE_URL` | `https://usdmdataservices.unl.edu/api` | The Drought Monitor statistics service. Tests point it at a stand-in. |
| `NOAA_MAPS_BASE_URL` | `https://mapservices.weather.noaa.gov` | NOAA's county outlines and monthly outlook. Tests point it at a stand-in. |
| `SCAN_WORKER` | unset | `1` runs the half-hourly refresh, like the other scans. Without it, regions are looked up only when someone opens the start page. |

## Files

- `app/api/v1/farm/features/regional-outlook/rules.mjs`: every decision, no database or network.
- `…/sources.mjs`: the three outside questions.
- `…/feature.mjs`: the route, the refresh and the worker.
- `app/api/v1/db/sql/465_feat_regional-outlook.sql`: the table and the catalogue row.
- `app/src/crm/features/regional-outlook/`: the start-page panel (`index.tsx`, `OutlookPanel.tsx`) and its wording (`words.ts`, pure functions).
- `app/tests/unit/regional-outlook.test.mjs` (rules and wording), `app/tests/integration/regional-outlook.test.mjs`, `app/tests/fixtures/regional-outlook-sources.mjs`.

## Not verified

- **Real use.** The tests use stand-ins. On 2026-12-18 the source code was run once by hand against the real services, with a made-up box in Iowa and four made-up points, and read them correctly. Later the same day the three services were asked again by hand, with a made-up place in Kansas: each answered in the shape the code reads, and both terms pages still carried the wording quoted above. No customer region has been through it.
- **County codes that differ between the two sources.** The counties come from NOAA and the numbers from the Drought Monitor. Where one uses a code the other does not (Connecticut's new planning regions are a likely case), that county shows as unmeasured. Not checked state by state.
- **That outlook bands never overlap.** True of the map on 2026-12-18. If they ever nest three deep, the outlook would show as unavailable, not wrong.
- **Limits on how often we may ask.** Neither service states one. We ask at most once a day per region.
- **How well the county weighting matches the real map** for regions that cut across counties. It could be checked against the Drought Monitor's map by hand for a few regions.
- **How often the outlook turns out right.** NOAA publishes its own verification; we repeat none of it.
- **The panel in a browser.** It type-checks; nobody has looked at it on a screen or at 390 px.
