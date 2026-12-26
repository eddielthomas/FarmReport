# Data export ("Your data")

Account owners download their farms, parcels and zones, their greenness readings, their alerts, the list of their reports, the account's Twin Studio twins and the satellite builds they started themselves. Everyone else in the account downloads the satellite builds **they** started themselves (see "Everyone's own builds"). This is **not** everything Report.Farm holds for an account: the page, the zip's guide and "Left out" below list what is not included.

## What it does

A page at `/operations.html?view=data-export`, with a top-bar link "Your data". Owners (and staff) always see the link and get the full page. Everyone else sees the link only when they have at least one satellite build of their own (owner decision 2026-12-26, "Hide when nothing to show", see "Everyone's own builds"), and gets only "Your satellite builds" with a count and a "Download your satellite builds" button; someone who opens the page directly with no builds sees a short note that there is nothing for them to download. For owners the page lists eight files with how many rows each holds, and offers each one alone or all of them in one zip.

| File | What is in it |
|---|---|
| `farms.geojson` | Each farm's outline, name, status, crops, farm types, acres, time zone, supplier and sourcing region (if grouped under one), date added |
| `parcels.geojson` | Each parcel's outline, name, farm, acres, tags, date added |
| `zones.geojson` | Each zone's outline, name, type, farm, parcel, acres, the settings chosen for it, tags, date added |
| `greenness-readings.csv` | One row per satellite pass per zone: date, NDVI, the 10th and 90th percentile, cloud %, the check mark, source collection and image id |
| `alerts.csv` | Every alert, open or closed: when, kind, severity, title, summary, status, when and why it was closed, the close note, the evidence as JSON |
| `reports.csv` | The list of reports (title, kind, farm, period, when made, scheduled or on demand, status, summary). Not their pages |
| `twins.geojson` | Every Twin Studio twin of the account (added 2026-12-26, owner decision): id, name, kind, category, farm (null for a twin on no farm, for example one kept after its farm was deleted), `shape` (the studio's own shape, as kept), `details` (everything else the studio saved: specs, readings, logs, dates), when added and last changed. Who drew or changed it is left out |
| `scan-jobs.csv` | The satellite builds **the downloading owner** started (added 2026-12-26): farm, name, status, percent done, stage, message, started, last update, boundary and signals (JSON), the twin it came from and the twin it made, the scanning service's job and area ids, anything else kept (`other`, JSON), when saved, ids |
| `everything.zip` | The eight files above plus `README.txt`, which explains every column |

Server: `app/api/v1/farm/features/data-export/` (`feature.mjs` routes, `handlers.mjs` what they do, `files.mjs` queries, `rules.mjs` the pure decisions). Screen: `app/src/crm/features/data-export/`.

### Routes

- `GET /farm/data-export`: the counts and the limits. Not recorded in the audit log (looking is not downloading).
- `GET /farm/data-export/<file>`: one file, or `everything.zip`.
- `GET /farm/data-export/<file>?part=N`: part N (1 to 9999) of a file too large for one download. Not for the zip.

- `GET /farm/data-export/mine`: how many satellite builds the caller started, and the limits. Anyone in the account, with no capability (`portability`).
- `GET /farm/data-export/mine/scan-jobs.csv` (and `?part=N`): the file of them. Anyone in the account, with no capability (`portability`).

The first three need `owner` and no capability: data portability is not something a plan sells, and it keeps working whatever is switched on or off. Nothing else can be chosen: there is no account, farm or date in the address or body. Anything after `?` other than `part=N` on a single file is refused with 400. A name not in the list is 404; a part past the end is 404 `no_such_part`.

### Everyone's own builds

Owner decision 2026-12-26: anyone signed in to the account downloads a file of **only their own** satellite builds; the full account download stays for owners. Before this, a manager's or viewer's builds were in nobody's download.

- **Rows.** Exactly `scan-jobs.csv`'s query and columns (`files.mjs`): the `scan_job_owner` row rule and the query's own `user_id = app.actor_id`. Nothing is widened. An owner's own file is byte for byte their `scan-jobs.csv` (tested). Named `report-farm-my-satellite-builds-<day>.csv`; parts as for every file.
- **Who.** `needs: 'view'` (everyone in the account, any role), no capability, `portability: true`, `reading: true`. Owner decision 2026-12-26: people keep downloading their own builds after the studio (`twin-objects`) is switched off, paused, retired or taken out of the plan, because it is their data (tested for each). Until then these routes needed the studio's capability, because the platform allowed a route with no capability only for owners or staff. The platform rule added for this (`farm/features.mjs`, `docs/14_BUILDING_FEATURES.md` "Routes"): a `portability` route is refused at load unless it is a GET marked `reading`, names no capability, is not staff-only, and lives at `/farm/<its feature>/mine` or under it with no `:part` in the address, so whose data it is comes only from the sign-in; and the platform refuses it (403 `signed_in_person_required`) when the sign-in has no person id. It therefore cannot be used to open a paid capability's routes: those name a capability, and a route that names one cannot be a `portability` route.
- **The link.** The top-bar link "Your data" shows to owners and staff always; to anyone else only when `GET /farm/data-export/mine` says they have one build or more. While the count loads, when it fails, or at 0, the link is hidden (`showYourDataLink`, the pure part of `index.tsx`). The count is asked once per page load at most: the link and the page share one react-query entry (`['farm', 'data-export', 'mine']`, kept 10 minutes, no retry), and owners and staff never ask it for the link. The link is drawn through the view's `nav.When` (`features/registry.tsx`), a wrapper the top bar draws around a feature's link that may hide it. When someone starts a build and the server has saved it, `lib/scan-jobs.ts` sends `farm:build-saved` on the window and the link counts again, so it shows at once after a first build (on the same page; another page asks afresh when it opens). Hiding is only tidiness: the routes decide.
- **No person, nothing.** A request whose sign-in has no person id is refused 403 `signed_in_person_required` before anything is read (the row rule would find nothing anyway). Staff inside a customer's account are refused 403 `own_account_only`, as for the full download, and the attempt is recorded. Signed out: 401 from the platform.
- **One at a time.** The same rules as the full download: one download at a time for the **account** (whoever in it asks: a manager's download and an owner's hold each other back for the few seconds they take; same in-process check and same advisory lock), and the same server-wide `DATA_EXPORT_AT_ONCE`. Kept per account rather than per person so a large team cannot multiply the load one account puts on the server.
- **Audit.** `farm.data_export.download` with resource id `my-satellite-builds.csv`, the person, the name, size and contents.

**Only the caller's own account.** The platform lets Report.Farm staff through an owner check while they are working inside a customer's account. This feature refuses that (403 `own_account_only`) and writes the attempt to the audit log: a customer's data is for that customer's owners to take. Staff can still export their own account.

## How each value is made

- **Twin outlines**: the studio keeps a twin's shape in its own JSON (`farm.twin.geometry` is `jsonb`, not PostGIS): point, polyline, polygon, and rect and circle given by a centre and metres. `rules.mjs twinGeometry` turns each into GeoJSON the way the studio map draws it (`src/crm/lib/twins-store.ts` `circlePolygon`, `rectPolygon`): a circle as 48 points, a rectangle by its four corners turned by its rotation, metres to degrees on a flat patch around the centre (111,320 m a degree). So a rectangle's or circle's outline is close to, not exactly, the shape; the shape itself is in `shape`. A polygon ring is closed if it was not. Coordinates rounded to 7 decimals like the other outlines. A shape that cannot be drawn (wrong type, a number missing or out of range) is `null` geometry, and the twin is still listed.
- **Builds**: every value comes from the build's saved details, checked for its type (text, a number for percent done, a list for boundary and signals); anything else is an empty cell, never a guess. `started` and `last_update` are the studio's own times; `saved` is when our server first stored it.

Nothing is calculated for the export except what the app already shows:

- **Acres**: the area recorded for a farm or parcel, else the area of its outline (`ST_Area` / 4046.8564). For a zone, always the area of its outline. Rounded to two decimals.
- **Outlines**: the database's own GeoJSON, 7 decimals of a degree (about 1 cm). WGS 84 longitude and latitude.
- **Check mark on readings**: `checkSeries` from the kit, the same function the farm page uses, so the file says "ok", "sharp drop, waiting for a second pass" or "ignored, likely haze" exactly where the page does. An integration test compares the two.
- **Missing values** are empty cells in CSV and `null` in GeoJSON, never zero. The guide in the zip says so.

Twins are ordered by their farm (the farms added first), then the twins on no farm, oldest first; builds newest first.

**Builds are only the downloader's own.** `farm.twin_scan_job` has a restrictive row rule (`scan_job_owner`, migration 670): a person sees only builds they started. The export runs through `withTenantConn` as the person who asks, so that rule applies, and the query says `user_id = app.actor_id` as well, so it would not widen if the rule changed. Builds started by managers, viewers or other owners are therefore in nobody else's download; since 2026-12-26 each of them downloads their own (see "Everyone's own builds"). The page, the zip's guide and "Left out" say so. This was not bypassed.

**When the twin store is not there.** The twin files read tables the twin-store feature adds. In production every feature's migrations run, so they are there. A test of this feature alone (`--features data-export`) leaves them out; then the two files are listed with 0 rows and download empty (part 2 and on: 404), checked with `to_regclass` before any query (`files.mjs there`). This was chosen over declaring a dependency so the export never fails because another feature's tables are missing. The download does not depend on the `twin-objects` capability being on.

Only NDVI readings of zones that still exist are exported. Other measurements and readings whose zone was removed are left out (the guide says so).

## Safety of the files

- **Spreadsheet formulas.** A text cell that begins with `=`, `+`, `-` or `@` (also after leading spaces, tabs, line breaks or invisible characters such as a zero-width space, joiners or a byte-order mark, and in their full-width forms) gets a `'` in front so a spreadsheet shows it and does not run it. Numbers we wrote ourselves, such as `-0.05`, are left as numbers. This follows the OWASP advice on CSV injection: https://owasp.org/www-community/attacks/CSV_Injection
- **Download headers.** `content-type` set per file (`application/geo+json`, `text/csv`, `application/zip`), `content-disposition: attachment`, `x-content-type-options: nosniff`, `cache-control: no-store`.
- CSV is UTF-8 with a byte-order mark and CRLF line ends (RFC 4180), so Excel opens accented names correctly.

## Limits

One file (or one part of a file) holds at most **100,000 rows** and about **16 MB** of text. These are our own starting points, not measurements: high enough that a single farm or a buyer with a few hundred suppliers fits comfortably, low enough that one request cannot hold the server for long. The zip is built in memory, so the worst case for one zip request is about eight times 16 MB of text plus the zip itself; keep that in mind before raising them.

The size of a row is the text actually written for it: the whole CSV line, or the whole GeoJSON feature with its properties (a zone's settings and tags included). Readings get 40 bytes extra for the check wording, which is decided after the cut. In practice greenness readings reach the 16 MB limit first, at roughly 73,000 rows (measured by a reviewer with 120,000 readings), so the page does not promise a row count at which a file stops.

When a file is cut off:
- the rows kept are the newest (alerts, reports) or those on the farms added first (outlines, readings);
- a single file is named `…-part-1.csv` (and so on), a zip with a short file `…-partial.zip`;
- a GeoJSON file says `"report_farm": { "complete": false, "part": 1, "first": 1, "included": n, "total": m, "more_parts": true }`;
- the `x-export-contents` header (`[{ file, part, first, included, total, cut }]`), the page, and the zip's `README.txt` say which files are short and by how much;
- the first row of every part is always included, so a part is never empty because one outline is larger than the limit.

### Parts

The rest of a cut-off file comes as further parts of that file: `?part=2`, `?part=3`, … The page offers "Download part N+1" after each part until the last one, which says that with the parts before it the owner has every row. The zip has no parts; its guide and the page send the owner to the single file for the rest.

Part N is made by reading the file from the start through a database cursor, counting the parts before it the same way, and keeping only its own rows, so no row is held in memory for the skipped parts. Readings in a later part are marked with the readings of their zone in the parts before it, so each mark is the one the whole file would have (tested).

Parts are counted afresh for each request. If the account's data changes between two parts, a row can land in two parts or in none. Each part carries the total; the page compares it with part 1's total and, if it changed, tells the owner to start again from part 1. Data that changes without changing the total (one row added and one removed) is not detected.

### One at a time

A download holds a database connection while it reads and builds its file in memory. So:
- one account makes **one download at a time**: a second is refused with 429 `export_in_progress`. This is checked in the server process and, across processes, with a Postgres advisory lock (`pg_try_advisory_xact_lock(hashtext('farm.data_export'), hashtext(tenant))`) held while the rows are read;
- the server makes at most **2 downloads at once** in total (setting `DATA_EXPORT_AT_ONCE`); more is refused with 429 `busy_try_again`;
- the list of counts is never held up. Refused downloads are not written to the audit log as downloads.

Both numbers are our own starting points. A reviewer measured another customer's request slowing from about 20 ms to 6 to 9 seconds while one owner ran 14 zips at once with 120,000 readings; that is what this guards against. It was not measured again after the change.

## Audit

Every download (every part) is recorded with `recordAudit`: action `farm.data_export.download`, the file asked for, the file name, its size in bytes and, for each file in it, the part, first row, rows held and total. A refused staff attempt is `farm.data_export.refused`.

## Outside sources

None. Nothing is sent anywhere.

## Settings

- `DATA_EXPORT_MAX_ROWS`: most rows in one file (default 100000, at most 1,000,000).
- `DATA_EXPORT_MAX_BYTES`: most bytes of text in one file (default 16 MB, between 1 KB and 256 MB).
- `DATA_EXPORT_AT_ONCE`: most downloads the server makes at the same time (default 2, between 1 and 20).

A value that is not a whole number in range is ignored and the default is used.

## Left out, and why

The export reads eight of the account's tables: `farm.farm_profile` (with its supplier and sourcing region names), `farm.parcel`, `farm.zone`, `farm.observation` (NDVI of existing zones only), `farm.alert`, `farm.report` (the list), `farm.twin` and `farm.twin_scan_job` (the owner's own). Everything else is left out, and the page and `README.txt` say so in plain words (`NOT_INCLUDED` in `rules.mjs`, the same list in `index.tsx`):

- **Deleting the account.** It cannot be undone and needs the owner's decision about how it should work (waiting period, who confirms, what happens to shared report links and billing). Not built.
- **Report pages.** Only the list of reports. The stored body of each report is not, because its shape differs by kind; owners can open and print each one.
- **Report schedules and shared links** (`report_schedule`, `report_share`); **alert rules** (`zone_rule`, `weather_rule`, `season_weather_setting`).
- **Suppliers and sourcing regions with no farm** (`supplier`, `sourcing_region`; those with farms are named in `farms.geojson`).
- **Livestock** (`livestock_farm`, `livestock_pasture`), **irrigation zones**, **assets**, **sensor connectors**.
- **Satellite builds other people started** (`twin_scan_job` rows of other people: kept per person, see above; each person downloads their own) and **who drew or changed a twin** (`created_by`, `updated_by`).
- **Action cards** (`action_card_note/step/value`, `action_feedback`), **recommendations**.
- **Other measurements** in `farm.observation`, and **NDVI of removed zones**.
- **Derived and lookup data**: scans, imagery scenes, land and weather lookups, forecasts, risk scores, region outlooks, yield at risk, derived signals.
- **Disruption alerts, stewardship windows, fix-check actions, partner offers, assistant questions, webhooks.**
- **People in the account, email settings, billing and credit history, audit log.** Not asked for.
- **Tables added later by other features.** Each would need to be added here by hand; the page's last "not included" line says newer things may be missing.
- No migration: the feature has no table and no catalogue row.

**Paused accounts cannot export.** The platform refuses every request of an account whose status is not active or trial (403 `tenant_suspended`, `api/v1/middleware/tenant.mjs`) before this feature runs. The page says the account is paused. A customer who is leaving and has been set read-only therefore cannot take their data. This needs a platform change (see the report); it was not worked around here.

## Tests

- `tests/unit/data-export.test.mjs`: the pure rules (cells, CSV, GeoJSON, names, headers, the guide, the check marks at a cut, twin shapes to GeoJSON, build rows).
- `tests/unit/data-export-routes.test.mjs`: the routes against a stand-in kit and connection, including the own-builds routes (declared for everyone as `portability` routes with no capability, matched before the owners' file route, the person in every query, no person refused, staff refused, parts, one at a time with the owners' downloads), parts, the size of outlines with large settings, and downloads at the same time (one per account, a few per server, a lock held by another process).
- `tests/integration/data-export-twins.test.mjs` (`--features data-export,twin-store`): twins on a farm and on no farm (also after the farm is deleted), shapes and details, another customer's twins absent both ways, only the owner's own builds (a manager's and another customer's absent), formula safety in builds, the zip and its guide.
- `tests/integration/data-export-mine.test.mjs` (`--features data-export,twin-store`): everyone's own builds: a manager gets only their own (the owner's and another customer's absent), a viewer theirs, the count, the owner's own file equal to their `scan-jobs.csv`, parts and refused queries, audit, the owner's full download unchanged, managers and viewers still refused the full download, signed out refused, the studio switched off, paused, retired or taken out of every plan still working for the own builds (and the full download still refused to managers), one at a time for the account.
- `tests/unit/features-loader.test.mjs`: the platform's `portability` rule (refused on a route that writes, is not marked reading, names a capability, is staff-only, or is anywhere but `/farm/<feature>/mine` with nothing to choose; refused at run time with no person id).
- `tests/unit/data-export-link.test.mjs`: when the "Your data" link shows (owners and staff always; anyone else at one build or more; hidden while loading, on failure and at 0).
- `tests/integration/data-export.test.mjs`: through the API on a throwaway database: owner only, other customer sees nothing of ours, staff refused in a customer's account, no capability needed, files and headers, formula safety, limits, parts adding up to the whole file, outline size with large settings, a download refused while the account's lock is held, audit, empty account, repeat requests change nothing.
