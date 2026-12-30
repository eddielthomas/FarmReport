# Hosted demo: how to put the demo farms on a public server

Written 2026-12-29 for the owner. A decision paper only: no code, setting or database was
changed to write it. Sizes were measured read-only on `farm_demo_test` the same day.

Pilots are approached only once a hosted demo exists. The demo (seven demo accounts, 14
public reference farms, `docs/core/demo-portfolio.md`) was built to run **on this computer
only**, and the code enforces that. This paper sets out the two ways to host it, what each
costs and risks, and what is still missing before any server can go live.

## The short answer

**Recommended: Option A (copy the demo database to the server), without the FEMA building
tables, then copy over only the FEMA states the demo farms sit in.** It needs no code change,
it keeps every production safety check switched on, and visitors see exactly what you see
here. Option B changes safety code to win one staff-only menu that visitors never see.

Decisions for you are listed at the end.

## Owner decisions of 2026-12-29 (hosting)

Written into the config and `docs/15_DEPLOYMENT.md` on branch `wave21/hosting-privacy`; nothing
was deployed or started.

| Decision | Where it is now |
|---|---|
| **The server is the AlphaGeo gateway machine**, the demo next to the gateway | `deploy/compose.gateway-host.yml` (added to `compose.yml` there); `docs/15_DEPLOYMENT.md`, "Next to the AlphaGeo gateway": ports, networks and names checked against the gateway's 2026-10-22 inventory. **80 and 443 were taken there** (the gateway's Caddy on 443, its nginx on 80), so a choice is still open: one Caddy for both (recommended), the gateway's Caddy for both, or another machine |
| **Two names on one domain**, `app.<domain>` and `auth.<domain>` | `deploy/production.env.example`: `app.example.com`, `auth.example.com` as placeholders (the check refuses them until replaced) |
| **Resend for all email**; Keycloak through Resend's SMTP | `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=587`, `SMTP_STARTTLS=true`, `SMTP_USER=resend`, `SMTP_PASSWORD=` a Resend API key (empty in the file); the check enforces these with Resend. Port 465 is not wired (the realm has no `ssl` switch) |
| **Uploads: the gateway machine's MinIO** | `MINIO_ENDPOINT=minio`, `MINIO_PORT=9000`, `MINIO_SSL=false` (its Docker network; the traffic stays on the machine), a MinIO user and policy of Report.Farm's own (commands in `docs/15_DEPLOYMENT.md`) |
| **Address lookup: our own Nominatim with Geofabrik's US Midwest** | `NOMINATIM_PBF_URL=https://download.geofabrik.de/north-america/us-midwest/us-midwest-latest.osm.pbf` (2.4 GB), `NOMINATIM_REPLICATION_URL=…/us-midwest/updates`, memory 12 GB and shared memory 2 GB; about 60 GB of disk (estimate). The demo farms themselves are outside the Midwest; the lookup is for new farms |
| **Stripe test keys** | placeholders and steps in the example file and `docs/15_DEPLOYMENT.md`; the owner pastes `sk_test_…` and `whsec_…` on the server. No publishable key is needed |
| **Backups leave FEMA out** | `deploy/backup.sh`: the farm dump keeps every FEMA table's definition but none of its rows (`platform.fema_structure*`, the edition table included). How to reload FEMA after a restore: `docs/15_DEPLOYMENT.md`, "Backups and restore" |
| **Content Security Policy enforced at launch** | a server enforces unless `CSP_MODE=report`; development stays on report |
| **Fonts self-hosted** | no Google Fonts call from any page; the CSP lists no Google host |

## Resource request for the gateway owner

**Nothing of this stack starts on the gateway machine until the gateway's coordinator has
checked it for clashes and confirmed.** That machine runs scheduled research jobs, keeps a
memory floor free, and has a degraded NVMe mirror (the root runs on one disk). This request is
what the coordinator needs to decide; Report.Farm's side does not contact the coordinator
directly. No `docker compose up`, `build`, `pull` or `run` on that machine before the yes,
and none outside a time the coordinator agrees.

Figures marked *estimate* were not measured. Measured ones say where from.

**1. Ports**

| Where | Port | Who | Needed? |
|---|---|---|---|
| Host, all addresses | **80/tcp** | proxy (Caddy): Let's Encrypt HTTP check, redirect to https | **Yes** for Caddy's certificates, unless the gateway's proxy fronts us (option B) |
| Host, all addresses | **443/tcp, 443/udp** | proxy: the screens, the API, sign-in (HTTP/3 on udp) | **Yes**: the only public entry. 443/udp may be left out (HTTP/3 only) |
| Host, 127.0.0.1 only | **8290/tcp** | Keycloak's admin console, for an SSH tunnel | Yes (or another free loopback port; change it in `compose.yml`) |
| Inside Docker only | 4100 (web), 8080 and 9000 (Keycloak HTTP and health), 5432 (our Postgres), 8080 (Nominatim) | our own networks `edge`, `data`, `geo`; nothing published | no host port |
| Gateway's network | 9000 on MinIO (`minio_default`) | web and worker, through `compose.gateway-host.yml` | joins an existing network; no new port |
| Docker subnet | `172.30.10.0/24` (fixed, `edge`); `data` and `geo` from Docker's pool | | must not overlap the gateway's networks |

On 2026-10-22, 80 and 443 were held by the gateway's own proxies: a choice from A, B or C
in `docs/15_DEPLOYMENT.md`, "Next to the AlphaGeo gateway", is part of this request.

**2. Memory** (*estimates* unless marked; compose caps only Nominatim today, see the caps file below)

| Service | Steady | Peak | Proposed cap |
|---|---|---|---|
| web (Node API) | 0.5 to 1 GB | 2 GB | 2 GB |
| worker (Node, plus Python crop and land readers during scans) | 1 GB | 3 GB during scans | 3 GB |
| postgres (demo data plus seven FEMA states) | 1 to 2 GB | 4 GB | 4 GB |
| keycloak (Java) | about 1 GB | 1.5 GB | 1.5 GB |
| proxy (Caddy) | under 0.1 GB | 0.25 GB | 0.25 GB |
| nominatim, after the import | 1 to 3 GB | | 12 GB (`NOMINATIM_MEMORY_LIMIT`) |
| nominatim, **US Midwest import** (once, a few hours) | | **12 GB** (the cap; Nominatim's notes: 2 GB for osm2pgsql plus a node cache about the extract's 2.4 GB, plus Postgres's buffers and maintenance memory) | 12 GB |
| Building the two images on the machine (once per release) | | about 4 GB (measured on the development machine: the screens' build) | |
| **Total** | **about 5 to 8 GB** | **about 23 GB** if everything peaks at once, with the caps below: 10.75 GB of stack caps (2 + 3 + 4 + 1.5 + 0.25) plus 12 GB for the import. **Ask:** 11 GB with the import done and no build running; 23 GB during the one-off import (or 12 GB if the import runs before the rest starts); 4 GB more while an image builds | |

Ways to keep it lower, if the coordinator prefers: import Nominatim before the rest starts
(about 12 GB for a few hours, then 1 to 3 GB), and build the images on another machine and
copy them over (`docker save` / `docker load`) so no build runs on the gateway machine.

**3. Disk** (put every data volume on the zpool, **not on the single root disk**)

| Volume or item | Size | Where |
|---|---|---|
| `pgdata`: demo database | under 1 GB (dump 7.3 MB measured, 75 MB in the database) | zpool |
| `pgdata`: FEMA, seven demo states (CA, TX, NY, NC, VA, MA, VT) | **12.5 GB** (measured on `farm_demo_test`, tables and indexes); a state reload briefly holds old and new copies (up to 3.7 GB more for Texas) | zpool |
| `pgdata`: total to plan | **about 25 GB** (*estimate*, with Postgres's write-ahead log and growth) | zpool |
| `nominatim_data`: US Midwest | about 30 to 40 GB (*estimate*); **plan 60 GB** | zpool |
| Nominatim's downloaded extract | 2.4 GB (measured, Geofabrik 2026-12-29); where the image keeps it was not checked (it may be in the container's own layer, which is on Docker's disk) | to confirm |
| `eox_tiles` | capped at 2 GB (`EOX_TILE_CACHE_MAX_MB`; the cache is switched off as shipped) | zpool |
| `uploads` | small (field uploads go to MinIO) | zpool |
| `caddy_data`, `caddy_config` | under 0.1 GB (certificates) | zpool |
| MinIO bucket `report-farm-field-uploads` | small for the demo; only inherited field screens upload | the gateway's MinIO (already on the zpool, `/zpool_archive/minio`) |
| Backups (`deploy/backup.sh`, FEMA left out) | under 1 GB a run (*estimate*), 35 days kept | zpool: run it as `deploy/backup.sh /zpool_archive/report-farm/backups` |
| Images: our app (2.25 GB) and site (0.53 GB) measured; PostGIS, Keycloak and Nominatim images (*estimate* 1 to 2 GB each); build cache a few GB | about 8 to 12 GB | Docker's own disk (`/var/lib/docker`, the root disk unless the gateway moved it): **to confirm with the coordinator** |
| **Total on the zpool** | **about 90 GB** with room (25 + 60 + 2 + backups) | |

Postgres on ZFS was not tuned or tried here (record size, compression); the coordinator may
have a standard for that.

**4. CPU** (*estimates*): 2 to 4 cores in steady use (the API, scans in the worker); the
Nominatim import can use every core for hours, so the caps file limits it to 4. An image
build uses several cores for 5 to 15 minutes.

**5. MinIO**: one bucket, `report-farm-field-uploads`; one MinIO user with access to that
bucket only (policy in `docs/15_DEPLOYMENT.md`, "Next to the AlphaGeo gateway"), not MinIO's root login; web and worker join MinIO's Docker network
(`minio_default` on 2026-10-22, to confirm); no new port, no TLS (traffic stays on the
machine); the backup reads the bucket through `127.0.0.1:9000` with the MinIO client `mc`.
Expected volume: small (megabytes) for the demo.

**The caps and zpool file** (memory caps per service, data volumes bound to zpool datasets): written out and checked with `docker compose config` in `docs/15_DEPLOYMENT.md`, "Resource request for the gateway owner". Not tried under load.

## What "demo mode" is today, in the code

Five checks keep the demo on this computer. Found with `grep` on the code:

| Check | File | What it does |
|---|---|---|
| The demo switch | `app/api/v1/platform/demo-portfolio.mjs` (`demoPortfolioOn`) | `DEMO_PORTFOLIO=1` counts only when `NODE_ENV=development`. |
| The start-up guard | `app/api/v1/lib/hardening.mjs` (`DEV_ONLY`, `startupProblems`) | Outside development the server **refuses to start** if `DEMO_PORTFOLIO`, `ALLOW_DEV_LOGIN`, `SKIP_ACCESS_GATE`, `EMAIL_RESEND_DISABLED` or `NOMINATIM_PUBLIC_FALLBACK` is set. |
| The loader's target rule | `app/scripts/demo/target.mjs` (`demoTarget`) | The loader writes only with the switch on, only to a database on `localhost`, never to `farm` without `--dev`. `FARM_SCRIPT_ALLOW_REMOTE_DB` does not lift this. |
| Demo sign-in without a password | `app/api/v1/index.mjs` (`/auth/dev-login`), `app/api/v1/auth-oidc.mjs` | Answers 404 unless `NODE_ENV=development` **and** `ALLOW_DEV_LOGIN=1`. `deploy/compose.yml` sets `ALLOW_DEV_LOGIN=0`. |
| Development seed data | `app/api/v1/db/demo-seed.mjs`, `migrate.mjs` | The seed files (099, 100, 148, 149, 299, 300, 301) run only in development databases. |

What the switch actually controls is small:

- **Not behind the switch:** the "Public reference property, not a customer" banner. It shows
  on every demo farm, report, shared link and email whenever the farm is marked as a public
  reference, switch or no switch. The marking lives in the data (`farm.public_reference`),
  so it travels with a copied database.
- **Behind the switch:** the staff-only "Switch demo plan" menu (`GET /farm/demo/accounts`),
  and the loader. Staff can still move into any demo account with the ordinary staff account
  switch, which works in production.

So a copied database shows visitors everything; the switch only adds a convenience menu for
staff and the ability to re-run the loader on the server.

## How visitors sign in (both options)

The same in A and B, because sign-in is Keycloak in both and demo sign-in without a password
stays off in production (it must: it lets anyone in as anyone).

- The demo accounts' own people (`owner@demo-plan-….demo-portfolio.invalid`) have **no
  Keycloak account**, so nobody can sign in as them. That is deliberate.
- **Guided demo (simplest):** you sign in as staff (`platform:admin`) and walk the prospect
  through the accounts on a screen share, using the staff account switch.
- **Prospect looks on their own:** give each prospect a viewer login in one demo account:

  ```
  docker compose -f deploy/compose.yml exec -e FARM_SCRIPT_ALLOW_REMOTE_DB=1 web \
    node scripts/grant-access.mjs --customer demo-plan-pro-640 \
    --email prospect@their-farm.com --name "Their Name" --role viewer
  ```

  They get an email to choose a password (Keycloak, so SMTP must work). `viewer` cannot change
  anything, so one prospect cannot spoil the demo for the next, and they see only that one
  account. Remove them afterwards in the team screen or by making their row inactive.
- Self sign-up stays off (`SELF_SIGNUP=0`, and `registrationAllowed: false` in the realm), so a
  stranger cannot make an account.

## Option A: copy the demo database to the server

### Steps

1. Build and start the stack once as in `docs/15_DEPLOYMENT.md`, "First deploy", steps 1 to 8.
2. On this computer, dump the demo database **without the FEMA building rows** (commands in
   "Data size" below). About 10 to 30 MB instead of several GB.
3. Copy the dump to the server (`scp`) and restore it, as `docs/15_DEPLOYMENT.md`, "The
   hosted demo", already describes: stop proxy, web and worker; `pg_restore --clean`; delete
   queued emails; `up -d` (which re-runs migrate and db-setup).
4. **Clean what came along**: `deploy/demo-cleanup.sql`, as `farm_owner`, before the proxy
   starts (written and tested 2026-12-29; command and details in "After the restore" below).
   The demo database carries development leftovers that should not be on a public server:
   - 26 seeded people at `@….demo` and `@….local`, **14 of them `platform:admin`**, including
     one in each `demo-plan-*` account (`admin@demo-plan-trial.demo` and so on). db-setup
     suspends only the four development customers (`demoville-a`, `acme-water`, `demo-buyer`,
     `acme-produce`), so the seven `admin@demo-plan-*.demo` rows stay active. Make every
     `.demo` and `.local` person inactive (or delete them).
   - 40 rows in `sales.lead` from development. Delete them.
   - 49 capabilities switched on, 7 of which call outside services. Review each one on the
     control page (`/tenants.html?view=platform`) and keep on only what the demo shows.
   - The trial account's clock: `demo-plan-trial` ends its trial on **2027-01-04**. After that
     the app shows the trial as ended. Move `iam.tenant.trial_ends_at` forward for that one
     account, or show the trial plan another way (decision below).
   The file does all four (the leads only partly, see below), plus turning off alert emails
   to addresses that cannot receive mail.
5. Copy over the FEMA states the demo needs (see "Data size").
6. "First deploy" steps 10 and 11: your own staff account with `grant-access`, then check the
   switches.
7. Delete the dump files from both machines.

### After the restore: `deploy/demo-cleanup.sql`

```
docker compose -f deploy/compose.yml exec -T postgres \
  psql -U farm_owner -d farm -v target=farm -f - < deploy/demo-cleanup.sql
```

One transaction; it prints what it changed and a line of checks that should all be 0. It
refuses unless `-v target=` names the database it is connected to, and always refuses
`farm_demo_test`. Run again, it changes nothing (apart from the trial clock once that runs low).
Each choice is explained in the file. Tested on a throwaway copy of `farm_demo_test` without
FEMA's rows (database `farm_cleanup_test`, dropped afterwards), first run:

| Step | Changed |
|---|---|
| 1. People at `@….demo` / `@….local` | 26 made inactive; `platform:admin` removed from the 14 that had it (all seven `admin@demo-plan-*.demo` included); no sign-in links or sessions existed |
| 2. Mail that cannot arrive | alert emails off for 40 people (the 26 above and the 14 `owner@`/`viewer@…demo-portfolio.invalid`); nothing was queued |
| 3. Development leads | 26 of 40 deleted (13 in each of `acme-water` and `demoville-a`) |
| 4. Capabilities calling outside | none changed: the seven on (`scan.optical`, `land-profile`, `report.land`, `weather-alerts`, `water-map`, `scan.structures`, `scan.regional`) and `auto-trace` (testing) all read free public data and stay; `assistant`, `webhooks` and `gateway-scan` were already off |
| 5. Trial clock | `demo-plan-trial` 2027-01-04 to 14 days from the run |

The second run changed nothing; all checks 0. A third run after switching `assistant` on, an
unreviewed outside capability to testing, one seeded admin back to active and one email queued
to an `.invalid` address put all four back (paused, paused, inactive, deleted).

What it cannot do, and why:

- **14 of the 40 leads stay.** Development rows in `sales.revenue_record` point at them, and that
  table is append-only by design (trigger `revenue_no_delete`). Switching the ledger's protection
  off for a clean-up was not done. They sit in two suspended development customers; nobody can
  open them.
- **The trial account's own notices** ("your trial ends in 3 days", "has ended") are still
  queued for `owner@demo-plan-trial.demo-portfolio.invalid`: they have no per-person switch.
  They no longer reach Resend. The app skips and logs any mail to a domain that can never
  receive it (`.invalid`, `.test`, `.example`, `.localhost`, `example.com`, `example.net`,
  `example.org`) where every email leaves (`api/v1/email/send.mjs`), and the queue sets that
  mail aside at once as `undeliverable_recipient`, never retried (ops health lists it as set
  aside for 7 days). `.demo` and `.local` are not skipped by the app; step 2 above deals with
  them. Keeping the trial from running low (re-run the file weekly, or after each restore)
  still keeps the account from turning read-only.
- Capabilities are judged by the list in the file. Something calling outside that was built
  after 2026-12-29 is paused until the file is updated or the owner switches it back on.

### Code or config changes

None to the app. All of the above is data and commands: `docs/15_DEPLOYMENT.md` has the restore
commands, and the cleanup is the checked file above, so it is the same every time.

### Security

- Every production check stays on: `NODE_ENV=production`, the start-up guard, no demo sign-in,
  https only, no CORS `*`.
- The one real risk is the leftover staff rows (step 4). Today nobody can reach them: Keycloak
  refuses self-registration, a person is linked only by a **confirmed** email, and `.demo` and
  `.local` addresses cannot receive mail. But a staff member who one day makes a Keycloak user
  with such an address and ticks "email verified" would hand out platform-wide access. Hence
  the cleanup.
- The development customers' farms, people and access codes come along (suspended,
  inactive, codes revoked by migration 343). Harmless, but untidy.

### How the demo resets

- With viewer-only prospects, nothing they do changes the demo, so it rarely needs a reset.
- What does change over time: scans the worker runs (new readings, which is the point), and
  the trial clock.
- **Full reset:** restore the dump again. This wipes the whole `farm` database, including
  your staff account and every prospect login (their Keycloak accounts survive in Keycloak's
  own database, but must be granted again). So keep the `grant-access` lines in a small
  script.
- **Updating a demo farm** (for example after RF-07's outline is fixed): load it here with the
  loader, then dump and restore again. There is no loader on the server.

### Effort

About half a day of commands once the server is up, plus an hour or two to write and check the
cleanup SQL. No code review needed.

## Option B: allow demo mode on one named server

### Steps

1. Change the code (below), have it reviewed and tested.
2. Build and start the stack, as "First deploy" steps 1 to 11.
3. Copy the 14 property files (`demo/portfolio/*.json`) to the server and run the loader there
   against the stack's `farm` database.
4. Copy over the FEMA states, as in A.
5. Readings come from the server's own scans; nothing measured here comes along.

### Code or config changes

It must **not** be done by setting `NODE_ENV=development` on the server: that would switch off
every production protection at once (the start-up check returns nothing in development, CORS
falls back to `*`, test rules apply to sign-up and webhooks). Instead, a new rule:

- `app/api/v1/platform/demo-portfolio.mjs`: `demoPortfolioOn` also true in production when a
  new setting, say `DEMO_SERVER_DOMAIN`, equals `APP_DOMAIN` exactly.
- `app/api/v1/lib/hardening.mjs`: take `DEMO_PORTFOLIO` out of `DEV_ONLY` for that one case;
  keep refusing it everywhere else; keep `ALLOW_DEV_LOGIN` refused always.
- `app/scripts/demo/target.mjs`: allow the stack's `postgres` host and the `farm` database
  when the same rule holds (today it allows `localhost` only and refuses `farm`).
- `app/api/v1/lib/settings-catalogue.mjs`, `app/.env.example`, `deploy/compose.yml`,
  `deploy/production.env.example`, `deploy/check-settings.mjs`: the new setting.
- `app/Dockerfile`: copy `scripts/demo/` into the image (today only `grant-access.mjs` and
  `scripts/lib/` ship), and get the property files onto the server (mounted, not baked in).
- Tests: `tests/unit/demo-portfolio.test.mjs`, `boot-hardening`, `hosting-files`.
- Docs: `docs/core/demo-portfolio.md`, `docs/core/boot-hardening.md`, `docs/15_DEPLOYMENT.md`.

### Security

- It loosens a safety check that exists to stop demo accounts reaching a customer server. A
  wrong `APP_DOMAIN` or a copied `.env` could switch demo mode on where it should not be. The
  later real production server would run the same image with a switch that can turn this on.
- It gives the loader a way to write to a server database, which today it cannot.
- What visitors gain: nothing. The extra menu is staff-only; the banner already works in A.
- Demo sign-in without a password must stay off either way.

### How the demo resets

Better than A: the loader's `--remove` then load again rebuilds only the seven demo accounts
and leaves your staff account and other customers alone. The trial clock restarts with it.
Readings start empty after each reset and fill as scans run.

### Effort

About 1.5 to 3 days: the code change, its tests, a review (it touches the start-up guard), and
the image change. Then the same server work as A. Only worth it if the demo will be reset or
updated often on the server.

## Data size

Measured 2026-12-29, read-only, on `farm_demo_test`:

| | Size |
|---|---|
| Whole database | 13 GB (13,871,944,163 bytes) |
| FEMA building tables (`platform.fema_structure_*`) | 13 GB of that |
| Everything else (farms, zones, readings, reports, accounts, ...) | **about 75 MB** |
| Largest non-FEMA table: `farm.observation` (53,527 readings) | 34 MB |

FEMA, one partition per state (rows are the table's own estimate):

| State | Rows | Table | Index | Total | Demo farm there |
|---|---|---|---|---|---|
| CA | 11,976,628 | 3,276 MB | 475 MB | 3,752 MB | RF-07 |
| TX | 12,308,247 | 3,184 MB | 487 MB | 3,672 MB | RF-12 |
| NY | 5,373,728 | 1,408 MB | 213 MB | 1,621 MB | RF-05, RF-06 |
| NC | 5,295,923 | 1,349 MB | 209 MB | 1,559 MB | RF-11 |
| VA | 3,469,491 | 948 MB | 138 MB | 1,086 MB | RF-08 |
| IA | 2,327,691 | 592 MB | 92 MB | 684 MB | **none** |
| MA | 2,206,866 | 565 MB | 87 MB | 652 MB | RF-09 |
| VT | 427,158 | 111 MB | 17 MB | 128 MB | RF-10 |

The 14 demo farms: 10 in the US (the seven states above, all except Iowa), 5 in France and 1
in England. FEMA covers the US only.

**How many buildings the demo farms actually use:** within about 1 km of the ten US demo farms
there are **17,444** FEMA buildings in all (RF-11 9,086; RF-05 4,174; RF-12 1,826; RF-09 1,096;
RF-07 567; RF-10 318; RF-06 257; RF-08 120). That is roughly 5 MB, against 13 GB loaded.

### Dump without the FEMA rows

`pg_dump` was not run for this paper; it was run on 2026-12-29 to test `deploy/demo-cleanup.sql`
(the dump went to a throwaway database, then was deleted). The commands:

```
# The demo database without FEMA's rows. The pattern also matches fema_structure_edition,
# which must stay empty too: an edition row with no buildings would make the app say
# "no buildings on the map" instead of "not loaded".
docker exec farm-postgis pg_dump -U farm -d farm_demo_test -Fc --no-owner --no-acl \
  --exclude-table-data='platform.fema_structure*' > farm-demo.dump
```

The tables and the empty state partitions come along, so the app on the server answers "no
FEMA buildings file is loaded for CA" until one is. Measured 2026-12-29: **7.3 MB** (75 MB in the
database, compressed, without indexes).

### Getting the FEMA states onto the server: three ways

**F1. Copy the seven states from here (recommended for the first demo).** No download, no
GDAL. Each partition is already loaded and checked here:

```
docker exec farm-postgis pg_dump -U farm -d farm_demo_test -Fc --data-only \
  -t platform.fema_structure_ca -t platform.fema_structure_tx -t platform.fema_structure_ny \
  -t platform.fema_structure_nc -t platform.fema_structure_va -t platform.fema_structure_ma \
  -t platform.fema_structure_vt > fema-7-states.dump
docker exec farm-postgis psql -U farm -d farm_demo_test \
  -c "\copy (SELECT * FROM platform.fema_structure_edition WHERE state <> 'IA') TO STDOUT" > fema-editions.tsv
```

On the server, `pg_restore --data-only` into the empty partitions, then `\copy` the edition
rows in **last** (so the app never sees a state as loaded while its rows are still arriving).
Estimated: 11 GB of table data, so a dump of very roughly 4 to 7 GB (outlines compress about by
half; not measured), and on the server about 12.3 GB with indexes. The index is updated row by
row as data arrives, so the restore may take an hour or more (not tried).

**F2. Run the loader on the server** (`app/scripts/data/load-fema-structures.mjs`), the way
yearly updates should be done later. Today it cannot run there without changes:

- the image ships `scripts/data/` since 2026-12-29 (`app/Dockerfile`; the demo loader in
  `scripts/demo/` still does not ship);
- it needs GDAL's `ogr2ogr` for FEMA's zips, which the image does not have, so the files must
  be converted to `.geojsonl` first (on this computer or the server host);
- the database network is internal (no internet), so files are downloaded on the host first;
- then, for example, with the `migrate` service (on the data network, logged in as
  `farm_owner`):

  ```
  docker compose -f deploy/compose.yml run --rm -e FARM_SCRIPT_ALLOW_REMOTE_DB=1 \
    -v /srv/fema:/fema:ro migrate node scripts/data/load-fema-structures.mjs \
    --state NY --file /fema/NY_Structures_20260913.geojsonl --state VT --file /fema/VT_Structures_20260913.geojsonl
  ```

  Not tried. The converted files are larger than the tables (text), so moving them is slower
  than F1.

**F3. Only the buildings near the demo farms** (about 17,444 rows, about 5 MB). Smallest by far,
but it misleads: the edition table would say California is loaded, so a farm drawn anywhere else
in those seven states would be told "no buildings on the map" when the truth is "not loaded".
Acceptable only if nobody can draw a new farm on the demo server (viewers only, staff aware).
Not recommended.

**Leaving Iowa out** saves 684 MB; no demo farm is there. Load it later if a pilot is there.

**Backups leave FEMA out** (owner decision 2026-12-29). `deploy/backup.sh` now dumps the `farm`
database without FEMA's rows (same pattern as above, plus `--exclude-table-data-and-children`), so
F1 or F2 no longer makes every backup several GB bigger. After a restore, load the states again
(F1 or F2; `docs/15_DEPLOYMENT.md`, "Backups and restore").

## Server sizing

For app (web + worker) + Postgres + Keycloak + Caddy + our own Nominatim with a few states:

| Part | Memory | Disk |
|---|---|---|
| web and worker (Node, Python readers during scans) | 1 to 2 GB | image about 2 to 3 GB |
| Postgres, demo without FEMA | 1 to 2 GB | under 1 GB |
| Postgres, with the seven FEMA states (F1) | 2 to 4 GB is enough; the buildings are read by small map boxes, not all at once | about 13 GB |
| Keycloak | about 1 GB | small |
| Caddy | small | small |
| Nominatim, one to three states | up to 6 GB while importing (`NOMINATIM_MEMORY_LIMIT`), less after | about 2 to 5 GB a state (estimate, `docs/15_DEPLOYMENT.md`) |
| Building the image on the server | about 4 GB for a while | a few GB of build cache |
| Backups kept on the server | | each backup, times the number kept (several GB each with FEMA) |

**Recommended: 4 CPU, 16 GB memory, 160 GB SSD**, Ubuntu 24.04, fixed IPv4. 16 GB is the size
`docs/15_DEPLOYMENT.md` gives for the base stack plus a state geocoder; 160 GB (instead of 120)
leaves room for the FEMA states and a week of backups. Without FEMA, 120 GB is plenty. If the
Nominatim import runs out of memory (exit code 137), import it before loading FEMA, or stop the
worker during the import.

Nominatim: the image imports **one** extract file (`NOMINATIM_PBF_URL`). "A few states" means
either one Geofabrik region file that covers them, or a file merged from several states
beforehand. Neither was tried. Which states is your decision: Find my farm only needs them for
**new** farms; the demo farms already have their outlines, and the five French and one English
demo farms are outside any US extract anyway.

### Still missing before the server can go live

| Missing | Why it matters | Status |
|---|---|---|
| **The server** | everything | not bought |
| **Image build** | the app image (`runtime` target) **built on this computer on 2026-12-29**: 2.25 GB on disk, 543 MB compressed; smoke-tested without a network (node starts, the readers import, the production check refuses to start without its settings). The `site` image (Caddy with the screens, the compose `proxy` service) was built the same day: 526 MB on disk, 231 MB compressed, all 24 pages present, `caddy validate` passes | build both on the server with `docker compose build` |
| **Domain and TLS** | two names on one domain (`app.<domain>`, `auth.<domain>`; decided 2026-12-29) pointing at the gateway machine; Caddy gets Let's Encrypt certificates by itself once DNS answers and it holds 80 and 443; `ACME_EMAIL` | domain not named; ports 80 and 443 taken on the gateway machine (2026-10-22) |
| **Email** | Resend for both (decided 2026-12-29): Keycloak through `smtp.resend.com:587` (password setup emails: **without it no prospect can sign in**), the app through the Resend API; a domain verified with Resend, `RESEND_API_KEY`, `EMAIL_FROM`, `EMAIL_REPLY_TO`, `EMAIL_INTERNAL_TO`, `SMTP_FROM`, `SMTP_PASSWORD` | Resend domain and key not set up |
| **File storage** | the gateway machine's MinIO (decided 2026-12-29), through `deploy/compose.gateway-host.yml`; only the inherited field-upload screens use it | MinIO user, policy and bucket to make; network name to confirm |
| **Stripe test keys** | decided 2026-12-29: test keys, pasted by the owner on the server (`sk_test_…`, webhook `whsec_…`). The demo accounts' plans are set directly and need no Stripe | owner to paste |
| **`NOMINATIM_CONTACT`** | **not needed on the server.** It is only for OpenStreetMap's public server (`NOMINATIM_PUBLIC_FALLBACK`), which production refuses. The server uses our own Nominatim, which needs `NOMINATIM_PBF_URL`, `NOMINATIM_REPLICATION_URL`, `NOMINATIM_DB_PASSWORD`, then `NOMINATIM_URL=http://nominatim:8080` | nothing to do; it matters only for the development public lookup |
| **`NWS_CONTACT`** | the US weather service asks for a contact; start-up warns without it | a website or email address |
| **Secrets** | new values for every secret in `deploy/.env`, kept in a password manager | not made |
| **The restore and the cleanup** | `pg_restore --clean` as `farm_owner` with PostGIS objects has not been tried; the cleanup is written (`deploy/demo-cleanup.sql`) and was tested on a throwaway copy here, not on a server | restore to try |
| **Sign-in end to end** | Keycloak in production mode, its admin console through the SSH tunnel, a prospect's password email | untested |

## Recommendation

**Option A with F1**, for three reasons:

1. **No safety code changes.** The checks that keep demo data and demo sign-in off public
   servers stay exactly as they are, and the same image can later run the real customer server
   without a demo switch inside it.
2. **Visitors see the same thing either way.** The banner is in the data; the only thing B adds
   is a staff menu, and the staff account switch already does the job.
3. **It is the shortest path to a demo**: about half a day once a server, domain and email
   exist, against about two to three days more for B.

Its weak point is resets: a full restore wipes staff and prospect logins too. That is fine while
prospects are viewers and resets are rare. If resets become frequent, do B later as its own
reviewed change.

All 14 demo farms are loaded in `farm_demo_test` today, RF-07 included (its self-crossing
outline, noted in `docs/core/demo-portfolio.md`, was evidently fixed). Dump only when the demo
looks as you want it on this computer: with A, later changes mean another dump and restore.

## Decisions for the owner

1. **A or B.** Recommended: A.
2. **FEMA on the demo server:** F1 (copy the seven states, about 12 GB on the server), F3 (only
   the buildings near the demo farms, about 5 MB, but other farms in those states would be told
   "no buildings"), or none at first (the buildings report then says "not loaded" on the US demo
   farms). Recommended: F1, without Iowa.
3. **How prospects sign in:** guided demos only (you share your screen), or viewer logins per
   prospect. Recommended: both; viewer logins only for prospects who ask.
4. **The trial account:** its trial ends 2027-01-04. Move the date forward on the server, or
   show the trial plan by talking through it.
5. **The server:** decided 2026-12-29: next to the AlphaGeo gateway. Still open: who holds
   ports 80 and 443 there (`docs/15_DEPLOYMENT.md`, "Next to the AlphaGeo gateway": A, B or C),
   and whether the machine has the memory and disk free (the Midwest geocoder alone wants about
   12 GB while importing and 60 GB of disk).
6. **Domain names:** decided: `app.<domain>` and `auth.<domain>`. Still open: the domain itself,
   and the email address for certificates.
7. **Email:** decided: Resend for both. Still open: the sender addresses.
8. **Nominatim region:** decided: Geofabrik's US Midwest (one regional file).
9. **File storage:** decided: the gateway machine's MinIO.
10. **Stripe:** decided: test keys, pasted by the owner.
11. **Backups:** decided: FEMA left out of every backup. Still open: where backups go off the
    server.
