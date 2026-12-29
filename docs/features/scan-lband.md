# Soil moisture under crops (`scan.lband`): draft data contract

Part of the `scan-radar` feature: code, screens, tests and the shared rules are described in `scan-radar.md`. This page is the soil-moisture contract and its rules. Built 2026-12-29, **switched off** (`685_feat_scan-radar.sql`, state `planned`).

> **DRAFT: to be confirmed with the gateway owner.** Contract version `farm.lband.v0-draft`. Nothing here has been agreed with the gateway. Code: `app/api/v1/farm/features/scan-radar/contract.mjs`.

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

- Percent soil moisture.
- Root-zone values or depth values.
- Anything at 40 m or finer from one date.
- Stage on the science side: DEV, exploratory (NISAR, Lab 1); scoring has not started. **The draft 100 m minimum is NOT confirmed.**

The science side's simulation (0.5 dB day-to-day variation, 4 dates) shows how coarse this is. A 250 m cell needs a wet patch about 400 / 200 / 100 m across to show a 5 / 10 / 20 vol% rise. A 100 m cell needs about 400 / 200 / 50 m. Real fields may be worse, and plants, dew and season can look like moisture.

### What on today's screens and reports conflicts with it

| Where | What it shows today | What must change before switch-on |
|---|---|---|
| Moisture value on the panel and in its words (see "Measurement" above; `scan-radar/rules.mjs` `present()`, `index.tsx`) | "27% (± 4%) water by volume" | This is percent soil moisture. Show no percentage, and no m³/m³ value as a moisture amount. What may be shown has to be agreed with the science side first. |
| "Native resolution and minimum supported scale" above, `contract.mjs` / `rules.mjs` `minMoistureScale`, the catalogue limits in `685_feat_scan-radar.sql`, the panel's too-small line | "The draft minimum supported scale is 100 m"; a stated `minScaleM` above 40 m is believed; "Zones need at least 2.5 acres ... finer than that it is not supported" | 100 m is not confirmed, so neither the 100 m floor nor any gateway-stated minimum above 40 m may be taken as supported. The 40 m single-date ban stays, but it is not enough. Reword the panel and limits so they do not imply 100 m is supported, and get a confirmed minimum first. |
| Open question 2 above (depth) | Asks the gateway to add a depth field before launch | A depth field may be kept for the record, but no depth or root-zone value may be shown. |
| Readings below T1 on the panel | Shown with "Not yet qualified" | With T1 at 0/10 every reading is below T1. Even with the badge, no percent value may be shown. |
| Stand-in readings in tests (`scan-radar-standin.mjs`) | Made-up NISAR moisture values | Tests only. Any sample shown on a screen must be labelled "Sample, not a measurement" and use no real field names. |

## How it is asked for

As the radar scan, one call per zone and run, through the relay with the signed customer claim:

```
GET /api/farm/signals-by-bbox?bbox=W,S,E,N&type=lband.soil_moisture&from=YYYY-MM-DD&to=YYYY-MM-DD&contract=farm.lband.v0-draft
```

## What comes back

A `farm.signal.v1` FeatureCollection; each moisture feature carries the `radar` object of `scan-radar.md` with `contract: "farm.lband.v0-draft"`:

```json
{
  "type": "Feature",
  "geometry": null,
  "properties": {
    "measurement": "lband.soil_moisture",
    "value": 0.27,
    "acquiredAt": "2027-01-06T01:10:00Z",
    "sceneId": "…",
    "tier": "DEV",
    "radar": {
      "contract": "farm.lband.v0-draft",
      "origin": "observed",
      "unit": "m3/m3",
      "sigma": 0.04,
      "mission": "NISAR",
      "sensor": "L-SAR",
      "band": "L",
      "pass": "descending",
      "relativeOrbit": 12,
      "provider": "NASA-ISRO",
      "collection": "…",
      "nativeResolutionM": 200,
      "scaleM": 200,
      "minScaleM": 100,
      "coverage": 1
    }
  }
}
```

## Measurement

| `measurement` | Stored as | Unit | Range | Kind |
|---|---|---|---|---|
| `lband.soil_moisture` | `lband_soil_moisture` | `m3/m3` (volumetric water content) | 0 to 0.6 | absolute |

0.6 is above the porosity of any common farm soil; a larger value is a fault. Shown to customers as "27% (± 4%) water by volume". Depth is not part of the draft: question 2 below.

`sigma` (one standard deviation, in m³/m³), `acquiredAt`, `origin`, `tier` and `scaleM` are required. The rest of `radar` is as in `scan-radar.md`.

## Native resolution and minimum supported scale

- **Single-date radar soil moisture at 40 m or finer is NOT supported** (science coordinator, 2026-12-29). The app never stores or shows one, whatever the contract says.
- **The draft minimum supported scale is 100 m.** A reading may state its own `minScaleM`; a stated minimum above 40 m is used, one of 40 m or less is not believed and 100 m is used instead.
- A reading is stored only when `scaleM` (the scale the value stands for) is at least that minimum. `scaleM` missing is refused.
- A zone smaller than **one square of the minimum scale** (100 m × 100 m = 1 ha, about 2.47 acres) is never shown a moisture value, even when one is stored for it: the value would stand for more ground than the zone. The panel says: "Too small for radar soil moisture. Zones need at least 2.5 acres (one 100 m by 100 m square): finer than that it is not supported."
- `nativeResolutionM` is recorded but not used to decide: the product's pixel size (for NISAR's soil moisture product it is to be confirmed with the gateway owner) says nothing about whether one date's value is supported at that scale.

The rule is applied twice: at the door, before storing (`toRow`, `finer_than_supported`), and again on every row read back (`rules.mjs` `present`), so a row stored before a rule changed cannot slip through.

## NISAR calibration fix

NISAR absolute values from before **2026-12-29** are invalid (calibration fix). Any NISAR soil-moisture reading acquired before that UTC day is held back (`nisar_before_fix`) and never shown, also if one was stored earlier. Other L-band missions (SAOCOM, ALOS-2) are not affected by this rule.

## Mapping onto `farm.signal.v1`

As in `scan-radar.md`. Extra `props` kept: `scale_m`, `min_scale_m` (the minimum actually applied), `native_m`.

## What it is not

- **Not an irrigation detector.** A wetter zone can be rain, a low spot, a wet soil type or watering, and a single-date moisture value cannot tell them apart. Every screen says it does not tell whether a field was irrigated. The irrigation-related work package W-F2 is exploratory only, and nothing here is named or worded as finding irrigation (a unit test scans every file of the feature).
- **Not a soil probe.** It is one value for a whole large zone, from radar, with its stated uncertainty.

## Open questions for the gateway owner

1. Which L-band product is behind `lband.soil_moisture` (NISAR, SAOCOM, ALOS-2, a fusion), and its real resolution and stated uncertainty.
2. **Depth**: which soil layer the value describes (the top few centimetres?). The draft has no depth field; one should be added before launch.
3. Does the gateway agree with 100 m as the minimum, or does it state a larger one per product (`minScaleM`)?
4. Is the NISAR cut-off by acquisition day right, or by processing version? A processing-version field would be more exact.
5. What T1 and T2 mean for moisture, and who sets the tier.

## Thresholds and settings

No thresholds beyond the scale and the cut-off above (both given to us, not chosen). No settings of its own; see `scan-radar.md`.

## Not verified

Nothing has been run against the real gateway; every reading in the tests is made up. The product, depth and real uncertainty are unknown until the gateway owner answers the questions above.
