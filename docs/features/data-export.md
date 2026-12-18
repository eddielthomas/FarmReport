# Data export ("Your data")

Account owners download their farms, parcels and zones, their greenness readings, their alerts and the list of their reports. This is **not** everything Report.Farm holds for an account: the page, the zip's guide and "Left out" below list what is not included.

## What it does

A page at `/operations.html?view=data-export`, with a top-bar link "Your data", shown to account owners only. It lists six files with how many rows each holds, and offers each one alone or all of them in one zip.

| File | What is in it |
|---|---|
| `farms.geojson` | Each farm's outline, name, status, crops, farm types, acres, time zone, supplier and sourcing region (if grouped under one), date added |
| `parcels.geojson` | Each parcel's outline, name, farm, acres, tags, date added |
| `zones.geojson` | Each zone's outline, name, type, farm, parcel, acres, the settings chosen for it, tags, date added |
| `greenness-readings.csv` | One row per satellite pass per zone: date, NDVI, the 10th and 90th percentile, cloud %, the check mark, source collection and image id |
| `alerts.csv` | Every alert, open or closed: when, kind, severity, title, summary, status, when and why it was closed, the close note, the evidence as JSON |
| `reports.csv` | The list of reports (title, kind, farm, period, when made, scheduled or on demand, status, summary). Not their pages |
| `everything.zip` | The six files above plus `README.txt`, which explains every column |

Server: `app/api/v1/farm/features/data-export/` (`feature.mjs` routes, `handlers.mjs` what they do, `files.mjs` queries, `rules.mjs` the pure decisions). Screen: `app/src/crm/features/data-export/`.

### Routes

- `GET /farm/data-export`: the counts and the limits. Not recorded in the audit log (looking is not downloading).
- `GET /farm/data-export/<file>`: one file, or `everything.zip`.
- `GET /farm/data-export/<file>?part=N`: part N (1 to 9999) of a file too large for one download. Not for the zip.

Both need `owner` and no capability: data portability is not something a plan sells, and it keeps working whatever is switched on or off. Nothing else can be chosen: there is no account, farm or date in the address or body. Anything after `?` other than `part=N` on a single file is refused with 400. A name not in the list is 404; a part past the end is 404 `no_such_part`.

**Only the caller's own account.** The platform lets Report.Farm staff through an owner check while they are working inside a customer's account. This feature refuses that (403 `own_account_only`) and writes the attempt to the audit log: a customer's data is for that customer's owners to take. Staff can still export their own account.

## How each value is made

Nothing is calculated for the export except what the app already shows:

- **Acres**: the area recorded for a farm or parcel, else the area of its outline (`ST_Area` / 4046.8564). For a zone, always the area of its outline. Rounded to two decimals.
- **Outlines**: the database's own GeoJSON, 7 decimals of a degree (about 1 cm). WGS 84 longitude and latitude.
- **Check mark on readings**: `checkSeries` from the kit, the same function the farm page uses, so the file says "ok", "sharp drop, waiting for a second pass" or "ignored, likely haze" exactly where the page does. An integration test compares the two.
- **Missing values** are empty cells in CSV and `null` in GeoJSON, never zero. The guide in the zip says so.

Only NDVI readings of zones that still exist are exported. Other measurements and readings whose zone was removed are left out (the guide says so).

## Safety of the files

- **Spreadsheet formulas.** A text cell that begins with `=`, `+`, `-` or `@` (also after leading spaces, tabs, line breaks or invisible characters such as a zero-width space, joiners or a byte-order mark, and in their full-width forms) gets a `'` in front so a spreadsheet shows it and does not run it. Numbers we wrote ourselves, such as `-0.05`, are left as numbers. This follows the OWASP advice on CSV injection: https://owasp.org/www-community/attacks/CSV_Injection
- **Download headers.** `content-type` set per file (`application/geo+json`, `text/csv`, `application/zip`), `content-disposition: attachment`, `x-content-type-options: nosniff`, `cache-control: no-store`.
- CSV is UTF-8 with a byte-order mark and CRLF line ends (RFC 4180), so Excel opens accented names correctly.

## Limits

One file (or one part of a file) holds at most **100,000 rows** and about **16 MB** of text. These are our own starting points, not measurements: high enough that a single farm or a buyer with a few hundred suppliers fits comfortably, low enough that one request cannot hold the server for long. The zip is built in memory, so the worst case for one zip request is about six times 16 MB of text plus the zip itself; keep that in mind before raising them.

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

The export reads six of the account's tables: `farm.farm_profile` (with its supplier and sourcing region names), `farm.parcel`, `farm.zone`, `farm.observation` (NDVI of existing zones only), `farm.alert` and `farm.report` (the list). Everything else is left out, and the page and `README.txt` say so in plain words (`NOT_INCLUDED` in `rules.mjs`, the same list in `index.tsx`):

- **Deleting the account.** It cannot be undone and needs the owner's decision about how it should work (waiting period, who confirms, what happens to shared report links and billing). Not built.
- **Report pages.** Only the list of reports. The stored body of each report is not, because its shape differs by kind; owners can open and print each one.
- **Report schedules and shared links** (`report_schedule`, `report_share`); **alert rules** (`zone_rule`, `weather_rule`, `season_weather_setting`).
- **Suppliers and sourcing regions with no farm** (`supplier`, `sourcing_region`; those with farms are named in `farms.geojson`).
- **Livestock** (`livestock_farm`, `livestock_pasture`), **irrigation zones**, **assets**, **sensor connectors**.
- **Action cards** (`action_card_note/step/value`, `action_feedback`), **recommendations**.
- **Other measurements** in `farm.observation`, and **NDVI of removed zones**.
- **Derived and lookup data**: scans, imagery scenes, land and weather lookups, forecasts, risk scores, region outlooks, yield at risk, derived signals.
- **Disruption alerts, stewardship windows, fix-check actions, partner offers, assistant questions, webhooks.**
- **People in the account, email settings, billing and credit history, audit log.** Not asked for.
- **Tables added later by other features.** Each would need to be added here by hand; the page's last "not included" line says newer things may be missing.
- No migration: the feature has no table and no catalogue row.

**Paused accounts cannot export.** The platform refuses every request of an account whose status is not active or trial (403 `tenant_suspended`, `api/v1/middleware/tenant.mjs`) before this feature runs. The page says the account is paused. A customer who is leaving and has been set read-only therefore cannot take their data. This needs a platform change (see the report); it was not worked around here.

## Tests

- `tests/unit/data-export.test.mjs`: the pure rules (cells, CSV, GeoJSON, names, headers, the guide, the check marks at a cut).
- `tests/unit/data-export-routes.test.mjs`: the routes against a stand-in kit and connection, including parts, the size of outlines with large settings, and downloads at the same time (one per account, a few per server, a lock held by another process).
- `tests/integration/data-export.test.mjs`: through the API on a throwaway database: owner only, other customer sees nothing of ours, staff refused in a customer's account, no capability needed, files and headers, formula safety, limits, parts adding up to the whole file, outline size with large settings, a download refused while the account's lock is held, audit, empty account, repeat requests change nothing.
