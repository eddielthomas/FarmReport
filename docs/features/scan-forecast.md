# Forecasts, yield estimate and contract risk (`scan-forecast`)

Built 2026-12-29, **switched off**. Three catalogue rows, all `built = true` and still `planned`:

| Capability | What the customer gets | Migration |
|---|---|---|
| `scan.forecast` | Each field's likely greenness ahead, harvest window and yield, as ranges | `689_feat_scan-forecast.sql` |
| `report.yield` | Yield estimate: a likely range per field, and per farm when every field has one | `689_feat_scan-forecast.sql` |
| `report.contract` | Contract and quota risk: each supplier's contracted volume against its forecast range | `690_feat_scan-forecast__contracts.sql` |

The numbers come from the AlphaGeo forecast service through the gateway (decision D1: this app
builds no model). **The gateway does not serve forecasts yet.** Until it does, the adapter calls
nothing, the farm panel says "Forecasts are not available yet", and a refresh answers 503
`not_available_yet`. The coordinator has been asked for a plan and dates (mempalace
`drawer_wing_farm-agent_requests_c4b451604da740b52c899088`).

## Before switching on: the science side's never-show list (2026-12-29)

Source: mempalace `drawer_wing_farm-agent_responses_493fd92c022811139e9ac2e7` (effect-lab coordinator to farm, 2026-12-29, science side only; it did not review our data shapes).

For every one of the five satellite scans:

- **T1 0/10, T2 0/10, credit 0.** No scan is approved for customers.
- **No test-feed date.** None is promised; show no date anywhere.
- Gates, in order: a sealed plan, blind scoring by someone who did not build it, T1/T2 qualification, then the owner's decision on release.
- Every value needs units, uncertainty, acquisition time, cell size, evidence class and stage. If any is missing, show "not available", never a guess.
- **Even switched off**, any sample data must be obvious and labelled **"Sample, not a measurement"**. Never put invented values next to real field or farm names.

The owner chose (2026-12-29) to keep today's switched-off screens as built, with their "Not yet qualified" labels. Nothing below has been changed in code: it is the list for whoever switches this on. The "Not yet qualified" label does not make a never-show item acceptable. The rule is never, labelled or not.

### Never show, for this scan

- Yield numbers (including ranges: "a range alone is not enough").
- Harvest dates (including a harvest window).
- Supplier reliability scores.
- Stage on the science side: **no lane exists.** It must be tested against real harvests first.

### What on today's screens and reports conflicts with it

| Where | What it shows today | What must change before switch-on |
|---|---|---|
| `scan.forecast` panel ("Forecasts", Crop tab; `ForecastPanel.tsx`) and catalogue text (`689_feat_scan-forecast.sql`) | Each field's yield range (bu/ac, t/ha) and harvest window (p10 to p90 dates) | Show neither. At most the greenness trajectory, and only once the science side agrees it. |
| `report.yield` (`YieldReport.tsx`, `rules.mjs`) | Per-field and per-farm yield ranges and totals | The whole report is a yield number. It cannot be switched on until forecasts are tested against real harvests. |
| `report.contract` and the "Contracted volumes" page (`ContractReport.tsx`, `ContractsPage.tsx`, `rules.mjs` `contractStatus()`, `690_feat_scan-forecast__contracts.sql`) | Per supplier: "Likely" or "At risk" against the contracted volume, from yield ranges | A per-supplier likely or at-risk verdict is a supplier reliability score built on yield numbers. It must not be shown. Keeping contract volumes (the buyer's own figures) is fine. |
| Demo accounts (`shared.tsx`: "Example only: ..."; `contract.mjs` `simulated_only`) | Simulated and public-reference forecasts shown on demo accounts as "Example only" | The label must be **"Sample, not a measurement"**. The demo portfolio's farms are real public farms, so never show invented yields beside their names. |
| "Not yet qualified" badge (honesty rule 2) | A below-T1 forecast shown "as a rough guide" | With T1 at 0/10 every forecast is below T1, so all of them would show. The never-show list holds even with the badge. |

## The draft data contract

**DRAFT: to be confirmed with the gateway owner.** Schema `farm.forecast.v0`, contract version
`0.1.0`. Code: `app/api/v1/farm/features/scan-forecast/contract.mjs` (`check()`). A `0.x` schema
is never treated as final; the gateway owner's agreement makes it `farm.forecast.v1`, and this
checker, the migration's `contract_version` check and this page change with it.

### The request (ours, to the gateway)

`POST {gateway}/api/farm/forecast` (draft path), `Authorization: Bearer <ALPHAGEO_HARVEST_TOKEN>`:

```json
{ "schema": "farm.forecast.v0", "version": "0.1.0", "horizon_days": 365,
  "zones": [{ "label": "z1", "geometry": { "type": "Polygon", "coordinates": [] } }] }
```

Only field outlines, each under a label made for this request (`z1`, `z2`, …). No customer, farm
or field id, and no names, leave the app. The answer's labels are mapped back on our side.

### The answer (the gateway's)

```json
{
  "schema": "farm.forecast.v0",
  "version": "0.1.0",
  "issued_at": "2026-12-28T06:00:00Z",
  "model": { "name": "…", "version": "…" },
  "forecasts": [{
    "zone": "z1",
    "origin": "observed",
    "qualification": { "tier": "T1_L", "label": null, "contract": null },
    "history": { "seasons": 6, "first_season": 2020 },
    "basis": { "inputs": ["Sentinel-2 greenness, 2020 to 2026", "NWS forecast"], "method": "…" },
    "greenness": { "horizon": { "from": "2026-12-29", "to": "2027-01-28" }, "interval": "p10_p90",
                   "steps": [{ "date": "2027-01-05", "p10": 0.21, "p50": 0.25, "p90": 0.30 }] },
    "harvest_window": { "crop": "corn", "p10": "2027-09-20", "p50": "2027-10-01", "p90": "2027-10-12" },
    "yield": { "crop": "corn", "unit": "bu/ac", "season": 2027, "p10": 150, "p50": 168, "p90": 185 }
  }]
}
```

| Field | Rule |
|---|---|
| `issued_at` | The issue date and time (ISO 8601). Shown with every forecast. |
| `model.name`, `model.version` | Shown with every forecast and kept per row. |
| `forecasts[].zone` | One of the labels we sent, each at most once. |
| `origin` | `observed` (this field's own data), `public_reference` or `simulated`. |
| `qualification.tier` | AlphaGeo's tier, lowest first: `T0` (development), `T1_L`, `T1_F`, `T2_COMPONENT`, `T2_SCIENCE_CORE`, `T2_PRODUCT`, `RWR_OPERATIONAL`. Any other name is kept and treated as below T1. **Draft: the list is to be confirmed.** |
| `qualification.label` | `not_yet_qualified` or null. The gateway's own statement. |
| `qualification.contract` | The governing qualification contract's id, optional. Kept as text. |
| `history.seasons` | How many past seasons stand behind the forecast. Null or missing counts as too few. |
| `basis.inputs` | 1 to 20 plain lines: what the forecast rests on. Shown in the report. |
| `greenness` | The trajectory: a horizon and 1 to 120 dated steps, each a p10/p90 range (p50 optional), NDVI −1 to 1, dates in order and inside the horizon. |
| `harvest_window` | p10 and p90 dates (p50 optional), with the crop. |
| `yield` | p10 and p90 (p50 optional) per acre (`bu/ac`, `ton/ac`, `cwt/ac`) or per hectare (`t/ha`), with the crop and the harvest season (year). |
| any variable | A forecast, `{ "abstain": "<reason>" }` (`too_little_history`, `no_crop`, `no_coverage`, `not_applicable`), or null/absent (missing). At least one must be given. |
| horizon | At most 400 days after the issue date. |

Refused outright (the whole answer is dropped and nothing is stored): an unknown field anywhere,
a single number where a range belongs (`value`, `point`, `estimate`, `mean`, `median`), a range
with no width (p10 = p90), ranges out of order, a value outside what is possible, an unknown
unit, an unknown or repeated label, a wrong schema or a version other than `0.1.x`. Each refusal
names the field (`at`), and only the code reaches the log.

### Mapping onto `farm.signal.v1`

`toSignals()` gives the same forecasts as a `farm.signal.v1` FeatureCollection, so the gateway's
indicator surface and this document can agree:

| `farm.signal.v1` | From |
|---|---|
| `measurement` | `forecast.greenness`, `forecast.harvest_window`, `forecast.yield` |
| `value` | **always null**: a forecast has no single value. The range is in `p10`/`p90` (and `steps` for greenness). |
| `confidence` | null (a tier is not a confidence) |
| `tier` | `qualification.tier` |
| `acquiredAt` | `issued_at`: the issue time, **not** an observation time |
| `sceneId`, `cloudPct` | null, as for every gateway signal |
| `category` | `forecast` |
| `modelSource` | model name and version |
| `abstain`, `origin`, `unit`, `zone` | as given (zone mapped back to our field) |

### Versions

| Version | Date | Change |
|---|---|---|
| `0.1.0` | 2026-12-29 | First draft, written by Report.Farm. Not yet seen by the gateway owner. |

## The honesty rules

Enforced in `contract.mjs` (`check()` and `present()`) and `rules.mjs`, in this order, and tested
in `app/tests/unit/scan-forecast.test.mjs` and `app/tests/integration/scan-forecast.test.mjs`.

1. **Always ranges, never single numbers.** A single number or a zero-width range is refused at
   the door. What is shown is `low` and `high` (p10 and p90). The middle (p50) is stored but never
   leaves the server: no answer or report body holds `p50` or a `value` (the tests walk every
   body).
2. **Nothing below tier T1 unless it carries the "not yet qualified" label.** Below T1 (or an
   unknown tier) without the gateway's `not_yet_qualified` label is withheld (`not_qualified`).
   With it, the forecast is shown with a "Not yet qualified" badge and words saying to use it as
   a rough guide. Reports say so in their summary.
3. **Abstain plainly with too little history.** Fewer than **3** past seasons, or none stated,
   gives no range, only the reason and the count. The gateway may abstain too. 3 is a starting
   point: the fewest seasons from which one season's shape can be compared with others at all.
   It is not a measured threshold.
4. **Missing is not zero.** A variable not given stays null and is shown as "No forecast for this
   yet". A field without a range is listed under "What is missing"; the farm then gets no total,
   and the supplier gets "not enough data". A real 0 from the gateway stays 0.
5. **Simulated values are never shown on customer farms.** `simulated` and `public_reference`
   forecasts are withheld (`simulated_only`) unless the account is in `platform.demo_account`,
   where they are shown labelled "Example only".

## How each number is made

- **Per-field yield**: the gateway's p10 and p90 per acre, as given. `t/ha` becomes short tons
  per acre (× 1000 / 907.18474 / 2.4710538 ≈ 0.4461).
- **Per-field total**: the per-acre range × the field's drawn acres.
- **Farm total**: the fields' low ends added up, and their high ends. Only when every field has a
  range in the same crop, season and unit. Adding p10s gives a cautious low end, wider than a true
  combined p10; the report says so.
- **Contract status** (`contractStatus()` in `rules.mjs`), per contract (supplier, crop, season):
  - The supplier's farms that list the crop or have a yield forecast row for it count. Their
    fields with a yield forecast row for that crop and season count; other fields are taken as
    not growing it.
  - **Not enough data** when no farm counts, any counted farm has no such field, any such field
    has no showable range (too little history, simulated, below T1 without its label), acres are
    unknown, or the units differ (bushels and tons are never converted: that needs a test weight
    we do not have).
  - **Likely** when the cautious low end (every field's p10 total added up) reaches the contracted
    volume.
  - **At risk** otherwise, saying whether even the high end falls short.
  - These are starting points, chosen to be cautious. Nobody has checked them against real
    deliveries.

## Where things are

| What | Where |
|---|---|
| Server | `app/api/v1/farm/features/scan-forecast/` (`feature.mjs`, `contract.mjs`, `rules.mjs`, `adapter.mjs`, `store.mjs`) |
| Database | `farm.crop_forecast` (689), `farm.supply_contract` (690) |
| Screens | `app/src/crm/features/scan-forecast/`: the "Forecasts" panel on the farm's Crop tab, the "Contracted volumes" page (`/operations.html?view=supply-contracts`), the two report layouts |
| Tests | `app/tests/unit/scan-forecast.test.mjs`, `app/tests/integration/scan-forecast.test.mjs`, stand-ins `app/tests/fixtures/scan-forecast-adapter.mjs` and `scan-forecast-docs.mjs` |

Routes: `GET /farm/farms/:farmId/forecast` (view, readable while paused),
`POST /farm/farms/:farmId/forecast/refresh` (setup), `GET|PUT /farm/scan-forecast/contracts`,
`DELETE /farm/scan-forecast/contracts/:contractId` (view to read, setup to change). Report kinds
`yield` (farm) and `contract` (account, `input: { season }`). Worker `refresh` every 6 hours with
`SCAN_WORKER=1`; it does nothing while the gateway is not set up.

### The adapter

`adapter.mjs` has the scan plug's shape (`id`, `firstRunDays`, `overlapDays`, `read(job, onRow)`)
plus `available()` and `fetchIssue(job)`. While unconfigured it calls nothing and answers
`not_available_yet`. It is set up only with `ALPHAGEO_GATEWAY_ORIGIN` (or
`ALPHAGEO_HARVEST_BASE`), `ALPHAGEO_HARVEST_TOKEN` **and** `FARM_FORECAST_GATEWAY=1`: the last
is the gateway owner's yes to this contract, so a gateway set up for scans is still never asked
for forecasts early. 20 s deadline, no redirects followed, at most 4 MB, JSON only; a 404 means
not available yet. A gateway 5xx, a refusal or a bad document gives the customer a plain "did not
give a usable answer" and stores nothing.

It is **not registered with the scan engine** (`scans/adapters.mjs`). The engine stores one
number per reading in `farm.observation.value`, which would break rule 1. The feature's own
worker stores ranges in `farm.crop_forecast`. To run it through the engine, the engine needs a
way to store ranges first.

The stand-in for tests (`tests/fixtures/scan-forecast-adapter.mjs`) is loaded only when
`FARM_FORECAST_ADAPTER` points at it and `NODE_ENV` is not production. It runs the real
`check()`.

## Who sees what

- Another customer: 404 on every farm route; its suppliers are 404 when used here; it sees none
  of our contracts; its contract report holds only its own.
- Viewers read forecasts and contracts; only owners and managers refresh, add, change or remove.
- People limited to one supplier: they read their own farms' forecasts and yield reports. Contracted
  volumes are the buyer's terms: the routes refuse them (`whole_account_only`), the table's own
  restrictive policy shows and accepts nothing for them, and the contract report is refused to
  them because `report.contract` is not in `ACCOUNT_VIEWS`.
- Reports hold no ids, no people's names and no notes.

## Outside sources

Only the AlphaGeo gateway, our own service. `scan.forecast` is marked `calls_outside` (625), so a
trial needs a checked card. No public data source is used.

## Left out, and why

- **The real gateway call was never made.** There is no endpoint; everything ran against
  stand-ins.
- **Accuracy.** Nothing here has been checked against real harvests or deliveries. The
  thresholds (3 seasons; likely = low end reaches the volume) are starting points.
- **Signed customer claim** (`gateway/claim.mjs`). The forecast request names no customer, so the
  claim is not sent. If the gateway owner wants one, the platform's claim helper must be exposed
  in the kit.
- **Contract volumes per farm**, contract documents, prices and delivery dates. Only one volume
  per supplier, crop and season.
- **A supplier's own view of its contract.** Refused by decision above; say if suppliers should
  see their own.
- **Unit conversion between bushels and weight.** Needs a test weight per crop.
- **A credit price.** None is set (`credits` is NULL); the owner decides.

## Settings

- `FARM_FORECAST_GATEWAY=1`: the gateway owner has confirmed the forecast endpoint. Off by default.
- `FARM_FORECAST_ADAPTER`: a stand-in adapter file, tests only, ignored in production.
