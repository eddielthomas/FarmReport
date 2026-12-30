# Water map and drainage report

Built 2026-12-20, not switched on. Capabilities: `water-map` (feature) and `report.drainage` (report). Both live in this one feature.

## What it does

For each zone of a farm (or the whole farm while it has no zones), it shows **where water is likely to collect**, read from three free US government maps:

- **Flood zones** (FEMA): the share of the field in each FEMA flood zone, grouped as high risk (1% a year, the "100-year" zone), moderate (0.2% a year, the "500-year" zone), minimal, not studied, and open water, with the dates of the map panels. Under that, each FEMA zone by the name lenders and insurers use, with its share (for example "Zone AE (regulatory floodway) 5%, Zone AE 20%, Zone X (minimal hazard) 75%"); a share in the regulatory floodway is also said as a finding.
- **Wet soils** (USDA soil survey): the share of the field whose soil the survey rates as wet, and why: poorly drained, ponding, a water table within about 12 in, very slow soaking-in when wet (hydrologic group D), or flooding.
- **Streams, drainageways and ponds** (USGS): how many feet of each mapped stream, drainageway and ditch lie inside the field, which run along its edge, and the water bodies in it.

Every part says where it comes from and when it was read. It is on the farm's **water** tab.

The **drainage report** (`POST /farm/reports/generate { type: 'drainage', farm_id }`) puts the same facts for every field on paper, with:

- slope from the land profile (average slope, and the share that is nearly level), only when the account has `land-profile`;
- the rain the National Weather Service forecasts for the next 3 and 7 days, only when the account has `weather-alerts` and a fresh forecast is stored;
- a list of what is missing and the sources;
- **"Measured on your farm"**: drainage watch's probe evidence (how long the soil stayed wet after rain, against similar soil on the same farm), only when the customer can use `drainage-watch` on that farm. It is a separate section after the fields, stored as `measured`, never merged with the map findings or turned into a score (`docs/features/drainage-watch.md`, "How it relates to `report.drainage`").

A report with nothing from any of the three maps is not made and costs nothing. The catalogue gives it no price.

**What it does not do:** say where water is now, or how long it stays after rain, from the maps. That needs radar images (`scan.radar`), which are not built. (Where the farm has soil probes and drainage watch, the report's measured section says how long the soil at the probes stayed wet; that is the farm's own measurement, not the maps'.) The page, the report and the catalogue wording all say so. The catalogue row had promised "where water collects and how long it stays" and depended on `scan.radar`; the migration narrows the wording and changes `depends_on` to `{scan.land}`, as the task asked.

## How each number is made

- **Coverage.** A map is said to cover "all" of a field at 99% or more (`FULL` in `rules.mjs` and `words.ts`, one number for the page, the report and the findings). Below that, every sentence names the share the map covers ("FEMA's digital map covers 10% of this field and shows no high- or moderate-risk flood zone in that part"); "none" is only said for a field the map covers whole. The report's all-clear ("The public maps show no wet-prone soil and no high-risk flood zone in these fields") is given only when both FEMA and the soil survey were read over the whole of every field; otherwise each map gets its own sentence, naming what it does not cover or that it is missing.
- **No coverage at all.** When neither FEMA nor the soil survey has a map of a field, an empty answer from USGS is not said as "no stream here": the page says the field may lie outside what these maps cover, and the report leaves the stream map out for that field and says why. A report where that is all there is, is "nothing to report" (no charge).
- **Flood shares.** We ask FEMA for the flood zone areas in a box around the field, then PostGIS measures how much of the field lies in each (area on the globe, not in degrees). What no FEMA area covers is shown as "not on FEMA's digital map": no map is not the same as no risk, and is never shown as zero risk. Zone classes follow FEMA's own field `SFHA_TF` and zone letters (`rules.mjs` `floodClass`).
- **Wet soils.** The soil survey shares the field out among its map units (as the land profile does). For each unit we read the survey's own ratings from its `muaggatt` table: `drclassdcd` (drainage class), `pondfreqprs` (share of the unit with ponding), `wtdepannmin` (shallowest annual water table, cm), `hydgrpdcd` (hydrologic group) and `flodfreqdcd` (flooding). A unit is wet-prone if any reason applies; the field's wet share is the sum of those units' shares. Units with no rating give no reason; they are not guessed.
- **Streams and ponds.** We ask USGS for flowlines and water bodies in the box; PostGIS measures the length (ft) or area (acres) inside the field. A feature within 30 m of the field but not in it is listed as "along the edge". USGS "connectors" (lines drawn through lakes and under roads to join the network) are left out: they are not water on the ground.
- **Coming rain.** The sum of the forecast's hourly `rain_mm` over the next 72 and 168 hours, in inches. Hours without an amount are not filled: the total then reads "at least".
- **Slope.** The land profile's numbers, as stored. This feature does not look slope up itself.

## Thresholds and where they came from

All are starting points and need checking on real farms with people who know where water stands.

- **Wet drainage classes:** somewhat poorly, poorly and very poorly drained. These are the classes whose definitions in the USDA Soil Survey Manual describe the soil as wet at shallow depth for significant periods or longer (from memory of the manual; not re-read for this feature).
- **Water table within 30 cm (about 12 in):** chosen to match the shallow depths in the NRCS hydric soil technical criteria. A starting point.
- **Hydrologic group D or dual (A/D, B/D, C/D):** NRCS National Engineering Handbook Part 630, chapter 7 (from memory; not re-read): D soils have very slow infiltration when wet; a dual group is D while undrained.
- **Any ponding or any flooding** the survey records.
- **30 m "along the edge":** our choice, about one elevation pixel; enough to catch a stream on a fence line.
- **90 days** between lookups (FEMA, soil and USGS maps change rarely). Each part (flood, soil, streams) keeps its own next time, so a part that fails does not make the others be asked again. A failing part is tried after **1 hour, then 6, then 24, then once a week** while it keeps failing (`rules.settlePart`, our choice). A field with more FEMA areas or USGS features than we read for one field (5 pages for FEMA, 5 per USGS layer) is stored as an answer ("too much mapped here; split it into smaller zones") and kept 90 days, since asking again gives the same answer.
- **99%** coverage counts as the whole field (our choice; below it the share is named).
- **United States.** The farm's middle (`farmOf`, rounded to about 1 km) is tested against a hand-drawn outline of the lower 48 states and Alaska that follows the land borders (the 49th parallel, the Great Lakes and their rivers, the Maine border, the Rio Grande and the Mexican border) to within a few kilometres, plus boxes for Hawaii, Puerto Rico, the US Virgin Islands (drawn so the British islands are out), Guam and the Northern Marianas, and American Samoa. It is generous only over open sea. The unit tests check 28 towns just over the border (Toronto, Guelph, Windsor, Sarnia, Fort Erie, Victoria, Vancouver, Whitehorse, Prince Rupert, Tijuana, Mexicali, Ciudad Juarez, Reynosa, Ojinaga, Monterrey, Nassau, Bimini, Havana, Tortola and others) and 18 just inside. Traced by hand from memory of the border, not from a survey: a farm within a few kilometres of a land border may be judged wrongly either way; then FEMA and the soil survey answer that they have no map there, which the page says plainly.

## Outside sources and their terms

Nothing about the customer is sent: no names, ids or emails. We identify as `ReportFarm`. FEMA and USGS get only a box around the field, widened by about 50 m and rounded outward to 3 decimals (about 100 m). USDA gets the outline itself, because the soil survey shares it out; the land profile already does the same. **Customers should be told in the privacy notice that field outlines or boxes go to FEMA, USGS and USDA.**

| Source | What we ask | Terms (from its own pages) | Commercial use |
|---|---|---|---|
| FEMA National Flood Hazard Layer, `https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer` layers 28 (Flood Hazard Zones) and 3 (FIRM Panels) | Zones and panel dates in a box | The NFHL page (https://www.fema.gov/flood-maps/national-flood-hazard-layer) states no licence; it says the data "can be used in maps or application that combine the NFHL flood hazard data with basemaps". The service's own copyright text is empty. FEMA's site policy (https://www.fema.gov/node/367589, "Reuse & Copyright") says: "Most material on FEMA.gov is free of copyright and may be copied and distributed without permission. Citation of FEMA.gov and a link back is much appreciated." data.gov's FEMA record (FEMA-0145, https://catalog.data.gov/dataset/national-flood-hazard-layer) lists the U.S. Government Works licence. FEMA's services page (https://hazards.fema.gov/femaportal/wps/portal/NFHLWMS) says the services "can be consumed by a number of free and commercial GIS clients"; the portal's Terms of Use set no licence. The host is FEMA's own ArcGIS Server, not Esri's ArcGIS Online. | **Allowed** (checked 2026-12-28, `docs/core/data-credits.md`): a US government work with no stated restriction, served by FEMA for use in applications. |
| USGS 3D Hydrography Program, `https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer` layers 50 (Flowline) and 60 (Waterbody) | Lines and water bodies in a box | The service description says: "Use Constraints: None. All data are open and non-proprietary." Credit line: "USGS TNM / NGTOC – 3D National Hydrographic Program (3DHP)." Where the newer elevation-derived lines are not yet made, it carries the older National Hydrography Dataset. | **Allowed** |
| USDA Soil Data Access, `https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest` | The outline; map units and their ratings | The help page (https://sdmdataaccess.nrcs.usda.gov/WebServiceHelp.aspx) gives limits (100,000 rows a query) but no terms; the survey asks for the citation "Soil Survey Staff, NRCS, USDA. Soil Survey Geographic (SSURGO) Database". Same position as in `docs/12` for the land profile. Unavailable nightly around midnight to 2 AM Mountain time. | **Unclear**: confirm with USDA before launch, as for the land profile. |
| National Weather Service forecast (already stored by the weather module) | Nothing new is asked | See `docs/12`, Weather warnings. | Allowed |

Each source is in `sources.mjs` behind its own address setting, so any of them can be swapped.

## Settings

- `FEMA_NFHL_URL`: FEMA's NFHL map service (default the address above). Tests point it at a stand-in.
- `USGS_HYDRO_URL`: USGS's 3DHP map service.
- `SOIL_DATA_URL`: Soil Data Access; the same setting the land profile uses.
- The worker runs only with `SCAN_WORKER=1`, every 30 minutes, for farms whose customer may use `water-map`.

## How it behaves

- The first time the water tab is opened, the lookup starts and the page asks again every few seconds until it is done. The worker does the rest.
- Each part stands alone, with its own next time. One that fails keeps what it had, marked old ("we couldn't refresh this map, so this is what it said on …"), and only it is tried again: after 1 hour, then 6, 24, and weekly. A part never read and failing says the map could not be reached.
- Paused before anything was looked up: the page says "Not looked up yet. Looking up is paused for now", not that a map failed (the page gets `live: false`).
- A farm with no boundary and no zones is asked to draw one; it is not told it is outside the US.
- A deleted zone's stored facts are removed the next time the farm is looked at or the worker runs.
- Only the first 200 outlines of a farm are looked up; the page and the report say so when there are more.
- A changed outline never shows the old one's facts and is looked up again.
- Off: refused, nothing fetched. Paused: what is stored stays readable, nothing new is asked, and no new report is made.
- Outside the United States (by the farm's middle): the page says it covers US farms only, nothing is asked, and a report is "nothing to report" (no charge).
- An outline over 60,000 acres or wider than about 0.37° is not looked up; the page asks for it to be split into smaller zones.

## Left out, and why

- **Where water is now, and how long it stays.** Needs radar; not built (decision D1 also keeps image work out of this app).
- **Alerts.** None: the maps change rarely, and nothing here is news that needs a warning. The forecast's heavy-rain warning already exists in weather warnings.
- **A combined "pooling score".** We do not have measurements to check one against, so the report lists the facts side by side (wet soil, flood zone, slope, rain) and does not combine them into a number.
- **Hydrologic group in words on the farm page.** Shown only as the reason "water soaks in very slowly when wet", to avoid jargon.
- **Drainage report as an account (portfolio) report.** Farm scope only, as the catalogue row and the briefing asked.

## Not verified

- FEMA and USGS were each queried once by hand for a public test box near Ames, Iowa (2026-12-20) to check field names and shapes; the tests use stand-ins. A real farm run has not been done.
- How well "wet-prone" matches where water actually stands has not been checked on any farm.
- Paging past 2,000 FEMA areas, and the "too much mapped" answer past 5 pages, are tested against the stand-in only.
- The US outline is traced by hand from memory of the border, not taken from a survey; it is checked only against the town coordinates in the unit tests, which are also from memory. Farms within a few kilometres of a land border may be judged wrongly.
- The screens type-check but were not seen in a browser; the 390 px layout and printing of the report were not checked by eye.
- Two threshold sources (the Soil Survey Manual drainage classes; NEH Part 630 ch. 7 for group D) are from memory, as said above.

## Review fixes (2026-12-20)

Independent reviewers found, and these were fixed with tests: the US check was one rectangle that took in southern Canada, northern Mexico and the Bahamas (now a border-following outline); the report and the findings gave an all-clear when the soil survey was not read or a map covered only part of a field (now coverage-aware); a farm with no outline was told it was outside the US; a paused farm with nothing looked up was told a map had failed; FEMA zone letters were stored but not shown; the rain sentence left out "at least"; a part that kept failing was asked every hour for ever, together with the parts that had not failed (now per part, with back-off, and "too much mapped" kept as an answer); a deleted zone's facts stayed stored; small wording (the wet drainage reason, the too-large note, one coverage threshold, saying when more than 200 outlines exist).

## Files

- `app/api/v1/farm/features/water-map/feature.mjs` (route, refresh, report, worker), `rules.mjs` (pure rules), `sources.mjs` (outside calls)
- `app/api/v1/db/sql/525_feat_water-map.sql`
- `app/src/crm/features/water-map/index.tsx`, `WaterPanel.tsx`, `DrainageReport.tsx`, `words.ts`
- `app/tests/unit/water-map.test.mjs`, `app/tests/integration/water-map.test.mjs`, `app/tests/fixtures/water-map-sources.mjs`
