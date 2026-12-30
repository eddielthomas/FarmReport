# The card gate (card-gate)

2026-12-21. Two owner decisions about the trial card check (`docs/core/pay-trial-card.md`,
`docs/core/join-pay.md`). No capability's state, price or plan was changed.

## 1. No card check, no self sign-up

A server that cannot run the card check (`cardCheckConfigured(env)` false: no
`STRIPE_SECRET_KEY`, a `STRIPE_API_BASE` the Stripe client refuses, or `TRIAL_CARD_SECRET`
missing or shorter than 32 characters) would only make trials that can do almost nothing. So:

- `signupOn()` (`api/v1/auth-signup.mjs`) is false there, on every kind of server,
  development included. `GET /auth/config` then answers `sign_up: false`, and
  `POST /auth/signup` answers 404 `signup_off`, as for every other reason sign-up is off.
- The sign-up page (`Signup.tsx`) says "Sign-ups are paused for now. Accounts are by invitation
  until they open again", with links to ask for an account and to sign in. It says this for every
  reason sign-up is off (the page cannot tell them apart, and does not need to).
- Invited people, existing accounts and paid plans are unaffected: they sign in as before.
- The start-up warnings outside development (`lib/hardening.mjs`) say self sign-up is switched
  off, for a missing Stripe key, a missing or short `TRIAL_CARD_SECRET`, and (new) a Stripe key
  and secret with a `STRIPE_API_BASE` the client refuses. One warning per cause; the server
  still starts.

## 2. Outside services need a checked card

A trial whose card is not checked may sign in, look around, add its farm and read its farms
and reports. Drawing zones stays refused (decision 2, unchanged). Everything whose code calls a
service outside Report.Farm now needs the checked card too, not only scans.

- **`platform.capability.calls_outside`** (`625_card_gate.sql`), set for exactly these ids:

  | Capability | Calls |
  |---|---|
  | `scan.optical` | Earth Search (Element 84, on AWS) for Sentinel-2 images (`services/crop-reader`) |
  | `auto-trace` | the AlphaGeo gateway relay: parcel, address and outline lookups (`/farm/gw/*`) |
  | `gateway-scan` | the AlphaGeo gateway relay: twins, signals, scans and jobs (`/farm/gw/*`) |
  | `assistant` | Anthropic's Claude API |
  | `land-profile` | USDA Soil Data Access, USDA Cropland Data Layer, USGS elevation |
  | `report.land` | the same three, for land the customer does not run |
  | `weather-alerts` | National Weather Service forecasts; NASA POWER for the season view |
  | `water-map` | FEMA flood map, USGS 3D Hydrography, USDA Soil Data Access |
  | `scan.structures` | USA Structures (FEMA, ORNL), USGS 3D Hydrography, NOAA county borders |
  | `scan.regional` | U.S. Drought Monitor, NOAA county borders and Climate Prediction Center |
  | `webhooks` | the https addresses the customer gives |

  Found by reading every `fetch`, the gateway relay, the Python readers and the Anthropic call
  in `api/v1/farm` and its features. **Not marked:** email (Resend), which goes only to the
  account's own people and is how a trial is told things; map pictures, which the browser
  fetches, not this server. `report.drainage`, `report.field` and `report.executive` are not
  marked either, but they do start outside lookups: making them calls the water-map, land and
  weather refreshers (`ready()`, `refreshFarm()`). Those are safe only because **each refresher
  calls `access()` on its own marked capability before it fetches**, so for an unchecked trial
  nothing goes out (tested). Any code that calls an outside service must check its own marked
  capability that way, never rely on its caller's check. `scan.weather` and `scan.land` have
  no code of their own (their sources run under `weather-alerts` and `land-profile`).
- **`platform.access()`** (redefined in 625, otherwise 620's): on an account in state `trial`
  with no checked card, a marked capability answers `card_required` for every request, looking
  included. A route answers **402 `card_check_required`** with `feature` and `detail`
  (`cardRequiredDetail`, which now names weather, soil and maps). The words depend on the person:
  an owner (who may check the card, `billing/rules.mjs` `mayPay`) is told "Add a card…";
  a manager or viewer is told an owner of the account needs to do it. Unmarked scans keep 620's
  rule (refused for new work, not for looking). Staff, paid plans and read-only accounts are
  not affected.
- Workers ask the same function (`farmsWith`, `refreshFarm`), so nothing is fetched for such a
  trial in the background either.
- **`GET /farm/catalogue`** gives such a capability the status **`card_required`**, with a
  `detail` saying what to do (the same words as the 402), instead of `available`. Before this
  the panels opened, every request answered 402, and they showed a false "Reload the page".
  Today's screens do not know the new status yet: they treat it as not usable, so feature
  panels (water map, season weather, assistant, buildings, regional outlook) are left out and
  the weather and land panels show the feature's notice with an "Unavailable" pill and the
  feature's summary, and make no request. Showing `detail` with a link to the card step
  needs a screen change (see "Needs from the platform"). An unmarked scan stays `available`.
- **A new capability that calls an outside service** must set `calls_outside = true` in its
  own migration. `tests/unit/card-gate-outside.test.mjs` fails closed: it finds every file
  under `api/v1/farm` that calls `fetch`, makes an http(s) request or starts a reader program,
  and fails until that file is listed with the capabilities that guard it and each of those is
  marked by a migration. (`meridian.mjs` calls the gateway but is imported by nothing; the
  test checks that too.)

The card step (`TrialCardStep.tsx`) now also says what the check opens: "Once it's checked you
can draw zones, run checks, and see what we fetch for your farm, such as weather, soil and maps."

## Decisions taken (cautious, easy to change)

- Sign-up is off without the card check in development too, so a laptop behaves like the
  server it imitates. To sign up locally, set `STRIPE_SECRET_KEY` (a test key, or with a
  `STRIPE_API_BASE` stand-in) and a 32-character `TRIAL_CARD_SECRET`. Change: `signupOn()`.
- A marked capability is refused even for looking (GET), because several of their pages fetch
  when opened (weather, land), and the owner's wording was "every capability that calls an
  outside service". Change: the `card_required` condition in `platform.access()`.
- `webhooks` is marked: it sends to addresses the customer types, which is the outside world
  even though it is their own. It is in no trial plan today.
- The catalogue gives a marked capability the new status `card_required` (an unmarked scan
  stays `available`, as in 620). Change: `statusOf()` in `platform/catalogue.mjs`.
- A `STRIPE_SECRET_KEY` of `''`, spaces or `0` counts as not set for the card check, the same
  as for the start-up warning, so the warning and sign-up always agree.

## Settings

| Setting | For |
|---|---|
| `STRIPE_SECRET_KEY`, `STRIPE_API_BASE` | Without a key, or with an address the client refuses, self sign-up is off. |
| `TRIAL_CARD_SECRET` | 32+ characters. Without it self sign-up is off. |

## Tests

    node --test tests/unit/card-gate.test.mjs
    node scripts/dev/test.mjs tests/integration/card-gate.test.mjs

    node --test tests/unit/card-gate-outside.test.mjs

Unit: sign-up on and off for each cause, on development and production servers; the start-up
warning for each cause says sign-up is off and the server still starts; a Stripe key of `0` or
spaces is not set for either; the refusal words, for owners and for others; the catalogue
status. `card-gate-outside`: every farm file that calls out is listed and its capabilities
are marked.
Integration: a server that can run the check takes a sign-up; a second server started without
it answers `sign_up: false` and 404 to a sign-up, creates nothing, and still lets an existing
account sign in and read; an unchecked trial gets 402 `card_check_required` on one route of
every marked capability (weather, season weather, land, assistant GET and POST, auto-trace,
gateway scan, water map, structures, regional outlook, report-land, webhooks) while a stand-in
for every outside source receives nothing; the same trial reads its farms, one farm, its
reports, one report, the catalogue and its card status, and is still refused a zone; a
checked trial, a paid account and staff pass, and a checked trial's land and water-map pages
really reach the stand-in; the workers' 5-argument `access()` refuses every marked id;
making a field or drainage report asks nothing outside; the catalogue answers `card_required`
with the right words (an owner's, a viewer's); a viewer's 402 says an owner must check the
card; exactly the listed ids are marked; 625 runs
twice with the same result and sets no state, price or plan; an unmarked scan still lets an
unchecked trial look.

Older tests changed: `tests/unit/join-pay.test.mjs` (new warning words),
`tests/unit/signup.test.mjs`, `tests/integration/signup.test.mjs` and
`tests/integration/boot-hardening.test.mjs` (their servers now have the card check's
settings, so sign-up is on; nothing there calls Stripe).

## Needs from the platform (not this package's files)

- Screens: the server now sends `status: 'card_required'` and `detail`. Add `'card_required'`
  to `Status` and `detail: string | null` to `Item` in `src/crm/lib/catalogue.ts`; in
  `FeatureGate.tsx` give `StatusPill` the label "Card check needed" and `FeatureNotice` the
  line `item.detail` with a link to `/operations.html?view=onboard` (the card step); and in
  `registry.tsx` `maySeeFor`, show a panel whose status is `card_required` as that notice
  rather than leaving it out, if the owner wants trials to see what the card opens.
- `api/v1/farm/farms.mjs` (4 places) and `features/supplier-import/handlers.mjs`: call
  `refuseLimit(res, err.over, req)` so a manager or viewer refused a zone is told an owner
  must check the card (today they get the owner's "Add a card" words).
- `api/v1/farm/crop-health.mjs` `refresh()`: when `run.reason === 'card_required'`, answer
  402 `card_check_required` with `feature`, `reason` and `detail` (as `requireCapability`
  does) instead of 403 `feature_not_available`. Nothing is fetched today; only the answer is
  inconsistent (it predates this change).
- `deploy/check-settings.mjs`: warn that self sign-up stays off without `STRIPE_SECRET_KEY` and
  a 32-character `TRIAL_CARD_SECRET` (it knows neither today).
- `docs/core/pay-trial-card.md` and `docs/12_CATALOGUE_AND_SWITCHES.md`: mention the
  outside-service rule; `docs/14_BUILDING_FEATURES.md`, under "Outside services": a feature
  that calls an outside service sets `calls_outside = true` for its capability in its
  migration, adds its file to `tests/unit/card-gate-outside.test.mjs`, and calls `access()` on
  its own capability before it fetches (never relying on its caller's check).
- Any later migration that redefines `platform.access()` must keep 625's card rule.
