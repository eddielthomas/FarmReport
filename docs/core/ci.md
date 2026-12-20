# Continuous integration

`.github/workflows/ci.yml` runs Report.Farm's checks on GitHub's machines. **It does nothing until the owner pushes it**, and on a private repository every minute it runs is counted against the account's GitHub Actions allowance (at the time of writing GitHub Free includes 2,000 minutes a month for private repositories; check the account's billing page for the current figure and price of extra minutes).

## What runs, and when

On every pull request, and on every push to `main`. Changes that touch only `docs/` or `.md` files do not start a run. On a pull request, a newer push cancels the run still going for it. Pushes to `main` are never cancelled: each gets its own run, so every commit that lands on `main` is checked to the end. Pushes to other branches do not run anything until a pull request is opened.

Six jobs run side by side, each on a fresh Ubuntu machine:

| Job | Command (from `app/`) | What it proves |
|---|---|---|
| Unit tests | `node --test --test-concurrency=1 tests/unit/*.test.mjs` | the rules (about 1,500 tests at the time of writing, and growing) |
| Type-check | `node scripts/dev/typecheck.mjs` | no new type errors in the screens beyond `scripts/dev/tsc-baseline.txt` |
| Integration tests | `node scripts/dev/test.mjs tests/integration/*.test.mjs` | every API route against a real PostGIS 16 (`postgis/postgis:16-3.4`, the same image as `app/infra/docker-compose.yml`) |
| Reader tests | `python -m unittest discover -s services/crop-reader` and `…/land-reader` | the Python crop and land readers (no network), on Python 3.11, the version the image ships (Debian bookworm's `python3`) |
| Screens build | `npm run build` with `RWR_VERTICAL=farm` | the Vite build finishes |
| Image build | `docker build --file app/Dockerfile --build-context config=packages/config --tag report-farm:ci app` | the production image builds; it is **not pushed anywhere** and is thrown away with the machine. If `app/Dockerfile` is missing the job fails |

Rough cost, a guess until the first run on GitHub: about 30 to 50 billed minutes per run. Each job is billed separately and rounded up to the minute. The integration job is the longest: on 2026-12-20 its roughly 1,200 tests took about 15 minutes on the development machine, and the suite keeps growing; GitHub's standard runners may well be slower. The first few runs on GitHub will give the real figure.

No secrets are needed. The only password in the file is `farm`, for a test database that exists for the length of one job. The workflow has read-only access to the repository (`permissions: contents: read`) and does not keep the checkout's credentials.

## Does the test runner work on Linux?

Yes, as it is. `scripts/dev/test.mjs`, `scripts/dev/lock.mjs` and `scripts/dev/typecheck.mjs` use only `os.tmpdir()`, `process.execPath` and forward-slash paths, so nothing in them is Windows-only. The integration harness (`tests/integration/harness.mjs`) reads `TEST_PGHOST`, `TEST_PGPORT`, `TEST_PGUSER` and `TEST_PGPASSWORD`; the job sets them to the service database, which matches the local defaults (127.0.0.1:5444, `farm`/`farm`). The harness creates and drops its own `_test` database, so the database user must be a superuser; the image's `POSTGRES_USER` is one.

## Checking the file without pushing it

`node --test tests/unit/ci-workflow.test.mjs` checks that every path and npm script the workflow names exists (including the Dockerfile and `packages/config` the image job uses), that commands run from `app/`, that the harness still reads the database settings the workflow sets and the port it uses is the one the database is published on, that pushes to `main` are not cancelled, that the reader tests use the image's Python, that nothing is pushed or signed in to, and that there is nothing secret-looking in the file. Run it after changing the workflow or moving a script it calls.

## Decisions for the owner

- **Whether to push the workflow at all** (it costs Actions minutes, above).
- **Whether a green run is required before merging to `main`.** Nothing enforces it today; it is a branch-protection setting on GitHub, not something in this file. Before making it required: a pull request that changes only `docs/` or `.md` files never starts a run, so a required check would wait on it forever and block the merge. Either remove the `paths-ignore` lines (every pull request then costs a run), or add a small job that always runs and require only that one.
- **Commit `app/Dockerfile` and `app/.dockerignore` with the workflow.** They are not in git yet; without the Dockerfile the image job fails.
- To pause it without deleting it: disable the workflow on GitHub (Actions → CI → Disable workflow).

## Known gaps

- The image job builds `app/Dockerfile` with the command its own header gives (context `app/`, `packages/config` as the named context `config`). It has not been run anywhere yet.
- Reader tests run on Python 3.11 only (the image's version). The development machine uses a newer Python; a reader change that only works on the newer one will fail here, which is the intent.
- The type-check covers only `src/crm` (`app/tsconfig.json`); the API's `.mjs` files are not type-checked.
- The action versions (`actions/checkout@v6`, `actions/setup-node@v6`, `actions/setup-python@v6`) and the build and image jobs have not been run on GitHub; the first push will show whether they work.
- The server falls back to `python` when `PYTHON_BIN` is not set. The integration tests that reach the readers set `PYTHON_BIN` to a stand-in, so the integration job does not install Python packages; a future test that runs the real reader would need them.
