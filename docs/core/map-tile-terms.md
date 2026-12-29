# Map tiles: terms check for the remaining sources

Read 2026-12-29 from each provider's own page. Quotes are short; the rest is summarised.
This covers the map tile sources not checked on 2026-12-28 (CARTO, the OpenStreetMap tile
server, OpenFreeMap), and offline caching for those and for EOX. EOX s2cloudless 2016 and
USGS imagery for live viewing are covered in `data-credits.md` and are not repeated here.
No code was changed: every fix below is the owner's choice.

## Update 2026-12-29: switched to OpenFreeMap

The owner chose OpenFreeMap. What changed (the tables below describe the code before it):

| Was | Now |
|---|---|
| Customer portal opening style and "streets" scenes: CARTO `light_all` | OpenFreeMap `positron` (vector style) |
| Customer portal "dark" scenes: CARTO `dark_all` | OpenFreeMap `dark` |
| Saved-scene thumbnails: a CARTO `light_all` tile | One EOX imagery tile (a vector style has no single tile picture), tinted toward the scene's look; plain background if the scene has no centre |
| Saved scenes holding `streets` / `dark` (or a CARTO style name) | Read as `deepgrid` / `nightwatch`, so they open on positron / dark (`normalizeBasemapId`, `customer-scenes.ts`) |
| Field-ops map: CARTO Voyager | OpenFreeMap `liberty` |
| Field project and directions maps: CARTO Dark Matter | OpenFreeMap `dark` |
| Dashboard 2D map and MapLibre globe "streets": OSM tile server, a/b/c names | OpenFreeMap `positron` layers, copied in under the imagery (`street-styles.ts`, `addStreetLayers`) so the globe projection and our own layers stay |
| HD 3D "dark": CARTO `dark_all`, old fastly host | The EOX imagery, darkened (Cesium draws raster tiles only) |
| HD 3D "streets" and fallback | Still `https://tile.openstreetmap.org/{z}/{x}/{y}.png`, the one address the policy allows; staff only, light interactive use. Unknown options now fall back to the EOX imagery |
| CSP lists CARTO, fastly and `*.tile.openstreetmap.org` | Removed; `tiles.openfreemap.org` and `tile.openstreetmap.org` in both `img-src` and `connect-src` |

The 2D map and globe glyphs moved from `demotiles.maplibre.org` to OpenFreeMap's fonts as part of
this; `FarmMap.tsx` still uses `demotiles` (see "Other outside map hosts"). A unit test
(`tests/unit/map-hosts.test.mjs`) fails if `cartocdn`, a CARTO basemap address, the fastly host or
the a/b/c OSM tile names come back into the app; only this file and `data-credits.md` may name them.

## Short answer

1. **CARTO is broken right now, and not licensed.** Since 25 September 2026 CARTO's raster
   tiles need an API key. Our keyless requests get a grey "API KEY REQUIRED" picture instead
   of a map (checked 2026-12-29: `a.basemaps.cartocdn.com/light_all/...` and the old
   `cartodb-basemaps-a.global.ssl.fastly.net/dark_all/...` both returned that tile). The
   customer portal (`customer.html`) first draws a CARTO map before switching to the chosen
   scene, and its "streets" and "dark" scenes and saved-scene thumbnails stay on CARTO, so
   **customers currently see that notice** there. CARTO's vector tiles still answer without a key, but the terms give the free
   service only to someone who "requests and uses a CARTO-issued API key". With a key,
   commercial use is free up to 1,000,000 tile requests a month; above that US$500 a month.
2. **The OpenStreetMap tile server** is allowed for light interactive viewing, with
   conditions we half meet. It is only on staff screens. Offline or prefetch is forbidden.
3. **OpenFreeMap** (already used on the staff dashboard) allows commercial use with no
   request limit, and allows small offline downloads. It is the cheapest replacement for
   CARTO and OSM tiles.
4. **Offline on the planned phone app:** EOX 2016 allows caching on the device and
   recommends it, but it says nothing direct about offline packs from the free endpoint.
   Until EOX says yes in writing, treat packs from the free endpoint as not allowed; serving them from our own cache of EOX tiles, which EOX recommends, is the safer route. OSM:
   not allowed. CARTO: not allowed (no bulk downloads; no device cache older than 30 days).
   OpenFreeMap: allowed within its limits. USGS: public domain, allowed.

## Where each source is used

Who can reach a page comes from `public/role-gate-pack.js` and `src/crm/App.tsx`. Report.Farm's
own roles (owner, manager, viewer: `farm:view`, `farm.portfolio.view`) reach only
`operations.html` (the farm app, EOX and USGS only). The other pages below came with the RWR
clone. No Report.Farm team role grants `ops:manage`, `sales:manage` or field technician, so
those pages are staff or legacy only. `customer:view` people (the demo customer, the grower
persona, anyone invited through portal invites) are outside customers.

| Source | Tile or style URL | Screen (file) | Who can reach it |
|---|---|---|---|
| CARTO raster `light_all` | `https://{a,b,c}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png` | Customer portal map: the style it mounts with (swapped for the chosen scene after load), the "streets" scene, and saved-scene thumbnails (`pages/CustomerConsole.tsx` lines 131-133 and 954; `lib/customer-scenes.ts` 160-162) | **Customers** (`customer:view`) |
| CARTO raster `dark_all` | `https://{a,b,c}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png` | Customer portal "dark" scenes (two of the eleven) (`lib/customer-scenes.ts` 141-143) | **Customers** |
| CARTO raster `dark_all`, old host | `https://cartodb-basemaps-a.global.ssl.fastly.net/dark_all/{z}/{x}/{y}.png` | HD 3D globe, "dark" option (`engines/hd-3d.js` 39), on `dashboard.html` | Staff (`ops:manage`, admins) |
| CARTO vector, Voyager style | `https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json` (its tiles come from `tiles.basemaps.cartocdn.com/.../carto.streets/v2/...mvt`) | Live field-ops map (`components/field/FieldOpsPanel.tsx` 28), on `sales.html` (`SalesManager.tsx`). `OperationsDashboard.tsx` also imports it but is no longer routed | Staff (`sales:manage`) |
| CARTO vector, Dark Matter style | `https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json` | Field app project map and directions map (`pages/field/ProjectMap.tsx` 15, `DirectionsMap.tsx` 22), on `field.html` | Field technicians (legacy role) |
| OSM tile server | `https://{a,b,c}.tile.openstreetmap.org/{z}/{x}/{y}.png` | 2D map "streets" option (`engines/map-2d.js` 36-38) and globe "streets" when satellite is off (`engines/globe-maplibre.js` 50-52), on `dashboard.html` | Staff |
| OSM tile server | `https://tile.openstreetmap.org/{z}/{x}/{y}.png` | HD 3D globe "streets" option and its fallback when the satellite fails to load (`engines/hd-3d.js` 38, 82) | Staff |
| OpenFreeMap | `https://tiles.openfreemap.org/styles/dark`, `/styles/liberty`, `/planet` (3D buildings) | 2D map "dark" and "liberty" options and the 3D buildings layer (`engines/map-2d.js` 108-109, 340) | Staff |
| EOX s2cloudless 2016 | `https://tiles.maps.eox.at/...` via `components/farm/basemap.ts` | Every satellite map, customer and staff, including `hd-3d.js` and the `dashboard.html` fallback globe | Everyone (live viewing already checked) |
| USGS imagery | `https://basemap.nationalmap.gov/...` via `basemap.ts` | US farms at field zoom | Everyone (already checked) |

Offline today: **nothing caches tiles for offline use.** The service worker
(`public/field-sw.js`) handles only our own origin, so outside tiles pass by it. MapLibre
keeps a memory cache while a page is open (`map-2d.js` sets 512 tiles); the browser's normal
HTTP cache applies. The phone app is a plan only (`docs/mobile/cross-cutting/platform-native.md`
section 2.6, `offline-db.md` section 8). It plans an ambient cache plus a "Download this farm
for offline" pack at zoom 12-18 (10-16 in one place). Those docs still say Esri; the imagery
is now EOX, which stops at zoom 15 (`IMAGERY_MAXZOOM`), and USGS, which stops at 16.

## Verdicts and fixes

Effort is rough: one person, including the credit line, the CSP list in
`api/v1/lib/hardening.mjs` and a quick look in a browser.

| Source | Use | Verdict | Recommended fix | Effort |
|---|---|---|---|---|
| CARTO raster | Customer portal maps and thumbnails (customers) | **Not allowed as built, and broken.** No API key, so no licence, and the tiles show "API KEY REQUIRED" | Switch "streets" and "dark" to OpenFreeMap vector styles (`positron`, `dark`); thumbnails from EOX (or drop them); open the portal on satellite. Or get a free CARTO key (1M requests a month for commercial use) and add `?key=`; the key then sits in the page | OpenFreeMap: 0.5-1 day. CARTO key: 1-2 hours, plus the owner registering the key and watching the monthly count |
| CARTO raster, old fastly host | HD 3D "dark" (staff) | **Not allowed as built, and broken** (same notice) | Remove the "dark" option from `hd-3d.js`, or darken EOX imagery instead. Cesium needs raster tiles, so OpenFreeMap vector styles do not drop in | 1-2 hours |
| CARTO vector styles | Field-ops, project and directions maps (staff, legacy) | **Not allowed as built.** Still loads without a key today, but the free service is granted only with a CARTO key; CARTO may add the same block at any time | Point the three style URLs at OpenFreeMap (`https://tiles.openfreemap.org/styles/positron` and `/styles/dark`) | 1-2 hours |
| CARTO, any | Phone offline packs or a server-side tile cache | **Not allowed.** No "downloading or extracting map content in bulk", no "proxying or caching the content on the server side", no device cache "longer than thirty (30) days" | Do not use CARTO for offline | n/a |
| OSM tile server | Staff dashboard "streets" (light, interactive) | **Allowed with conditions.** Commercial use is not forbidden, but the server is donated, may block "without notice", and commercial users are warned that access "may be withdrawn at any point". Conditions: use exactly `https://tile.openstreetmap.org/{z}/{x}/{y}.png` (our 2D map and globe still use the a/b/c names, which "may be slower or withdrawn"); visible credit (on); a real Referer from web pages (ours sends the origin under `strict-origin-when-cross-origin`, which is fine); honour HTTP caching (browsers do) | Best: switch "streets" to OpenFreeMap `liberty` or `positron` in `map-2d.js` and `globe-maplibre.js`, and use EOX only for the `hd-3d.js` fallback. Minimum: change the a/b/c names to `tile.openstreetmap.org` | Switch: 2-4 hours. Minimum: 15 minutes |
| OSM tile server | Phone offline packs or prefetch | **Not allowed.** "Offline use is not permitted"; any "download for offline" button is named as forbidden and blocked without notice | Never use it on the phone; use OpenFreeMap or self-hosted tiles | n/a |
| OpenFreeMap | Staff dashboard styles and 3D buildings | **Allowed.** "Is commercial usage allowed? Yes."; "no limits on the number of map views or requests". Credit "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" (OpenMapTiles and OSM parts required; MapLibre adds it). No SLA; "may discontinue it at any time without notice" | None needed. For a paying customer base, consider OpenFreeMap Custom (own subdomain with SLA, on request) or self-hosting | none |
| OpenFreeMap | Phone offline packs | **Allowed with conditions:** each download "at most 3,000 tiles and at most 50 MB", at most 4 parallel requests (or MapLibre Native's offline download at default settings), a unique User-Agent; larger areas as several user-started downloads | Use for the phone's street map; keep farm packs within the limits | Part of the phone build |
| EOX s2cloudless 2016 | Phone ambient cache (tiles kept after viewing) | **Allowed.** EOX's own advice for the free endpoint: "cache tiles on your own CDN or device" and spread requests out | Keep the credit visible (a pop-up or app information is allowed on compact phone screens) | Part of the phone build |
| EOX s2cloudless 2016 | Phone "download this farm" packs from the free endpoint | **Unclear; treat as not allowed until EOX says yes.** The data is CC BY 4.0, which allows copies, but the endpoint has its own rules: the FAQ names a "Fair Use Policy" (not found or read), and the EOX General Terms and Conditions (https://eox.at/terms-conditions/, not read) also apply. The FAQ says offline packs are "fully permitted under the commercial license" but does not say the same for the free 2016 endpoint. It publishes no numeric limit: servers "slow down or temporarily block sudden traffic spikes"; do not send "large batches all at once". A farm at zoom 12-15 is tens of tiles, far below any spike, but that is our reading, not EOX's | Either (a) keep packs to the farm outline at zoom 12-15, user-started, a few requests at a time; or (b) better, serve EOX through our own caching proxy, which EOX recommends, so phones download packs from us, not EOX; or (c) the owner asks EOX (`cloudless@eox.at`) for a written yes. Never let users export raw tiles ("Do not resell or redistribute the raw source tiles as a standalone GIS dataset") | (a) none extra. (b) about 1 day (an nginx cache in front of `tiles.maps.eox.at`, the CSP and `basemap.ts`). (c) an email |
| USGS imagery | Phone ambient cache and farm packs | **Allowed.** Public domain, "There are no restrictions" (see `data-credits.md`) | Keep the request rate gentle; the same proxy as EOX could serve it | Part of the phone build |

### Self-hosted alternative (removes every street-map dependency)

OpenFreeMap publishes weekly full planet downloads in MBTiles and PMTiles; Protomaps
publishes PMTiles builds too. One PMTiles file on our own storage, served with HTTP range
requests, replaces CARTO, the OSM tile server and the OpenFreeMap public instance, and
allows any offline use we like (OSM data is ODbL, so only the "© OpenStreetMap contributors"
and OpenMapTiles credits remain). Cost: storage for the file (the full planet is large, on
the order of 100 GB; a US-only extract is far smaller; sizes not checked here), a weekly or
monthly refresh job, and a MapLibre style pointing at it. Rough effort: 1-2 days, plus the
owner choosing where the file lives. Worth it before the phone app ships offline maps.

## Other outside map hosts seen (not checked here)

Found in the code or the CSP while looking; terms not read in this check:

- `demotiles.maplibre.org` glyphs (farm map `FarmMap.tsx`, customer-facing; staff globe). A
  MapLibre demo server, not meant for production use. Our own glyph files, or OpenFreeMap's
  fonts, would remove it (about 1 hour).
- `fonts.openmaptiles.org` glyphs (Studio map, customer-facing).
- `s3.amazonaws.com/elevation-tiles-prod` terrain tiles (staff 2D map 3D terrain): AWS Open
  Data; its sources carry their own credit lines.
- `overpass-api.de` and `router.project-osrm.org` (staff and field screens): public
  community and demo services with their own usage policies.

## Not read

- EOX's "Fair Use Policy" (named in the FAQ, no page found) and the EOX General Terms and
  Conditions (https://eox.at/terms-conditions/). Either may be the binding text for the free
  endpoint and could change the offline verdict.
- CARTO basemap terms sections 18-22 (general legal clauses; the restrictions read were in
  sections 3, 8, 9, 12 and 13).

## Smaller notes

- The CSP is Report-Only, so nothing is blocked. If it is ever enforced: MapLibre fetches
  raster tiles with `fetch`, but `*.tile.openstreetmap.org` and `tile.openstreetmap.org` are
  only in `img-src`, not `connect-src`, so the staff "streets" maps would break.
- `CustomerConsole.tsx` thumbnails request CARTO tiles straight from the page, so even
  thumbnails need a key or another source.

## Sources read

- CARTO Basemaps Terms and Conditions, "Last updated 29 September 2026": https://carto.com/legal/basemap-terms/ (sections 3 licence, free service and commercial plan; 8 API keys; 9 acceptable use; 12 fair use; 13 attribution)
- CARTO basemaps FAQ (key requirement since 25 September 2026, commercial limits): https://docs.carto.com/faqs/carto-basemaps
- CARTO attribution: https://carto.com/attribution/ (via the terms, section 13)
- OSMF Tile Usage Policy: https://operations.osmfoundation.org/policies/tiles/
- OpenFreeMap home page and FAQ: https://openfreemap.org/
- OpenFreeMap Terms of Service, "Last Updated: December 19, 2026": https://openfreemap.org/tos/
- EOxCloudless FAQ: https://cloudless.eox.at/documentation/faq
- EOxCloudless licence summary: https://cloudless.eox.at/documentation/license
- Live checks (2026-12-29): keyless CARTO raster tiles on both hosts return the "API KEY REQUIRED" image; the CARTO Voyager and Dark Matter style files and one vector tile still return data without a key.
