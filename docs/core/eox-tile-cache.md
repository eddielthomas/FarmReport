# EOX tile cache

Built 2026-12-29, **switched off**. Our own copy of the EOX s2cloudless 2016 satellite tiles, so
the web app (and later the phone app) loads them from us, and our server asks EOX for each tile
once, gently. Owner's decision of 2026-12-29.

Code: `app/api/v1/farm/features/eox-tiles/` (server), `app/src/crm/features/eox-tiles/` (asks
once per page), `app/src/crm/components/farm/basemap.ts` (`setImageryCache`, `imageryTiles`).
Migration: `676_feat_eox-tiles.sql`. Tests: `tests/unit/eox-tiles.test.mjs`,
`tests/integration/eox-tiles.test.mjs`.

## Why

EOX's FAQ for the free endpoint asks users to "cache tiles on your own CDN or device" and to
spread requests out; it publishes no number, but its servers "slow down or temporarily block
sudden traffic spikes" (quoted in `map-tile-terms.md`, read 2026-12-29). Today every browser
asks EOX itself. With the cache, EOX sees one polite client (us) that asks for each tile once.
It is also the route the terms check recommends for phone offline packs (see below).

## How it works

| Route | What |
|---|---|
| `GET /api/v1/farm/tiles/eox/status` | `{ on, reason, tiles, maxzoom }`: should this person's maps use the cache? |
| `GET /api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg` | One tile, z 0 to 15. Our order is z/x/y; EOX's own is z/y/x |

1. **Address check** (`rules.parseTile`). Plain decimal integers only (no sign, no leading
   zeros), z 0 to 15, x and y inside the 2^z grid, `.jpg`. Anything else is 404. The EOX
   address is built from those three numbers and the fixed layer `s2cloudless_3857`; nothing
   else from the request reaches it, so the route cannot be used as an open proxy, for another
   layer, another year, or any other host.
2. **Switch** (`rules.switchVerdict`). Off answers 404 `not_offered`, even for tiles we hold.
3. **Disk.** A stored tile is served at once (`X-Tile-Cache: hit`). EOX is not asked.
4. **Known missing.** EOX said 404 for this tile within the last hour: 404, EOX not asked.
5. **Single flight.** Twenty people asking for the same new tile cause one request to EOX;
   all twenty get its answer.
6. **The gate** (`limiter.mjs`), one per API process, shared by every customer:
   - at most `EOX_TILE_FETCH_CONCURRENCY` (2) requests to EOX at once, and at most
     `EOX_TILE_FETCH_PER_SEC` (4) started in any one second (a sliding window of start times);
   - a waiting line of at most 200, each waiting at most 15 s; past that, 503 "try again";
   - **backoff**: a 429, a 5xx, a timeout (15 s), a network error, or a 200 that is not a JPEG
     stops *every* request to EOX for a while: EOX's `Retry-After` when it gives one (kept
     between 2 s and 5 minutes), otherwise 2 s, doubling with each failure in a row up to
     5 minutes. A good answer resets the doubling. While backed off, new tiles get **503** with
     `Retry-After` at once (they are not queued, so nothing bursts at EOX when the wait ends);
     tiles already on disk keep being served.
7. **Store.** A good JPEG (starts `FF D8 FF`, under 512 KB) is written to a temporary name and
   renamed, so a half-written file is never served, then sent with
   `Cache-Control: private, max-age=2592000, immutable` (30 days; the 2016 layer is frozen:
   EOX's own `Last-Modified` on a real tile was 1 August 2017). `private` because the route
   needs a sign-in. Not-a-JPEG answers are never stored.

**Eviction.** The store counts the folder's size once (the first time it is used) and keeps the
total as tiles are added. When the total passes `EOX_TILE_CACHE_MAX_MB`, it walks the folder
and deletes the **oldest stored tiles first** (file modification time; ties by name) until the
total is at or under 90% of the cap, so it does not run again on the next tile. One eviction
runs at a time, in the background. Tiles are not touched when read, so this is "oldest stored",
not "least recently used": cheap, and a re-fetched tile simply comes back. Leftover temporary
files from a crash are deleted at the first count.

**Never refreshed.** A stored tile is kept until evicted. The 2016 layer does not change; if
EOX ever replaced it we would see it as a different layer name, which this code does not serve.

## Who may use it (sign-in)

Both routes need a sign-in, like every feature route, and a person who can see farms
(capability `farm-setup`, which is in every plan; role `view`, so viewers too). Reasons:

- Without it our server would be a free, anonymous EOX mirror for anyone who finds the
  address. EOX's patience with our traffic is the thing we are protecting.
- In production the sign-in is the session cookie (`middleware/auth.mjs`). The browser sends
  it by itself with MapLibre's tile requests and with `<img>` loads on our own origin (the 3D
  parcel view), so no header and no token in the address are needed. The account is the
  signed-in person's own (`middleware/tenant.mjs` falls back to it when no `X-Tenant-Id` comes).
- A development sign-in is a bearer token the page holds. Tile requests cannot carry it, so
  `src/crm/features/eox-tiles/follow.ts` does not switch those pages over: they stay on EOX.
- Staff looking at another account: the tiles resolve to the staff member's own sign-in, as
  the status call does (it sends no `X-Tenant-Id` on purpose). Staff with no account of their
  own get `missing_tenant_header`, so their maps stay on EOX.

## The switch

Catalogue row `eox-tile-cache` (kind `feature`, `visible = false`, in no plan). It is how maps
are delivered, not something sold, so only its **state** decides, for the whole service:

| state | maps use the cache |
|---|---|
| `planned` (as shipped), `paused`, `retired` | nobody |
| `testing` | accounts in `capability_tester`, and staff |
| `on` | every account |

Then, as with any outside call (`calls_outside = true`, `docs/core/card-gate.md`): a trial with
no checked card, and an ended, lapsed or closed account, keep loading EOX in their own browser
exactly as before; the status says `card_check_required` or `account_not_active`. Staff are not
held back by their account's state.

**When off, nothing changes for anyone**: the status says off, the tile route is 404, and
`basemap.ts` keeps every map on `tiles.maps.eox.at`. When on, `src/crm/features/eox-tiles`
asks the status once per page and calls `setImageryCache('<origin>/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg')`.
`imageryRasterSource()` reads its tile address when MapLibre reads the style, so styles built
when a page loads (FarmMap, StudioMap) follow too. A map drawn before the answer arrives keeps
EOX directly; that is harmless. The credit is unchanged: still EOX, CC BY 4.0
(`IMAGERY_ATTRIBUTION`), and the zoom range is unchanged (0 to 15).

Switching on is the owner's choice, from the control page (`/tenants.html?view=platform`). The
gates there ask for evidence: the `tests` line is recorded by the migration; a real run, the
wording of its limits and a cost line are for the owner.

## Settings

All optional; listed in `api/v1/lib/settings-catalogue.mjs` and `app/.env.example`.

| Setting | Default | |
|---|---|---|
| `EOX_TILE_CACHE_DIR` | `app/infra/data/eox-tiles` (git-ignored) | On a server, a lasting volume: `/srv/eox-tiles` in `deploy/compose.yml` (see below). On a Windows development machine a folder on C: is refused and the cache stays off |
| `EOX_TILE_CACHE_MAX_MB` | 2048 | Size cap |
| `EOX_TILE_FETCH_PER_SEC` | 4 (1 to 20) | Requests to EOX started per second, per API process |
| `EOX_TILE_FETCH_CONCURRENCY` | 2 (1 to 8) | Requests to EOX at once, per API process |
| `EOX_TILE_UPSTREAM` | EOX | A stand-in for tests. **Ignored unless `NODE_ENV=development`**, so a server can only ever ask EOX |

## Hosting

- **The folder survives a restart.** `deploy/compose.yml` sets `EOX_TILE_CACHE_DIR=/srv/eox-tiles`
  and mounts the named volume `eox_tiles` there on web (the image makes the folder, owned by
  `node`, so a new volume is writable). The volume is not backed up: every tile can be fetched
  again (`deploy/backup.sh`).
- **A folder it cannot write to keeps it off.** The first time a map asks, each process makes the
  folder if needed and writes and removes a probe file (`settings.folderProblem`). If that fails
  (for example no volume: the default folder lies inside the image's read-only code), the status
  says `cache_folder_refused`, maps keep loading EOX directly, and the log says
  `[eox-tiles] EOX_TILE_CACHE_DIR (...) cannot be written to`. Without this, a switched-on cache
  with no writable folder would ask EOX for every tile on every view and store none. In
  production the start-up check also warns when `EOX_TILE_CACHE_DIR` is not set; it never stops
  the server, because the cache may never be switched on. A fixed folder needs a restart.
- **Several API processes:** each has its own gate and its own single flight, so the limits
  add up (two processes: up to 8 a second, 4 at once). They can share one folder safely
  (write-then-rename). **The rule: with N processes, set `EOX_TILE_FETCH_PER_SEC` and
  `EOX_TILE_FETCH_CONCURRENCY` to the total you want divided by N, rounded down, at least 1.**
  The stack runs one web process (the proxy sends tile requests to web only), so the defaults
  hold. Both are passed from `deploy/.env`, and `deploy/check-settings.mjs` refuses values the
  app would ignore.
- **CSP:** nothing to change. Tiles from our own origin are covered by `'self'` in `img-src`
  and `connect-src` (`api/v1/lib/hardening.mjs`). `tiles.maps.eox.at` stays listed for when
  the cache is off.
- **Not covered:** the staff 3D globe (`src/engines/hd-3d.js`) reads `IMAGERY_TILES` directly
  and stays on EOX; it is staff-only.

## Costs

- **EOX:** the free 2016 endpoint, no charge (`data-credits.md`). The cache lowers what we ask
  of it: each tile once instead of once per browser.
- **Disk:** two real tiles fetched on 2026-12-29 were 13.4 KB (z12) and 5.9 KB (z14). Two is
  not a sample; at 5 to 20 KB a tile, the 2 GB default holds roughly 100,000 to 400,000 tiles.
  A farm viewed at z12 to 15 with some panning is tens to a few hundred tiles. Storage price on
  the host was not checked.
- **Our bandwidth:** each tile goes out once per browser per 30 days (the browser keeps it).
- **First look at a new place:** up to 4 new tiles a second for the whole server, so a burst of
  new places (a demo with many farms) loads slowly the first time, and fast after.

## Terms reasoning

- The data is CC BY 4.0 (EOX, Contains modified Copernicus Sentinel data 2016): copies are
  allowed with the credit, which is unchanged on every map.
- EOX's FAQ allows the free 2016 endpoint for commercial apps "provided traffic is
  reasonable" (`basemap.ts`), and its advice for the free endpoint is to "cache tiles on your
  own CDN or device" and spread requests out. A server-side cache with a rate cap and backoff is
  exactly that.
- We never offer the raw tiles as a dataset ("Do not resell or redistribute the raw source
  tiles as a standalone GIS dataset"): the route serves one tile at a time to signed-in
  customers, for their maps.
- **Not read** (as in `map-tile-terms.md`): EOX's "Fair Use Policy" named in the FAQ, and the
  EOX General Terms and Conditions. Either could change this. The owner may want a written yes
  from EOX (`cloudless@eox.at`) before switching on, and must have one before offline packs. A draft
  email for the owner to send is in `docs/core/eox-offline-packs-email.md`.

## Offline packs ("download this farm"): design only

Not built. For the planned phone app (`docs/mobile/...` still says Esri; the imagery is EOX).

- **What:** the EOX tiles at z12 to 15 covering one farm's outline, plus a margin of about
  200 m, so the farm can be shown with no signal. USGS tiles for US farms could come the same
  way later (public domain).
- **From where:** from **our** cache, never from EOX's free endpoint directly. A future route,
  for example `GET /api/v1/farm/farms/:farmId/offline-pack`, returns a list of tile addresses
  on our tile route plus the credit line, and only for a farm of the caller's own account
  (`farmOf`, 404 otherwise). The phone then downloads those tiles from our tile route like a
  map would, at most 4 at a time, honouring 503 and `Retry-After`. Tiles we do not have yet are
  fetched from EOX through the same gate, so a pack never causes a burst at EOX; a cold pack
  just takes longer (a 200-tile pack at 4 a second is under a minute).
- **How many:** count with `rules.packTileCount(bbox, 12, 15)` before offering it. Rough sizes
  (worked out with `packTileCount` at 31 to 48 degrees north and south, 2026-12-29): a 1 km
  square farm is 5 to 21 tiles; a 10 km square ranch 150 to 290; a 30 km square 1,200 to
  2,000. **Cap: 1,500 tiles a pack** (about 10 to 30 MB at the sizes above),
  a starting point chosen to keep any one download small next to normal map traffic; larger
  farms are offered as several packs, one per part, each started by the person. A per-account
  daily limit (for example 10 packs) stops a script from walking the whole country.
- **What the phone keeps:** the tiles and the credit, shown in the app's information page
  (EOX allows the credit there on compact screens). A pack is deleted with the farm or the
  sign-out; it is refreshed only when the person asks.
- **Never:** packs from the OSM tile server or CARTO (not allowed, `map-tile-terms.md`); an
  export of raw tiles for use outside the app.
- **Before building:** the owner's written yes from EOX for packs served from our cache, and the
  phone app's offline store. (The persistent volume is in `deploy/compose.yml` since 2026-12-29.)
