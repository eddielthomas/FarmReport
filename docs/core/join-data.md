# join-data: platform changes asked for in wave three

Wave three's packages listed changes they needed in files they did not own. This package made
the ones below. Built 2026-12-20, then corrected after two reviews the same day (see "After review"). Tests: `app/tests/unit/join-data.test.mjs`,
`app/tests/integration/join-data.test.mjs`.

| Ask | What changed | Where |
|---|---|---|
| relay 1 | `farm.gateway_ref` is now a real migration, so the owner of a gateway AOI or job survives a restart. Besides the relay's proposed file it adds the `supplier_scope` policy (a person limited to one supplier sees only that supplier's ids; `farm.apply_supplier_scope()` covers only tables with `farm_id`) and an explicit grant to `farm_app` | `app/api/v1/db/sql/392_gateway_ref.sql` |
| report-library 1 | Index `farm_report_tenant_created_idx` on `farm.report (tenant_id, created_at DESC, id DESC)` for the account-wide library pages | `393_report_library_index.sql` |
| hosting-files 2 | Database TLS from `PGSSLMODE` / `PGSSLROOTCERT` | `app/api/v1/db/config.mjs` |
| hosting-files 4 | The Python readers get a short list of settings, never the server's secrets | `app/api/v1/farm/scans/adapters.mjs` |
| hosting-files 5 | Dev sign-in refuses a suspended customer (403 `account_not_active`) | `app/api/v1/auth.mjs` |
| hosting-files 6 | Root `.gitattributes`: `app/Dockerfile` and `app/.dockerignore` keep LF | `.gitattributes` |
| scripts-safety 3 | The vertical loader defaults to `farm`; an unknown id throws | `packages/config/verticals/loader.mjs` |
| scripts-safety 4, copy-contact 2, backups 3 | Settings documented; `npm run backup` and `npm run backup:check` | `app/.env.example`, `app/package.json` |
| scripts-safety 5, 6 | README and clone plan point to `docs/core/scripts-safety.md` for the removed seed scripts | `app/README.md`, `docs/01_CLONE_PLAN.md` |
| scripts-safety 7 | The backup and restore-check scripts use the same database check as every other script | `app/scripts/ops/backup-rules.mjs` |
| farm-wording 2 | Revenue at risk is `null`, not `0`, unless every farm behind it has a figure | `app/api/v1/farm/portfolio.mjs` |
| supplier-admin 1 | Making a removed person active again never widens what they see; a status is `active` or `inactive`, nothing else | `app/api/v1/iam/users.mjs` |
| supplier-admin 2 | The import's formula check catches marks the cleaner keeps and look-alike signs | `app/api/v1/farm/features/supplier-import/rules.mjs` |

## Database TLS

`PGSSLMODE` is read by `dbConfig()`, so the API, the migrator and every script that uses
`scripts/lib/safety.mjs` connect the same way.

| PGSSLMODE | Meaning here |
|---|---|
| unset | As before: a plain connection, no `ssl` option given |
| `disable` | Plain connection |
| `require`, `verify-full` | Encrypted; the certificate and the host name are checked |
| `verify-ca` | Encrypted; the certificate is checked, the host name is not |
| anything else | The API refuses to start |

`PGSSLROOTCERT` names the provider's CA file, read at start, or is `system` (libpq's word) for a
certificate from a public authority: no file is read and Node's own list is used; `system`
with `verify-ca` is refused, as libpq refuses it. **`require` is stricter than
psql**, where it encrypts without checking who answers. That was a choice for safety: an
unchecked certificate lets someone in the middle read every customer's data. If the managed
Postgres's certificate is signed by a CA that Node does not know, set `PGSSLROOTCERT`.
`prefer`, `allow` and `no-verify` are refused rather than half-honoured.

The backup and restore-check scripts give these settings the same meaning (`envTls()` in
`app/scripts/ops/backup-rules.mjs`): with `require` they hand pg_dump, pg_restore and their own
node-pg client `verify-full`, because libpq's `require` checks nothing and one setting must not
leave the API checked and full-database dumps unchecked. libpq's `verify-full` needs a CA, so
on a managed database set `PGSSLROOTCERT` to the provider's file, or to `system` (Postgres
tools 16 or later); without one the backup stops instead of running unchecked. `prefer` and
`allow` are refused there too. A Keycloak address with its own `?sslmode=` keeps libpq's
meaning; without one it follows `PGSSLMODE` like the farm database.

## What the readers are given

The crop-health and land readers (`services/crop-reader`, `services/land-reader`) are started
through one function, `runReader()`. It now passes only:

- running Python and its packages: `PATH`, `PATHEXT`, `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `HOME`,
  `USERPROFILE`, `APPDATA`, `LOCALAPPDATA`, `TEMP`, `TMP`, `TMPDIR`, `LANG`, `LC_ALL`, `LC_CTYPE`,
  `LD_LIBRARY_PATH`, `PYTHONPATH`, `PYTHONHOME`, `VIRTUAL_ENV`, `PYTHONDONTWRITEBYTECODE`,
  `PYTHONIOENCODING`, `PYTHONUTF8`;
- reaching the public stores: `CURL_CA_BUNDLE`, `SSL_CERT_FILE`, `SSL_CERT_DIR`,
  `REQUESTS_CA_BUNDLE`, `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` (any capitals);
- the map library's settings: every `GDAL_*` and `CPL_*`;
- the readers' own: `CROP_READER_THREADS`, `ELEVATION_TILES`;
- outside `NODE_ENV=production` only, the test stand-ins' file paths: `FAKE_READER_*`,
  `FAKE_LAND_*`, `LIFECYCLE_READER_*`.

`AWS_*` is not passed: the readers read public buckets and set `AWS_NO_SIGN_REQUEST` themselves.
The unit test starts a real child process with secrets set in the server and checks they are
not visible to it.

Not covered: the older harvest orchestrator spawn in `app/api/server.mjs`
(`spawnHarvestOrchestrator`, development only) still passes the whole environment. That file is
not this package's; the change is asked for in the report.

## The vertical loader

`loadVertical()` with no id gives `farm`. An id with no pack file throws, where it used to fall
back to the other product's pack (`rwr`) with a warning. So `RWR_VERTICAL=bogus` now stops the
API at start (the pack is loaded when `packages/config/verticals/index.mjs` is imported), instead
of running it as the other product. `RWR_VERTICAL=rwr` still loads `rwr`, and production
refuses anything but `farm` (`api/v1/lib/hardening.mjs`). Callers checked: `api/v1/index.mjs`,
`api/v1/iam/users.mjs` (through `index.mjs`), `scripts/gen-role-pack.mjs` (already refused a
mismatch), `scripts/qa-a2-vertical-routing.mjs` (asks for `rwr` and `pipeline`, both present),
and the tests. Not changed (not this package's file): `api/v1/lib/hardening.mjs` still reads an
unset `RWR_VERTICAL` as `rwr` in its production check, so production with it unset is refused
with "it is rwr". That fails safe; only the message is wrong. Asked for in the report.

## Revenue at risk

The rollup views (`207_farm_rollup.sql`) add up with `COALESCE(…, 0)`: they say 0 for "nothing
calculated", count a farm with no figure as 0 inside a total, and add up every month ever
stored for a farm. `portfolio.mjs` no longer uses their revenue column. It works out, per farm
with a supplier, the latest figure (the rows of its latest `bucket_date`, summed across crops),
and sends a buyer's, supplier's or region's `revenue_at_risk_usd` only when **every** farm it
counts has one; otherwise `null`. A calculated 0 stays 0. Each row also carries
`revenue_farms_known`, how many of its farms have a figure, so a screen can say "1 of 2 farms
calculated" when the total is withheld. Nothing writes `farm.yield_at_risk` yet, so today every
value is `null` and `revenue_farms_known` is 0.

Assumed: a farm's rows on one date are separate crops and add up. If a scorer ever writes both
`crop = 'all'` and per-crop rows for the same date, they would be counted twice; the scorer
should write one or the other. The views themselves still say 0 (nothing else reads them for
revenue).

## Making a removed person active again

Removing someone from the team sets them `inactive` and leaves their roles, clearance and
supplier limit as they were. Staff can make them active again with
`PUT /iam/users/:id {status:'active'}`. Now:

- that handler never touches `supplier_id`, so the limit comes back with them;
- roles and clearance cannot be changed while the person is not active, alone or in the same
  request as reactivating (409 `not_active_reactivate_first`). Reactivate first; once active,
  staff change them as before;
- `status` must be `active` or `inactive` (400 `invalid_status`): anything else ('Active', a
  typo) used to be stored and left the person unable to sign in and counted nowhere.

Nothing else today changes a removed person's row, so reactivation restores exactly what they
had. A future "clear a removed person's supplier limit" action (asked for by supplier-admin)
must keep this true: for example, clear the roles at the same time, so reactivating brings them
back with no access rather than the whole account.

## The import's formula check

`supplier-import` already tested names after cleaning them. The cleaner drops zero-width and
direction marks but keeps others (the direction isolates U+2066 to U+2069, U+061C, no-break and
ideographic spaces), and the check did not fold look-alike signs (small or superscript `=`,
`+`, `-`). It now skips anything invisible in front and also tests the NFKC form, as
`supplier-admin/rules.mjs` does. Such a row is refused with `looks_like_formula`.

## The ops scripts' database check

`settingsFrom()` (used by `backup.mjs` and `restore-check.mjs`) now calls `farmDbConfig()` from
`scripts/lib/safety.mjs`: the database must be `farm`, `farm_test` or `farm_<x>_test`, never on
port 5434, and on this machine unless `FARM_SCRIPT_ALLOW_REMOTE_DB=1`. **On the production
server the database host is `postgres`, so the backup settings file must set
`FARM_SCRIPT_ALLOW_REMOTE_DB=1`**, or the backup stops with exit 2. The refusal now says so.
`docs/core/backups.md` (not this package's) does not list it yet; asked for in the report. The Keycloak database
(`BACKUP_KEYCLOAK_DATABASE_URL`) is not checked this way: it has another name and usually
another host.

## Settings

Added to `app/.env.example`: `PGSSLMODE`, `PGSSLROOTCERT`, `API_HOST`, `MIGRATE_ON_BOOT`,
`DEV_HOST`, `FARM_SCRIPT_ALLOW_REMOTE_DB`, the `BACKUP_*` names, and a line that the contact form
answers 503 without `TURNSTILE_SECRET_KEY`. `RWR_VERTICAL`, the `PG*` settings,
`TURNSTILE_VERIFY_URL` and the `TRUST_PROXY` note on the contact limit were already there.

## After review (2026-12-20)

Fixed:

- Revenue at risk showed a partial sum as the whole once any one farm had a figure, and added
  up every month stored. Now all-or-null, latest figure per farm, with `revenue_farms_known`
  (tests: two farms with one figure; an older month; crops on one date; a real 0; another
  customer's figures).
- `PGSSLMODE=require` meant "checked" to the API and "unchecked" to pg_dump. The backup scripts
  now give the tools `verify-full`; `PGSSLROOTCERT=system` is understood by the API.
- The backup's remote-database refusal names the setting the production server needs.
- `PUT /iam/users/:id` refuses a status other than `active` or `inactive`.
- The rival-customer revenue check now asserts its status instead of skipping on non-200, and
  the reactivation test is described as the regression guard it is.

Left, with the reason:

- The screens (`PortfolioDashboard.tsx`, `farm-words.ts`, `farm-types.ts`) still show a real 0
  as "Not known": not this package's files. Asked for in the report.
- `farm.gateway_ref` keys on (tenant, kind, ref), so if the gateway ever gave the same id to
  two people limited to different suppliers, the second claim is not stored (row security
  hides the first, and `ON CONFLICT DO NOTHING` drops it). It fails closed: the second person
  gets 404 after a restart. Changing the key needs `owners.mjs` (its `ON CONFLICT` target) to
  change at the same time; asked for in the report.
- `docs/FEATURE_AUDIT.md` still lists `seed:postgis` and `seed:minio` (lines ~249, 273, 679)
  without a pointer to `docs/core/scripts-safety.md`: not this package's file. Asked for.
- `app/api/server.mjs` `spawnHarvestOrchestrator` still passes the whole environment: not this
  package's file. Asked for.
