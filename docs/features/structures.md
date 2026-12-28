# Buildings and ponds (`scan.structures`)

Built 2026-12-20 and corrected the same day after two reviews (see "Review fixes"), not switched on. Code: `app/api/v1/farm/features/structures/`, screens `app/src/crm/features/structures/`, table `farm.farm_structures` (`530_feat_structures.sql`).

## What it does

A panel on a farm's **Land** tab lists:

- **Buildings** that FEMA's USA Structures map shows inside the farm's outline: how many, their total footprint, a count and footprint per use (agriculture, residential and so on, as FEMA gives it), and each building's size, largest first.
- **Ponds and lakes** that the USGS water body map shows inside the outline: how many, how many acres of the farm they cover, and each one's acres inside the farm, its name if it has one, and whether it crosses the boundary.
- What it **does not** show, every time: field edges, hoop houses and high tunnels, buildings of 450 sq ft or less, and wetlands, rivers and canals.
- The sources, linked, with their licences (the CC BY 4.0 licence linked to its text), and a line saying the lists were filtered to the farm, counted and summarized by Report.Farm.

United States only, said plainly. A farm is checked in two steps before FEMA or USGS is asked:

1. A free first check on the farm's rounded centre against rough boxes around the states and territories. Paris or Sydney stops here; nothing is asked.
2. The rough boxes also take in southern Canada and northern Mexico, so NOAA's map of US county borders is then asked for the counties in the farm's box, and PostGIS measures how much of the outline lies in them. Under half: the panel says the farm is outside the United States, and neither FEMA nor USGS is asked. Half or more but under 90%: the lists are shown, with "About N% of your farm's outline lies outside the United States … only the US part is counted". This is asked once per outline and kept.

If the county map cannot be reached or sends outlines we cannot measure, nothing is listed ("We couldn't reach the map we use to check that your farm is in the United States") and it is tried again in an hour. An empty answer from FEMA or USGS is never shown for land we have not confirmed is in the US.

This is a narrower version of the catalogue's original "Buildings and field outlines" scan. The migration renames it **"Buildings and ponds"** and rewrites its summary and limits to what it really does, because the old name promised field outlines.

## How each number is made

- **The outline** is the farm's boundary, or its zones together while it has no boundary, simplified to about a metre.
- **US share** is the area of the outline inside the union of NOAA's county outlines (thinned to about 50 m), divided by the outline's area, both measured in PostGIS on the geography. A farm on a county line can lose a sliver to the thinning, which is why the note starts below 90%, not below 100%.
- **Which buildings are the farm's:** FEMA gives each building's middle (`LATITUDE`, `LONGITUDE`). A building counts when its middle lies inside the outline (PostGIS `ST_Covers`). A building straddling the boundary counts by its middle only. A row FEMA sends without a position is counted as "unplaced" and said on screen, never placed by guessing.
- **Building size** is FEMA's own `SQFEET` (footprint area, not floor space), rounded to whole square feet. A size above 5,000,000 sq ft (about 115 acres, larger than any farm building) or not a finite number is not believed and kept as no size. A missing size stays missing: it is left out of the totals and the screen says how many had none. We never work out a size ourselves.
- **Use** is FEMA's `OCC_CLS` and `PRIM_OCC`. "Unclassified" is shown as "Use not given".
- **Image dates:** the newest and oldest `IMAGE_DATE` among the farm's buildings, shown as "drawn from images taken between …". A date before 1990 or after tomorrow is not believed and kept as no date. The same applies to a pond's map date.
- **Ponds** are USGS water bodies labelled `Lake` (USGS folds reservoirs and farm ponds into "Lake"; `Pond` and `Reservoir` are also accepted should USGS add them). Rivers, canals, "Ocean or Great Lake" and anything else are left out.
- **Pond acres** are measured by us in PostGIS from the USGS outline: the whole pond (`ST_Area` on the geography) and the part inside the farm (`ST_Intersection`). A pond whose part inside is zero is not the farm's. "Crosses your boundary" means the whole is more than 0.01 acre larger than the part inside.
- **Unreadable ponds:** a water body labelled as a pond whose outline is broken (a position that is not two finite numbers on the globe, or a ring of fewer than four positions) is not measured. It is counted and the panel says "The map sent N ponds near your farm with an outline we couldn't read … They are not counted". It is never dropped without a word.
- **No buildings / no ponds** is shown as "the map shows none", with the reason that can still hide some (small, new). It is a real zero only in the sense that the map was read.

## When it looks

- The first visit to the panel starts the lookup and waits up to 8 seconds; the panel asks again every 15 seconds while it is working. A worker (`SCAN_WORKER=1`) looks at every farm whose customer may use it, every hour, and skips farms that are not due.
- Kept per farm. Looked up again when the outline changes (the old outline's facts are dropped at once and never shown under the new one) and every **180 days**: both maps are updated about once a year.
- Buildings and ponds stand alone. One that fails keeps what it had, with its date, says "our last try failed", and is tried again in an hour. One with nothing kept says the map could not be reached.
- An answer older than **200 days** is shown with a warning that it may be out of date.
- A claim (`working_since`, ten minutes) keeps two visitors or two servers from looking up the same farm at once. Running again before it is due asks nobody and changes nothing.
- **At most one lookup per farm every five minutes** (`started_at`), however often the outline is changed. Until then the new outline shows as being looked up, and the old outline's facts are not shown.
- A farm whose outline is wider than one box we may ask about (more than 0.37° across, roughly 20 miles) is told so ("spread over more than roughly 20 miles … so nothing is listed") and never waits.
- A farm with more buildings or ponds in its box than five pages of 2,000 is told "we list none rather than part of them. Nothing is counted". This is kept for 180 days like any answer: the map does not change in the meantime, and a changed outline is looked up again at once.
- Nothing is fetched while the capability is off or paused. Paused keeps what was kept readable; with nothing kept, the panel says it is paused.

## Outside sources

All three are asked with a POST, `user-agent: ReportFarm`, a 60-second timeout, and paging of 2,000 rows (up to 5 pages; a farm needing more is told so, not cut short). Each page is read no further than 20 MB, and an answer whose outlines hold more than 500,000 positions in all is refused as unreadable; both count as a failure and are tried again in an hour.

**What leaves us:** only a box around the outline, rounded outward to 3 decimals (about 100 m), the same box to all three. Never the outline itself, a name, an id or anything about the customer. We ask FEMA only for `OCC_CLS, PRIM_OCC, SQFEET, IMAGE_DATE, LATITUDE, LONGITUDE`, without building outlines, and **not** for the address fields the map also holds.

### FEMA USA Structures

- Service: `https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0` (setting `STRUCTURES_BUILDINGS_URL`). It is published by Esri's federal data account (`Esri_US_Federal_Data`) from FEMA's data, not by FEMA itself.
- Item page: https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24. Its licence field, read 2026-12-20: *"This work is licensed under a Creative Commons by Attribution (CC BY 4.0) license. See Credits and Map for Attribution."* Credits: *"Oak Ridge National Laboratory (ORNL); Federal Emergency Management Agency (FEMA) Geospatial Response Office"*.
- Its description: *"displays footprints and related attributes for all structures (buildings) greater than 450 square feet in the United States and its territories"*, data currency *"September 13, 2026"*, *"checked annually for updates"*. The newest edition redrew outlines *"utilizing a transformer-based model and updated high-resolution satellite images"*: the outlines and sizes are model output, with no accuracy stated per building.
- **Commercial use: allowed** under CC BY 4.0, with credit. The panel credits FEMA and ORNL and links the item page. FEMA's own hub page (https://gis-fema.hub.arcgis.com/pages/usa-structures) showed no terms when read; the FEMA-owned copies of the layer on ArcGIS Online carry no licence text. So the CC BY 4.0 label is the publisher's, not FEMA's own words. FEMA's own catalogue record (data.gov FEMA-0209, https://catalog.data.gov/dataset/usa-structures, read 2026-12-28) gives the licence as U.S. Government Works, and the ORNL metadata lists use constraints "None". The panel's credit is the item's Credits field word for word (changed 2026-12-28). **The host is the open question:** Esri's general site terms read as forbidding commercial, systematic use of its services without an agreement. See `docs/core/data-credits.md`, owner decision 5, for the options (keep, ask Esri, or load FEMA's own state downloads ourselves). Swappable: change `STRUCTURES_BUILDINGS_URL` to another copy with the same fields.
- When tried on 2026-12-20, a first query for a small box once took 55 seconds and failed with "Invalid query parameters" when no `where` was given; with `where=1=1` it answered in about a second. The code always sends `where=1=1`.

### USGS 3D Hydrography Program, water bodies

- Service: `https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer/60` (setting `STRUCTURES_WATER_URL`). The water map feature (`water-map`) reads the same layer per zone.
- The service's own description, read 2026-12-20: *"Use Constraints: None. All data are open and non-proprietary. However, users should be aware that temporal changes may have occurred since this dataset was collected and that some parts of this data may no longer represent actual conditions. … This dataset is not intended to be used for site-specific regulatory determinations. Acknowledgment of the U.S. Geological Survey would be appreciated for products derived from these data."* Credits: *"USGS TNM / NGTOC – 3D National Hydrographic Program (3DHP.) Data refreshed September 4, 2026."*
- USGS policy (https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits): *"USGS-authored or produced data and information are considered to be in the U.S. Public Domain."* and *"When using information from USGS information products, publications, or websites, we ask that proper credit be given."*
- **Commercial use: allowed** (public domain). Where elevation-derived data is not yet collected, the layer is filled from the older National Hydrography Dataset.

### NOAA National Weather Service county borders

- Service: `https://mapservices.weather.noaa.gov/static/rest/services/nws_reference_maps/nws_reference_map/MapServer/2`, "NWS County Borders" (setting `STRUCTURES_PLACES_URL`). The regional outlook feature reads the same layer. We ask for the `state` field and the county outlines, thinned to about 50 m.
- Tried 2026-12-20 with made-up points and boxes: it answered with a county for points in Iowa, Texas (Rio Grande valley), Alaska, Hawaii, Puerto Rico, Guam and American Samoa, and with nothing for points in southern Ontario, near Monterrey, in Baja California and in southern Manitoba. The service's own description says the layers are "boundary area layers utilized by NWS for forecasts and warnings".
- Terms, https://www.weather.gov/disclaimer, read 2026-12-20: *"The information on National Weather Service (NWS) Web pages are in the public domain, unless specifically noted otherwise, and may be used without charge for any lawful purpose so long as you do not: 1) claim it is your own (e.g., by claiming copyright for NWS information -- see below), 2) use it in a manner that implies an endorsement or affiliation with NOAA/NWS, or 3) modify its content and then present it as official government material."*
- **Commercial use: allowed** (public domain). The panel names NOAA and says it does not endorse Report.Farm. The county outlines are never shown; they only decide whether to list anything.

## Starting values (our own choices)

| Value | Where | Why |
|---|---|---|
| 20,000 acres | `MAX_ACRES` | Larger outlines would ask for thousands of buildings in one go. Cautious; the land profile allows 60,000. |
| 0.37° box span | `MAX_SPAN_DEG` | The same ceiling the water map uses. |
| 100 listed | `LISTED` | Largest first; all are counted. |
| 180 days | refresh | Both maps change about yearly. |
| 200 days | `OLD_DAYS` | Older means looking again has failed for weeks. |
| 1 hour | retry after a failure | As the land profile. |
| 50% / 90% US share | `US_SHARE_MIN`, `US_SHARE_FULL` | Under half on US land is called outside the US; under 90% shows a note. 90% leaves room for slivers lost to thinned county outlines. |
| 5,000,000 sq ft | `MAX_SQFT` | Larger footprints are not believed. Far above any farm building. |
| 1990 | first believable map date | FEMA's and USGS's editions are far newer. |
| 5 minutes | `FLOOR` in `feature.mjs` | Least time between two lookups of one farm. |
| 20 MB a page, 500,000 positions | `MAX_BYTES`, `MAX_POSITIONS` | Far above a real farm's answer; stops a broken service from filling memory. |

## Left out, and why

- **Field edges.** No free public map draws them, and drawing them from images is image work, which decision D1 keeps out of this app. The gateway's parcel tracing is not reachable.
- **Hoop houses and high tunnels.** Not on any free public map. Some greenhouses may appear among FEMA's buildings, under whatever use FEMA gave them.
- **Buildings of 450 sq ft or less**, and buildings put up after FEMA's images were taken.
- **Wetlands, rivers and canals.** Not ponds. The water map feature covers streams and wet ground.
- **Splitting a spread-out farm into several boxes.** A farm wider than one box is told so instead. Asking per zone or per part would be the next step.
- **A "look again now" button.** Lookups happen on their own (outline change, every 180 days, an hour after a failure).
- **A map overlay.** The farm map is shared code; this feature adds no layer to it. The list carries no positions.
- **Alerts, reports and credits.** Not asked for. The catalogue gives `scan.structures` no credit price, so nothing is held or charged.
- **Changes over time** ("a new building appeared"). Each lookup replaces the last; nothing compares editions.

## Needs from the platform

- Licence: settled 2026-12-28 (FEMA's own record says U.S. Government Works; the Esri copy says CC BY 4.0 and is credited as it asks). Before paid launch the owner decides on the host: Esri's ArcGIS Online, or FEMA's state downloads loaded into our own database (`docs/core/data-credits.md`, owner decision 5). No FEMA-run live service for this layer was found.
- The privacy notice should say that a rounded box around each US farm is sent to FEMA's map host (ArcGIS Online), to USGS and to NOAA.

## Settings

- `STRUCTURES_BUILDINGS_URL`: base address of the FEMA USA Structures layer (default above).
- `STRUCTURES_WATER_URL`: base address of the USGS 3DHP water body layer (default above).
- `STRUCTURES_PLACES_URL`: base address of NOAA's county border layer (default above), used to check a farm is on US land.

## Tests

- `node --test tests/unit/structures.test.mjs`: the rules (cleaning, counting, sizes, ponds, the page's answer).
- `node scripts/dev/test.mjs --features structures tests/integration/structures.test.mjs`: through the API against stand-ins (`tests/fixtures/structures-sources.mjs`): what leaves us, another customer's farm, a person limited to one supplier, off and paused, failures keeping old answers, paging, outside the US (Paris, and Ontario, Monterrey, Baja California and Manitoba inside the rough boxes), partly outside, the county map down or broken, too large, too spread out (a thin farm and far-apart zones), no outline, outline changes inside five minutes, unbelievable sizes and dates, a broken pond outline, running twice, the worker, a slow map.

## Review fixes (2026-12-20)

- **Farms in Canada or Mexico were treated as US farms** and told "FEMA's map shows no buildings". Now checked against NOAA's US county map first (above).
- **A long thin farm, or zones far apart, waited forever** ("We are looking your farm up …", polled every 15 seconds, never looked up). Now told it is too spread out.
- **"Split it into zones and ask us to look again"** offered an action that does not exist and would not help a farm with a boundary. Reworded to say what happens.
- **The catalogue name promised field outlines.** Renamed "Buildings and ponds".
- **Smaller:** the CC BY licence is linked and the source line says the lists were counted and summarized by us; broken pond outlines are counted and said; unbelievable sizes and dates are dropped; a lookup at most every five minutes per farm; answers capped in size.

## Not verified

- Accuracy of FEMA's building outlines, sizes and uses on real farms: FEMA publishes no per-building accuracy, and the newest edition is model output.
- Whether 3DHP uses water body labels besides River, Canal, Lake and "Ocean or Great Lake": two areas, in Iowa and Louisiana, were sampled.
- How the real services behave under load. The FEMA and USGS queries were tried by hand once with a made-up Iowa box (25 buildings, 10 lakes); the NOAA county query was tried by hand with made-up boxes in Iowa, Ontario and Texas, through this code. None is an automated test.
- How close to a border the county check is right. County outlines are thinned to about 50 m; a farm right on the border gets a share a little off, which only changes the note's percentage unless it is near half.
- Whether every US territory's farms pass the first rough-box check (the boxes were drawn by hand; the county map itself covers the territories tried above).
- The panel was not viewed in a browser: the 390 px layout, the polling and the print layout were judged from the code; only the type-check ran.
- Whether the 20,000-acre cap, the roughly 20-mile span and the 5-page limit suit real buyer portfolios.
