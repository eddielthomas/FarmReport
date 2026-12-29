# Buildings and ponds (`scan.structures`)

Built 2026-12-20 and corrected the same day after two reviews (see "Review fixes"), not switched on. Code: `app/api/v1/farm/features/structures/`, screens `app/src/crm/features/structures/`, table `farm.farm_structures` (`530_feat_structures.sql`). Since 2026-12-28 the buildings come from our own copy of FEMA's state files (`platform.fema_structure`, `673_feat_structures__fema-buildings.sql`), not from Esri's ArcGIS Online: see "Loading FEMA's files".

## What it does

A panel on a farm's **Land** tab lists:

- **Buildings** that FEMA's USA Structures data shows inside the farm's outline (read from our copy of FEMA's state files): how many, their total footprint, a count and footprint per use (agriculture, residential and so on, as FEMA gives it), and each building's size, largest first.
- **Ponds and lakes** that the USGS water body map shows inside the outline: how many, how many acres of the farm they cover, and each one's acres inside the farm, its name if it has one, and whether it crosses the boundary.
- What it **does not** show, every time: field edges, hoop houses and high tunnels, buildings of 450 sq ft or less, and wetlands, rivers and canals.
- The sources, linked, with their licences (the CC BY 4.0 licence linked to its text), and a line saying the lists were filtered to the farm, counted and summarized by Report.Farm.

United States only, said plainly. A farm is checked in two steps before its buildings are read or USGS is asked:

1. A free first check on the farm's rounded centre against rough boxes around the states and territories. Paris or Sydney stops here; nothing is asked.
2. The rough boxes also take in southern Canada and northern Mexico, so NOAA's map of US county borders is then asked for the counties in the farm's box, and PostGIS measures how much of the outline lies in them. Under half: the panel says the farm is outside the United States, and neither the buildings nor USGS are looked up. Half or more but under 90%: the lists are shown, with "About N% of your farm's outline lies outside the United States … only the US part is counted". The same answer says which states the outline lies in (each county's `state`; a county the outline only touches along an edge does not count), kept in `farm_structures.states`, so the buildings are read from those states' files. This is asked once per outline and kept.

If the county map cannot be reached or sends outlines we cannot measure, nothing is listed ("We couldn't reach the map we use to check that your farm is in the United States") and it is tried again in an hour. An empty answer from FEMA or USGS is never shown for land we have not confirmed is in the US.

This is a narrower version of the catalogue's original "Buildings and field outlines" scan. The migration renames it **"Buildings and ponds"** and rewrites its summary and limits to what it really does, because the old name promised field outlines.

## How each number is made

- **The outline** is the farm's boundary, or its zones together while it has no boundary, simplified to about a metre.
- **US share** is the area of the outline inside the union of NOAA's county outlines (thinned to about 50 m), divided by the outline's area, both measured in PostGIS on the geography. A farm on a county line can lose a sliver to the thinning, which is why the note starts below 90%, not below 100%.
- **Which buildings are the farm's:** every building in our copy whose footprint touches the farm's rounded box, from the states the outline lies in. FEMA gives each building's middle (`LATITUDE`, `LONGITUDE`); a file without those fields at all gets each footprint's middle from PostGIS when loaded. A building counts when its middle lies inside the outline (PostGIS `ST_Covers`). A building straddling the boundary counts by its middle only. A row FEMA sends without a position is counted as "unplaced" and said on screen, never placed by guessing.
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
- **A state whose FEMA file is not loaded** (changed 2026-12-29) is its own answer, `not_loaded`, never "failed" and never "none on the map", and nobody else is asked. The panel names the state: "Building outlines for Texas aren't available yet, so no buildings are counted for your farm. They will appear here on their own once Texas's file is loaded." A farm across a state line needs every one of its states loaded; with only some loaded, the panel says which is missing and counts nothing ("We don't count the Iowa part on its own, because a count for only part of your farm would look like the whole"). It is not retried on a clock (the row keeps the usual 180-day date, so USGS is not asked again for nothing): the claim and the page both check `platform.fema_structure_edition`, so the farm is looked up again on its next visit, or by the hourly worker, once every one of its states has a file (still at most once every five minutes). The open panel asks again every 30 minutes. A count kept from before for the same outline is dropped, not shown as a failed look again: it came from Esri's map before our copy (a real row in `farm_demo_test`, "Pivot 07" in Kansas and Nebraska, showed a 0 from 2026-12-26, retried hourly) or from a file since taken away, and it can no longer be looked at again.
- An answer older than **200 days** is shown with a warning that it may be out of date.
- A claim (`working_since`, ten minutes) keeps two visitors or two servers from looking up the same farm at once. Running again before it is due asks nobody and changes nothing.
- **At most one lookup per farm every five minutes** (`started_at`), however often the outline is changed. Until then the new outline shows as being looked up, and the old outline's facts are not shown.
- A farm whose outline is wider than one box we may ask about (more than 0.37° across, roughly 20 miles) is told so ("spread over more than roughly 20 miles … so nothing is listed") and never waits.
- A farm with more ponds in its box than five pages of 2,000, or more than 50,000 buildings in its box in our table (`MAX_BUILDINGS`), is told "we list none rather than part of them. Nothing is counted". This is kept for 180 days like any answer: the map does not change in the meantime, and a changed outline is looked up again at once.
- **Big farms** (changed 2026-12-29). The 20,000-acre limit protected Esri's online service. Buildings now come from our own table, so farms up to **250,000 acres** have their buildings read. Ponds still ask USGS, so USGS is asked only up to **20,000 acres** (`PONDS_MAX_ACRES`); a larger farm shows its buildings and says "Your farm's outline is larger than 20,000 acres, which is more than we ask the USGS water map about at once, so no ponds are listed". NOAA's county map is still asked for every farm, once per outline: it says which states' files to read, and it is one small answer of county outlines within the same 0.37° box. Over 250,000 acres, nothing is looked up. The 0.37° span still applies to every farm, because NOAA is asked with the box: a square 250,000-acre farm fits at Texas's latitude but not in North Dakota, where it is told it is too spread out.
- Nothing is fetched while the capability is off or paused. Paused keeps what was kept readable; with nothing kept, the panel says it is paused.

## Outside sources

Buildings are no longer an outside source: they are read from our own database (below). USGS and NOAA are asked with a POST, `user-agent: ReportFarm`, a 60-second timeout, and paging of 2,000 rows (up to 5 pages; a farm needing more is told so, not cut short). Each page is read no further than 20 MB, and an answer whose outlines hold more than 500,000 positions in all is refused as unreadable; both count as a failure and are tried again in an hour.

**What leaves us:** only a box around the outline, rounded outward to 3 decimals (about 100 m), the same box to both. Never the outline itself, a name, an id or anything about the customer. Nothing at all leaves us for the buildings.

### FEMA USA Structures (our copy)

- **Owner decision 2026-12-28:** stop querying Esri's ArcGIS Online (`services2.arcgis.com`, the `USA_Structures_View` layer of Esri's federal data account) and load FEMA's own per-state downloads into our database, refreshed once a year. The code no longer names the Esri host, and the setting `STRUCTURES_BUILDINGS_URL` is gone.
- FEMA's files: `https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/<State>/`, a public bucket with a folder per state and territory (56). Listed 2026-12-28: each folder holds the editions as zips of an Esri file geodatabase. The newest is `<XX>_Structures_20260913.zip` for 32 states and territories and `Deliverable20250913<XX>.zip` or `Deliverable20250606<XX>.zip` for the rest. FEMA's official list of the downloads is https://gis-fema.hub.arcgis.com/pages/usa-structures-data, which the panel links. No metadata file is listed separately in the bucket: the field names were taken from the fields the Esri layer gave (`OCC_CLS, PRIM_OCC, SQFEET, IMAGE_DATE, LATITUDE, LONGITUDE`); the loader refuses a file without the first three.
- The licence is the dataset's, not the host's, so it is unchanged: CC BY 4.0 on the published item, U.S. Government Works on FEMA's own record.
- Item page: https://www.arcgis.com/home/item.html?id=0ec8512ad21e4bb987d7e848d14e7e24. Its licence field, read 2026-12-20: *"This work is licensed under a Creative Commons by Attribution (CC BY 4.0) license. See Credits and Map for Attribution."* Credits: *"Oak Ridge National Laboratory (ORNL); Federal Emergency Management Agency (FEMA) Geospatial Response Office"*.
- Its description: *"displays footprints and related attributes for all structures (buildings) greater than 450 square feet in the United States and its territories"*, data currency *"September 13, 2026"*, *"checked annually for updates"*. The newest edition redrew outlines *"utilizing a transformer-based model and updated high-resolution satellite images"*: the outlines and sizes are model output, with no accuracy stated per building.
- **Commercial use: allowed** under CC BY 4.0, with credit. The panel credits FEMA and ORNL and links the item page. FEMA's own hub page (https://gis-fema.hub.arcgis.com/pages/usa-structures) showed no terms when read; the FEMA-owned copies of the layer on ArcGIS Online carry no licence text. So the CC BY 4.0 label is the publisher's, not FEMA's own words. FEMA's own catalogue record (data.gov FEMA-0209, https://catalog.data.gov/dataset/usa-structures, read 2026-12-28) gives the licence as U.S. Government Works, and the ORNL metadata lists use constraints "None". The panel's credit is the item's Credits field word for word (changed 2026-12-28), with the CC BY 4.0 licence linked, FEMA's download page linked, and "Filtered to your farm's outline, counted and summarized by Report.Farm" as the notice of changes. The host question is settled: we copy FEMA's files and ask no host (`docs/core/data-credits.md`, decision 5).
- When tried on 2026-12-20 (the Esri layer, before the change), a first query for a small box once took 55 seconds; that is one reason the copy is better.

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

## Loading FEMA's files

`app/scripts/data/load-fema-structures.mjs` (rules in `scripts/data/fema-structures.mjs`). Database from `PG*`, with the usual script rules (`scripts/lib/safety.mjs`): a Report.Farm database, never port 5434, this computer unless `FARM_SCRIPT_ALLOW_REMOTE_DB=1`; and `farm` on this computer (the development database) only with `--allow-dev-db`. Intended targets: `farm_demo_test` here, and production (also called `farm`, on the server, as `farm_owner`, with `FARM_SCRIPT_ALLOW_REMOTE_DB=1`). The migration must have run first.

```
# list what would be downloaded: each state's newest file, its size and address. Downloads nothing.
node scripts/data/load-fema-structures.mjs --state IA --state NE --download
# download (only with --yes) and load
PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/load-fema-structures.mjs --state IA --download --yes --dir D:/data/fema
# a file already here: FEMA's zip or .gdb (needs GDAL's ogr2ogr), or GeoJSON / GeoJSONSeq
PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/load-fema-structures.mjs --state IA --file D:/data/IA.geojsonl
# no ogr2ogr: convert FEMA's zip with Python, then load it naming the zip it came from
python -E -P scripts/data/fema-convert.py D:/data/Deliverable20250606VA.zip D:/tmp/VA.geojsonl
PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/load-fema-structures.mjs --state VA --file D:/tmp/VA.geojsonl --source-name Deliverable20250606VA.zip
# once a year: what is loaded against FEMA's newest files (reads only; downloads nothing)
PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/fema-refresh.mjs
# check a file without a database
node scripts/data/load-fema-structures.mjs --state IA --file D:/data/IA.geojsonl --dry-run
```

- **GDAL.** FEMA's zips hold a file geodatabase, which only GDAL reads. The loader runs `ogr2ogr` when it is on the PATH (it was not on the development computer or in the `farm-postgis` image on 2026-12-28). Without it, convert on a machine that has GDAL (the server, or any `osgeo/gdal` container), one line per state, and load the result with `--file`:
  `ogr2ogr -f GeoJSONSeq IA.geojsonl /vsizip/IA_Structures_20260913.zip -t_srs EPSG:4326 -dim XY -select OCC_CLS,PRIM_OCC,SQFEET,IMAGE_DATE,LATITUDE,LONGITUDE -lco RS=NO`
  Add the layer name after the zip if the geodatabase has more than one (`ogrinfo` lists them).
- **Without GDAL's command line: `scripts/data/fema-convert.py`.** Python 3.10+ with `pyogrio` (which carries GDAL), `shapely`, `pyproj`, `pyarrow` and `numpy`; on the development computer `C:\Python314\python.exe` with pyogrio 0.13 / GDAL 3.12.4 in the user's site-packages. Run it as `python -E -P scripts/data/fema-convert.py <zip> <out.geojsonl> [--layer NAME]`: `-E` ignores `PYTHON*` settings, `-P` keeps the current folder off the import path (`-I` would also drop the user's site-packages, where pyogrio is). It opens the geodatabase inside the zip without unpacking it, takes its one polygon layer, and writes one feature a line with the six fields only, footprints made 2D, reprojected to EPSG:4326 only when the file is in another CRS (FEMA's are already EPSG:4326), NaN and infinite numbers as null and dates as `YYYY-MM-DD`. It reads 20,000 buildings at a time, so a state is never in memory. A file without `OCC_CLS`, `PRIM_OCC` and `SQFEET` is refused (exit 2) and a half-written output is deleted. On 2026-12-28 it converted all eight demo states: Texas, 12.3 million buildings, in 208 s to a 6.4 GB file (about 2.6 times the zip); Vermont, 427,158, in 9 s.
- **Where it came from:** the edition row records the FEMA zip and its address. Loading FEMA's zip, or `--download`, records them by themselves. Loading a converted file, pass `--source-name <the zip's name>`: the address is then worked out (`…/USA_Structures/<State>/<name>`), the edition is read from the zip's name when the converted file's name does not say it, and a zip named for another state is refused. `--source-url <https address>` records another address (a mirror); with both, they must name the same file. A file of our own making records its own name and no address. The eight demo states loaded on 2026-12-28, before these options, record the `.geojsonl` name and no address; the next load of each puts it right.
- **What is kept:** the six fields above, the footprint (as a multipolygon in longitude/latitude), the state, the edition and when it was loaded. Addresses, heights, ids and image names in FEMA's file are not loaded.
- **Addresses: none, by rule.** Owner rule 2026-12-29: for farming, address data only inside the area the account is set up for (`docs/core/privacy-draft.md`, "Addresses: only inside the account's area"). Our copy holds no FEMA address field (`PROP_ADDR`, `PROP_CITY`, `PROP_ST`, `PROP_ZIP`, …) and no population field (`POP_*`). A unit test checks this: `tests/unit/account-area.test.mjs`, "our copy of FEMA USA Structures keeps no address field".
- **When the gateway's FEMA service replaces this copy** (owner decision 2026-12-29: the full dataset, all 33 fields, as an AGEO-wide service; request `drawer_wing_farm-agent_requests_995f37acb35ffaac141bd884`), the same rule holds for Report.Farm. The farm side must not ask for `PROP_*` (or `POP_*`) at all. If an answer carries them anyway, the buildings panel must drop them unless the building lies inside the account's area (`api/v1/farm/account-area.mjs`: `pointInAccountArea`, `withoutAddresses`). The service should keep those fields role-gated and off by default, as planned.
- **Edition:** from the file name (`IA_Structures_20260913` → 2026-09-13, `Deliverable20250606IA` → 2025-06-06), or `--edition` when the name does not say (`Deliverable202496AL` is ambiguous). An edition older than the one loaded is refused unless `--allow-older`. A file named for another state is refused.
- **Atomic per state:** each state is one partition of `platform.fema_structure`. The loader fills a new table beside it (`fema_structure_ia_load`), indexes it, then in one transaction detaches and drops the old partition, attaches the new one and records the edition in `platform.fema_structure_edition` (file name, address it came from, rows, skipped). A reader sees the old buildings or the new ones; a file that fails part way (a broken line, the wrong fields, no buildings) changes nothing. Running it twice gives the same table.
- **Skipped:** features without a footprint we can store (no geometry, not a polygon, positions off the globe). They are counted in `skipped`.
- **Yearly refresh: `scripts/data/fema-refresh.mjs`.** FEMA's description says the data is "checked annually for updates". Once a year, run it with the database in `PG*`. It reads the loaded states from `platform.fema_structure_edition` (read only; or `--state XX`, repeatable; `--no-db --state XX` plans without a database), reads FEMA's bucket listing, sends one HEAD request for each state's newest zip, and prints a plan: state, loaded edition, the file it was loaded from, FEMA's newest file, its edition and size, and what to do (`newer`, `not loaded`, `up to date`, `not in bucket`, `unreachable`). It downloads nothing. `--download` adds, for each state with a newer or no edition, the four commands that refresh it: `curl` the zip, `fema-convert.py`, the loader with `--source-name` and `--source-url`, and `rm` of the converted file. `--download --yes --dir <folder>` runs them, only for states named with `--state`, one state at a time, stopping at the first failure; before each state it checks for 2 GB of free memory and room in the folder for the zip and about three times its size; it deletes the converted file whatever happens and keeps the zip. `--python <exe>` names the Python with pyogrio. Loading a newer edition replaces the old one; farms pick up the new buildings at their next 180-day lookup. The plan on 2026-12-29 for the eight demo states in `farm_demo_test`: all up to date (CA, MA 2025-09-13; NC, TX, VA 2025-06-06; IA, NY, VT 2026-09-13).
- **Size:** the zips are 2 MB (Northern Mariana Islands) to 2.4 GB (Texas); Iowa's is 429 MB. After each state the loader prints its partition's size, what it was, and all partitions together (`pg_total_relation_size` of the parent `platform.fema_structure` is always 0, because a partitioned table keeps nothing itself). In `farm_demo_test` on 2026-12-29: CA 3,935 MB, TX 3,850, NY 1,700, NC 1,635, VA 1,139, IA 717, MA 684, VT 134; 13,794 MB for the eight, footprints and index included. Allow about 0.3 kB a building.

## Starting values (our own choices)

| Value | Where | Why |
|---|---|---|
| 250,000 acres | `MAX_ACRES` | Buildings are read from our own table. Measured 2026-12-29 (below). Larger outlines are refused, not cut short. |
| 20,000 acres | `PONDS_MAX_ACRES` | USGS is an outside service; the old limit stays for ponds only. |
| 50,000 buildings in the box | `MAX_BUILDINGS` in `sources.mjs` | Over twice the busiest real farm measured (the Ames demo, 21,497). More is a town, not a farm; refused, not cut short. |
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

### How the big-farm limits were chosen (measured 2026-12-29)

Read-only, in `farm_demo_test` (43.4M FEMA buildings for VT IA MA VA NC NY CA TX), on this development computer, through the feature's own steps: the box query in `sources.mjs`, `cleanBuildings`, the inside check (`INSIDE_SQL`) and `summarizeBuildings`. First run (cold) and second run (warm):

| Outline | Acres | In the box | Inside | Cold | Warm |
|---|---|---|---|---|---|
| Ames "Demo Corn Farm" (IA) | 68,193 | 21,497 | 21,320 | 0.44 s | 0.20 s |
| King Ranch, Santa Gertrudis (TX), 9,622-point outline | 59,979 | 595 | 220 | 0.03 s | 0.02 s |
| Made-up square, rural Texas (Kenedy/Kleberg) | 260,091 | 7,563 | 7,470 | 0.53 s | 0.06 s |
| Made-up square over Austin (TX), the worst case | 252,970 | 271,120 | 268,399 | 7.2 s | 2.9 s |

What is kept per farm stays about 9 KB whatever the size (`LISTED`, 100 buildings, plus the counts by use). The Austin square shows what the building cap is for: 271,000 rows grew the process by about 400 MB, so the cap is on the rows read, not on acres. At 50,000 rows a look should take about 1.5 s and 70 MB at worst (scaled from the Austin run, not measured). Farms under the old 20,000-acre limit read the same as before. A `psql` count of the two demo farms together took 6.6 s the very first time (cold disk), which the page's 8-second wait covers; a slower look finishes behind the page as before.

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

- Licence: settled 2026-12-28 (FEMA's own record says U.S. Government Works; the published item says CC BY 4.0 and is credited as it asks). Host: decided 2026-12-28, FEMA's state downloads loaded into our own database (`docs/core/data-credits.md`, decision 5).
- The owner approves which state files are downloaded (sizes above) and loads them into `farm_demo_test` and production.
- The privacy notice says that a rounded box around each US farm is sent to USGS and to NOAA; nothing is sent for buildings.

## Settings

- `STRUCTURES_WATER_URL`: base address of the USGS 3DHP water body layer (default above).
- `STRUCTURES_PLACES_URL`: base address of NOAA's county border layer (default above), used to check a farm is on US land.

## Tests

- `node --test tests/unit/structures.test.mjs`: the rules (cleaning, counting, sizes, ponds, states, the page's answer, no Esri host in the sources).
- `node --test tests/unit/fema-structures-loader.test.mjs`: the loader's command line, where it may write, file names and editions, the bucket listing, one feature to one row, reading lines; `--source-name` / `--source-url` and the address worked out from a name, the size line; the refresh's command line, its plan, the plan's table and the commands it prints.
- `node --test tests/unit/fema-convert.test.mjs`: `fema-convert.py` on a small file geodatabase it makes (web mercator, heights, a NaN size, an address, a building without a footprint): six fields, 2D, longitude/latitude, null for NaN; a file that is not FEMA's is refused and leaves nothing. Skipped when Python has no pyogrio (set `FEMA_PYTHON` to the Python that has it).
- `node scripts/dev/test.mjs --features structures tests/integration/fema-structures-loader.test.mjs`: the loader run as a command into the test database with a made-up file (`tests/fixtures/fema-structures/`), then the page reading what it loaded; running twice (and the size line), the zip a converted file came from (`--source-name`, `--source-url`, the edition from the zip's name, another state's zip, a name and address that disagree), GeoJSONSeq, a file without middle fields, a file that is not FEMA's, a broken line, an older edition, another state's file, the development database.
- `node scripts/dev/test.mjs --features structures tests/integration/structures.test.mjs`: through the API against stand-ins for USGS and NOAA (`tests/fixtures/structures-sources.mjs`) and buildings put in our table (`tests/fixtures/fema-structures/seed.mjs`): what leaves us (nothing for buildings), a state not loaded, a farm across a state line, another customer's farm, a person limited to one supplier, off and paused, failures keeping old answers, paging, outside the US (Paris, and Ontario, Monterrey, Baja California and Manitoba inside the rough boxes), partly outside, the county map down or broken, too large, too spread out (a thin farm and far-apart zones), no outline, outline changes inside five minutes, unbelievable sizes and dates, a broken pond outline, running twice, the worker, a slow map.

## Review fixes (2026-12-20)

- **Farms in Canada or Mexico were treated as US farms** and told "FEMA's map shows no buildings". Now checked against NOAA's US county map first (above).
- **A long thin farm, or zones far apart, waited forever** ("We are looking your farm up …", polled every 15 seconds, never looked up). Now told it is too spread out.
- **"Split it into zones and ask us to look again"** offered an action that does not exist and would not help a farm with a boundary. Reworded to say what happens.
- **The catalogue name promised field outlines.** Renamed "Buildings and ponds".
- **Smaller:** the CC BY licence is linked and the source line says the lists were counted and summarized by us; broken pond outlines are counted and said; unbelievable sizes and dates are dropped; a lookup at most every five minutes per farm; answers capped in size.

## Not verified

- Accuracy of FEMA's building outlines, sizes and uses on real farms: FEMA publishes no per-building accuracy, and the newest edition is model output.
- Whether 3DHP uses water body labels besides River, Canal, Lake and "Ocean or Great Lake": two areas, in Iowa and Louisiana, were sampled.
- Real FEMA state files went through `fema-convert.py` and the loader on 2026-12-28 (eight states into `farm_demo_test`, 0 skipped); the loader reading FEMA's zip itself through `ogr2ogr` is still untested, because no computer here has it. `fema-refresh.mjs --download --yes` was not run (no download was approved for it): its plan and printed commands were run, the download, convert, load and delete run is unit tested only in the commands it builds.
- How the real services behave under load. The FEMA (Esri, before the change) and USGS queries were tried by hand once with a made-up Iowa box (25 buildings, 10 lakes); the NOAA county query was tried by hand with made-up boxes in Iowa, Ontario and Texas, through this code. None is an automated test.
- How close to a border the county check is right. County outlines are thinned to about 50 m; a farm right on the border gets a share a little off, which only changes the note's percentage unless it is near half.
- Whether every US territory's farms pass the first rough-box check (the boxes were drawn by hand; the county map itself covers the territories tried above).
- The panel was not viewed in a browser: the 390 px layout, the polling and the print layout were judged from the code; only the type-check ran.
- Whether the 250,000-acre and 50,000-building limits, the 20,000-acre pond limit, the roughly 20-mile span and the 5-page limit suit real buyer portfolios. The timings above were taken on the development computer, not the server.
- The `not_loaded` wording in a browser with a real multi-state farm: it was checked with a made-up one in the tests.
