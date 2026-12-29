# Water-use and heat scan (`scan.thermal`)

Built 2026-12-29, switched off (state `planned`). It waits for the AlphaGeo gateway, which does not serve this scan yet. The report built on it is in `report-stress.md`; the chemistry screen in `scan-hyperspectral.md`.

> **DRAFT: to be confirmed with the gateway owner.** The data contract below is our proposal. No real gateway answer has been seen. Contract version: **`farm.sat-thermal.v0-draft`**.

## What it does

- For each zone: how much water the crop used on the day of each satellite heat pass, how far it fell short of the water it could have used, and how much warmer or cooler it read than matched land on the same pass.
- A number is shown only when our science team has qualified it at tier **T1 or above**. Below that, the zone says **"Not yet qualified"** with the certainty wording the RF2 views already use ("Not yet checked well enough to show.") and no number.
- Water use is what the crop and soil gave off, not what the field needs. **The scan never starts, stops or changes watering** and never says how much to water.
- Panel: farm page, Water tab, "Water use and heat", after ThermalIQ's "Heat contrast".
- Route: `GET /farm/farms/:farmId/scan-thermal` (everyone in the account; keeps reading while paused).
- Today every farm shows: "Not available yet: the satellite service for this scan is not connected. Nothing has been measured, so this is not an all-clear."

### How it differs from ThermalIQ

ThermalIQ (`thermal-iq`, on) shows heat contrast from the science team's imported estimates (`farm.science_estimate`). This scan is the gateway-fed run itself, scheduled like the crop-health scan. Its heat wording, the +2 K (3.6 °F) review mark, the list of what else could explain a warm zone and the K to °F rule are ThermalIQ's own (`features/thermal-iq/rules.mjs`), imported, not copied. Water use comes from the gateway's science, not OpenET (the owner dropped OpenET on 2026-12-21).

## The draft data contract

### Request (proposed)

`POST /api/farm/zone-readings` on the gateway, with the bearer token and the signed customer claim (`gateway/claim.mjs`), like every `/api/farm/*` call:

```json
{ "product": "thermal", "contract": "farm.sat-thermal.v0-draft",
  "start": "2026-09-01", "end": "2026-12-29",
  "zones": [{ "ref": "<our zone id>", "geometry": { "type": "Polygon", "coordinates": [] } }] }
```

### Answer

A `farm.signal.v1` FeatureCollection with these top-level fields:

| Field | Value | If not |
|---|---|---|
| `schema` | `farm.signal.v1` | the run fails: `wrong_schema` |
| `contract` | `farm.sat-thermal.v0-draft` | the run fails: `wrong_contract` |
| `complete` | `true`: every pass in the dates was considered | the run fails: `incomplete` (an answer cut short is never a complete run) |
| `features` | array, one feature per measurement per zone per pass | the run fails: `malformed` |

A failed run stores nothing and costs nothing.

### Each feature's `properties`

| Field | Meaning | Required |
|---|---|---|
| `zoneRef` | the zone `ref` we sent. A ref we did not send fails the whole run (`unknown_zone`): a reading never lands on another zone. | yes |
| `day` | UTC date of the pass, `YYYY-MM-DD`, inside `start`..`end` (others are ignored) | yes |
| `acquiredAt` | UTC time of the pass (ISO 8601) | yes, else `no_date` |
| `measurement` | one of the table below | yes, else `unknown_measurement` |
| `value` | the number, in `unit` | yes; `null` or not a number is withheld as `missing`, **never stored as 0** |
| `unit` | exactly the unit in the table | yes, else `wrong_unit` |
| `uncertainty` | per reading, one standard deviation, same unit, above 0 | yes, else `no_uncertainty` |
| `uncertaintyKind` | `1sigma` | stored as `1sigma` |
| `nativeResolutionM` | the sensor's native pixel size for this reading, metres | yes, else `no_resolution` |
| `pixels` | native pixels wholly inside the zone | yes, else `no_support` |
| `minPixels` | the fewest pixels the science supports for one zone (the **minimum supported scale**) | yes; `pixels < minPixels` is withheld as `below_min_scale` |
| `sensor` | e.g. `landsat-8-tirs`, `landsat-9-tirs2`, `ecostress` (1 to 64 characters) | yes, else `no_sensor` |
| `sceneId`, `cloudPct` | the scene, and its cloud share 0..100 | optional |
| `qualification` | `UNQUALIFIED`, `T1_L`, `T1_F`, `T2_COMPONENT`, `T2_SCIENCE_CORE`, `T2_PRODUCT` (AlphaGeo's ladder) | missing or unknown is stored as `UNQUALIFIED` |
| `origin` | `observed` or `public_reference`; `simulated` is never stored | yes, else `no_origin` |
| `contract` | as above, if given | must match, else `wrong_contract` |

Anything else in a feature (an action, a command, a schedule, `recommendedAction`) is **dropped**: only the fields above are kept. That is how "never trigger automatic irrigation" holds whatever the gateway sends.

### Measurements

| `measurement` | Meaning | Unit | Possible range (outside is `impossible`) | On screen |
|---|---|---|---|---|
| `et_actual` | actual evapotranspiration on the day of the pass | `mm/d` | 0 to 20 | inches a day (÷ 25.4), with its uncertainty |
| `water_stress_index` | 1 − actual / potential evapotranspiration | `index` | 0 to 1 | "N out of 100", 0 = no shortfall |
| `heat_contrast` | zone surface temperature minus matched reference land on the same pass | `K` | −30 to +30 | °F (× 1.8, a difference), with ThermalIQ's review mark |

Resolution and the minimum scale are **not assumed by the app**: the gateway states both with every reading, because they differ by sensor and product. The ranges are our sanity limits, not science.

### Mapping onto `farm.signal.v1`

| signal.v1 field (today) | Use here |
|---|---|
| `measurement`, `value`, `acquiredAt`, `sceneId`, `cloudPct` | as in signal.v1 |
| `tier` | **not used.** In signal.v1 it means T1 regulatory / T2 evidence / T3 screening, a different ladder. The draft asks for a separate `qualification`. |
| `confidence` | **not used.** A model's confidence score is not an uncertainty. The draft asks for `uncertainty`. |
| `category`, `name`, `source`, `recommendedAction`, `mapStyle` | ignored (`recommendedAction` deliberately) |
| added by the draft | `zoneRef`, `day`, `unit`, `uncertainty`, `uncertaintyKind`, `nativeResolutionM`, `pixels`, `minPixels`, `sensor`, `qualification`, `origin`, `contract` |

### How it is stored

The scan engine stores one row per zone, measurement and day in `farm.observation` (`source_type 'satellite'`, `provider 'AlphaGeo'`, `collection` = the contract version). `props` holds `uncertainty`, `uncertainty_kind`, `qualification`, `sensor`, `native_resolution_m`, `pixels`, `min_pixels`, `origin`, `contract` and `scan: 'scan.thermal'`. When the gateway sends the same measurement twice for a zone and day, the smaller uncertainty is kept. A pass seen before is updated, never charged again.

## Code

| What | Where |
|---|---|
| Contract and honesty rules (pure) | `app/api/v1/farm/features/_sat/contract.mjs` |
| Reading stored rows | `app/api/v1/farm/features/_sat/read.mjs` |
| Adapters | `app/api/v1/farm/scans/gateway-adapters.mjs`, registered in `scans/adapters.mjs` |
| Rules and words | `app/api/v1/farm/features/scan-thermal/rules.mjs` |
| Route | `app/api/v1/farm/features/scan-thermal/feature.mjs` |
| Catalogue wording | `app/api/v1/db/sql/687_feat_scan-thermal.sql` (built, state untouched, `tests` gate) |
| Panel | `app/src/crm/features/scan-thermal/index.tsx` |
| Stand-in (tests only) | `app/tests/fixtures/scan-thermal-gateway-standin.mjs`, `scan-thermal-standin.mjs`, `scan-hyperspectral-standin.mjs` |
| Tests | `app/tests/unit/scan-thermal.test.mjs`, `app/tests/integration/scan-thermal.test.mjs` (also covers the report and the chemistry screen) |

## The adapters

Both fit the plug in `scans/adapters.mjs` and add `available()`:

- **Not available yet** until three things are set: the gateway address (`ALPHAGEO_GATEWAY_ORIGIN` or `ALPHAGEO_HARVEST_BASE`), its token (`ALPHAGEO_HARVEST_TOKEN`), **and** `ALPHAGEO_SAT_CONTRACTS` naming the contract version the gateway owner has confirmed (comma-separated, e.g. `farm.sat-thermal.v0-draft`). Nobody sets the last one until the draft is confirmed, so even a configured gateway is never asked.
- While not available, `startScan()` answers `{ state: 'not_available', reason: 'not_available_yet', detail }` before anything else: no scan row, no credits held, nothing called.
- The default transport calls nothing even if told it is available: there is no confirmed endpoint. When the owner confirms one, the transport is the only code to write.
- Tests plug a stand-in transport into the **same** adapter (`SCAN_ADAPTERS`), so a stand-in answer goes through exactly the checks a real one would. The stand-in refuses to load where `NODE_ENV=production`.

## The honesty rules, and the tests that hold them

| Rule | Enforced in | Tests |
|---|---|---|
| Nothing below T1 is shown unless it carries "Not yet qualified" | `enforceTier()` is the last step of every item: below T1 every number, the sentence carrying it and any judgment (the review mark) are replaced by the wording | unit "tiers", "below T1…"; integration "the screen…", "the report…" (no number, no digit in the words, the stored 5.5 never appears) |
| Never trigger automatic irrigation | only whitelisted fields are stored; no worker, email, alert or event of its own; words checked | unit "only whitelisted fields…", "the words never tell anyone to water"; integration: the command is not stored, no email queued, no event mentions irrigation, valves or pumps |
| Missing is not zero | `null`/non-numbers withheld as `missing`; no reading → `no_data` | unit "missing is not zero"; integration: nothing stored as 0, the null reading absent |
| Simulated never on customer farms | never stored (`simulated`); refused again when read; customers see `observed` only, demo accounts also `public_reference`, labelled | unit and integration "simulated…", "a customer sees observed readings only…" |
| Chemistry is never a measurement | see `scan-hyperspectral.md` | |
| The raw readings list stays out | `GET /farm/observations` leaves out `scan.thermal` and `scan.hyperspectral` rows, so the rules above cannot be bypassed | integration "the raw observations list…" |

## Changes outside the feature folders (for the platform owner)

1. `scans/adapters.mjs`: registers the two gateway adapters (three lines).
2. `scans/engine.mjs`: `startScan()` asks an adapter's optional `available()` first; not available → `not_available_yet`, no run (three lines). Other adapters have no `available()` and are unaffected.
3. `farm/observations.mjs`: leaves the two scans' rows out of the raw list (one condition).
4. `tests/unit/long-lists-render.test.mjs`: the two new zone lists added to the 25-item render check (it requires every list that uses the limiter).
5. `report-stress` and `scan-thermal` import ThermalIQ's rules (`../thermal-iq/rules.mjs`) to reuse its wording instead of copying it, which steps outside "kit and own folder". If ThermalIQ changes its review mark, these follow.

## Needed before it can be switched on

- The gateway owner confirms or changes this contract and the endpoint. Then write the transport in `gateway-adapters.mjs` and set `ALPHAGEO_SAT_CONTRACTS`.
- **The engine's job has no customer id.** The signed claim needs the session's customer, so the engine must pass `tenant` in the job (or the adapter must be given it) before a real transport can sign its call.
- `calls_outside` (625, card gate) is not set on `scan.thermal`. Scans already need a checked card to run on a trial; reading stored rows calls nothing. Set it if the owner wants reads blocked too.
- The data-export download (`data-export`) holds greenness only, so these readings are not in a person's download yet.
- Real farms, approved limits wording, and a measured cost below the 2 credits per 50 acres per pass already in the catalogue.

## Thresholds

- +2 K (3.6 °F) review mark: ThermalIQ's, from the RF2 kit; provisional, untested.
- 30 days: a pass older than this says how old it is. Our choice (about two missed Landsat cycles).
- Ranges in the measurement table: sanity limits, our choice.

## Not verified

- Everything about the gateway: no endpoint, no real answer, no confirmation of units, tiers, resolutions or minimum pixels.
- Whether 120 days of first-run history and 16 days of overlap suit thermal passes.
- The panels and the report were seen in a browser (desktop and 390 px) only with stand-in readings, on a throwaway database, 2026-12-29. Print, dark colours and a real gateway were not checked.
