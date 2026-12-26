# Deploying Report.Farm

Everything needed to run Report.Farm on one server is in the repository, but **nothing has been deployed and none of it has been run yet**: no image has been built and no container started. The files were checked as far as is possible without Docker (see "What has and has not been checked" at the end). Expect to fix small things on the first real build.

| File | What it is |
|---|---|
| `app/Dockerfile`, `app/.dockerignore` | One image with the API, the built screens and the Python crop and land readers. Used for both the web and the worker process. A second, small target (`site`) is Caddy with the built screens. |
| `deploy/compose.yml` | The whole stack on one host: proxy, web, worker, a one-shot migrate step, a one-shot database set-up step, PostGIS and Keycloak. |
| `deploy/Caddyfile` | The proxy: HTTPS certificates, the screens, `/api/` and `/socket.io/` to the web process, the sign-in pages to Keycloak. |
| `deploy/production.env.example` | Every setting, with a line on each. Copy to `deploy/.env`. |
| `deploy/check-settings.mjs` | Checks `deploy/.env` before a deploy, without printing any value. |
| `deploy/postgres/bootstrap.sql` | Creates the database logins and databases, once. |
| `deploy/postgres/after-migrate.sql` | After every migration run: what the API login may do, and the demo customers suspended. |

## How it fits together

```
internet ── 80/443 ──> proxy (Caddy)
                         ├─ APP_DOMAIN   /            built screens (from the image)
                         │               /api/*        ─> web:4100
                         │               /socket.io/*  ─> web:4100   (live chat)
                         └─ AUTH_DOMAIN  /realms/report-farm/* ... ─> keycloak:8080
                                         /admin/realms/report-farm/*  only from web and worker
web     answers people. No background jobs.
worker  the same image with SCAN_WORKER=1: scans, history, weather, land, feature
        workers, scheduled reports, events, the email outbox, closing accounts.
postgres  PostGIS 16. Not reachable from outside the host.
keycloak  production mode, its own database, admin console on 127.0.0.1:8290 only.

networks  "edge": proxy, web, worker, keycloak (internet access). "data": postgres and
          everything that logs in to it (internal, no internet). The proxy is not on "data".
```

Keycloak's user-management API for the realm (`/admin/realms/report-farm/...`) and its client registration are answered only for web and worker, which have fixed addresses on "edge" (`172.30.10.10` and `.11`). Everyone else gets 404, so a leaked `OIDC_CLIENT_SECRET` alone cannot manage sign-in accounts from the internet. If `172.30.10.0/24` clashes with a network on the server, change it in `compose.yml` (three places) and in the `Caddyfile`.

Start order: postgres, then **migrate** (applies `app/api/v1/db/sql/*.sql` as `farm_owner` and stops), then **db-setup** (`after-migrate.sql` as `farm_owner`), then web and worker, then the proxy. A failed migration stops the new version from starting. Each migration is committed on its own, so the ones applied before the failure stay applied; on an upgrade the old web and worker keep running meanwhile, on a database with some of the new migrations. Because migrations only add (`docs/14_BUILDING_FEATURES.md`), the old version normally works on it; if not, restore the backup taken before the upgrade (see "Backups and restore").

### Database logins

| Login | Used by | May |
|---|---|---|
| `postgres` | nobody after the first start | everything (superuser) |
| `farm_owner` | migrate and db-setup only | own and change every table; create the `farm_app` role (migration 330 does) |
| `farm_api` | web and worker | read and write rows in every table; never create, change or drop one. It bypasses row security because workers and staff pages work across customers. Each customer request switches to `farm_app` for its transaction (`api/v1/db/pool.mjs`), and `farm_app` cannot bypass anything. |
| `keycloak` | Keycloak | its own `keycloak` database only |

The integration test `app/tests/integration/hosting-files.test.mjs` tries this on the test database server, under its own role and database names: `bootstrap.sql` as superuser, every migration as a non-superuser owner, `after-migrate.sql` twice, and the API logged in as the restricted login (a customer reads its own farm, another customer gets 404, the login cannot create or drop tables, a suspended demo customer cannot sign in). It does not run `psql` or the container's init script: the test reads the two SQL files itself and sends them statement by statement, as `psql` would. On the test server `farm_app` already existed, so the path where migration 330 creates it as `farm_owner` was not run there (a reviewer ran those statements separately on PostgreSQL 16.4, and they worked).

### Demo customers

The migrations always seed four demo customers (`demoville-a`, `acme-water`, `demo-buyer`, `acme-produce`) with demo people, some of them platform administrators. On every deploy `after-migrate.sql` suspends those four customers and makes their people inactive: nobody can sign in to them and the workers skip their farms. Nothing is deleted. To keep a demo account in production, remove its name from `after-migrate.sql` (and think about who could sign in as its administrators first).

## Settings (`deploy/.env`)

Make every secret new and different: `openssl rand -base64 33`. Never reuse a value from `app/.env.local` or the development compose files. `node deploy/check-settings.mjs deploy/.env` refuses development values, short, reused or low-variety secrets, and placeholders like `example.com`.

Docker Compose reads this file with its own rules: text after ` #` in an unquoted value is dropped as a comment, and `$` starts a variable. So write comments on their own line, and if a value must contain `$`, put it in single quotes. The check refuses anything Compose would read differently from what is written, without printing the value.

| Setting | Required | For |
|---|---|---|
| `REPORT_FARM_VERSION` | yes | The image tag for this release, e.g. `2026-12-20.1`. Rolling back means setting the previous one. |
| `APP_DOMAIN` | yes | Host name of the screens and API, e.g. `app.report.farm`. Screens and API must share it: the sign-in cookie is `__Host-` prefixed. |
| `AUTH_DOMAIN` | yes | Host name of the sign-in pages, e.g. `auth.report.farm`. Must differ from `APP_DOMAIN`. |
| `ACME_EMAIL` | yes | Let's Encrypt writes here about certificate problems. |
| `POSTGRES_SUPERUSER_PASSWORD` | yes | The database superuser. Only used on the first start. |
| `FARM_OWNER_PASSWORD` | yes | The `farm_owner` login (migrations). |
| `FARM_API_PASSWORD` | yes | The `farm_api` login (web and worker). |
| `KEYCLOAK_DB_PASSWORD` | yes | Keycloak's own database login. |
| `KEYCLOAK_ADMIN_PASSWORD` | yes | The first Keycloak administrator (`admin`), created on its first start. Change it in the console afterwards. |
| `OIDC_CLIENT_SECRET` | yes | Shared by Keycloak's `report-farm` client and the API. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` | yes | The mail server Keycloak sends invitations and password resets through. Without it nobody can be invited. |
| `SMTP_AUTH`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_STARTTLS` | usually | Signing in to that mail server. `SMTP_STARTTLS` defaults to `true` (port 587). The realm file has no setting for port-465 SSL. |
| `JWT_SECRET` | yes | At least 32 characters. Signs the pilot access pass. |
| `RWR_LOCAL_KEK` | yes | 32 random bytes in base64 (`openssl rand -base64 32`). Encrypts stored connection tokens; the app refuses to use them in production without it. **Keep a copy with the backup key**: without it those tokens cannot be read. |
| `RESEND_API_KEY` | yes | The app's own emails (alerts, reports, notices) go through Resend. Without it they are kept as failed. |
| `EMAIL_FROM`, `EMAIL_REPLY_TO`, `EMAIL_INTERNAL_TO` | yes | Sender (on a domain verified with Resend), reply address, and where contact-form messages and staff notices go. |
| `WEBHOOKS_SECRET_KEY` | no | At least 32 characters. Without it customers cannot add webhook addresses. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | no | Cloudflare Turnstile, both or neither. Without them the contact form refuses every message in production, and self sign-up stays off. With them the contact form still cannot send until the app change under "Needs from the app" is made. |
| `SELF_SIGNUP` | no | `0` (the default) or `1`. Whether strangers may open their own account. Also needs the Turnstile keys. Decision 6 below. |
| `NWS_CONTACT` | no | A website or email the National Weather Service can reach us at; they ask for one. |
| `ANTHROPIC_API_KEY` | no | The farm assistant. Without it the assistant says it is unavailable. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | no | Card payments; both or neither. |
| `ALPHAGEO_GATEWAY_ORIGIN`, `ALPHAGEO_HARVEST_TOKEN` | no | The AlphaGeo gateway (`https://host`, no path) and its token; both or neither. Without them the features that relay to it answer "not available". |

Set by `compose.yml` itself, not in `.env`: `NODE_ENV=production`, `APP_ORIGIN`, `CORS_ORIGIN` and `PUBLIC_BASE_URL` (all `https://APP_DOMAIN`), `OIDC_ISSUER_URL` (`https://AUTH_DOMAIN/realms/report-farm`), `OIDC_CLIENT_ID=report-farm`, `TRUST_PROXY=1` (Caddy replaces any `X-Forwarded-For` a client sends), `RWR_VERTICAL=farm`, the database logins, and the switches that keep background jobs on the worker. RWR's leak-detection feeds, demo sign-in and the pilot access gate are switched off.

## Decisions for the owner

Each has a cautious default already written into the files; change the files if you decide otherwise.

1. **Which server.** Default: one Linux host running Docker Engine with the compose plugin, at least 4 CPU, 8 GB memory and 80 GB disk (the image builds screens with a 4 GB memory limit; the readers are short-lived Python processes). Co-locating with the AlphaGeo gateway (decision D4's default) works too: the stack only needs ports 80 and 443, which that server may already use. If it does, put this stack behind the existing proxy instead of Caddy, or use a separate host.
2. **Domain names.** Two host names pointing at the server before the first start (Caddy needs them to get certificates).
3. **Managed or self-run Postgres.** Default: self-run in the stack, with a volume, no port published. For a managed Postgres: remove the `postgres` service and the `depends_on` entries that name it, point `PGHOST` (and `db-setup`'s `-h`) and Keycloak's `KC_DB_URL` at it, and run `bootstrap.sql` yourself. Check first that the provider lets you create a login with `BYPASSRLS` and the `postgis` extension; if not, the API would have to log in as the owner, which removes the protection against a code bug changing the schema.
4. **Email.** Two senders are needed: an SMTP account for Keycloak (invitations, password resets) and a Resend account for the app (alerts, reports). One provider can do both if it offers SMTP and an API. Verify the sending domain (SPF, DKIM) first.
5. **Turnstile keys and the contact form.** In production the contact form refuses every message unless `TURNSTILE_SECRET_KEY` is set (`api/v1/contact.mjs`). Even with the keys it cannot send yet: `app/contact.html` has a placeholder site key written in, so the bot check in the page never passes until the app reads the real one (see "Needs from the app" below). Until both are done, people reach you by the email addresses on the site, not the form.
6. **Self sign-up.** May strangers open their own account? Default: no (`SELF_SIGNUP=0`). Turning it on needs `SELF_SIGNUP=1` and the Turnstile keys; with the keys alone it stays off. Without it, every customer's first person is added by staff (First deploy, step 8).
7. **Monitoring.** Nothing is set up. Minimum suggestion: an outside uptime check on `https://APP_DOMAIN/login.html` and on the sign-in page, plus `docker compose ps` showing every service healthy. Logs are kept by Docker, 5 files of 10 MB per service.
8. **Backups.** The stack has no scheduled backup. "Backups and restore" below gives commands that work with it today, by hand or from cron. The fuller tool, `app/scripts/ops/backup.mjs` (checksums, encryption, off-box copies, restore drills; `docs/core/backups.md`), needs `pg_dump` and a database login, and the database here is reachable only inside the stack: decide whether to publish it on `127.0.0.1` only or run that tool in a container on the "data" network.
9. **Who staff sign in as.** Staff need an account to belong to; the demo accounts are suspended. Suggested: one account for Report.Farm itself (see "First deploy", step 8).
10. **Node 24 and source maps.** The image uses Node 24, the version CI and the tests use. Source maps are built and then deleted, so the screens' original code is not published; error reports from browsers will then point into minified code.
11. **File storage (MinIO).** Not included. Only the inherited field-upload screens use it; nothing a farm customer sees does. Uploads to the server's own disk go to the `uploads` volume.

## First deploy

On the server, with the repository checked out at the release to deploy:

1. Point both host names at the server. Open ports 80 and 443 (TCP, and UDP 443 for HTTP/3). Nothing else.
2. `cp deploy/production.env.example deploy/.env && chmod 600 deploy/.env`, fill it in, then `node deploy/check-settings.mjs deploy/.env` until it says the settings are complete. (Any Node 18+ can run it; it needs no packages.)
3. `docker compose -f deploy/compose.yml build`
4. `docker compose -f deploy/compose.yml up -d`
5. `docker compose -f deploy/compose.yml ps`: `migrate` and `db-setup` should show "exited (0)", the rest "healthy" or "running". If `migrate` failed: `docker compose -f deploy/compose.yml logs migrate`.
6. Open `https://APP_DOMAIN/login.html`. It should send you to `https://AUTH_DOMAIN/realms/report-farm/...`.
7. **Keycloak admin.** From your computer: `ssh -L 8290:127.0.0.1:8290 <server>`, then open `http://localhost:8290/admin/`. Sign in as `admin` with `KEYCLOAK_ADMIN_PASSWORD`, then change that password, turn on two-step sign-in for administrators, and send a test email from the report-farm realm's email settings.
8. **The first staff member.** An account for staff, once, as the owner login:

   ```
   docker compose -f deploy/compose.yml exec postgres psql -U farm_owner -d farm \
     -c "INSERT INTO iam.tenant (slug, display_name) VALUES ('report-farm', 'Report.Farm') ON CONFLICT DO NOTHING"
   docker compose -f deploy/compose.yml exec -e FARM_SCRIPT_ALLOW_REMOTE_DB=1 web node scripts/grant-access.mjs \
     --customer report-farm --email you@your-domain --name "Your Name" --role platform-admin
   ```

   `FARM_SCRIPT_ALLOW_REMOTE_DB=1` is needed because the script refuses any database not on its own machine unless told otherwise (`docs/core/scripts-safety.md`); here the database is the stack's `postgres`.

   They get an email to choose a password. The first person of each customer is added the same way with `--role owner`.
9. Nothing is switched on in a new database. Switch features on from `/tenants.html?view=platform` when each is ready (`docs/12_CATALOGUE_AND_SWITCHES.md`).

## Upgrades

1. Back up both databases first ("Backups and restore" below) and keep the files until the new version has run for a while.
2. Check out the new release. Set a new `REPORT_FARM_VERSION` in `deploy/.env`. Run `node deploy/check-settings.mjs deploy/.env`.
3. `docker compose -f deploy/compose.yml build`, then `docker compose -f deploy/compose.yml up -d`. Compose runs `migrate` and `db-setup` again before replacing web and worker; each does nothing if there is nothing new.
4. `docker compose -f deploy/compose.yml ps` and open the site.

The site is briefly unavailable while web restarts (a few seconds). Keep the previous images: `docker image ls report-farm-app` lists them by version.

## Rollback

Migrations only ever add (`docs/14_BUILDING_FEATURES.md`), so the previous version normally runs on the newer database:

1. Set `REPORT_FARM_VERSION` back to the previous tag in `deploy/.env`.
2. `docker compose -f deploy/compose.yml up -d` (no build: the old images are still on the host).

If a migration itself did damage, restore the backup taken before the upgrade ("Backups and restore"), then start the previous version. A restore loses everything written since the backup.

## Backups and restore

Not yet tried on a running stack (nothing here may run Docker); try a restore on a spare server before relying on it.

Back up, on the server, from the repository folder (the files hold every customer's data: keep them `chmod 600` and copy them off the server):

```
mkdir -p backups && chmod 700 backups
docker compose -f deploy/compose.yml exec -T postgres pg_dump -U farm_owner -Fc farm > backups/farm-$(date +%F-%H%M).dump
docker compose -f deploy/compose.yml exec -T postgres pg_dump -U keycloak -Fc keycloak > backups/keycloak-$(date +%F-%H%M).dump
```

Inside the postgres container these connect over its local socket, which the image trusts, so no password is typed. Also keep `deploy/.env` (above all `RWR_LOCAL_KEK`) somewhere safe and separate: a dump without it cannot read stored connection tokens.

Restore (everything written since the dump is lost):

```
docker compose -f deploy/compose.yml stop proxy web worker keycloak
docker compose -f deploy/compose.yml exec -T postgres pg_restore -U postgres -d farm --clean --if-exists --single-transaction < backups/farm-<when>.dump
docker compose -f deploy/compose.yml exec -T postgres pg_restore -U postgres -d keycloak --clean --if-exists --single-transaction < backups/keycloak-<when>.dump
```

Then set `REPORT_FARM_VERSION` to the version that made the dump and `docker compose -f deploy/compose.yml up -d`. The restore runs as the superuser so it can replace objects owned by `farm_owner` and leave the PostGIS extension alone; the dump carries the grants `after-migrate.sql` gave `farm_api`, and `db-setup` gives them again on start.

## Outbound access the server needs

The server must reach, over HTTPS: the satellite catalogue and its image store (`earth-search.aws.element84.com` and the Amazon S3 buckets it points to), `api.weather.gov`, USDA (`sdmdataaccess.sc.egov.usda.gov`, `pdi.scinet.usda.gov`), USGS (`prd-tnm.s3.amazonaws.com`, `hydro.nationalmap.gov`), `power.larc.nasa.gov`, `mapservices.weather.noaa.gov`, `hazards.fema.gov`, `services2.arcgis.com`, `usdmdataservices.unl.edu`, Resend, the SMTP server, Let's Encrypt, and when set up Anthropic, Stripe, Cloudflare Turnstile and the AlphaGeo gateway. Customers' webhook addresses can be anywhere, so an outbound allow-list would break webhooks; none is set. This list was taken from the code and may be incomplete: each feature's notes in `docs/features/` name its sources. If the AlphaGeo gateway keeps its IP allow-list, add this server's outbound address to it.

## Needs from the app before launch

These are changes to app code that the hosting files cannot make. Until they are made the stack still runs, with the effects described.

- **The contact form cannot send.** In production `api/v1/contact.mjs` already refuses every message without `TURNSTILE_SECRET_KEY` (that part is right). But `app/contact.html` has a placeholder Turnstile site key (`0x000…`) written into the page, so even with real keys the bot check in the page never passes. Wanted: the page reads the site key from the server, as sign-up already does (`bot_check_key`).
- **The crop and land readers get every secret.** `api/v1/farm/scans/adapters.mjs` starts the Python readers without an `env` option, so they inherit the whole environment: database password, `RWR_LOCAL_KEK`, `OIDC_CLIENT_SECRET`, `JWT_SECRET`, the Stripe, Resend and Anthropic keys. They download and parse outside image files, the most exposed code in the image, and need none of these. Wanted: start them with a short list (`PATH`, `HOME`, `CURL_CA_BUNDLE`, `PYTHONDONTWRITEBYTECODE`, `GDAL_*`, and what the readers themselves read).

- **The API runs the migrator when it starts** (`api/server.mjs`, `runMigrations(pool)` at boot). As `farm_api` it can only fail; the server logs `[api/v1] migrations failed: permission denied for schema public` on every start and carries on. Wanted: a setting to skip it (for example `MIGRATE_ON_BOOT=0`), so a real failure is not hidden among expected ones.
- **No TLS to the database.** `api/v1/db/config.mjs` has no SSL option, which is fine inside the stack but not for a managed Postgres across a network. Wanted: a `PGSSLMODE`-style setting passed to `pg`.
- **Pages are served by Caddy, not by Node.** `api/server.mjs` serves source HTML from `app/`, not the built `dist/`, so the pilot access gate (`ACCESS_GATE=1`) does not cover pages in this stack. It is off by default and should stay off.
- **No content security policy.** Caddy adds HSTS, `nosniff`, a referrer policy and `X-Frame-Options`; a CSP needs the screens' list of outside scripts (Turnstile, map tiles) and belongs with the app's response hardening.

## What has and has not been checked

Checked: `node --test tests/unit/hosting-files.test.mjs` (the settings rules, including reading `.env` the way Compose does; every file the Dockerfile copies exists and is not excluded; every file the shipped entry points import, directly or through others, is in the image, and every package they import is a production dependency; the code is not owned by the user the app runs as; every setting the stack gives the app is one the code reads; self sign-up off unless chosen; only 80, 443 and the local Keycloak console port are published; the database only on the internal network; background jobs only on the worker; every mounted path exists; the proxy routes, with Keycloak's user-management API limited to web's and worker's addresses; the demo customers listed are exactly those the migrations seed) and `node scripts/dev/test.mjs tests/integration/hosting-files.test.mjs` (the database part, for real, as described above).

Not checked, because nothing may run Docker here: that the image builds (`npm ci`, the screen build, the Python wheels on Debian bookworm), that Caddy accepts the Caddyfile, that Keycloak starts in production mode with this configuration and serves its admin console on `localhost:8290` through the tunnel (it may instead send the admin sign-in to `https://AUTH_DOMAIN/realms/master`, which the proxy answers with 404), the healthchecks, certificates, the two networks and fixed addresses, the backup and restore commands, `grant-access` inside the container, and sign-in end to end. Do the first deploy on a server that customers are not yet using.
