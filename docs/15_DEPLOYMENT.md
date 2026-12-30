# Deploying Report.Farm

Everything needed to run Report.Farm on one server is in the repository. **Nothing has been deployed, and no image has been built or container started**: the stack was checked as far as is possible on the development machine without disturbing what runs there (see "What has and has not been checked" at the end). Expect to fix small things on the first real build, and do the first deploy on a server no customer uses yet.

| File | What it is |
|---|---|
| `app/Dockerfile`, `app/.dockerignore` | One image with the API, the built screens and the Python crop and land readers. Used for both the web and the worker process. A second, small target (`site`) is Caddy with the built screens. |
| `deploy/compose.yml` | The whole stack on one host: proxy (Caddy, TLS), web, worker, a one-shot migrate step, a one-shot database set-up step, PostGIS and Keycloak; and, only with `--profile geocoder`, our own Nominatim for Find my farm's address lookup. |
| `deploy/compose.gateway-host.yml` | Added to `compose.yml` on the AlphaGeo gateway machine (owner decision 2026-12-29): puts web and worker on the gateway's MinIO network for field uploads. See "Next to the AlphaGeo gateway". |
| `deploy/Caddyfile` | The proxy: HTTPS certificates, the screens, `/api/` and `/socket.io/` to the web process, the sign-in pages to Keycloak. |
| `deploy/production.env.example` | Every setting the stack reads, with a line on each. Copy to `deploy/.env`. |
| `deploy/check-settings.mjs` | Checks `deploy/.env` before a deploy, without printing any value. |
| `deploy/backup.sh` | Backs up both databases (without the rows of FEMA's buildings) and the uploaded files, keeps 35 days. Not scheduled. |
| `deploy/postgres/bootstrap.sql` | Creates the database logins and databases, once. |
| `deploy/postgres/after-migrate.sql` | After every migration run: what the API login may do, and the development demo customers suspended. |
| `app/api/v1/lib/settings-catalogue.mjs` | Every setting the code reads (about 150), which a production server needs, which are secrets. A unit test fails when the code reads one it does not list. |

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
nominatim optional (--profile geocoder): Find my farm's address lookup, asked by web only
          at http://nominatim:8080. Publishes no port.

networks  "edge": proxy, web, worker, keycloak (internet access). "data": postgres and
          everything that logs in to it (internal, no internet). The proxy is not on "data".
          "geo": nominatim and web (internet access, for the map extract and its changes).
```

**The screens are served by Caddy, not by Node.** The image's build stage runs `vite build` (every page in `app/*.html` is an entry in `app/vite.config.js`; a unit test checks none is left out) and the `site` target copies `dist/` into Caddy. Hashed files under `/assets/` are cached for a year, pages are always fetched fresh, so a deploy shows at once. Source maps are built and then deleted. `api/server.mjs` still serves the source pages from `app/` for development and the pilot access gate; that path is not used in this stack, and `ACCESS_GATE` stays `0`.

Keycloak's user-management API for the realm (`/admin/realms/report-farm/...`) and its client registration are answered only for web and worker, which have fixed addresses on "edge" (`172.30.10.10` and `.11`). Everyone else gets 404, so a leaked `OIDC_CLIENT_SECRET` alone cannot manage sign-in accounts from the internet. If `172.30.10.0/24` clashes with a network on the server, change it in `compose.yml` (three places) and in the `Caddyfile`.

Start order: postgres, then **migrate** (applies `app/api/v1/db/sql/*.sql` as `farm_owner` and stops), then **db-setup** (`after-migrate.sql` as `farm_owner`), then web and worker, then the proxy. web and worker run with `MIGRATE_ON_BOOT=0`: the API would otherwise try to migrate at start as `farm_api`, which cannot, and a failed migration at start stops the API. A failed migrate step stops the new version from starting. Each migration is committed on its own, so the ones applied before a failure stay applied; on an upgrade the old web and worker keep running meanwhile. Because migrations only add (`docs/14_BUILDING_FEATURES.md`), the old version normally works on the newer database; if not, restore the backup taken before the upgrade.

### Health and readiness

| Path | Answers | Used by |
|---|---|---|
| `/healthz`, `/api/v1/healthz` | 200 while the process runs | liveness |
| `/readyz`, `/api/v1/readyz` | 200 only when the database answers within 3 s, every migration this build ships is in the ledger (`public._migrations`), the file store answers when one is set up (`MINIO_ENDPOINT`), and the process is not shutting down; otherwise 503 | the image's `HEALTHCHECK` (so the proxy starts only after web is ready), an outside monitor |

Through the proxy only the `/api/v1/` forms are reachable. The public answer is only `{ "ok": true|false }`. A monitor that sends `HEALTH_TOKEN` as the `X-Health-Token` header also gets the detail: database, migrations missing, file store (`up`, `down` or `not_used`), features left out, request counts, uptime (`api/v1/ops/health.mjs`, rules in `health-rules.mjs`).

### Database logins

| Login | Used by | May |
|---|---|---|
| `postgres` | nobody after the first start | everything (superuser) |
| `farm_owner` | migrate, db-setup and backups | own and change every table; create the `farm_app` role (migration 330 does) |
| `farm_api` | web and worker | read and write rows in every table; never create, change or drop one. It bypasses row security because workers and staff pages work across customers. Each customer request switches to `farm_app` for its transaction (`api/v1/db/pool.mjs`), and `farm_app` cannot bypass anything. |
| `keycloak` | Keycloak | its own `keycloak` database only |

The integration test `app/tests/integration/hosting-files.test.mjs` tries this on the test database server: `bootstrap.sql` as superuser, every migration as a non-superuser owner, `after-migrate.sql` twice, and the API logged in as the restricted login.

### Development demo customers

The migrations always seed four development customers (`demoville-a`, `acme-water`, `demo-buyer`, `acme-produce`). On every deploy `after-migrate.sql` suspends them and makes their people inactive: nobody can sign in to them and the workers skip their farms. Nothing is deleted. The sales demo of public reference farms is a different thing; see "The hosted demo" below.

## Settings

### What the owner must provide

Nothing below has been bought, created or asked for. Each is needed before the first start unless marked optional.

1. **A server**: Ubuntu 24.04 (or any Linux with Docker Engine 24+ and the compose plugin), at least 4 CPU, 8 GB memory and 80 GB disk, a fixed public IPv4 address, SSH access. The image build alone needs about 4 GB of memory for the screens. **Owner decision 2026-12-29: the demo runs on the AlphaGeo gateway machine, next to the gateway.** Ports 80 and 443 were taken there on 2026-10-22; read "Next to the AlphaGeo gateway" before the first start.
2. **A domain** and access to its DNS (owner decision 2026-12-29: two names on one domain, `app.<domain>` and `auth.<domain>`), both pointing at the gateway machine, and an email address for Let's Encrypt.
3. **Email sending: Resend for both** (owner decision 2026-12-29), on a domain verified with Resend (its SPF and DKIM records added in DNS):
   - Keycloak (invitations, password resets) uses Resend's SMTP: `SMTP_HOST=smtp.resend.com`, `SMTP_PORT=587`, `SMTP_STARTTLS=true`, `SMTP_AUTH=true`, `SMTP_USER=resend`, `SMTP_PASSWORD=` a Resend API key, `SMTP_FROM=` an address on the verified domain. Port 465 (TLS from the first byte) would need an `ssl` switch the realm file does not have, so 587 it is; the check refuses 465 with Resend;
   - the app's own emails (alerts, reports, notices) use the Resend API: `RESEND_API_KEY`, a sender on the verified domain, a reply-to and an internal address for staff notices.
   One key may serve both, or make a second key for sign-in mail so either can be revoked alone. The real key goes only into `deploy/.env` on the server.
4. **Stripe test keys** (owner decision 2026-12-29: test mode for the demo; the owner pastes them into the server's `deploy/.env`):
   1. In the Stripe Dashboard switch to test mode. Developers > API keys: copy the secret key (`sk_test_...`) into `STRIPE_SECRET_KEY`. The publishable key (`pk_test_...`) is not needed: payment and the trial card check use Stripe's hosted page, and the app reads only the secret key.
   2. Developers > Webhooks > Add endpoint: `https://APP_DOMAIN/api/v1/billing/webhook`, with the events the app handles (`app/api/v1/billing/handlers.mjs`, `packs.mjs`; read from the code 2026-12-29): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.created`, `.updated`, `.deleted`, `.paused`, `.resumed`, `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.updated`, `invoice.upcoming`. Copy its signing secret (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`.
   3. `node deploy/check-settings.mjs deploy/.env` notes "a test key: no real payments", as it should. Pay with Stripe's test cards (4242 4242 4242 4242).
5. **The AlphaGeo gateway** (optional): its `https://` origin and the token it issued for Report.Farm, and this server's outbound IP added to the gateway's allow-list.
6. **Address lookup for Find my farm** (owner decision 2026-12-28: our own Nominatim, not the public server; 2026-12-29: the Geofabrik US Midwest extract): room for it on the gateway machine, about 60 GB of disk and 12 GB of memory while importing (see "Address lookup" below). Without it address search says it is not set up; a dropped pin and drawing still work.
7. **Optional extras**: Cloudflare Turnstile keys (contact form and self sign-up), an Anthropic API key (the farm assistant), a contact for the US weather service, a MinIO user for field uploads (owner decision 2026-12-29: the gateway machine's MinIO), and an off-server place for backups.
8. **A password manager entry** to keep the generated secrets in (at least `RWR_LOCAL_KEK`, the database passwords and the Keycloak admin password), separate from the server.

### `deploy/.env`

Make every secret new and different: `openssl rand -base64 33`. Never reuse a value from `app/.env.local` or the development compose files. `node deploy/check-settings.mjs deploy/.env` refuses development values, short, reused or low-variety secrets, placeholders like `example.com`, and anything Docker Compose would read differently from what is written (text after ` #` in an unquoted value, `$`, backslashes), without printing a value.

| Setting | Required | For |
|---|---|---|
| `REPORT_FARM_VERSION` | yes | The image tag for this release, e.g. `2026-12-28.1`. Rolling back means setting the previous one. |
| `APP_DOMAIN` | yes | Host name of the screens and API, e.g. `app.report.farm`. Screens and API must share it: the sign-in cookie is `__Host-` prefixed. |
| `AUTH_DOMAIN` | yes | Host name of the sign-in pages, e.g. `auth.report.farm`. Must differ from `APP_DOMAIN`. |
| `ACME_EMAIL` | yes | Let's Encrypt writes here about certificate problems. |
| `POSTGRES_SUPERUSER_PASSWORD` | yes | The database superuser. Only used on the first start. |
| `FARM_OWNER_PASSWORD` | yes | The `farm_owner` login (migrations, backups). |
| `FARM_API_PASSWORD` | yes | The `farm_api` login (web and worker). |
| `KEYCLOAK_DB_PASSWORD` | yes | Keycloak's own database login. |
| `KEYCLOAK_ADMIN_PASSWORD` | yes | The first Keycloak administrator (`admin`), created on its first start. Change it in the console afterwards. |
| `OIDC_CLIENT_SECRET` | yes | Shared by Keycloak's `report-farm` client and the API. Read into Keycloak when the realm is first imported. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` | yes | The mail server Keycloak sends invitations and password resets through: Resend's, `smtp.resend.com` port `587` (owner decision 2026-12-29), from an address on the domain verified with Resend. |
| `SMTP_AUTH`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_STARTTLS` | usually | Signing in to that mail server. For Resend: `true`, `resend`, a Resend API key (`re_...`), `true`. The check enforces those four with `smtp.resend.com`. The realm file has no setting for port-465 SSL. Keycloak reads these when the realm is first imported; to change them later, use the admin console (realm settings, Email). |
| `JWT_SECRET` | yes | At least 32 characters. Signs the pilot access pass. |
| `RWR_LOCAL_KEK` | yes | 32 random bytes in base64 (`openssl rand -base64 32`). Encrypts stored connection tokens. **Keep a copy with the backups**: without it those tokens cannot be read. |
| `RESEND_API_KEY` | yes | The app's own emails go through Resend. Without it they are kept as failed. The check notes a value that does not start with `re_`. |
| `EMAIL_FROM`, `EMAIL_REPLY_TO`, `EMAIL_INTERNAL_TO` | yes | Sender (on a domain verified with Resend), reply address, and where contact-form messages and staff notices go. |
| `WEBHOOKS_SECRET_KEY` | no | At least 32 characters. Without it customers cannot add webhook addresses. |
| `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | no | Cloudflare Turnstile, both or neither. Without them the contact form refuses every message in production and self sign-up stays off. The contact and sign-up pages read the site key from the server. |
| `SELF_SIGNUP` | no | `0` (the default) or `1`. Whether strangers may open their own account. Also needs the Turnstile keys, Stripe and `TRIAL_CARD_SECRET`. |
| `TRIAL_CARD_SECRET` | no | At least 32 characters. The trial card check; without it self sign-up stays off (invited people and paid plans are unaffected). |
| `NWS_CONTACT` | no | A website or email the US National Weather Service can reach us at; they ask for one. |
| `ANTHROPIC_API_KEY` | no | The farm assistant. Without it the assistant says it is unavailable. |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | no | Card payments; both or neither. Test mode for the demo (`sk_test_...`, `whsec_...`; owner decision 2026-12-29); a test key gives a warning (no real payments). No publishable key: the app uses Stripe's hosted page. |
| `ALPHAGEO_GATEWAY_ORIGIN`, `ALPHAGEO_HARVEST_TOKEN` | no | The AlphaGeo gateway (`https://host`, no path) and its token; both or neither. Without them the features that relay to it answer "not available". |
| `HEALTH_TOKEN` | no | At least 16 characters. A monitor sending it as `X-Health-Token` sees why `/readyz` says 503. |
| `MINIO_ENDPOINT`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` | no | The file store for field uploads, all three or none. Owner decision 2026-12-29: the gateway machine's MinIO, `MINIO_ENDPOINT=minio` (its Docker service name, reached through `compose.gateway-host.yml`; see "Next to the AlphaGeo gateway"), with a MinIO user of Report.Farm's own. Otherwise a full host name. With an endpoint the API refuses to start without the keys (otherwise the client would fall back to the development login), and `/readyz` needs the store to answer. |
| `MINIO_PORT`, `MINIO_SSL`, `MINIO_FIELD_BUCKET` | no | Its port (default 443; `9000` for the gateway's MinIO), `true`/`false` for https (default `true`; `false` for the gateway's MinIO, whose traffic never leaves the machine), and the bucket (default `report-farm-field-uploads`, made on first use). |
| `NOMINATIM_URL` | no | Find my farm's address lookup: `http://nominatim:8080` once the geocoder is imported (see "Address lookup"). Unset, address search says it is not set up. The check refuses OpenStreetMap's public server here. |
| `NOMINATIM_PBF_URL`, `NOMINATIM_REPLICATION_URL` | with the geocoder | The Geofabrik extract to import and its daily changes. Owner decision 2026-12-29: US Midwest, `https://download.geofabrik.de/north-america/us-midwest/us-midwest-latest.osm.pbf` and `https://download.geofabrik.de/north-america/us-midwest/updates`. The PBF is required when `NOMINATIM_URL` is `http://nominatim:8080`. |
| `NOMINATIM_DB_PASSWORD` | with the geocoder | The geocoder's own database password (16+ characters, no quotes or backslashes). The image's default is published, so the check refuses it. |
| `NOMINATIM_US_EXTRAS` | no | `true` also imports US address points (TIGER) and postcodes: better rural US addresses, a bigger and longer import. Default `false`. |
| `NOMINATIM_SHM_SIZE`, `NOMINATIM_MEMORY_LIMIT` | no | The geocoder's shared memory (default `1g`) and the most memory it may use (default `6g`, so an import cannot starve web and Postgres). `2g` and `12g` for the US Midwest; more for the whole US. |
| `EOX_TILE_CACHE_MAX_MB`, `EOX_TILE_FETCH_PER_SEC`, `EOX_TILE_FETCH_CONCURRENCY` | no | The EOX satellite tile cache (switched off until the owner turns it on; `docs/core/eox-tile-cache.md`): its size cap in MB (default 2048; oldest tiles deleted past it), and how many tile requests to EOX may start each second (default 4, 1 to 20) and run at once (default 2, 1 to 8). The check refuses a value outside those ranges, because the app would quietly use the default. **Both limits are per web process**: each process has its own gate, so N processes ask EOX up to N times as much. With more than one, set each to the total you want divided by N (rounded down, at least 1). The stack runs one web process. |
| `CSP_MODE` | no | `enforce` (the default on a server, owner decision 2026-12-29) or `report`: how the screens (sent by Caddy) and the API send the Content Security Policy. `enforce`: browsers block what it does not allow. `report`: browsers only report it (in their own console; there is no report collector), the way back while a broken page is fixed; the check notes it. Unset or empty means `enforce` in compose, in the Caddyfile and in the API on a server; development and tests stay on `report`. The check, the API and Caddy each refuse any other word. Decision 9. |

Set by `compose.yml` itself, not in `.env`: `NODE_ENV=production`, `APP_ORIGIN`, `CORS_ORIGIN` and `PUBLIC_BASE_URL` (all `https://APP_DOMAIN`), `OIDC_ISSUER_URL` (`https://AUTH_DOMAIN/realms/report-farm`), `OIDC_CLIENT_ID=report-farm`, `TRUST_PROXY=1` (Caddy replaces any `X-Forwarded-For` a client sends), `RWR_VERTICAL=farm`, `MIGRATE_ON_BOOT=0`, `EOX_TILE_CACHE_DIR=/srv/eox-tiles` (the `eox_tiles` volume, mounted on web; it keeps cached tiles across restarts and new images), the database logins, and the switches that keep background jobs on the worker. RWR's leak-detection feeds, demo sign-in and the pilot access gate are switched off.

### Every setting, and the start-up check

`app/api/v1/lib/settings-catalogue.mjs` lists every environment variable read in `app/api`, `app/scripts` and `app/services`, each marked `required`, `wanted`, `optional`, `stack` (set by compose or the image), `dev` (development, tests, local scripts) or `ops` (the backup tool), with whether it is a secret. `app/.env.example` names every one of them (`tests/unit/settings-catalogue.test.mjs` keeps the three in step).

The API refuses to start, naming the settings and never their values, when:

- `NODE_ENV=production` and any required setting is missing or blank: `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `APP_ORIGIN`, `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `JWT_SECRET`, `RWR_LOCAL_KEK`; or `MINIO_ENDPOINT` is set without both keys (`requiredProblems`, in the catalogue file);
- outside development (anything but `NODE_ENV=development` or `test`): sign-in is not configured, an origin is not https, a development-only setting is set (`ALLOW_DEV_LOGIN`, `DEMO_PORTFOLIO`, `FARM_FEATURES_ONLY`, …), `CORS_ORIGIN` is `*` or a list, or the product is not `farm` (`api/v1/lib/hardening.mjs`, `docs/core/boot-hardening.md`).

Wanted-but-missing settings (`RESEND_API_KEY`, `STRIPE_SECRET_KEY`, `TRIAL_CARD_SECRET`, Turnstile, `NWS_CONTACT`, `WEBHOOKS_SECRET_KEY`, `NOMINATIM_URL`, `EOX_TILE_CACHE_DIR`) are logged as warnings saying what does not work. The EOX tile cache also checks its folder itself, the first time a map asks for it: if the folder cannot be written (no volume, so the default lies inside the read-only code), the cache stays off, maps keep loading EOX directly, the log says `[eox-tiles] EOX_TILE_CACHE_DIR (...) cannot be written to`, and the status route answers `cache_folder_refused`. It never stops the server, because the cache is a switch the owner may never turn on. The API also refuses to start when `NOMINATIM_URL` is not an http(s) address, or (outside development) is OpenStreetMap's public server, and `NOMINATIM_PUBLIC_FALLBACK` is a development-only setting (`api/v1/farm/geocoder.mjs`).

## First deploy: from an empty Ubuntu server to a running demo

Run as a user with `sudo`. Commands below are for the server unless they say otherwise.

1. **Server basics.** `sudo apt update && sudo apt -y upgrade`, set the time zone to UTC (`sudo timedatectl set-timezone UTC`), create a non-root user with your SSH key, turn off SSH password sign-in, and open only 22, 80 and 443 (TCP) and 443 (UDP, HTTP/3): `sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443 && sudo ufw enable`. Docker publishes ports past ufw's rules, which is why compose publishes only 80, 443 and Keycloak's console on `127.0.0.1`.
2. **Docker.** Install Docker Engine and the compose plugin from Docker's own apt repository (docs.docker.com, "Install Docker Engine on Ubuntu"), then `docker compose version`. Install Node 18 or later for the settings check, and `git`.
3. **DNS.** Create A records (and AAAA if the server has IPv6) for `APP_DOMAIN` and `AUTH_DOMAIN` pointing at the server. Wait until `dig +short APP_DOMAIN` answers the server's address: Caddy asks Let's Encrypt for both certificates on first start, and repeated failures are rate-limited.
4. **The code.** `sudo mkdir -p /opt/report-farm && sudo chown $USER /opt/report-farm && git clone <repository> /opt/report-farm && cd /opt/report-farm && git checkout <release tag or commit>`. All later commands run from `/opt/report-farm`.
5. **Settings.** `cp deploy/production.env.example deploy/.env && chmod 600 deploy/.env`, fill it in (secrets with `openssl rand -base64 33`; `RWR_LOCAL_KEK` with `openssl rand -base64 32`), then `node deploy/check-settings.mjs deploy/.env` until it says the settings are complete. Copy the secrets to the password manager now.
6. **Build.** `docker compose -f deploy/compose.yml build`. This makes `report-farm-app:<version>` (API, workers, migrator) and `report-farm-site:<version>` (Caddy with the built screens).
7. **Start.** `docker compose -f deploy/compose.yml up -d` (on the AlphaGeo gateway machine: first read "Next to the AlphaGeo gateway", then add `-f deploy/compose.gateway-host.yml` to this and every later `docker compose` command). On this first start:
   - Postgres creates the logins and databases (`deploy/postgres/initdb/10-report-farm.sh` runs `bootstrap.sql`);
   - **migrate** applies every migration as `farm_owner`, then **db-setup** grants `farm_api` its rights and suspends the development customers;
   - **Keycloak imports the realm** from `app/infra/auth/realm/report-farm.json` (`--import-realm`, first start only: later changes to that file are not imported; make them in the console, or drop and re-import the realm on a server with no real accounts), with the theme from `app/infra/auth/theme/report-farm`;
   - Caddy gets the certificates.
8. **Check.** `docker compose -f deploy/compose.yml ps`: `migrate` and `db-setup` "exited (0)", the rest "healthy" or "running". If one failed: `docker compose -f deploy/compose.yml logs migrate` (or `web`, `keycloak`, `proxy`). Then `curl -fsS https://APP_DOMAIN/api/v1/readyz` should answer `{"ok":true}`, and `https://APP_DOMAIN/login.html` should send you to `https://AUTH_DOMAIN/realms/report-farm/...`.
9. **Keycloak admin.** From your own computer: `ssh -L 8290:127.0.0.1:8290 <server>`, then open `http://localhost:8290/admin/`. Sign in as `admin` with `KEYCLOAK_ADMIN_PASSWORD`, change that password, turn on two-step sign-in for administrators, and send a test email from the report-farm realm's email settings. (Not yet tried: Keycloak may send the admin sign-in to `https://AUTH_DOMAIN/realms/master`, which the proxy answers with 404. If so, adjust `KC_HOSTNAME_ADMIN` in `compose.yml` to the tunnel address.)
10. **The first staff member.** An account for Report.Farm itself, once, as the owner login:

    ```
    docker compose -f deploy/compose.yml exec postgres psql -U farm_owner -d farm \
      -c "INSERT INTO iam.tenant (slug, display_name) VALUES ('report-farm', 'Report.Farm') ON CONFLICT DO NOTHING"
    docker compose -f deploy/compose.yml exec -e FARM_SCRIPT_ALLOW_REMOTE_DB=1 web node scripts/grant-access.mjs \
      --customer report-farm --email you@your-domain --name "Your Name" --role platform-admin
    ```

    `FARM_SCRIPT_ALLOW_REMOTE_DB=1` is needed because the script refuses a database not on its own machine unless told otherwise (`docs/core/scripts-safety.md`); here it is the stack's `postgres`. The person gets an email to choose a password. The first person of each customer is added the same way with `--role owner`.
11. **Switches.** In a new database every feature, scan and report is off. Sign in as the staff member and switch each one on from `/tenants.html?view=platform` when it is ready (`docs/12_CATALOGUE_AND_SWITCHES.md`). Dependencies are enforced there: for example `zone-rules` before `change-alerts`, `scan.weather` before `weather-alerts`. Turn on only what the demo shows.
12. **Demo data.** Either add a demo customer with `grant-access` and draw its farms, or load the public reference demo (next section, owner decision first).
13. **Backups.** Run `sudo deploy/backup.sh` once by hand and check the files (see "Backups and restore"), then decide on scheduling.
14. **Monitoring.** Point an outside uptime check at `https://APP_DOMAIN/api/v1/readyz` (with `X-Health-Token` if the monitor can send headers) and at `https://AUTH_DOMAIN/realms/report-farm/.well-known/openid-configuration`.

## Road directions and road lines (OSRM, Overpass)

The field directions map and the staff 2D map's road-line fallback ask our API, never the public servers, whose policies forbid commercial use (`docs/core/map-tile-terms.md`, 2026-12-29): `GET /api/v1/field/route?from=&to=` and `GET /api/v1/gis/osm-roads?bbox=` (`api/v1/lib/osm-services.mjs`). Each account may make 30 a minute; answers are kept 30 minutes.

| Where | Requests go to |
|---|---|
| `OSRM_URL` / `OVERPASS_URL` set | that server (OSRM: the base, such as `http://osrm:5000`; Overpass: the base ending `/api`) |
| production, unset | nowhere: 503 with a sentence. Directions draw a straight line and say why; the pipe layer shows recorded pipes only |
| development, unset | the public servers, one request a second for the whole app (Overpass at most 2,000 a day) |

A public server's address in either setting stops a non-development server from starting. Neither service is in `deploy/compose.yml`: both screens are inherited (field technicians, staff), and no Report.Farm team role reaches them.

## Address lookup (our own Nominatim)

Find my farm turns a typed address, or a dropped pin, into a starting outline. **Owner decision (2026-12-28): we run our own [Nominatim](https://nominatim.org) instead of OpenStreetMap's public server**, whose policy allows one request a second for the whole app and can withdraw access. The browser never calls a geocoder: it asks `GET /api/v1/farm/geo/search?q=` and `GET /api/v1/farm/geo/reverse?lat=&lon=` (`api/v1/farm/geocoder.mjs`), signed in, for people who may set up a farm, and behind the `auto-trace` switch like the rest of Find my farm. The API checks the input, allows each account `NOMINATIM_PER_MINUTE` lookups a minute (30), keeps answers 10 minutes per account, and passes on only the query: no visitor address, cookie or sign-in reaches the geocoder.

| Where | Lookups go to |
|---|---|
| `NOMINATIM_URL` set | that server (in the stack: `http://nominatim:8080`) |
| production, `NOMINATIM_URL` unset | nowhere: `503 geocoder_unconfigured`, and the screen says "Address search isn't set up on this server yet"; a dropped pin gives a square to trace from, and drawing or importing still works |
| development only, `NOMINATIM_PUBLIC_FALLBACK=1` | the public server, one request a second for the whole app, with `NOMINATIM_CONTACT` in the User-Agent (empty in the repository; the API warns at start until it is set) |

**The service.** `nominatim` in `deploy/compose.yml` uses `mediagis/nominatim:5.3.3-2026-10-26T11-48` (Nominatim 5.3.3, an exact dated build from [Docker Hub](https://hub.docker.com/r/mediagis/nominatim/tags); settings from the image's [howto](https://github.com/mediagis/nominatim-docker/blob/master/howto.md)). It runs only with `--profile geocoder`, on the "geo" network with web, publishes no port, keeps its database in the `nominatim_data` volume (`/var/lib/postgresql/16/main`), and its health check asks `/status`. Its Postgres memory is set for one state (shared buffers 1 GB, maintenance memory 2 GB, cache 4 GB) under `NOMINATIM_MEMORY_LIMIT` (6 GB).

**Sizes.** The extract sizes are Geofabrik's on 2026-12-28. The planet figures are Nominatim's own [installation guide](https://nominatim.org/release-docs/latest/admin/Installation/). The rest are **estimates, not measured**: the database is scaled at about 12 times the extract (the planet ratio), and the times are guesses for NVMe disks. Measure the first import.

| Region | Extract (`.osm.pbf`) | Database on disk | Memory for the import | Import time | Server for the whole stack |
|---|---|---|---|---|---|
| One farm state (Iowa 129 MB, Kansas 113 MB, Nebraska 97 MB, North Dakota 123 MB, Illinois 351 MB) | 0.1 to 0.4 GB | about 2 to 5 GB (estimate) | 4 to 6 GB (the default limit) | about 15 minutes to 2 hours (estimate) | 4 CPU, **16 GB**, 120 GB disk |
| **US Midwest** (owner decision 2026-12-29; `north-america/us-midwest/us-midwest-latest.osm.pbf`) | 2.4 GB (2,566,806,681 bytes on 2026-12-29) | about 30 to 40 GB (estimate); keep **60 GB free** for the database, the downloaded extract and growth from the daily changes | about 12 GB: osm2pgsql needs 2 GB plus a node cache about the size of the extract, beside Postgres's shared buffers and maintenance memory (Nominatim's import notes); `NOMINATIM_MEMORY_LIMIT=12g`, `NOMINATIM_SHM_SIZE=2g` | about 2 to 6 hours (estimate) | the gateway machine: check it has the memory and disk free beside the gateway ("Next to the AlphaGeo gateway") |
| Whole US (`us-latest.osm.pbf`) | 11.5 GB | about 150 to 250 GB (estimate), more with `NOMINATIM_US_EXTRAS` | 32 GB or more; mount a flatnode volume (below) | about 12 to 24 hours (estimate) | 8+ CPU, **64 GB**, 500 GB NVMe |
| Planet | not checked | at least 1 TB, growing (Nominatim) | 64 GB minimum, 128 GB strongly recommended (Nominatim) | about 2.5 days on NVMe, 4 to 5 days on ordinary SSDs (Nominatim) | not on this server: a machine of its own |

The base stack alone needs 8 GB (see "What the owner must provide"); a state geocoder adds about 6 GB of memory while importing and less after. For the whole US, raise `NOMINATIM_MEMORY_LIMIT` (e.g. `40g`) and `NOMINATIM_SHM_SIZE` (the image advises about half the memory for big imports), raise the four `POSTGRES_*` values in `compose.yml`, and add `- nominatim_flatnode:/nominatim/flatnode` under its volumes (and `nominatim_flatnode:` under `volumes:`): the image then uses a flatnode file, which it advises for imports this size. If the import stops with exit code 137, it ran out of memory: raise the limit (not tried here: the import tool sizes its cache from the memory it sees, which may be the host's rather than the limit).

**The Midwest extract** (checked 2026-12-29). Geofabrik moved its regional files into a folder per region: `https://download.geofabrik.de/north-america/us-midwest/us-midwest-latest.osm.pbf` (a redirect to that day's dated file, 2.4 GB) and `https://download.geofabrik.de/north-america/us-midwest/updates` (its `state.txt` answered, sequence 5017 of 2026-12-28). The old addresses (`…/north-america/us-midwest-latest.osm.pbf`, `…/us-midwest-updates`) answer only with a permanent redirect, so the example file uses the new ones. Geofabrik's Midwest is the Census Bureau's Midwest region (Illinois, Indiana, Iowa, Kansas, Michigan, Minnesota, Missouri, Nebraska, North Dakota, Ohio, South Dakota, Wisconsin): **not read from Geofabrik's page**, which did not load; its outline is `us-midwest.poly` in the same folder. Farms outside those states get no address answer (a dropped pin and drawing still work). With the extract this size, think twice before `NOMINATIM_US_EXTRAS=true`: TIGER covers the whole country and makes the import much bigger.

**Import** (after "First deploy"; the app keeps working meanwhile):

1. In `deploy/.env`: `NOMINATIM_PBF_URL` and `NOMINATIM_REPLICATION_URL` (the Midwest addresses above, already in the example file), `NOMINATIM_SHM_SIZE=2g` and `NOMINATIM_MEMORY_LIMIT=12g`, `NOMINATIM_DB_PASSWORD` (`openssl rand -base64 33`), and leave `NOMINATIM_URL` empty for now (the example file has it set: empty it until the import is done). `node deploy/check-settings.mjs deploy/.env`.
2. `docker compose -f deploy/compose.yml --profile geocoder up -d nominatim`, then `docker compose -f deploy/compose.yml logs -f nominatim` until the import finishes and the server starts.
3. `docker compose -f deploy/compose.yml exec nominatim curl -fsS 'http://127.0.0.1:8080/search?q=Ames&format=jsonv2&limit=1'` should answer a place (Ames, Iowa is in the Midwest extract).
4. Set `NOMINATIM_URL=http://nominatim:8080`, check the settings again, and `docker compose -f deploy/compose.yml --profile geocoder up -d`. From then on pass `--profile geocoder` on every `up`.
5. Sign in, open Find my farm, type an address in the imported region.

**Updates.** With `NOMINATIM_REPLICATION_URL` set the service applies Geofabrik's daily changes by itself (`UPDATE_MODE=continuous`). Another region, or a new major Nominatim version, means a fresh import: `docker compose -f deploy/compose.yml --profile geocoder rm -sf nominatim`, `docker volume rm report-farm_nominatim_data`, change the settings or the pinned tag, and start it again; address search answers "not answering" until it is back. The geocoder's database is not backed up: it is rebuilt from OpenStreetMap.

**The address rule (owner, 2026-12-29).** Address data is used only inside the area the account is set up for, and none outside it. The account's area is its farms' outlines (or scan boxes, for a farm with no outline yet), its parcels, its zones and its drawn sourcing regions, read as the signed-in person, so someone limited to one supplier gets only that supplier's land (`api/v1/farm/account-area.mjs`). Sign-up records no area, so a new account has none until its first farm is saved. Only people who may set up a farm (`farm.profile.write` or `farm:onboard`: owners and managers) may look up at all.

- **A pin** outside the area is never sent to the geocoder. An answer that names a place outside it is dropped. Both come back as `place: null, withheld: "outside_account_area"`, and the screen makes a square at the pin to trace from.
- **A typed address** sets up a farm, so the search still answers with where the place is (point, box or outline). Its address text (`display_name`) is included only when the place is inside the area; otherwise it is removed (`withheld: "address_outside_account_area"`). The screen then says "Located your farm" without an address.
- **A parcel lookup through AlphaGeo** (`/farm/gw/parcel`, `/farm/gw/parcel-by-address`) keeps the parcel's outline. Every address field in the answer (`addressAtPoint`, `twinSeed.config.address`, a site address, FEMA's `PROP_*`, …) is removed unless the pin and the parcel's middle are inside the area (`address_withheld: true`). An answer that cannot be read, and so cannot be cleaned, is answered "not answering".
- The rule is applied after the 10-minute cache too, so a kept answer follows the area as it is now. A failed area check counts as outside.

Tests: `tests/unit/account-area.test.mjs`, `tests/unit/geocoder.test.mjs` ("the address rule"), `tests/integration/address-rule.test.mjs`. Notes: `docs/core/privacy-draft.md`, "Addresses: only inside the account's area".

**Credit and privacy.** Answers are OpenStreetMap data, so Find my farm still shows "© OpenStreetMap contributors" with an outline from it (`docs/core/data-credits.md`). What people type now stays on our server (`docs/core/privacy-draft.md`).

## Next to the AlphaGeo gateway (owner decision 2026-12-29)

The demo runs on the same machine as the AlphaGeo gateway. What was checked, from the files in this repository and the gateway's own repository (`D:\Projects\alphageoserver`), **not on the machine**: the newest picture of the machine is the gateway's disaster-recovery inventory captured on 2026-10-22 (`dr_rebuild_pack_20261022/inventory/d03_raw/`). Things may have changed since.

| What this stack needs | What the gateway machine had on 2026-10-22 | Clash? |
|---|---|---|
| Ports **80 and 443** on all addresses (proxy: certificates, screens, sign-in) | `alphageo-caddy` publishes `0.0.0.0:443`; `alphageo-public-api` (nginx) publishes `0.0.0.0:80`. The gateway's repository also stages a Caddy on 80 and 443 (`phases/phase50_reverse_proxy/tls/`) | **Yes, both.** See "If 80 and 443 are taken" below |
| `127.0.0.1:8290` (Keycloak's admin console, for the SSH tunnel) | nothing on 8290 found | no |
| Nothing else published (Postgres, web, worker, Nominatim publish no port) | the gateway's services on `127.0.0.1` (MinIO 9000 and 9001, its reverse proxy 8080, monitoring 3000, 3100, 9090, 9100, 9121, 9187; cAdvisor also asks for 8080) | no (theirs, not ours: their reverse proxy and cAdvisor both ask for `127.0.0.1:8080`) |
| Docker network `edge` on the fixed subnet `172.30.10.0/24` (web .10, worker .11, used by the Caddyfile's Keycloak rule) | gateway networks on `172.18.0.0/16` to `172.28.0.0/16` | no, if nothing took `172.30.x` since. If it clashes, change the subnet in the three places `compose.yml` names |
| Networks `data`, `geo` (Docker picks their subnets) | Docker's pool | no |
| Container, volume and network names: compose project `report-farm`, so everything is `report-farm-…` | the gateway's fixed names `alphageo-…`, `minio`, `postgis`, … | no |
| Its own Postgres (in the stack, no port) | the gateway's `postgis` (its own) | no: two separate databases; ours is not the gateway's |
| Memory and disk: the stack about 8 GB, the Midwest geocoder about 12 GB while importing and 60 GB of disk | not measured here (the gateway runs its own Postgres, Neo4j, Redis, MinIO, Ollama and about 30 workers) | **check** with `free -g` and `df -h` before importing |

### Resource request for the gateway owner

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
above is part of this request.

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
bucket only (policy above), not MinIO's root login; web and worker join MinIO's Docker network
(`minio_default` on 2026-10-22, to confirm); no new port, no TLS (traffic stays on the
machine); the backup reads the bucket through `127.0.0.1:9000` with the MinIO client `mc`.
Expected volume: small (megabytes) for the demo.

**The caps and zpool file** (proposed, written and checked with `docker compose config` on
2026-12-29, not added to the repository, not started). Make the datasets first, for example
`zfs create -p zpool_archive/report-farm/pgdata` (and `uploads`, `eox_tiles`, `caddy_data`,
`nominatim_data`, `backups`), with the coordinator's agreement on names. Save as
`deploy/compose.zpool.yml` and add `-f deploy/compose.zpool.yml` to every command:

```yaml
services:
  postgres: { mem_limit: 4g }
  web: { mem_limit: 2g }
  worker: { mem_limit: 3g }
  keycloak: { mem_limit: 1536m }
  proxy: { mem_limit: 256m }
  nominatim: { cpus: 4 }
volumes:
  pgdata: { driver: local, driver_opts: { type: none, o: bind, device: /zpool_archive/report-farm/pgdata } }
  uploads: { driver: local, driver_opts: { type: none, o: bind, device: /zpool_archive/report-farm/uploads } }
  eox_tiles: { driver: local, driver_opts: { type: none, o: bind, device: /zpool_archive/report-farm/eox_tiles } }
  caddy_data: { driver: local, driver_opts: { type: none, o: bind, device: /zpool_archive/report-farm/caddy_data } }
  nominatim_data: { driver: local, driver_opts: { type: none, o: bind, device: /zpool_archive/report-farm/nominatim_data } }
```

Not tried: the caps under load (a cap that is too low stops the service with exit code 137),
Keycloak's Java memory under a 1.5 GB cap, and the folder owners the images expect on bind
mounts (Postgres needs its folder owned by its user inside the container; the image sets it on
first start of an empty folder, not checked on ZFS). The pool name `zpool_archive` is taken from
the gateway's MinIO mount in the 2026-10-22 inventory.

**What the owner checks on the machine before the first start:**

Once the coordinator has confirmed (never before):

1. `sudo ss -ltnp '( sport = :80 or sport = :443 or sport = :8290 )'` and `docker ps --format '{{.Names}}\t{{.Ports}}'`: who holds 80, 443 and 8290 today.
2. `docker network ls` and `docker network inspect $(docker network ls -q) --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}}{{end}}'`: that no network uses `172.30.10.0/24`, and the exact name of MinIO's network (`minio_default` on 2026-10-22; `deploy/compose.gateway-host.yml` names it).
3. `free -g`, `df -h /var/lib/docker`: room for this stack and the geocoder.
4. The gateway's allow-list: this stack calls the gateway at `ALPHAGEO_GATEWAY_ORIGIN` like any other client.

**Field uploads to the gateway's MinIO.** MinIO publishes only on `127.0.0.1:9000` and speaks plain http inside Docker, so web cannot reach it by a public name. `deploy/compose.gateway-host.yml` puts web and worker on MinIO's Docker network instead; then `MINIO_ENDPOINT=minio`, `MINIO_PORT=9000`, `MINIO_SSL=false` (the example file has these), and the traffic never leaves the machine. Start every time with both files:

```
docker compose -f deploy/compose.yml -f deploy/compose.gateway-host.yml up -d
```

Give Report.Farm its own MinIO user, never MinIO's root login, limited to its bucket. With MinIO's client on the machine, signed in to it as an administrator (`mc alias set gw http://127.0.0.1:9000 <root user> <root password>`):

```
mc mb gw/report-farm-field-uploads
cat > /tmp/rf-policy.json <<'JSON'
{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:GetBucketLocation","s3:ListBucket"],"Resource":["arn:aws:s3:::report-farm-field-uploads"]},{"Effect":"Allow","Action":["s3:GetObject","s3:PutObject","s3:DeleteObject"],"Resource":["arn:aws:s3:::report-farm-field-uploads/*"]}]}
JSON
mc admin policy create gw report-farm /tmp/rf-policy.json
mc admin user add gw <MINIO_ACCESS_KEY> <MINIO_SECRET_KEY>
mc admin policy attach gw report-farm --user <MINIO_ACCESS_KEY>
```

Make the bucket first, as above: the app makes it on first use only if its user may, and this policy does not allow that. `deploy/backup.sh` mirrors the bucket through `127.0.0.1:9000` (a one-word endpoint means this machine). Not tried: the policy, and the app's uploads with it. The check notes that `minio` needs the second compose file.

**If 80 and 443 are taken** (they were on 2026-10-22). Only one program can hold each port, and Caddy needs both for its certificates. Choose one:

- **A. One Caddy fronts both (recommended).** Ours takes 80 and 443 and also serves the gateway's public name(s); the gateway's `alphageo-caddy` and `alphageo-public-api` stop publishing 80 and 443. This changes the gateway, so it is the gateway owner's decision, made together, with a short outage while the ports move. Ours joins the gateway's network and passes the gateway's name on to it. Two files beside `compose.yml` (written and checked with `docker compose config` on 2026-12-29, not added to the repository, not started):

  `deploy/compose.gateway-front.yml`:
  ```yaml
  services:
    proxy:
      command: ["caddy", "run", "--config", "/etc/caddy/Caddyfile.front", "--adapter", "caddyfile"]
      environment:
        ALPHAGEO_GATEWAY_DOMAIN: ${ALPHAGEO_GATEWAY_DOMAIN:?the gateway's public host name}
      volumes:
        - ./Caddyfile.front:/etc/caddy/Caddyfile.front:ro
      networks:
        gateway: {}
        edge:
          aliases:
            - ${APP_DOMAIN}
            - ${AUTH_DOMAIN}
            # web and worker reach the gateway through this proxy, inside the machine.
            - ${ALPHAGEO_GATEWAY_DOMAIN}
  networks:
    gateway:
      external: true
      name: alphageo-api-gateway_default
  ```

  `deploy/Caddyfile.front`:
  ```
  import /etc/caddy/Caddyfile

  {$ALPHAGEO_GATEWAY_DOMAIN} {
  	encode
  	# Copy here whatever the gateway's own Caddyfile does today (it is not in either
  	# repository). The gateway's SSE-safe nginx listens on 8080 on that network:
  	reverse_proxy alphageo-reverse-proxy:8080
  }
  ```

  Start with `docker compose -f deploy/compose.yml -f deploy/compose.gateway-host.yml -f deploy/compose.gateway-front.yml up -d`, and set `ALPHAGEO_GATEWAY_ORIGIN=https://<that name>`. `ALPHAGEO_GATEWAY_DOMAIN` is not a setting the check knows, so it notes it as unknown. The gateway's plain-http service on port 80 (`alphageo-public-api`, with a password file) would need a home of its own (a name behind this Caddy, or another port). Not checked: Caddy reading `Caddyfile.front` (`caddy validate` needs a container, not started here), and what the gateway's Caddyfile holds.
- **B. The gateway's Caddy fronts both.** Its Caddyfile gets `app.<domain>` and `auth.<domain>`, passed to our proxy on other ports. Not recommended: our Caddyfile then has to give up its own certificates and its rules on who may reach Keycloak's user API depend on addresses that change behind a second proxy. Needs Caddyfile changes not made here.
- **C. Another machine** for Report.Farm, as `docs/06_DECISIONS.md` D4 allows (remote over TLS).

## The hosted demo (owner decision needed first)

The approved demo portfolio (seven demo accounts, 14 public reference farms, `docs/core/demo-portfolio.md`) was decided as **"runs on this machine only"**, and the code enforces that: `DEMO_PORTFOLIO` is refused outside development, the loader writes only to a database on `localhost`, and without the switch the staff "Switch demo plan" menu is not drawn. The pilot decisions also say farms are approached only once a hosted demo exists, so the owner has to choose before any of this is hosted:

- **A. Restore the prepared demo database on the server** (fastest; no code change). The farms, readings and "Public reference property, not a customer" banners come along; the banner is not behind the switch. Staff reach the demo accounts with the ordinary staff switch; the per-plan menu stays off. What else comes along: the development customers (suspended by db-setup), the demo database's switched-on capabilities (review every one on the control page), and queued emails to `.invalid` addresses (deleted below before the worker starts).
- **B. Allow the switch on a named demo server** (a code change to `hardening.mjs` and `scripts/demo/target.mjs`, with its own review), then run the loader there.

For A, on the development machine (the demo database is `farm_demo_test` on port 5444). Leave FEMA's building rows out (13 GB of the 13.9 GB; `docs/core/hosted-demo-plan.md`, "Data size", for copying the states the demo needs). Without them the dump was **7.3 MB** (measured 2026-12-29):

```
docker exec farm-postgis pg_dump -U farm -d farm_demo_test -Fc --no-owner --no-acl \
  --exclude-table-data='platform.fema_structure*' -f /tmp/farm-demo.dump
docker cp farm-postgis:/tmp/farm-demo.dump . && docker exec farm-postgis rm /tmp/farm-demo.dump
scp farm-demo.dump <server>:/opt/report-farm/
```

On the server, on a stack started once as in "First deploy" (steps 1 to 8) and **before anyone uses it** (this replaces the whole farm database):

```
docker compose -f deploy/compose.yml stop proxy web worker
docker compose -f deploy/compose.yml exec -T postgres pg_restore -U farm_owner -d farm --clean --if-exists --no-owner --no-acl < farm-demo.dump
docker compose -f deploy/compose.yml exec postgres psql -U farm_owner -d farm \
  -c "DELETE FROM email.outbox WHERE status IN ('queued','sending')"
docker compose -f deploy/compose.yml exec -T postgres \
  psql -U farm_owner -d farm -v target=farm -f - < deploy/demo-cleanup.sql
docker compose -f deploy/compose.yml up -d
```

`deploy/demo-cleanup.sql` makes the copy fit for a public server, in one transaction, and prints what it changed (run it again: a second run changes nothing). It refuses to run unless `-v target=` names the database it is connected to, and always refuses `farm_demo_test`. What it does, each step explained in the file:

1. The 26 seeded people at `@….demo` and `@….local` (14 of them `platform:admin`, including `admin@demo-plan-*.demo` in every demo account, which db-setup leaves active): made inactive, `platform:admin` removed, any sign-in link and session ended. The demo accounts' own people (`…@demo-plan-….demo-portfolio.invalid`) are kept.
2. Alert emails switched off for every address under `.invalid`, `.demo` and `.local` (the demo farms' alerts would otherwise go to Resend and bounce; the alerts still show on screen), and mail still queued to them deleted.
3. The development sales leads: 26 of the 40 deleted. The other 14 stay: development rows in `sales.revenue_record` point at them, and that table is append-only by design. They sit in suspended development customers, so nobody can open them.
4. The capabilities that are on and call outside services, listed with the reason each stays on (the seven on in the demo copy all read free public data, and are what the demo shows). The assistant (paid), webhooks (send to addresses customers type) and the AlphaGeo relay are paused if a copy has them on, and so is anything calling outside that the file has not reviewed (fail closed; switch it back on from the control page if wanted).
5. The trial demo account (`demo-plan-trial`, loaded with a trial ending 2027-01-04): when fewer than 7 days are left, its end moves to 14 days from now (`platform.trial_days()`; `-v trial_days=N` and `-v trial_min_days=N` change both). Run the file again after each restore, and every week or so while the demo is up, or the trial ends and the account turns read-only.

The account notices to the trial account's owner ("trial ends in 3 days") have no per-person switch and need none: the app never hands mail for a domain that can never receive it (`.invalid`, `.test`, `.example`, `.localhost`, `example.com`, `example.net`, `example.org`) to Resend. It skips and logs each such address where every email leaves (`api/v1/email/send.mjs`), and the queue sets the mail aside at once as `undeliverable_recipient`, never retried (ops health lists it as set aside for 7 days). Mail to `.demo` and `.local` is not skipped by the app; step 2 deals with it. Keeping the trial from running low still keeps the account from turning read-only.

`up -d` runs migrate and db-setup again: any newer migrations are applied, `farm_api` gets its grants back and the development customers are suspended. Then do steps 10 and 11 of "First deploy" (the staff account, and checking every switch). Delete `farm-demo.dump` from both machines afterwards. Not tried: whether `pg_restore --clean` as `farm_owner` copes with the PostGIS objects in the dump; if it complains about the extension, restore as `postgres` instead, as in "Backups and restore".

## Upgrades

1. Back up first (`sudo deploy/backup.sh`) and keep the files until the new version has run for a while.
2. `git fetch && git checkout <new release>`. Set a new `REPORT_FARM_VERSION` in `deploy/.env`. Run `node deploy/check-settings.mjs deploy/.env` (a release may add settings).
3. `docker compose -f deploy/compose.yml build`, then `docker compose -f deploy/compose.yml up -d`. Compose runs migrate and db-setup again before replacing web and worker; each does nothing if there is nothing new.
4. `docker compose -f deploy/compose.yml ps`, `curl -fsS https://APP_DOMAIN/api/v1/readyz`, and open the site.

The site is briefly unavailable while web restarts (a few seconds). Keep the previous images: `docker image ls report-farm-app` lists them by version.

## Rollback

Migrations only ever add (`docs/14_BUILDING_FEATURES.md`), so the previous version normally runs on the newer database:

1. Set `REPORT_FARM_VERSION` back to the previous tag in `deploy/.env`, and `git checkout` the previous release (compose mounts the Caddyfile, realm and SQL files from the checkout).
2. `docker compose -f deploy/compose.yml up -d` (no build: the old images are still on the host).

If a migration itself did damage, restore the backup taken before the upgrade (below), then start the previous version. A restore loses everything written since the backup.

## Backups and restore

**Owner decision: backups are kept 35 days** (`BACKUP_KEEP_DAYS`, default 35). With accounts erased 30 days after they lapse or close, a closed account's data is gone from every copy about 65 days after it was closed, as long as backups keep running (`docs/core/backups.md`, "Retention and the 30-day erase promise").

`deploy/backup.sh` (not scheduled) writes into `/var/backups/report-farm` (or the folder given, or `BACKUP_DIR`), readable by root only:

- `farm-<time>.dump` and `keycloak-<time>.dump`: `pg_dump -Fc` inside the postgres container, as `farm_owner` and `keycloak` over its local socket (no password typed), each read back with `pg_restore --list` before it is kept;
- `uploads-<time>.tar.gz`: the `uploads` volume (files kept on the server's own disk);
- `files-<time>/`: the field-upload bucket, when `MINIO_ENDPOINT` is set and the MinIO client `mc` is installed on the host (`mc mirror`); otherwise a note says it was not copied. The store's keys must not contain `@`, `:` or `/`;
- `SHA256SUMS-<time>`.

Not backed up on purpose (owner decision 2026-12-29): **the rows of our copy of FEMA's USA Structures**. The farm dump runs with `--exclude-table-data='platform.fema_structure*'` and `--exclude-table-data-and-children='platform.fema_structure'`, which leaves out the rows of `platform.fema_structure`, every state partition (`fema_structure_ia`, …), a half-loaded `fema_structure_<state>_load` table and `platform.fema_structure_edition`, and keeps every table's definition, grants and indexes. It is public data, the same for every customer, many gigabytes (Texas alone is 12.3 million buildings), and FEMA keeps the originals. The edition table is left out with the rows on purpose: restored with no buildings but with its rows, the panel would say a state is loaded and show none; empty, it says "not read yet", which is true.

Also not backed up: the `eox_tiles` volume (the EOX tile cache, up to `EOX_TILE_CACHE_MAX_MB`): every tile can be fetched from EOX again. It is a volume of its own, never under the uploads folder, so the uploads archive cannot pick it up. The geocoder's database is not backed up either (see "Address lookup").

Then everything of those kinds older than 35 days is deleted. A run that fails stops before pruning, so older copies stay. Run it by hand first (`sudo deploy/backup.sh`, then `ls -l /var/backups/report-farm`). To schedule it later, for example nightly at 02:30: `sudo crontab -e` and add `30 2 * * * /opt/report-farm/deploy/backup.sh >> /var/log/report-farm-backup.log 2>&1`. **Copy the folder off the server** too (to a provider and country the owner chooses): a backup on the same disk does not survive the server. The fuller tool, `app/scripts/ops/backup.mjs` (encrypted off-box copies, manifests, restore drills; `docs/core/backups.md`), also keeps 35 days by default, but needs `pg_dump` 16 and a database connection, which this stack offers only inside its internal network; running it in a container on the "data" network is the next step.

Also keep `deploy/.env` (above all `RWR_LOCAL_KEK`) somewhere safe and separate: a dump without it cannot read stored connection tokens.

Restore (everything written since the backup is lost):

```
cd /opt/report-farm
docker compose -f deploy/compose.yml stop proxy web worker keycloak
B=/var/backups/report-farm; T=<time>
( cd $B && sha256sum -c SHA256SUMS-$T )
docker compose -f deploy/compose.yml exec -T postgres pg_restore -U postgres -d farm --clean --if-exists --single-transaction < $B/farm-$T.dump
docker compose -f deploy/compose.yml exec -T postgres pg_restore -U postgres -d keycloak --clean --if-exists --single-transaction < $B/keycloak-$T.dump
docker compose -f deploy/compose.yml run --rm --no-deps -T --entrypoint sh web -c 'rm -rf /srv/app/uploads/* && tar -C /srv/app/uploads -xzf -' < $B/uploads-$T.tar.gz
```

**Reloading FEMA after a restore.** A restored database has the FEMA tables but no buildings, and each farm's buildings panel says they are not read yet until its state is loaded again. Load the states the customers need, as `farm_owner` against the production database, from a checkout of the same release (Node 18+, and GDAL's `ogr2ogr` or the Python converter; `docs/features/structures.md`, "Loading FEMA's files"):

```
# which states have farms: one row per state code
docker compose -f deploy/compose.yml exec -T postgres psql -U farm_owner -d farm -Atc "SELECT DISTINCT unnest(states) FROM farm.farm_structures ORDER BY 1"
# list what would be downloaded (downloads nothing), then download and load each state
cd app && node scripts/data/load-fema-structures.mjs --state IA --download
FARM_SCRIPT_ALLOW_REMOTE_DB=1 PGHOST=<postgres address> PGPORT=5432 PGDATABASE=farm PGUSER=farm_owner PGPASSWORD=<FARM_OWNER_PASSWORD> \
  node scripts/data/load-fema-structures.mjs --state IA --download --yes --dir /var/tmp/fema
```

Postgres publishes no port, so run the loader where it can reach the database: in a throwaway container on the stack's `data` network built from the app image (`docker compose -f deploy/compose.yml run --rm --no-deps -e FARM_SCRIPT_ALLOW_REMOTE_DB=1 -e PGUSER=farm_owner -e PGPASSWORD=… web node scripts/data/load-fema-structures.mjs …`), or through an SSH tunnel to a temporarily published port. **Not tried**: neither way has been run against the stack, and the image may lack `ogr2ogr` (convert on another machine and load with `--file`). A state is swapped in at once, so customers see the old answer or the new one. Texas took 208 s to convert on the development computer; loading time on the server is not measured.

For the bucket, with `mc` set up as in the script: `mc mirror --overwrite $B/files-$T rfbackup/<bucket>`. Then set `REPORT_FARM_VERSION` to the version that made the backup and `docker compose -f deploy/compose.yml up -d`. The restore runs as the superuser so it can replace objects owned by `farm_owner` and leave the PostGIS extension alone; db-setup gives `farm_api` its grants again on start. Try a restore on a spare server before relying on any of this.

## Outbound access the server needs

The server must reach, over HTTPS: the satellite catalogue and its image store (`earth-search.aws.element84.com` and the Amazon S3 buckets it points to), `api.weather.gov`, USDA (`sdmdataaccess.sc.egov.usda.gov`, `pdi.scinet.usda.gov`), USGS (`prd-tnm.s3.amazonaws.com`, `hydro.nationalmap.gov`), `power.larc.nasa.gov`, `mapservices.weather.noaa.gov`, `hazards.fema.gov`, `usdmdataservices.unl.edu`, Resend, the SMTP server, Let's Encrypt, and when set up Anthropic, Stripe, Cloudflare Turnstile, the file store and the AlphaGeo gateway. Once a year, refreshing FEMA's building files also needs `fema-femadata.s3.amazonaws.com`: `scripts/data/fema-refresh.mjs` lists the bucket and sends HEAD requests to plan, and downloads only with `--download --yes` (or `scripts/data/load-fema-structures.mjs --download --yes`); without GDAL's `ogr2ogr` the zips are converted by `scripts/data/fema-convert.py` (Python with pyogrio, run as `python -E -P`). See `docs/features/structures.md`, "Loading FEMA's files". The app never calls it. The geocoder downloads its extract and changes from `download.geofabrik.de`, and with `NOMINATIM_US_EXTRAS=true` the TIGER and postcode files (their host was not checked; the image's `init.sh` names it). The app itself never calls OpenStreetMap's public Nominatim server. Customers' webhook addresses can be anywhere, so no outbound allow-list is set. This list was taken from the code and may be incomplete: each feature's notes in `docs/features/` name its sources.

## Decisions for the owner

Each has a cautious default already written into the files.

1. **Server and domain**: see "What the owner must provide".
2. **Managed or self-run Postgres.** Default: self-run in the stack, with a volume, no port published. For a managed Postgres: remove the `postgres` service and the `depends_on` entries that name it, point `PGHOST` (and db-setup's `-h`) and Keycloak's `KC_DB_URL` at it, set `PGSSLMODE=verify-full` for the app, and run `bootstrap.sql` yourself. Check first that the provider allows a login with `BYPASSRLS` and the `postgis` extension.
3. **File storage.** Decided 2026-12-29: the MinIO already on the AlphaGeo gateway machine, reached on its Docker network (`deploy/compose.gateway-host.yml`, "Next to the AlphaGeo gateway"), with a user and bucket of Report.Farm's own. The stack still does not run a MinIO of its own (MinIO stopped publishing its free community images in late 2025). Only the inherited field-upload screens use a file store; nothing a farm customer sees does.
4. **Self sign-up.** Default: off (`SELF_SIGNUP=0`). Turning it on needs `SELF_SIGNUP=1`, Turnstile, Stripe and `TRIAL_CARD_SECRET`.
5. **The hosted demo**: A or B in "The hosted demo".
6. **Backups off the server**: where, and who pays.
7. **Source maps** are deleted from the build, so browser error reports point into minified code.
8. **Address lookup region.** Decided 2026-12-29: Geofabrik's US Midwest extract ("Address lookup"). Still open: whether to add the US address points (`NOMINATIM_US_EXTRAS`, default off).
9. **Enforcing the Content Security Policy.** Decided 2026-12-29: **enforced at launch.** A server with `CSP_MODE` unset or empty enforces (compose `${CSP_MODE:-enforce}`, the Caddyfile's `csp_{$CSP_MODE:enforce}`, and the API's own default outside development and tests); development stays on report. The example file says `CSP_MODE=enforce`; `CSP_MODE=report` is the way back while a broken page is fixed, and the check notes it. Before: Every page was checked in a browser on 2026-12-29, in development and in the production build, with no violations, and the maps, HD 3D, the studio, the field app and the Turnstile check were checked working with the policy enforced (`docs/core/boot-hardening.md`, "Browser check"). `CSP_MODE=enforce` then makes browsers refuse anything the policy does not allow, which is what stops injected scripts from loading code or sending data elsewhere. The risk: a host added later (a new map source, a new outside service) that nobody adds to `CSP_POLICY` breaks that part of the page, and with no report collector nobody hears of it. Change both with `CSP_MODE` in `deploy/.env` and `docker compose -f deploy/compose.yml up -d` (the proxy and web restart; no rebuild).

10. **Domains.** Decided 2026-12-29: two names on one domain, `app.<domain>` and `auth.<domain>`. The domain itself is still to be named (placeholders `app.example.com`, `auth.example.com` in the example file, which the check refuses).
11. **Email.** Decided 2026-12-29: Resend for both the app and Keycloak (Keycloak through `smtp.resend.com:587`). See "What the owner must provide", item 3.
12. **Stripe.** Decided 2026-12-29: test keys for the demo, pasted by the owner on the server. See item 4.
13. **FEMA in backups.** Decided 2026-12-29: left out (tables kept, rows not); reloaded after a restore ("Backups and restore").
14. **Where.** Decided 2026-12-29: on the AlphaGeo gateway machine. Open: which of A, B or C in "Next to the AlphaGeo gateway" if 80 and 443 are still taken.

## What has and has not been checked

Checked on the development machine (2026-12-28):

- `vite build` of every page into a temporary folder: it builds, with only the usual large-chunk warnings. `privacy.html` was missing from the build entries and has been added.
- `node scripts/dev/test.mjs "tests/unit/*.test.mjs"`, including `hosting-files.test.mjs` (the settings rules; the Dockerfile's copies and production imports; compose's networks, ports, start order and settings; the Caddyfile routes; the backup script) and `settings-catalogue.test.mjs` (every setting the code reads is catalogued and in `app/.env.example`; the production start-up check).

Checked on the development machine (2026-12-29): **the app image builds** (`docker build -f app/Dockerfile --build-context config=packages/config app`, runtime target): `npm ci`, `vite build`, the readers' Python wheels on Debian bookworm. 2.25 GB on disk, 543 MB compressed. In a throwaway container with no network: Node 24 starts, the readers import `numpy`, `rasterio`, `shapely` and `requests`, `api/`, `dist/`, `scripts/grant-access.mjs`, `scripts/lib/` and `scripts/data/` are there and `scripts/demo/` is not, the code is not writable by the app, `/srv/app/uploads` and `/srv/eox-tiles` are, and `node api/server.mjs` refuses to start without the production settings (and with `DEMO_PORTFOLIO=1`). `deploy/demo-cleanup.sql` was run twice on a throwaway copy of the demo database (without FEMA's rows): the first run made the changes above, the second changed nothing. `docker compose -f deploy/compose.yml config` with a made-up settings file accepts the file.

Checked on the development machine (2026-12-29, later): **the `site` image builds** the way compose defines it (`docker compose -f deploy/compose.yml --env-file <made-up settings> build proxy`; compose calls the service `proxy`, the Dockerfile target `site`): Caddy 2.11.9 on Alpine with the built screens in `/srv/site`. 526 MB on disk, 231 MB compressed; `/srv/site` is 218 MB, of which `media/` (the marketing videos) is 188 MB. In throwaway containers with no network: all 24 pages of the build are there, with no source maps and no `.env` file; `caddy validate` accepts `deploy/Caddyfile` with `CSP_MODE` unset, `report` and `enforce`, and refuses any other word or an empty one; Caddy serving the real Caddyfile on plain-http addresses sends the Content Security Policy report-only (or enforced) on the pages and on `/cesium/` files, and none on `/api/` answers; `/srv/site/cesium/Cesium.js` has neither the eval nor the embedded workers (4.7 MB; `docs/core/boot-hardening.md`, "Cesium"). The Content Security Policy was checked in a browser on every page, in development and in the production build, with no violations (same document, "Browser check").

Checked on the development machine (2026-12-29, wave 21): `docker compose -f deploy/compose.yml --env-file <made-up settings> config` accepts the stack with the new defaults (`CSP_MODE` unset gives `enforce` to web, worker and the proxy), with `-f deploy/compose.gateway-host.yml` added (web and worker on `minio_default`), with `--profile geocoder` and the Midwest settings (`mem_limit` 12 GB, `shm_size` 2 GB), and with the variant A file in "Next to the AlphaGeo gateway". `node deploy/check-settings.mjs` on the made-up file: complete. The Geofabrik Midwest addresses answered (HEAD and `state.txt`). The co-location table is from the gateway's 2026-10-22 inventory, not from the machine.

Not checked: anything on the gateway machine (ports, networks, memory, MinIO's network name, the MinIO policy), Resend's SMTP with Keycloak, Stripe test mode end to end, the FEMA reload against the stack, `backup.sh` with the FEMA options and the gateway's MinIO; that the stack starts, the Nominatim image, its import, sizes and times, its health check and its updates; Keycloak in production mode with this configuration and its admin console through the tunnel, the healthchecks, certificates, networks and fixed addresses, `deploy/backup.sh` and the restore commands, the demo restore, `grant-access` inside the container, and sign-in end to end.
