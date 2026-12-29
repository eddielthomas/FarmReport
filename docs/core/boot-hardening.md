# Startup guard and response hardening (boot-hardening)

Core change, wave 3. Packages P1, P2 and PKG-F of the production-safety briefing (items R6,
D.5, N3, N4, N5, OPS-09, OPS-13). The rules are pure functions in
`app/api/v1/lib/hardening.mjs`, unit tested in `app/tests/unit/boot-hardening.test.mjs`;
`app/tests/integration/boot-hardening.test.mjs` checks them through real API processes.

## What a public server is

| NODE_ENV | development shortcuts | production rules (CORS, product, warnings, HSTS, bot check) |
|---|---|---|
| `development` | allowed | no |
| `test` | refused | no |
| anything else, including unset and `staging` | refused | yes |

`isDevelopment()` / `isProduction()` in `hardening.mjs` are the one test. `auth-signup.mjs`
(bot check) and `lib/oauth-vault.mjs` (key required) used to treat only the exact word
`production` as production, so a `staging` server skipped the sign-up bot check. They now use
`isProduction()`.

How tests run: `scripts/dev/test.mjs` gives each run its own database and ports and passes
`FARM_FEATURES_ONLY` when `--features` is used; `tests/integration/harness.mjs` starts the API
with `NODE_ENV=development` and `ALLOW_DEV_LOGIN=1`. So every existing integration test is a
development server and is unaffected. Plain `node --test` does not set `NODE_ENV`.

## The startup guard

`startupProblems(env)` is called once in `server.mjs` before anything listens. Any error stops
the process with `refusing to start: …` naming every problem at once. Warnings are logged as
`[api] warning: …` and the server runs.

Outside development (errors):
- sign-in not configured, or `APP_ORIGIN` / `OIDC_ISSUER_URL` not https (as before);
- a development-only setting. The 1/0 switches `ALLOW_DEV_LOGIN`, `SKIP_ACCESS_GATE` and
  `EMAIL_RESEND_DISABLED` count as set unless empty or `0`. The list settings
  `FARM_FEATURES_ONLY`, `FARM_FEATURES_EXTRA`, `SCAN_ADAPTERS` and `WEBHOOKS_TEST_RECEIVER`
  are refused with **any** value, even empty or `0`: their readers treat any defined value as
  a list, so `FARM_FEATURES_ONLY=` or `=0` would start a server with no features and no
  feature tables (review finding, fixed);
- `TRUST_PROXY` other than `0` or `1`.

In production also (errors): `CORS_ORIGIN` containing `*`, or not exactly one https origin
(no comma list, no path, no plain http); `TURNSTILE_VERIFY_URL` set to anything but a
`https://challenges.cloudflare.com/` address (it exists for test stand-ins and would bypass
the sign-up bot check); the product not `farm` (`RWR_VERTICAL`, else `OPERATIONSOS_VERTICAL`,
defaults to `rwr`).

In production (warnings, the part named does not work): `RESEND_API_KEY`, `EMAIL_FROM`,
`TURNSTILE_SECRET_KEY`, `TURNSTILE_SITE_KEY`, `NWS_CONTACT`, `RWR_LOCAL_KEK`,
`WEBHOOKS_SECRET_KEY`, `STRIPE_SECRET_KEY`; and `TRUST_PROXY` unset (state 0 or 1: behind a
proxy, 0 or unset makes every visitor share one address, so the per-address limits act on
everyone at once).

With `NODE_ENV=test` and an https `APP_ORIGIN` (a test server that looks public): a warning
that test rules apply (no sign-up bot check, CORS may be `*`, no HSTS). Not an error, because
the task allows `test` and the test runner never uses an https `APP_ORIGIN`; make it an error
in `startupProblems()` if the owner prefers.

Choice made without the owner (cautious, easy to change in `hardening.mjs`): only settings that
make a server unsafe or the wrong product stop it; missing outside services only warn, so the
owner can launch without, for example, billing.

## Answers

**CORS.** `corsOrigin()` gives one origin: `CORS_ORIGIN` if set, otherwise the origin of
`APP_ORIGIN`. `*` only in development or test when neither is set. Used by `server.mjs`,
`v1/http.mjs`, the v1 preflight in `v1/index.mjs`, `farm/gateway.mjs` and the data-export
download headers (all used to default to `*`). Credentials are still not allowed cross-origin.
Live chat (`chat/socket.mjs`, socket.io) in production now allows only that same one origin
(it used to allow `https://report.farm` and two localhost origins everywhere, with
credentials); in development and test it keeps its old list. socket.io's own answers do not
carry the security headers (it answers before `handle()`).

**Security headers**, set at the top of `handle()` in `server.mjs` so every answer gets them,
API and pages (writeHead adds to them):
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY` and an enforced `Content-Security-Policy: frame-ancestors 'none'`
  (framing only; it cannot break maps or fonts)
- `Permissions-Policy: camera=(), microphone=(), payment=(), usb=(), geolocation=(self)`
  (the field screens use location)
- `Strict-Transport-Security: max-age=15552000` only in production with an https `APP_ORIGIN`.
  No `includeSubDomains` and no preload: we do not know every name under the domain. Raise it
  once the domain layout is settled.
- `Content-Security-Policy-Report-Only` with the full policy below.

**The report-only policy** (`CSP_REPORT_ONLY` in `hardening.mjs`). Read from the code, not yet
checked in a browser. What it allows and why:

| Directive | Allows | Because |
|---|---|---|
| `script-src` | `'self' 'unsafe-inline' 'wasm-unsafe-eval'`, `challenges.cloudflare.com`, `unpkg.com` | inline scripts in the HTML pages, Turnstile, the three-globe textures page; wasm for map/globe code |
| `style-src` | `'self' 'unsafe-inline'`, `fonts.googleapis.com` | inline styles, Google Fonts CSS |
| `font-src` | `'self' data:`, `fonts.gstatic.com`, `fonts.openmaptiles.org` | Google Fonts files, map label glyphs |
| `img-src` | `'self' data: blob:`, EOX satellite tiles (`tiles.maps.eox.at`), USGS imagery (`basemap.nationalmap.gov`), OpenFreeMap (`tiles.openfreemap.org`: every street map), `tile.openstreetmap.org` (only the HD 3D "streets" option, `src/engines/hd-3d.js`), `s3.amazonaws.com` (terrain tiles), `unpkg.com` | map tiles and textures |
| `connect-src` | `'self'` (also covers same-host websockets) and the same tile/glyph hosts (MapLibre and Cesium fetch tiles), `demotiles.maplibre.org`, Turnstile, and for older screens `graph.mapillary.com` and `overpass-api.de` (`src/engines/map-2d.js`), `router.project-osrm.org` (`src/crm/pages/field/DirectionsMap.tsx`) | MapLibre fetches tiles and styles; street view, place search, directions |
| `worker-src` | `'self' blob:` | MapLibre and Cesium workers |
| `frame-src` | `challenges.cloudflare.com`, `www.mapillary.com` | the Turnstile widget; the dashboard's street-view frame (`dashboard.html`) |
| `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` | | |

Before enforcing it: open each screen (map, globe, field app, sign-up with Turnstile, Cesium
pages) with the browser console open, add what it reports, then rename the header to
`content-security-policy`. There is no `report-uri` yet, so reports only show in the console.
Find my farm's address lookup goes to our own API (`/api/v1/farm/geo/*`), so `nominatim.openstreetmap.org` was taken out (2026-12-28).
CARTO's hosts and the OpenStreetMap a/b/c tile names were taken out when every CARTO map moved to OpenFreeMap (2026-12-29, `map-tile-terms.md`).
The older-screen hosts (Mapillary, OSRM, Overpass) were
added after review, from a grep; images Mapillary itself serves from other hosts are not
known and would show up in the browser check.

**Internal error text (N3, OPS-09).** Outside development:
- `serverErr` (both `server.mjs` and `v1/http.mjs`) answers `{ error: 'internal_error' }` with
  no `detail`; the error is logged with `console.error`. The `x-request-id` header is on every
  v1 answer and the v1 log line reads `[api/v1] error request=<id>: …`, so the id a customer
  quotes finds the line (checked in the integration test).
- Every other 5xx through `send()` (v1) loses its `detail`, logged with the request id;
  through `json()` (older `server.mjs` routes, including the `/readyz` database error and the
  older gateway relays) loses `detail` and `message`. The older routes have no request id, so
  their log line carries the method and path (query string dropped) instead.
- The v1 farm gateway relay (`farm/gateway.mjs`) passes the gateway's 422 through; outside
  development its raw text (up to 300 characters) now goes to the log with the request id,
  not into `detail`.
- v1 keeps `message` on 5xx, because there it is written for people (for example sign-up's
  "Sign-up is not working right now").
- Answers below 500 are unchanged (their `detail` is a reason for the person, e.g. which
  column is missing).
- In development everything is still sent, to help debugging.

**Client address (N4).** `clientIp()` reads `X-Forwarded-For` only with `TRUST_PROXY=1`, and
then takes the **last** entry: with one proxy we control in front, that is the address the
proxy saw; earlier entries are whatever the caller wrote. `middleware/session.mjs` used the
first entry; it, `access.mjs`, `audit.mjs` and `auth-signup.mjs` now all use `clientIp()`.
With more than one proxy in front this would record the inner proxy: say so before deploying
that way.

**Sign-up caps (N5).** The daily cap for everyone (300) counts only accounts actually
created. The per-address limits (3 an hour, 10 a day) count real attempts only (created or
already registered). Failed bot checks have their own per-address limit, 30 an hour
(`LIMITS.refusedPerAddressHour` in `auth-signup.mjs`), so they cannot use up anyone's
sign-ups; they still cannot hammer the bot-check service without end. Behind a proxy with
`TRUST_PROXY` not 1, everyone shares one address and these limits act on everyone: the
start-up warning and `.env.example` say so. The numbers are a cautious guess; change them in
`LIMITS`.

## `app/.env.example`

Every setting the API reads (checked with a grep of `process.env` and `env.X` across
`app/api` and `packages`), grouped required / production / optional / development-only, one
line each. Optional and development-only lines are commented out on purpose: many settings
treat an empty value differently from unset (for example `FARM_FEATURES_ONLY=` would load no
features, `EMAIL_DRAIN_BATCH=` would be 0). Other packages should send new setting names to
whoever owns this file rather than edit it.

## Not done here (and why)

- `app/api/v1/contact.mjs` still trusts `X-Forwarded-For` without `TRUST_PROXY` (contact.mjs
  around line 84), so the contact-form rate limit can still be dodged. Another engineer owns
  that file this wave: it should use `clientIp` from `api/v1/lib/hardening.mjs`. The
  "never skip the contact captcha" part of P1 is in that file too.
- `/readyz` in `server.mjs` belongs to the readiness change; its database error is now kept
  out of the answer by the `json()` helper, without editing it.
- socket.io answers do not carry the security headers (socket.io answers its own path before
  `handle()`); they are JSON/polling, not pages.
- The other test stand-in addresses (`NWS_BASE_URL`, `NASA_POWER_BASE_URL`, `SOIL_DATA_URL`,
  `CROP_MAP_URL`, …) are not checked at start: some co-located services are legitimately
  plain http, so a blanket https rule would be wrong. Only `TURNSTILE_VERIFY_URL`, which can
  switch off a security check, is refused.
- Other places that put internal text in 4xx answers or in `detail` of 5xx sent by their own
  `writeHead` (not through `send()`/`json()`) are not covered; the ones found by grep all go
  through `send()`.
- No warning yet when the database login can bypass row security (superuser or BYPASSRLS):
  it needs a query at start, left for the readiness change.
- Demo tenants seeded by migrations 099/100/299/300/301 into every database (R6a, P5) and the
  dev stack listening on all interfaces (N7, P10) are separate packages.
- No outside error reporter (Sentry or similar): that would send error data off the server,
  which is the owner's decision and the privacy notice would need to say so.
- No screens changed: nothing here is visible to customers.

## Test notes

`tests/integration/features.test.mjs` "events" failed intermittently while this was finished
(passed once alone, then failed alone and with suppliers). Its `dispatch()` only takes events
older than every transaction open on the whole Postgres server (`txid_snapshot_xmin`), and the
shared test server on port 5444 is used by many engineers at once, so most likely another
run's open transaction holds it back (not proven). Nothing in this change touches events.

## Settings this change reads

`NODE_ENV`, `APP_ORIGIN`, `CORS_ORIGIN`, `TRUST_PROXY`, `TURNSTILE_VERIFY_URL`,
`RWR_VERTICAL`/`OPERATIONSOS_VERTICAL`, the development-only list above, and (for warnings)
the production list above.
