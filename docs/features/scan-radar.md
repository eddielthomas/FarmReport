# Radar scans and their reports (`scan-radar`)

Built 2026-12-29, **switched off**. The owner chose to build the satellite-scan screens and reports now, against a draft data shape, and to switch them on once AlphaGeo serves the readings through the gateway. That is not live yet: the gateway coordinator has been asked for a plan and dates.

| Catalogue id | Name | What it is | State |
|---|---|---|---|
| `scan.radar` | Flood and crop-loss scan | standing water and sudden change, seen through cloud | built, planned |
| `scan.lband` | Soil moisture under crops | from long-wave (L-band) radar; contract in `scan-lband.md` | built, planned |
| `report.flood` | Flood and standing water | which zones were under water, by date, with uncertainty | built, planned |
| `report.allweather` | All-weather change watch | what changed while it was cloudy | built, planned |

Migrations: `685_feat_scan-radar.sql` (the two scans), `686_feat_scan-radar__reports.sql` (the two reports). Each marks its rows built, keeps state `planned`, says in its summary and limits that it waits for our radar service, and records the `tests` gate. Nothing is switched on anywhere but in throwaway test databases.

---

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

- Crop loss.
- A confirmed flood boundary.
- Leak detection or irrigation detection.
- Stage on the science side: **no flood lane exists**. Sentinel-1 C-band change work is DEV, and the irrigation test failed its frozen three-campaign rule.

### What on today's screens and reports conflicts with it

| Where | What it shows today | What must change before switch-on |
|---|---|---|
| Catalogue name `scan.radar` (`341_platform_catalogue_seed.sql`), panel title and its error lines (`src/crm/features/scan-radar/index.tsx`: "Flood and crop-loss scan"), migration comment in `685_feat_scan-radar.sql` | "Flood and crop-loss scan" | Drop "crop-loss" from the name, panel title, error lines and comments, for example "Standing water and change (radar)". |
| `report.flood` name and summary (`341`, `686_feat_scan-radar__reports.sql`), report heading (`Reports.tsx` `FloodReport`, kind "Flood and standing water") | "Flood and standing water"; "Which zones were under water", "Which areas are under water" | No flood lane exists, so nothing may read as a confirmed flood. Rename ("Possible standing water"), and say "radar read as water", not "under water". |
| Flood report verdicts and acres (`rules.mjs` `waterPass`, `composeFlood`; `Reports.tsx` labels) | "Water seen" per pass, and water as acres with a low to high range | "Water seen" plus acres reads as a measured flood extent. Change the verdict to "possible water", or show acres only once a flood lane exists and is qualified. The text already says "not exactly where"; keep that. |
| All-weather change report (`composeAllWeather`, label "Changed") | "Changed", with harvest, tillage and flattened crops among the possible causes | Allowed only as long as nothing turns a change into crop loss. Check the highlights and summary wording when switching on. |
| Panel (`index.tsx`) for readings below T1 | Numbers with the "Not yet qualified" badge | With T1 at 0/10 every reading would be below T1. The owner kept this, but none of the never-show items may appear even with the badge. |
| `water-map` (depends on `scan.radar`) | Not changed by this feature | Check its wording for flood, leak or irrigation words before `scan.radar` goes on. |
| Stand-in `tests/fixtures/scan-radar-standin.mjs`, browser check on made-up readings | Tests only, refuses production | Fine as tests. If any sample is ever shown on a screen (a demo, a screenshot for sales), label it "Sample, not a measurement" and use no real farm or zone names. |

## The draft data contract: `farm.radar.v0-draft`

> **DRAFT: to be confirmed with the gateway owner.** Nothing here has been agreed with the gateway. Every field name, unit and rule below is the app's proposal, written so the gateway owner can say yes, no, or "like this instead". Code: `app/api/v1/farm/features/scan-radar/contract.mjs`.

### How it is asked for

The radar scans read through the existing relay, with its deadline (20 s), size cap, redirect refusal and signed customer claim (`gateway.mjs` `farmSignals`, `docs/core/relay.md`). One call per zone and run:

```
GET /api/farm/signals-by-bbox
    ?bbox=W,S,E,N                     the zone's bounding box, lon/lat, 6 decimals
    &type=radar.water_fraction,radar.change_fraction,radar.backscatter_change_db
    &from=YYYY-MM-DD&to=YYYY-MM-DD    acquisition days, inclusive
    &contract=farm.radar.v0-draft
X-Farm-Tenant / X-Farm-Claim          the session's customer, signed (gateway/claim.mjs)
```

No customer id or project id is ever put in the query (`withoutTenantQuery`, `withoutProjectQuery`): the gateway takes them from the signed claim, as for every farm call.

### What comes back

The existing `farm.signal.v1` FeatureCollection (`docs/11_FARM_RELAY_ROUTER_SPEC.md` §1.3). Each radar feature keeps the usual `farm.signal.v1` properties and adds **one object, `radar`**, that this contract defines:

```json
{
  "type": "Feature",
  "geometry": null,
  "properties": {
    "measurement": "radar.water_fraction",
    "value": 0.21,
    "confidence": null,
    "acquiredAt": "2027-01-05T11:52:10Z",
    "sceneId": "S1A_IW_GRDH_1SDV_20270105T115210_…",
    "tier": "T1",
    "source": "sentinel-1",
    "radar": {
      "contract": "farm.radar.v0-draft",
      "origin": "observed",
      "unit": "fraction",
      "sigma": 0.03,
      "mission": "Sentinel-1",
      "sensor": "C-SAR",
      "band": "C",
      "polarisation": "VV+VH",
      "pass": "ascending",
      "relativeOrbit": 63,
      "provider": "Copernicus",
      "collection": "sentinel-1-grd",
      "nativeResolutionM": 20,
      "scaleM": 20,
      "minScaleM": null,
      "looks": 40,
      "coverage": 0.98,
      "reference": { "from": "2026-12-12", "to": "2026-12-24" }
    }
  }
}
```

### Measurements

| `measurement` | Stored as | Unit | Range | Kind | Means |
|---|---|---|---|---|---|
| `radar.water_fraction` | `radar_water_fraction` | `fraction` | 0 to 1 | absolute | share of the zone read as open standing water on this pass |
| `radar.change_fraction` | `radar_change_fraction` | `fraction` | 0 to 1 | change | share of the zone whose radar picture changed significantly against `reference` |
| `radar.backscatter_change_db` | `radar_backscatter_change` | `dB` | −30 to +30 | change | change of the zone's mean backscatter against `reference` |

A value outside its range is a fault, never a reading. "Absolute" means a value on its own scale (it needs a calibrated sensor); "change" means a difference against the reference period, which is then required.

### Fields of `radar`

| Field | Required | Meaning |
|---|---|---|
| `contract` | yes | `farm.radar.v0-draft`. Anything else is not read (`unknown_contract`). |
| `origin` | yes | `observed`, `public_reference` or `simulated`. **Only `observed` is ever stored.** |
| `sigma` | yes | the reading's one-standard-deviation uncertainty, in the measurement's unit, > 0. Without it the reading is held back. |
| `unit` | no | if given, must equal the unit above. |
| `mission`, `sensor`, `band`, `polarisation` | no | e.g. Sentinel-1 / C-SAR / C / VV+VH. `mission` decides the NISAR rule. |
| `pass` | no | `ascending` or `descending`. |
| `relativeOrbit` | no | integer track number. |
| `provider`, `collection` | no | stored with the reading (`farm.observation.provider`, `collection`). |
| `nativeResolutionM` | no | the sensor product's pixel size, metres. |
| `scaleM` | moisture only | the scale the value stands for, metres (after any averaging). |
| `minScaleM` | no | the smallest scale the gateway says this measurement supports. |
| `looks` | no | number of looks behind the value; used to keep the better of two readings of one day. |
| `coverage` | no | share of the zone the pass saw, 0 to 1. Below 0.5 the reading is held back (starting point). |
| `reference` | change only | `{ from, to }` days of the period the change is measured against. |

On `properties`: `tier` is the qualification tier, one of `none`, `DEV`, `T1`, `T2` (anything else is taken as `none`); `acquiredAt` is required; `sceneId` is kept for the record; `value` must be a number (missing is not zero). `confidence` is not used: the uncertainty is `sigma`.

### Native resolution and minimum scale

- Sentinel-1 IW GRD is about 20 m (`nativeResolutionM`). The app never shows radar pixels or a map: every reading is **one value for the whole zone** (a share, or a mean change). So the minimum supported scale for these three measurements is the zone itself; no zone-size floor is applied beyond what the gateway's `coverage` says.
- Soil moisture has its own scale rule: see `scan-lband.md`.

### Mapping onto `farm.signal.v1` and into the app

| farm.signal.v1 | App (`farm.observation`) |
|---|---|
| `measurement` | `measurement` (table above) |
| `value` | `value` (never filled when missing) |
| `acquiredAt` | `acquired_at`; its UTC day is the reading's day (`external_id = measurement:zone:day`) |
| `sceneId` | `scene_id` |
| `tier` | `props.tier` |
| `radar.sigma`, `pass`, `mission`, … | `props.sigma`, `props.pass`, `props.mission`, … |
| `radar.provider`, `collection` | `provider`, `collection` |
| (radar sees through cloud) | `cloud_pct` null |
| (which scan) | `props.scan = 'scan.radar'` |

One reading per zone, day and measurement. When two arrive, the one with more looks is kept, then the smaller `sigma`, then the lower scene id.

### Open questions for the gateway owner

1. **Polygon or bounding box?** The app sends the zone's bounding box, so an irregular zone gets a value for its box. A polygon (or the AOI id the relay already registers) would be exact.
2. **Which water product and which change test** stand behind `water_fraction` and `change_fraction`, and what their `sigma` really is (per pass, or a stated product figure).
3. **Reference period** for change: the gateway's choice, or one the app asks for?
4. **What T1 and T2 mean for these measurements**, and who sets the tier.
5. **Re-processing:** if a pass is re-read later, does it come with the same `sceneId`? The app replaces a zone's reading of that day.
6. **Volume:** passes per zone per month, so the cost per pass can be measured before a price is approved.

---

## What the app does with it

### The door: `contract.mjs` `toRow()`

Every feature from the gateway goes through one function before anything is stored. It is held back (counted in the run's `withheld`, never stored) when:

| Reason | When |
|---|---|
| `malformed` | no properties or `radar` object; wrong unit; a change with no reference; coverage out of 0..1 |
| `unknown_contract` | `radar.contract` is not this scan's |
| `not_observed` | `origin` is not `observed` (simulated and reference values **never** reach a customer farm) |
| `no_date` | no usable `acquiredAt` |
| `no_value` | value missing, null, NaN or not a number: **missing is not zero** |
| `impossible_value` | outside the measurement's range |
| `no_uncertainty` | `sigma` missing or not > 0 |
| `nisar_before_fix` | NISAR, and the day (or the reference period's start) is before 2026-12-29 |
| `finer_than_supported` | soil moisture finer than its minimum scale (`scan-lband.md`) |
| `partial_cover` | `coverage` under 0.5 |

A feature that is not a measurement of this scan (the gateway may send other signals for the same box) is ignored.

### The adapters: `app/api/v1/farm/scans/gateway-radar.mjs`

`scan.radar` and `scan.lband` fit the scan plug (`scans/adapters.mjs`) and are registered there. They read through `gateway.mjs` `farmSignals()`.

- **While the gateway is not set up they do nothing.** `available()` answers `gateway_unconfigured` (no origin or token, the relay's 503) or `claim_unconfigured` (no `ALPHAGEO_FARM_CLAIM_KEY`: the gateway would refuse every farm call). The engine then returns `not_available` before any access check, run row, credit hold or call. The scheduled worker therefore starts nothing.
- One zone failing (gateway refused, not answering, wrong shape) is an error row; the others go on. A run where every zone failed fails, and costs nothing.
- First run 120 days of history, 14 days looked at again on each run. Starting points.
- **The stand-in** `app/tests/fixtures/scan-radar-standin.mjs` is for tests only: loaded through `SCAN_ADAPTERS` by a test, refuses to load where `NODE_ENV=production`, and its features pass the same door. A unit test checks no app file imports it.

### Screens (`app/src/crm/features/scan-radar/`)

On the farm's **Water** tab, each shown only to customers who may use its capability (and still while paused):

- **Flood and crop-loss scan** (`GET /farm/farms/:farmId/scan-radar`): per zone, the newest standing-water share, changed share and radar echo change, each with its uncertainty, date, mission and pass; every reading of the last 90 days in a table.
- **Soil moisture under crops** (`GET /farm/farms/:farmId/scan-lband`): see `scan-lband.md`.

When nothing has arrived and the gateway is not connected, each panel says: "Not available yet. … comes from our radar service, which is not connected yet. Nothing shown here is a reading until it is." When it is not connected but older readings exist, they are shown with a line saying no new passes are coming in.

### Reports

Both are stored whole, carry no ids, people or notes, list what is missing and where each fact comes from, and print.

**Flood and standing water** (`flood`, `report.flood`). For each zone, every water reading in the period by date: the share, acres (share × zone area), and the likely range (value ± 2 sigma, clamped to 0..1, also in acres), seen as:

- *Water seen*: even the low end is above 5% of the zone;
- *No water seen*: even the high end is below 5%;
- *Unclear*: anything between.

The summary counts qualified passes only. Readings below T1 are listed with "Not yet qualified" and never counted.

**All-weather change watch** (`allweather`, `report.allweather`). The gaps are stretches of more than 10 days with no clear crop-health pass on a zone (from the customer's crop-health readings, when they have that capability; otherwise the whole period is one gap, and the report says so). For each gap, every radar change reading inside it, seen as:

- *Changed*: |change| − 2 sigma is beyond 1.5 dB, or the changed share's low end is above 10%;
- *Steady*: clearly within those marks;
- *Unclear*: anything between.

A clear pass on a gap's edge day closes the gap; a radar pass on that day is not inside it. The summary counts qualified passes only.

A farm with no radar reading in the period has nothing to report: 422, nothing charged.

### Thresholds, and where they came from

All are starting points in `RULES` (`rules.mjs`) or `contract.mjs`. **None has been tested on a farm.**

| Setting | Value | Where it came from |
|---|---|---|
| `waterShare` | 5% of the zone | Our choice: small enough to see a wet corner, large enough not to call speckle water. |
| `changeDb` | 1.5 dB | Our choice, of the order of the speckle of a zone-averaged Sentinel-1 pass. Not measured. |
| `changeShare` | 10% of the zone | Our choice. |
| `spread` | ± 2 sigma | "Clearly": about 95% if the stated uncertainty is Gaussian, which nobody has checked. |
| `gapDays` | 10 days | Two Sentinel-2 revisits (5 days at the equator: `certainty-labels.md`). |
| `MIN_COVERAGE` | 0.5 | Our choice: less than half a zone seen is not a reading of the zone. |
| `firstRunDays`, `overlapDays` | 120, 14 | As the crop-health scan; 14 covers one Sentinel-1 repeat. |

### The honesty rules, in code and tested

| Rule | Where it is enforced | Tests |
|---|---|---|
| Below T1, shown only with "Not yet qualified" | `rules.mjs` `present()` gives every reading below T1 the label; reports list them and keep them out of every summary | unit: every combination of tier, origin, value and sigma; integration: the panel's answer, the flood report |
| Soil moisture never finer than supported; 100 m draft minimum; ≤ 40 m single-date never | `contract.mjs` `toRow()` at storage, again in `present()` on reading, plus the zone-size floor | unit and integration (`scan-lband.md`) |
| Never an irrigation detector | no such wording anywhere; the moisture caveat says it does not tell whether a field was irrigated | unit: every file of the feature and both migrations are scanned |
| NISAR before 2026-12-29 invalid | `toRow()` and `present()` | unit; integration (a pre-fix NISAR reading is not stored) |
| Missing is not zero | `toRow()` (`no_value`), `present()`, nothing fills a gap; missing acres stay null | unit; integration (null value not stored) |
| Simulated never shown on customer farms | `toRow()` stores only `observed`; `present()` refuses anything else, also a row stored by mistake | unit; integration (simulated sent, not stored; one inserted by hand, not shown) |

### The "Not yet qualified" wording

The task asked for "the certainty-labels 'not yet qualified' wording". **`certainty-labels` has no such level**: its levels are Well / Partly / Thinly supported, and RF2's `REASONS.not_qualified` reads "Not yet checked well enough to show", which is a reason for hiding, not a label for showing. So this feature defines the label itself (`rules.mjs` `NOT_QUALIFIED`):

> **Not yet qualified.** Our science team has not yet checked this kind of reading well enough to rely on. It is shown so you know it exists. Do not act on it alone.

The badge (`Qualified.tsx` `NotQualified`) has the certainty labels' look with no bars filled, and its meaning is always printed beside it. If the owner prefers that below-T1 readings are not shown at all, change `present()` to return null when `!qualified`: one line, and the tests say where.

## Changes to shared files (platform)

Small and additive; listed so whoever merges can check them.

1. `app/api/v1/farm/scans/adapters.mjs`: imports and registers the two radar adapters; the plug's comment now documents `read(job, onRow, ctx)` and the optional `available()`.
2. `app/api/v1/farm/scans/engine.mjs`: `startScan` asks `adapter.available()` first (not available: nothing started, nothing charged); `run` passes `{ tenantId, farmId }` as the third argument of `read()`, so an adapter can sign the claim for the run's customer. The crop-health adapter ignores it.
3. `app/api/v1/farm/gateway.mjs`: appended `gatewayReady()` and `farmSignals()` (server-side only, no route). They reuse `callGateway` and the query sanitisers.
4. `app/tests/integration/catalogue.test.mjs`: its "unbuilt cannot be switched on" example was `scan.radar`, now built; it uses `scan.hyperspectral` instead.

The feature imports `radarAvailability` from `scans/gateway-radar.mjs` (not from `kit.mjs`). If the platform prefers, re-export it from the kit.

## Left out, and why

- **No "check now" button.** The radar scans run on the schedule (`SCAN_WORKER=1`) once switched on. A button would start a gateway call per zone; it can be added when the owner decides.
- **No alerts.** A wet pass raises nothing. Whether standing water should alert, and after how many passes, is a decision for when real readings exist.
- **No map of where the water is.** Only a share per zone is stored: the app processes no images (decision D1). A water mask would come from the gateway's tiles.
- **No price measured.** `scan.radar` keeps its seeded 1 credit per 50 acres per pass (draft plans charge nothing). The cost gate needs real passes.
- **Water-map** (`water-map`) depends on `scan.radar` but was not changed.

## Settings

None of its own. It uses the relay's: `ALPHAGEO_GATEWAY_ORIGIN` (or `ALPHAGEO_HARVEST_BASE`), `ALPHAGEO_HARVEST_TOKEN`, `ALPHAGEO_FARM_CLAIM_KEY`. Scans run only where `SCAN_WORKER=1`.

## Tests

- `node --test tests/unit/scan-radar.test.mjs`: 36 tests. The contract door, moisture scale, NISAR, the qualification label, both reports, the wording scans, the adapters and engine with the gateway not set up, the stand-in.
- `node scripts/dev/test.mjs --features scan-radar tests/integration/scan-radar.test.mjs`: 19 tests through the real adapters, scan engine and API, against a stand-in gateway that checks the signed claim: built and planned, migrations twice, off refused with no gateway call, "not connected" through the harness's API process, a scan signed for the session's customer storing only honest readings, twice changes nothing, a failing gateway (nothing stored, nothing charged, nothing internal shown), a wrong answer shape, the panel's labels, a mis-stored simulated row never shown, moisture scale and NISAR, both reports, empty farm 422, another customer 404, viewer, bad ids, paused.
- `node scripts/dev/typecheck.mjs src/crm/features/scan-radar`: no new type errors.
- Browser check, 2026-12-29: the worktree's own API on a throwaway database with made-up readings stored through `toRow`, and its own vite. Water tab with readings while "not connected", the "Not available yet" state on a farm without readings, both reports, and the water tab and flood report at 390 px wide (no sideways page scroll). It found one wording bug (two readings of one pass counted as two passes in the all-weather summary), now fixed and unit-tested.

## Not verified

- **Nothing has been run against the real gateway.** The gateway does not serve radar signals yet; every reading in the tests is made up, and the contract is the app's draft.
- The thresholds have not been tried on a farm or shown to a grower.
- Whether the gateway's `sigma` will be per pass, and Gaussian, is unknown: the ± 2 sigma ranges assume it is.
