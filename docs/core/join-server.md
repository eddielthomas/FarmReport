# join-server

Follow-up changes after wave three, in `app/api/server.mjs`, `app/api/v1/http.mjs` and
three lines of `app/api/v1/index.mjs`. Items are from the wave-three join list.

## What changed

**Older gateway calls have deadlines; no gateway text reaches the browser** (relay 2).
`server.mjs` still relays `/api/leaks/by-bbox`, `/api/detections/*`, `/api/harvest/refresh`
and `/api/harvest/jobs/:id/events` (platform administrators only). They now use the same
rules as the farm relay (`api/v1/farm/gateway/rules.mjs`):

- A JSON call has one deadline, `DEADLINES.callMs` (20 s), covering the Bearer try, the Basic
  retry and reading the answer. Running out of time answers 504 `gateway_not_answering`;
  unreachable answers 502 `gateway_not_answering`. A harvest start that ran out of time
  answers 504 `scan_status_unknown`, because it may have started; its sentence is in harvest
  words ("We could not confirm the harvest started. Wait a few minutes and reload before
  starting another."). A detection change (`PATCH …/review`, `POST …/notes`) that ran out of
  time answers 504 `change_status_unknown` ("We could not confirm the change was saved.
  Reload before trying again."), because it may have been saved. Outside development the
  sentence of any 5xx is withheld, as before; the code stays.
- A refusal (4xx other than 401/403/407) keeps its status, with our own code,
  `<label>_rejected` (`leaks_rejected`, `detections_rejected`, `harvest_rejected`). The
  gateway's codes and sentences are both dropped: a code-shaped string such as
  `psycopg2_operationalerror_host_db_internal` can name its insides, and no browser reads
  the gateway's codes on these routes. (The farm relay, `rules.mjs failureAnswer`, still
  passes a code-shaped gateway string; see "Not done".) Anything else is 502
  `gateway_not_answering`. The gateway's status and text go to the log.
- The harvest progress stream must start answering within `DEADLINES.streamConnectMs`
  (20 s) and never go silent longer than `DEADLINES.streamIdleMs` (120 s). Running out of
  time ends the stream with a comment and no `harvest.error` event: it is not a verdict on
  the harvest. The same holds when the gateway answers the stream with a 5xx, 408, 429 or
  401/403/407 (`isStreamRefusal` is false): the status goes to the log only. A refusal (other
  4xx) sends `harvest.error` with our words ("The harvest service has no record of this
  harvest." for 404, else "The harvest service turned this harvest down."). A lost stream or
  an unreachable gateway sends `harvest.error` with our own words. Messages inside ticks pass
  only if `plainSentence` accepts them (error ticks otherwise say "The harvest did not
  finish."); a stage name passes only if it looks like one. The `harvest.complete` summary
  carries only finite numbers under plain keys (`/^[a-z][a-z0-9_]{0,63}$/`, at most 32), so
  no gateway text rides in it. A frame larger than `STREAM_FRAME_MAX` ends the stream.
- What the browser does with this is up to `src/features/harvest-refresh.js` (not changed
  here): today it does not reconnect when a stream ends without a final event (it shows
  "connection lost"), and on a 504 start it shows the status, not the sentence, and lets the
  operator press Refresh again. See "Not done".
- No `err.message` reaches the browser on these routes.

**A malformed escape in a gateway id is a 400** (relay 5). `/farm/gw/twins/:id`,
`/farm/gw/jobs/:id` and `/farm/gw/jobs/:id/events` answer 400 `invalid_id` when the id
cannot be decoded (e.g. `%E0%A4%A`), instead of 500.

**Public files from `app/public/`** (copy-contact 1). For the public paths only
(`PUBLIC_HTML` and `PUBLIC_PREFIXES`), a file missing from `app/` is looked for in
`app/public/`, as Vite and the built `dist/` serve it. `/brand/` was added to the public
prefixes. So `/llms.txt`, `/llms-full.txt`, `/sitemap.xml`, `/sitemap-images.xml`,
`/robots.txt`, `/favicon.svg` and `/brand/og-home.png` are served by the Node server. The
path check now requires the file to be inside the folder (`root + separator`), not only to
start with its name. In the production stack pages come from Caddy (`dist/`), so this
matters for running the Node server alone.

**Where the API listens** (scripts-safety 2). `API_HOST` when set. Otherwise production
(`NODE_ENV` neither `development` nor `test`, the same test as `isProduction` in
`lib/hardening.mjs`) listens on every interface: `deploy/compose.yml` runs it with
`NODE_ENV: production` in a container, Caddy reaches it over the container network, and
the Dockerfile health check uses 127.0.0.1, which every-interface also covers. Anything
else listens on 127.0.0.1 only. The Vite proxy targets `http://localhost:5180`; Node tries
both address families for `localhost`, so it still connects.

**Bodies over the limit are answered** (farm-settings 2). `readBody` (now on top of a new
`readRaw`) no longer destroys the connection when the limit is passed. It refuses with
`Error('payload_too_large')` (`err.status` 413), keeps reading and throwing away the rest so
the caller's answer (the router's 413, or the handler's own 400) reaches the client, and
cuts the connection only if the client sends more than `DISCARD_MAX` (1 MB) past the limit.
A declared `content-length` over the limit is refused before anything is held. The
server.mjs relay bodies use the same reader (1 MB limit) and answer 413.

**No `err.message` on a 500 outside development** (inherited-routes 3). Already done by
boot-hardening: `serverErr` adds `detail` only in development, and `send` withholds
`detail` from any 5xx outside development. A unit test now covers both.

## Settings

- `API_HOST` (optional): the address the API listens on. Unset: 127.0.0.1, except in
  production, where it is every interface. It belongs in `app/.env.example` and
  `deploy/production.env.example` (not mine to edit).

## Tests

- `node --test tests/unit/join-server.test.mjs`
- `node scripts/dev/test.mjs tests/integration/join-server.test.mjs` starts a second API
  process on the test database, pointed at a stand-in gateway (with
  `ALPHAGEO_GATEWAY_BASIC` set, so the Basic retry is exercised), with the relay deadlines
  shortened by a preload (`--import data:…` setting `DEADLINES`). It covers: one deadline
  over Bearer + Basic, internal code-shaped strings, change and harvest outcomes unknown,
  the summary filter, a 503 and a 404 on the events stream, the platform-administrator gate
  (owner 403, anonymous 401, no gateway call), and the 127.0.0.1 listen line in the log.

## Not done, or left as it was

- The local harvest mode (spawning `services/ingest-service`, not in this repo) still puts
  its own exit code and spawn error in the stream. It runs only on a developer machine.
- `harvest-refresh.js` should show `detail` when the start answers `scan_status_unknown`
  (and hold the button), and reconnect when a stream ends with no final event. Listed for
  its owner; not my file.
- `DELETE /api/v1/iam/tenants/:id/aliases/:alias` (`api/v1/index.mjs`, the alias decode)
  still answers 500 on a malformed escape. Not a gateway id line, so not mine; listed for
  the owner of `index.mjs`.
- The farm relay's `failureAnswer` (`farm/gateway/rules.mjs`) still passes a code-shaped
  gateway string as `error` without the `INTERNAL` check. Listed for its owner.
- On the older routes a 5xx body still carries `detail: NOT_ANSWERING_MESSAGE` in
  development; outside development `json()` withholds `detail` from any 5xx, as before.
- Thresholds (20 s, 120 s, 1 MB discard) are starting points, not measured.
