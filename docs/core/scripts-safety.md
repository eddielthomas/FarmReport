# Scripts safety

Report.Farm was cloned from another product. Its build and its scripts in `app/scripts/` still pointed at that product: its role pack, its folder on this machine, its database and its production server. This change stops all of that. The work was done on 2026-12-20 and covers packages P9 and P10 of the audit, except renaming the compose project.

## What changed

**The build writes only the farm role pack.** `npm run build` runs `prebuild`, which runs `scripts/gen-role-pack.mjs`. Before this change, if `.env.local` was not loaded the vertical fell back to `rwr`, and the build overwrote `public/role-gate-pack.js` and `src/crm/lib/solution-pack.generated.ts` with the other product's roles. Importing the file also rewrote them; `qa-a2-vertical-routing.mjs` imports it.

Now:
- If `RWR_VERTICAL` or `OPERATIONSOS_VERTICAL` is not set, the generator uses `farm`.
- If either names another vertical, the generator stops with `refusing: the active vertical is "…"`, exits with code 1 and writes nothing. That also stops the build.
- If the loader hands back a pack other than the one asked for (it falls back for unknown ids), the generator refuses.
- It writes only when you run it directly, never when another file imports it.
- `prebuild` and `gen:role-pack` load `.env.local` with `--env-file-if-exists`, so a build works with or without the file.

**Scripts refuse other databases, other machines and other products.** These rules are in `app/scripts/lib/safety.mjs`:
- `farmDbConfig()` has no default settings. It reuses `api/v1/db/config.mjs` and then refuses:
  - any database not named `farm`, `farm_test` or `farm_<name>_test`;
  - port 5434, the other product's database on this machine, whatever the name;
  - any host other than `localhost`, `127.0.0.1` or `::1`, unless `FARM_SCRIPT_ALLOW_REMOTE_DB=1` is set. That setting exists for a deliberate run on the production server's own database (for example `grant-access`); it never lifts the port or name rules.
- `localUrl()` accepts only `localhost`, `127.0.0.1` and `[::1]` (including other spellings of loopback, such as `127.1`).
- `assertFarmServer()` asks a local server `GET /api/v1/vertical` and refuses unless it answers `id: "farm"`. This matters because the other product's dev servers use the same ports as Report.Farm's (API 5180, Vite 5275): "on this machine" alone could still mean the other product. A Report.Farm API started without `RWR_VERTICAL=farm` also answers as the other product (the shared loader's default, see "Not done here") and is refused too.
- `orExit()` turns a refusal into one line, `[script] refusing: …`, and exit code 2, instead of a stack trace.

The scripts that use them:

| Script | Rules | Notes |
|---|---|---|
| `qa-rls.mjs` | database | Before, it fell back to the `rwr` database on port 5434. Its test role `rwr_rls_test` now gets a random password on every run (escaped, never pasted raw into SQL) and is set `NOLOGIN PASSWORD NULL` when the run ends, whether it passed, failed or crashed. Before, it kept the fixed password `rls_test` and its login for good, with read access to every customer's rows. |
| `analytics-rollup.mjs` | database | Checked before the rollup code and the app pool are loaded. Before, it fell back to the `rwr` database on port 5434. |
| `email-drain-once.mjs` | database | Sends email to whoever is in the outbox it reads. Before, it accepted any database the app pool was given. |
| `grant-access.mjs` | database | Writes accounts and sends setup emails. Before, the same as above. |
| `smoke-rbac-matrix.mjs` | address, product | Creates and deletes users, teams and leads. Before, it defaulted to the other product's production server with TLS checks turned off. |
| `smoke-customer.mjs` | address, product | |
| `api-parity-check.mjs` | address, product | |
| `capture-screenshots.mjs` | address, product | Checks the product through the Vite proxy (`<BASE_URL>/api/v1/vertical`). |
| `qa-s7b-snap.mjs` | address | Only takes screenshots of a page, so it does not ask which product. |

**The Vite dev server listens on this machine only.** In `vite.config.js`, `server.host` used to be `true` (every network). It is now `process.env.DEV_HOST || '127.0.0.1'`. `vite preview` follows the same setting. To open the dev server to the local network on purpose, start it with `DEV_HOST=0.0.0.0`.

## Scripts removed

These were the other product's sprint checks and seeds. Each one wrote to or started servers in `D:/Projects/RWR/mvp`, defaulted to the `rwr` database or MinIO, or reached the other product's production server. None of them can work for Report.Farm. They are still in git at commit `b17169e`. To get one back, run `git checkout b17169e -- app/scripts/<name>`, then make it use `scripts/lib/safety.mjs` before running it.

| Script | What it reached |
|---|---|
| `smoke-staff-prod.mjs` | Other product's production server, TLS checks off. It created and deleted users there. |
| `smoke-register-prod.mjs` | Other product's production server, TLS checks off |
| `seed-postgis.mjs` | `rwr` database by default; wrote rows to `rwr.sub_projects` |
| `seed-minio.mjs` | Other product's MinIO (port 9000, `rwr-admin` credentials, `rwr-harvest` bucket) by default |
| `md-to-docx.py` | Read and wrote files in `D:/Projects/RWR` by default |
| `sample-cyan.mjs` | Read a file in `D:/Projects/RWR/mvp` |
| `qa-mapillary.mjs`, `qa-mapillary-dots.mjs` | Wrote screenshots and logs into `D:/Projects/RWR/mvp` |
| `qa-a1-solutionpack.mjs`, `qa-s12-roles.mjs` | Read and wrote files in `D:/Projects/RWR/mvp` |
| `qa-org.mjs`, `qa-org-rollup.mjs`, `qa-org-drilldown.mjs` | `rwr` database by default; started a server in `D:/Projects/RWR/mvp` and wrote output there |
| `qa-s0-db`, `qa-s1a-db`, `qa-s1b-db`, `qa-s2a-db`, `qa-s2b-db`, `qa-s3a-db`, `qa-s3b-db`, `qa-s4a-db`, `qa-s4b-db`, `qa-s5a-db`, `qa-s5b-db`, `qa-s9a-db`, `qa-s14a-db` (`.mjs`) | `rwr` database by default; wrote output into `D:/Projects/RWR/mvp` |
| `qa-s1b-rbac`, `qa-s2a-rbac`, `qa-s2b-endpoints`, `qa-s3a-rbac`, `qa-s3b-prefs`, `qa-s4a-vault`, `qa-s4b-flow`, `qa-s5a-pins`, `qa-s5b-lattice`, `qa-s6a-socket`, `qa-s9-1-roles`, `qa-s9a-flow`, `qa-s10b-gate`, `qa-s14a-flow` (`.mjs`) | `rwr` database by default; started servers in `D:/Projects/RWR/mvp` and wrote output there |
| `qa-s6b-vendor-ui.mjs`, `qa-s9-1-signout.mjs`, `qa-s14c-customer.mjs` | Worked inside `D:/Projects/RWR/mvp`. The first also defaulted to the `rwr` database. |

The npm scripts that ran removed files are gone too: `seed`, `seed:postgis`, `seed:minio`, `qa:org`, `qa:org-rollup`, `qa:org-drilldown` and `qa:s6a:socket`.

## Kept as they were

These scripts reach nothing outside Report.Farm, or reach only a public source:
- `audit-*`, `build-ds-parity-check` and `seo-check` only read files in this repository. `make-og` reads and writes files only inside this repository.
- `extract-poi-attrs` writes to `<repo>/mvp/src/data/harvest/poi-attrs.json`, a path from the other product's layout that does not exist here, so it cannot do anything useful as it stands. It stays inside this repository.
- `probe-mapillary` calls the public Mapillary API with the caller's own token.
- `qa-a2-vertical-routing`, `qa-s8-map`, `qa-s9b-ui` and `qa-s10a-marketing` only touch this repository. `qa-a2-vertical-routing` was already broken before this change: it reads `mvp/api/v1/index.mjs`, a path that does not exist here. It now stops there without writing anything.

`app/scripts/dev/` (the test runner and type-check) and `app/scripts/ops/` (backup and restore) belong to other engineers and were not changed here. The scan in the unit test leaves them out for that reason. Note for their owners: `scripts/ops/restore-check.mjs` creates and drops a scratch database on whatever `PGHOST` it is given, and `scripts/ops/backup-rules.mjs` checks only the format of the database name. They are Report.Farm's own production tools, not the other product's, but they do not use these rules.

## Tests

`app/tests/unit/scripts-safety.test.mjs` (run with `node --test tests/unit/scripts-safety.test.mjs`):
- The rules: vertical, database name, port 5434, database host and its override, addresses, and the product check against stand-in servers on this machine that answer as `farm`, as `rwr`, with 503, or not at all.
- Each changed script, run for real with bad settings: the four database scripts with the `rwr` database, port 5434, another machine and no settings; the four server scripts with another machine and with a local stand-in that answers as `rwr`; `qa-s7b-snap` with another machine. Each must exit 2 with one `refusing` line, no stack trace and no connection attempt. Database settings point at port 1, where nothing listens, so a script that got past its check would show `ECONNREFUSED` and fail the test without reaching anything.
- Every script that opens a database (imports `pg`, the app pool or the email or analytics code) must call `farmDbConfig` from `scripts/lib/safety.mjs`.
- The generator: importing it writes nothing; the farm pack renders exactly the committed files; run with `RWR_VERTICAL=rwr` it exits 1 and leaves both files untouched.
- A scan of `app/scripts` (leaving out `dev/` and `ops/`) for paths to another product's folder, the other product's host, TLS checks turned off, default databases, a default port 5434, a default database user and fixed default passwords.
- The npm scripts and the Vite host line.

`app/tests/integration/scripts-safety.test.mjs` (run with `node scripts/dev/test.mjs tests/integration/scripts-safety.test.mjs`) checks the other direction against the real API and a throwaway test database: the Report.Farm API passes the product check, the test database passes the database rules, and `email-drain-once` runs against it with mock email.

## Not done here

These need files owned by others; see the wave report:
- Renaming the compose project, and binding ports 5444, 9010 and 9011 to `127.0.0.1` in `app/infra/docker-compose.yml`. Both need the owner, because the containers must be recreated once.
- The API server (`api/server.mjs`) still listens on every network interface.
- `packages/config/verticals/loader.mjs` still defaults to `rwr` for anything else that loads a pack without a setting. Until it changes, a Report.Farm API started without `RWR_VERTICAL=farm` answers as `rwr`, and the smoke scripts refuse it.
- Listing `DEV_HOST`, `FARM_SCRIPT_ALLOW_REMOTE_DB`, `RWR_VERTICAL=farm` and the `PG*` settings in `app/.env.example`.
- `app/README.md` still documents `npm run seed`, `seed:postgis` and `seed:minio` and the removed seed scripts (lines 36-37 and 83-89).
- `docs/FEATURE_AUDIT.md` and `docs/01_CLONE_PLAN.md` still mention removed scripts.
