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
- The Content Security Policy (`CSP_POLICY`), sent as `CSP_MODE` says (below).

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

## The Content Security Policy

**Who sends it.** Two places send the same text, and a unit test keeps them the same:

| What answers | Sends | Where |
|---|---|---|
| The API process (every `/api/` answer; pages too when `node api/server.mjs` serves them itself, as in development without Vite) | `securityHeaders()` | `app/api/v1/lib/hardening.mjs` |
| On a server, the screens: Caddy serves the built `dist/` from `/srv/site` and passes only `/api/*` and `/socket.io/*` to web | the `csp_report` or `csp_enforce` snippet, on the screens' `handle` block only | `deploy/Caddyfile` |
| The Vite development server (5275) | nothing (the browser check adds it, below) | |
| Keycloak's sign-in pages (`AUTH_DOMAIN`) | Keycloak's own headers | not part of this |

Until 2026-12-29 Caddy sent no policy on the screens, so on a server the report-only policy
reached only API answers (JSON, where a policy does nothing). Caddy now sends it on every file
of the screens, the Cesium worker scripts included (a worker loaded from a URL takes the policy
of its own answer), and not on API answers, so no answer carries two policies.
`tests/unit/hosting-files.test.mjs` compares each snippet with `securityHeaders()` in that mode.

**`CSP_MODE`** (settings catalogue, `app/.env.example`, `deploy/production.env.example`,
`deploy/check-settings.mjs`; compose gives the same value to web, worker and the proxy):

| Value | Headers |
|---|---|
| `enforce`, also unset or empty on a server (`isProduction`: any `NODE_ENV` but `development` and `test`; owner's decision 2026-12-29, launch enforced) | `Content-Security-Policy: <CSP_POLICY>` only (it includes `frame-ancestors 'none'`) |
| `report`, also unset or empty in development and tests | `Content-Security-Policy: frame-ancestors 'none'` (enforced: framing only, cannot break maps or fonts) and `Content-Security-Policy-Report-Only: <CSP_POLICY>`. On a server: the way back if a page breaks (`check-settings.mjs` warns) |
| anything else | outside development the API refuses to start (`startupProblems`: `CSP_MODE must be report or enforce`), `check-settings.mjs` refuses the file, and Caddy refuses to start (`File to import not found: csp_<word>`); in development it means `report` |

compose writes `${CSP_MODE:-enforce}` (web, worker and the proxy), and the Caddyfile imports
`csp_{$CSP_MODE:enforce}`, so an empty value is `enforce` everywhere on a server; Caddy on its own
would refuse an empty one (`csp_`). Owner's decision 2026-12-29: production launches enforced;
development stays on report (`docs/15_DEPLOYMENT.md`, decision 9). There is still no report collector (`report-uri`), so in
`report` mode the reports show only in each visitor's browser console.

**The policy** (`CSP_POLICY` in `hardening.mjs`). What it allows and why:

| Directive | Allows | Because |
|---|---|---|
| `script-src` | `'self' 'unsafe-inline' 'wasm-unsafe-eval'`, `challenges.cloudflare.com` | the pages' own inline scripts; WebAssembly in Cesium's workers; Turnstile. No `'unsafe-eval'` and no `blob:`: the build takes both out of Cesium (below). No `unpkg.com` any more: only pictures come from there |
| `style-src` | `'self' 'unsafe-inline'` | inline styles and our own `/fonts/fonts.css` |
| `font-src` | `'self' data:` | our own font files (`app/public/fonts/`, self-hosted since 2026-12-29; Google Fonts removed). Map label glyphs are fetched, so they are `connect-src` |
| `img-src` | `'self' data: blob:`, EOX satellite tiles (`tiles.maps.eox.at`), USGS imagery (`basemap.nationalmap.gov`), OpenFreeMap (`tiles.openfreemap.org`), `tile.openstreetmap.org` (only the HD 3D "streets" option), `s3.amazonaws.com` (terrain tiles), `unpkg.com` (the three-globe textures of the dashboard's globe) | map tiles drawn as pictures, textures |
| `connect-src` | `'self'` (also same-host websockets) and the same tile hosts, `challenges.cloudflare.com`, `graph.mapillary.com` | MapLibre and Cesium fetch tiles, styles, glyphs and sprites; Turnstile; the dashboard's street-view search (`src/engines/map-2d.js`) |
| `worker-src` | `'self' blob:` | MapLibre starts its worker from a `blob:`; Cesium's from `/cesium/Workers/` |
| `frame-src` | `challenges.cloudflare.com`, `www.mapillary.com` | the Turnstile widget; the dashboard's street-view frame (`dashboard.html`) |
| `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'` | | |

Taken out earlier: `nominatim.openstreetmap.org` (Find my farm asks our own API, 2026-12-28);
CARTO's hosts, the OpenStreetMap a/b/c tile names, `demotiles.maplibre.org`,
`fonts.openmaptiles.org`, Overpass and OSRM (2026-12-29, `map-tile-terms.md`; road lines and
directions go through our API).

**Cesium** (`app/scripts/vite/cesium-csp.mjs`, wired in `vite.config.js`, unit tested in
`tests/unit/cesium-csp.test.mjs`). Every page but the marketing ones loads `/cesium/Cesium.js`
(vite-plugin-cesium adds it), and the copy Cesium ships needed two things the policy does not
allow:
1. Knockout 3.5.1, bundled in it, finds the global object with `this||(0,eval)("this")`. The file
   is strict mode, so the eval runs on every page load (`script-src` `eval` on every app page in
   the build). Enforced, Cesium.js would stop on that line. The build replaces it with
   `this||globalThis` (the same object). The development pre-bundle of `cesium` gets the same
   change through an esbuild plugin (`optimizeDeps.esbuildOptions`); there it showed only on the
   dashboard's HD 3D view.
2. Cesium.js carries its web workers inside itself (`globalThis.CESIUM_WORKERS`, 1.2 MB of
   base64) and starts each from a `blob:` that calls `importScripts(blob:)` (27 `script-src-elem`
   `blob:` reports from HD 3D in the build). The build removes that copy, so Cesium starts its
   workers as module workers from `/cesium/Workers/*.js`, which vite-plugin-cesium already copies
   into `dist/` and which the development server already uses. Cesium.js goes from 5.9 MB to
   4.7 MB.
The build step runs after vite-plugin-cesium's copy and stops the build if either is still in
the file, so a Cesium upgrade that moves them fails the build instead of HD 3D. Adding
`'unsafe-eval'` and `blob:` to `script-src` was the alternative; it would have let any script
turn a string into code.

**Browser check (2026-12-29).** Every page opened in Microsoft Edge (headless, Playwright) with
the policy on every answer, exactly as `securityHeaders()` gives it plus a test-only
`report-uri`. Violations were collected three ways: the page's `securitypolicyviolation` events,
the `report-uri` reports (these also catch workers) and the console. A control page with three
deliberate violations (a fetch, a picture, a fetch from a `blob:` worker) came out as three on
every run. Signed in with locally made tokens for existing demo users (owner of
demo-plan-pro-160; a staff user with `platform:admin`; a field user); every non-GET API call was
answered by the test itself and never reached the API. Run against the development server (Vite) and a
production build (`vite build` served by `vite preview`, the same files Caddy serves), before
and after the fixes. The dashboard step switched globe, 2D (satellite, streets, dark, liberty,
terrain) and HD 3D (satellite, streets); the farm page went through every tab. The sign-up and
contact pages were also opened with their config answer replaced by one carrying Cloudflare's
published always-pass test site key, so the real Turnstile widget loaded (development has no
key, so normally no widget is drawn).

| Page | Who | Before, development | Before, build | After, development | After, build |
|---|---|---|---|---|---|
| index | visitor | not loaded (harness stall) | not loaded (harness stall) | none | none |
| solutions | visitor | none | none | none | none |
| industries | visitor | none | none | none | none |
| platform | visitor | none | none | none | none |
| company | visitor | none | none | none | none |
| contact | visitor | none | none | none | none |
| privacy | visitor | none | `script-src` eval (Cesium) | none | none |
| access | visitor | none | none | none | none |
| login | visitor | none | none | none | none |
| signup | visitor | none | none | none | none |
| register | visitor | none | none | none | none |
| signup, Turnstile drawn | visitor | not run | not run | none | none |
| contact, Turnstile drawn | visitor | not run | not run | none | none |
| operations (farm list) | owner | none | `script-src` eval (Cesium) | none | none |
| operations: one farm, every tab | owner | none | `script-src` eval (Cesium) | none | none |
| operations: command | owner | none | `script-src` eval (Cesium) | none | none |
| operations: features | owner | none | `script-src` eval (Cesium) | none | none |
| operations: team | owner | none | `script-src` eval (Cesium) | none | none |
| operations: reports | owner | none | `script-src` eval (Cesium) | none | none |
| operations: billing | owner | none | `script-src` eval (Cesium) | none | none |
| operations: onboard | owner | none | `script-src` eval (Cesium) | none | none |
| operations: data-export | owner | none | `script-src` eval (Cesium) | none | none |
| studio | owner | none | `script-src` eval (Cesium) | none | none |
| report | owner | none | `script-src` eval (Cesium) | none | none |
| customer | staff | none | `script-src` eval (Cesium) | none | none |
| field | field | none | `script-src` eval (Cesium) | none | none |
| dashboard: globe, 2D, HD 3D | staff | `script-src` eval (Cesium, in HD 3D) | `script-src` eval (Cesium); `script-src-elem` blob: (Cesium workers, 27) | none | none |
| dashboard-react (sends staff on to tenants) | staff | none | `script-src` eval (Cesium) | none | none |
| sales | staff | none | `script-src` eval (Cesium) | none | none |
| pm | staff | none | `script-src` eval (Cesium) | none | none |
| analytics | staff | none | `script-src` eval (Cesium) | none | none |
| tenants | staff | none | `script-src` eval (Cesium) | none | none |
| tenants: billing | staff | none | `script-src` eval (Cesium) | none | none |
| tenants: platform control | staff | none | `script-src` eval (Cesium) | none | none |
| staff | staff | none | `script-src` eval (Cesium) | none | none |
| vendor | staff | none | `script-src` eval (Cesium) | none | none |
| operations (as staff) | staff | none | `script-src` eval (Cesium) | none | none |

The marketing pages (index, solutions, industries, platform, company, contact, access, login,
register, signup) do not load Cesium (`vite.config.js` strips it), which is why they were clean
in the build before the fix while privacy and every app page were not. "Harness stall": in this
harness a first navigation now and then never reached DOMContentLoaded (the same page loads in
under 2 s alone); the check retries in a fresh context, and every page was seen after the fix.

Then with the policy **enforced** (`CSP_MODE=enforce` headers on the build): the dashboard
(globe, 2D, HD 3D), sign-up with the Turnstile widget, the studio and the field app had no
violations and no script errors; HD 3D drew EOX imagery with 27 Cesium module workers from
`/cesium/Workers/`, and Turnstile drew its widget and passed.

Not covered by the check: Mapillary street view (`www.mapillary.com` frame and
`graph.mapillary.com`: the dashboard needs a Mapillary image near a detection; the hosts stay
in the policy from the code), the field app's offline service worker in use, PDF and print
views, email links, every feature panel of every plan (the farm page was opened for one farm of
one Pro plan), Keycloak's own pages, and browsers other than Edge (Chromium). Pages that only
appear after a click not made here could still load something new: open the browser console
on a page that changes and look for "Content Security Policy" before switching to `enforce`.

To run the check again: start Vite (or `vite preview` on a build) with a wrapper config whose
plugin sets `securityHeaders()` on every answer and appends `; report-uri /__csp-report`, with a
small middleware that keeps the posted reports; then open each page in a browser and read them.
The scripts used for this check were not added to the repository (they mint sign-in tokens from
the development database).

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
- No collector for Content Security Policy reports (`report-uri` / `report-to`): it would be an
  unauthenticated endpoint taking posts from any browser (rate limits, size caps, storage). Until
  there is one, `report` mode tells only each visitor's console.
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

`NODE_ENV`, `APP_ORIGIN`, `CORS_ORIGIN`, `TRUST_PROXY`, `TURNSTILE_VERIFY_URL`, `CSP_MODE`,
`RWR_VERTICAL`/`OPERATIONSOS_VERTICAL`, the development-only list above, and (for warnings)
the production list above.
