# EOX tiles: our own copy of the satellite map tiles

Added 2026-12-29 (branch `wave17/eox-cache`). **Switched off** (`eox-tile-cache`, state
`planned`). The full notes are in `docs/core/eox-tile-cache.md`; this page is the feature's
summary in the usual form.

## What it does

When the owner switches it on, the satellite pictures on every map (EOX s2cloudless 2016,
CC BY 4.0) come from Report.Farm's own server instead of straight from EOX. Our server asks EOX
for each picture once, at most 4 a second and 2 at once for the whole server, backs off when EOX
says slow down or fails, and keeps the pictures on disk up to a size cap (oldest deleted first).
What people see and the credit line do not change. Off, nothing changes at all.

## How each number is made

There are no customer numbers. The limits (4 a second, 2 at once, 2 s to 5 minutes of backoff,
2 GB, 30 days of browser caching, 1,500 tiles for a future offline pack) are our own cautious
starting points; EOX publishes no limit. Tile sizes come from two real tiles (13.4 KB, 5.9 KB).

## Outside source and terms

EOX s2cloudless 2016, free endpoint `tiles.maps.eox.at`. EOX's FAQ allows commercial apps on it
"provided traffic is reasonable" and advises to "cache tiles on your own CDN or device"
(https://cloudless.eox.at/documentation/faq, read 2026-12-28 and 2026-12-29). Licence:
https://cloudless.eox.at/documentation/license (CC BY 4.0). Not read: EOX's Fair Use Policy and
General Terms (see `docs/core/eox-tile-cache.md`, "Terms reasoning"). Nothing about the customer
is sent to EOX; we identify as `ReportFarm`.

## Left out

- The phone's "download this farm" packs: designed only (`docs/core/eox-tile-cache.md`).
- The staff 3D globe (`src/engines/hd-3d.js`) still reads EOX directly.
- A persistent volume for the cache folder in `deploy/compose.yml` (needed before switching on).

## Settings

`EOX_TILE_CACHE_DIR`, `EOX_TILE_CACHE_MAX_MB`, `EOX_TILE_FETCH_PER_SEC`,
`EOX_TILE_FETCH_CONCURRENCY`, and `EOX_TILE_UPSTREAM` (tests only). Defaults and meaning:
`docs/core/eox-tile-cache.md`, "Settings".
