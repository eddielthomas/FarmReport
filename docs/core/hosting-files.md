# Hosting files

Production image, single-host stack and runbook. Prepared 2026-12-20, **never built or run**: nothing here may start Docker. The runbook for the owner is `docs/15_DEPLOYMENT.md`; this page is for engineers.

## Files

- `app/Dockerfile`: stages `deps`, `prod-deps`, `build` (RWR_VERTICAL=farm, `npm run build`, `*.map` deleted), `readers` (Python venv at `/opt/readers` from both `requirements.txt`), `site` (Caddy + `dist/` at `/srv/site`), `runtime` (default; Node 24 bookworm-slim, tini, user `node`, `PYTHON_BIN=/opt/readers/bin/python`, HEALTHCHECK on `/readyz`). Build context `app/`, named context `config=packages/config`. Layout `/srv/app` + `/srv/packages/config` keeps the API's `../../../packages` import and the readers' `../../../../services` paths working. Code is copied root-owned (no `--chown`); only `/srv/app/uploads` belongs to `node`. Ships `scripts/grant-access.mjs` and the `scripts/lib/` it imports.
- `app/.dockerignore`: secrets, tests, Python tests and caches, `concepts`, `_rwr_legacy`, `newrequirements`, logs.
- `deploy/compose.yml`: project `report-farm`. postgres (PostGIS 16-3.4) -> migrate (as `farm_owner`) -> db-setup (`after-migrate.sql` via psql) -> web + worker (as `farm_api`) -> proxy. Keycloak 26.0 `start --import-realm` on its own database, realm and theme mounted from `app/infra/auth`. Two networks: `edge` (subnet `172.30.10.0/24`; proxy, web `.10`, worker `.11`, keycloak) and `data` (`internal: true`; postgres, migrate, db-setup, web, worker, keycloak). The proxy is not on `data`. `SELF_SIGNUP` defaults to `0`.
- `deploy/Caddyfile`: app host serves `/srv/site`, `/api/*` and `/socket.io/*` to `web:4100`. Auth host serves only `/realms/report-farm*`, `/resources/*` and `/admin/realms/report-farm*`; everything else 404. `/admin/realms/report-farm*` and `/realms/report-farm/clients-registrations*` answer 404 unless the peer is web's or worker's fixed address (`@internal_only`, `remote_ip`, single addresses so the Docker gateway `.1` is never allowed). Paths with `;` or `..` answer 404.
- `deploy/postgres/bootstrap.sql` (+ `initdb/10-report-farm.sh`), `deploy/postgres/after-migrate.sql`.
- `deploy/check-settings.mjs`: pure `checkSettings(env)` and `parseEnvFile(text)`; CLI prints problems and warnings, never values. `parseEnvFile` follows Docker Compose's `.env` rules or refuses where they could differ (inline ` #` in unquoted values, `$` outside single quotes, any backslash, open quotes, text after a closing quote). Secrets: development values, length, fewer than 8 distinct characters (KEK: fewer than 8 distinct bytes), and reuse across all seven passwords plus `WEBHOOKS_SECRET_KEY` and `RWR_LOCAL_KEK` are refused.

## Decisions taken (cautious defaults, easy to change)

- **Node 24**, not 22: CI (`.github/workflows/ci.yml`) and every test run on 24, and 24 is supported longer.
- **One app image** for web and worker; the proxy is a second target of the same Dockerfile built from the same `build` stage, so the screens it serves are exactly the ones in the app image.
- **Background jobs on the worker only.** `SCAN_WORKER` gates scans, history, weather, land and feature workers, but the report scheduler, event dispatch, account eraser and email drain run on every process unless switched off, so web switches them off.
- **Three database logins.** `farm_owner` (owner, CREATEROLE for migration 330), `farm_api` (DML only, BYPASSRLS, member of `farm_app`), `keycloak`. Today the dev API logs in as a superuser; `farm_api` keeps the same reach across customers for workers and staff but cannot change the schema.
- **Demo customers suspended** (not deleted) on every deploy, with a suspension record; their people set `inactive`.
- **Self sign-up off** (`SELF_SIGNUP=0`) unless the owner sets 1; Turnstile keys alone no longer open it.
- **Keycloak admin console** only through `127.0.0.1:8290` (SSH tunnel), using `KC_HOSTNAME_ADMIN`. Its realm user-management API only from web and worker.
- **No MinIO**, no published database port, logs capped at 5 x 10 MB per service.
- **Source maps deleted** from the published screens.
- **Backups by hand** with `pg_dump` through `docker compose exec` (runbook "Backups and restore") until the owner decides how `scripts/ops/backup.mjs` reaches the database.

## Tests

- `node --test tests/unit/hosting-files.test.mjs` (39 tests): settings rules, including Compose-faithful `.env` reading, secret variety and reuse, the sign-up switch, and Turnstile wording that matches `captchaPlan`; Dockerfile copies exist and are not ignored; a walk of every relative import from `api/server.mjs`, `api/v1/db/migrate.mjs` and `scripts/grant-access.mjs` stays inside what the runtime stage copies, and every package they import is a production dependency; runtime code not chowned; every app setting in compose is read by code under `api/` or `packages/config`; compose and the checker agree on names; published ports; networks (postgres only on internal `data`, proxy not on it); worker-only jobs; start order; Keycloak env covers the realm file's placeholders; mounted paths exist; Caddy routes and the `@internal_only` addresses equal web's and worker's fixed addresses; demo slugs equal those seeded by migrations; LF line endings.
- `node scripts/dev/test.mjs tests/integration/hosting-files.test.mjs` (13 tests): on the test server, with its own role and database names (`<db>_owner_test`, `<db>_api_test`, `<db>_hostkc_test`), removed afterwards: bootstrap as superuser, all migrations as the owner, grants twice, `farm_api` cannot create/alter/drop/truncate, a `farm_app` transaction sees only its customer and nothing without one, the API started as `farm_api` serves a customer's farm and 404s another, `after-migrate.sql` twice gives one open suspension per demo customer and leaves others alone, a cookie session made for a demo customer before is signed out after (`/auth/session` says not authenticated), no active demo person is left for the OIDC sign-in query, and the workers' customer-status condition (checked in all six worker files) leaves no demo farm.

The test sends `bootstrap.sql` and `after-migrate.sql` statement by statement through `pg` (emulating `psql`'s `\connect`, `:'var'` and `ON_ERROR_STOP`), not through `psql` or the initdb script. The test server already has a `farm_app` role, so bootstrap's guarded `GRANT farm_app TO farm_owner WITH ADMIN OPTION` runs there; on a fresh server migration 330 creates the role as `farm_owner`. A reviewer ran that path's statements under renamed roles on PostgreSQL 16.4 and they worked; the full fresh-server run was not done.

## Needs from the platform

Listed for the owner in `docs/15_DEPLOYMENT.md` ("Needs from the app before launch"): a switch to skip `runMigrations` at server start; a TLS option for the database connection; `app/contact.html` reading the Turnstile site key from the server (the API side already refuses without the secret in production); the crop and land readers started with a minimal environment instead of every secret; a content security policy. Also noticed, not in the runbook because dev sign-in is off in production: `POST /auth/dev-login` (`api/v1/auth.mjs` `devLogin`) does not check the customer's status, so with `ALLOW_DEV_LOGIN=1` it still signs in to a suspended customer.

## Not verified

Anything that needs Docker: the image build (npm ci, vite build, rasterio/numpy/shapely wheels on bookworm's Python 3.11), Caddyfile parsing (including `remote_ip` and `path_regexp` as written), Keycloak production start, the admin console through `KC_HOSTNAME_ADMIN`, healthchecks, certificates, the two networks, fixed addresses and default route, sign-in end to end, the `CURL_CA_BUNDLE` fix for rasterio's HTTPS reads, `grant-access` inside the container, and the backup and restore commands.
