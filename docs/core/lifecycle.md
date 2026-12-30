# Server lifecycle: readiness, migrations, shutdown, logs

How the API starts, says it is ready, stops, and writes its logs. Written 2026-12-20 for the change named "lifecycle" (packages PKG-C, PKG-D and PKG-E of the wave 3 operations briefing).

## What changed, in plain words

- **Ready means ready.** `/readyz` and `/api/v1/readyz` now answer 200 only when the database answers *and* every migration this build ships is applied, and 503 while the server is shutting down. Before, `/api/v1/readyz` always said yes, and `/readyz` sent the raw database error to anyone who asked.
- **Migrations come first.** The server applies migrations before it takes a single request, and stops with exit code 1 if they fail. Two processes starting at once take turns (a database advisory lock), so they cannot both apply the same file.
- **A database restart no longer kills the API.** Every database connection, idle or in use, has an error listener (`guardPool` in `resolve-datasource.mjs`): a broken one is logged and dropped, the query under way fails with an error answer, and the process carries on.
- **A deploy no longer strands scans.** On SIGTERM the server stops taking connections, lets requests under way finish, stops every background loop, closes the scans it was running as `failed` / `interrupted`, gives their credits back, stops the reader programs, closes the pools and exits. No new scan starts once stopping has begun. Before, a scan cut off by a deploy blocked that farm's scans (manual and scheduled) for six hours and kept its credits set aside; now a customer can ask for a check again at once, and the daily schedule retries after its usual six hours for a failed run.
- **Logs are JSON lines** with a level, a source and the request id, plus one access line per request. The request id is always made by the server; a caller's plain `X-Request-Id` is logged beside it as `up`.

## Settings

| Variable | Default | What it does |
|---|---|---|
| `MIGRATE_ON_BOOT` | on (anything but `0`) | `0`: the server does not apply migrations; `/readyz` stays 503 until they have been applied by `node api/v1/db/migrate.mjs`. |
| `HEALTH_TOKEN` | unset | At least 16 characters. Sent as the `X-Health-Token` header to either readyz path, it adds the detail (below). Unset or shorter: nobody gets the detail. |

Nothing else is configurable. The shutdown grace period is 8 seconds (`GRACE_MS` in `app/api/v1/ops/lifecycle.mjs`), chosen to fit inside Docker's default 10 seconds between SIGTERM and SIGKILL.

## For production (the owner and whoever deploys)

1. **Run migrations as a one-off step before the new version starts**, with the same image and the database settings the deploy provides in the environment: `node api/v1/db/migrate.mjs`, then start the API with `MIGRATE_ON_BOOT=0`. (Not `npm run migrate`: that script reads `.env.local`, which a production image does not have.) Today's default (migrate on boot) is kept so development is unchanged; it is safe with several processes because of the lock, but a failed migration then takes the API down instead of failing the deploy step.
2. **Point the load balancer or orchestrator at `/readyz`**, not `/healthz`. `/healthz` only says the process is alive.
3. **Give the container at least 10 seconds to stop** (Docker's default). If you raise the grace period in code, raise the container's `stop_grace_period` with it.
4. **Set `HEALTH_TOKEN`** to a long random value and give it only to the uptime monitor. Send it only over https.
5. Run one web process (chat/socket.io is still in-process: item OPS-16 of the operations briefing). The migration lock is what makes a second process safe to start; nothing else here changes that.
6. Logs go to stdout and stderr as one JSON object per line, ready for `docker logs` with rotation. No outside logging or error service is used.

The login that runs migrations still owns everything and needs CREATEROLE, GRANT and CREATE EXTENSION (postgis, pgcrypto). Confirm the chosen managed Postgres allows them (owner decision from the briefing, unchanged).

## Readiness

`app/api/v1/ops/health.mjs` asks for `public._migrations` and compares it with the files this build ships (`shippedMigrations()` in `migrate.mjs`, the same list the migrator applies, so `FARM_FEATURES_ONLY` in tests is respected). The rules are pure, in `health-rules.mjs`, with unit tests.

- Public answer: `{ "ok": true }` (200) or `{ "ok": false }` (503). Nothing else, ever: no error text, no names.
- With the token, `detail` adds: `db` (`up`/`down`), `migrations` (`expected`, `applied`, up to 20 `missing` names), `stopping`, `features_left_out` (features whose `feature.mjs` failed to load; they are not a reason to be unready, the rest of the API runs), `requests` (total, in flight, by status class, aborted, since when) and `uptime_s`. This is the small status endpoint the briefing asked for, folded into readyz so there is one URL and one token.
- An answer is kept two seconds, and probes that arrive while a check is under way share it, so a flood of probes is one query. A database that does not answer in three seconds counts as down; the error code (never the message) is logged.

## Shutdown

`app/api/v1/ops/lifecycle.mjs` is the one registry.

- `repeat(name, fn, everyMs, { firstInMs })` starts a background loop: unref'd timers, never two ticks at once, stopped with everything else. Every loop now uses it: report scheduler, scan worker, history backfill, weather, land, each feature worker, event dispatcher and its prune, email drain, account eraser, session purge, and the two legacy ingests. The token-revocation prune registers its existing stop.
- `onStop(name, fn)` registers anything else: the scans (`scans/engine.mjs` `interruptOpen`) and socket.io (closed early, so open chat sockets do not hold the server open).
- `shutdown({ server, closers })` runs the steps in the order at the top of the file. Requests still running at the deadline are cut; the log says which stops had not finished.

Scans: the engine keeps a list of the runs this process has claimed (waiting in line or reading). At shutdown, for each one, its credit hold is settled at zero **first**; only if that hold was still open (so nothing was charged) is the run set to `failed` with error `interrupted` (`closeInterrupted` in `scans/engine.mjs`). A run that had already settled its own charge is left to write its real end, and the stop waits for it. So `interrupted` always means nothing was charged, which is what the screens say. Then every reader program (crop reader, land reader) is killed. A run's own finish never overwrites a row that is not `running` any more.

Nothing new starts while stopping: `startScan` answers `not_available` / `stopping` before it claims anything; a claim already under way when stopping began closes its own run (`interrupted`, credits back) instead of queueing it; a run that reaches the front of the line after stopping began closes itself; the scan worker's loop over due farms stops at the next farm.

Readings a cut-off run had already stored are kept and **not charged** (cautious choice in the customer's favour; to charge for them, `closeInterrupted` would have to settle with the run's cost, and the "nothing was charged" text on the screens would have to change). A customer can ask for a check again at once; the daily schedule treats an interrupted run like any failed run and tries again after six hours (kept on purpose: an uncaught exception also takes the clean-shutdown path, and a scan that causes one should not be retried on every restart).

Screens: the crop-health panel says "stopped when our service restarted … Nothing was charged for it" for an interrupted run, and the staff health page names `interrupted`.

A second SIGTERM or SIGINT exits at once. An uncaught exception is logged and starts the same clean shutdown with exit code 1, so the container restarts. An unhandled promise rejection is logged and the API keeps serving (cautious choice: most are a fire-and-forget call whose failure should not take customers' requests down with it).

## Logs

`app/api/v1/lib/log.mjs`; `lib/log-console.mjs` is the first import of `api/server.mjs`, so console is wrapped before any module logs.

```
{"t":"2026-12-20T10:00:00.000Z","level":"warn","src":"scans","msg":"run failed scan.optical …","req":"9f0c…"}
{"t":"…","level":"info","src":"http","msg":"GET /api/v1/farm/farms 200","method":"GET","path":"/api/v1/farm/farms","status":200,"ms":12.4,"req":"9f0c…"}
```

- `level` is from the console method (`log`/`info` → info, `warn`, `error`, `debug`); `src` is the old bracketed prefix; `req` is the request being served (AsyncLocalStorage), absent for background work; `up` is the caller's own request id, when it sent one.
- The access line never carries the query string (sign-in codes and share tokens travel there). Probes that answered well are not written. 5xx lines are `error`.
- The request id (`req`, the `X-Request-Id` reply header on both legacy and `/api/v1` routes, audit rows, `app.request_id`) is always a UUID made by the server, so a caller cannot choose the id its audited actions are filed under. A caller's `X-Request-Id` of 1–128 letters, digits and `._:-` is logged as `up` on every line of that request; anything else is dropped. (Audit rows still prefer an `X-Correlation-Id` header when one is sent, as before this change.)
- JSON is written in development too (one format everywhere). Messages are cut at 8000 characters.

## Tests

- `app/tests/unit/lifecycle.test.mjs`: readiness rules, token check, log lines, request ids, the loop guard, and a full shutdown against a real http server (a request under way finishes, a stuck one is cut at the deadline, closers run last, no ticks after).
- `app/tests/integration/lifecycle.test.mjs`: both readyz paths with and without the token; a migration missing from the ledger; server-made request ids on both kinds of route, the caller's id logged as `up`; every server log line is JSON and the query string never appears; the migration lock makes a second run wait; a server whose first migration the database rejects exits 1 and never listens; one whose database cannot be reached exits 1; `MIGRATE_ON_BOOT=0` on an empty database starts and answers 503, with the detail showing the database up and every migration missing; a pooled connection killed while checked out and one killed while idle (`pg_terminate_backend`, the same 57P01 a restart sends) leave the process running and the pool serving; at shutdown a run waiting in line is interrupted with its credits settled at zero, a run that had already settled a charge is not called interrupted and keeps its charge, the reader process is gone, a scan asked for after the stop is refused, and no `running` row or `held` credit is left.

The SIGTERM wiring itself in `server.mjs` is not exercised by a test: on Windows, where these tests run, a child process cannot be sent a catchable SIGTERM. The shutdown it calls is tested in-process.

## Review round (2026-12-20)

Two reviewers tried to break the first version. Fixed:

- A scan started after shutdown began (a scan-worker tick still running, or a "check now" request in flight) was left `running` with its credits held. Now refused, or closed by itself (see Shutdown).
- A connection that broke while checked out raised an unhandled `error` event and took the API down. Every client now has a listener for its whole life (`guardPool`).
- `interrupted` could be written for a run that had just been charged, so the screen's "Nothing was charged" could be false. The hold is now settled first and decides.
- A caller could choose the request id that audit rows carry. The id is now always server-made; the caller's goes to the logs as `up`.
- Readiness probes that arrived together each ran their own query. They now share one.
- The boot tests used a database that did not exist, so they proved nothing about migrations. They now use a real database with a migration Postgres rejects, and an empty one for `MIGRATE_ON_BOOT=0`.
- The production step named `npm run migrate`, which needs `.env.local`. It now names `node api/v1/db/migrate.mjs`.
- The comment that said an interrupted farm scans again "straight away" now says that holds for manual checks, and the schedule waits six hours.

## Left for later

- The legacy harvest job (`spawnHarvestOrchestrator` in `server.mjs`, platform staff only) is not stopped at shutdown.
- Past-season (history) pieces a stopped process was reading stay `running` until the existing abandonment rule puts them back in line; the reader is killed, so nothing is read twice at once.
- Server-sent event streams are cut at the deadline rather than told to reconnect.
- The briefing's suggestion to refuse `FARM_FEATURES_ONLY`, `FARM_FEATURES_EXTRA` and `SCAN_ADAPTERS` when `NODE_ENV=production` is not done (outside this change).
- `app/README.md` still describes `/readyz` as a database ping.
