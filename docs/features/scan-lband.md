# Soil moisture under crops (`scan.lband`): draft data contract

Part of the `scan-radar` feature: code, screens, tests and the shared rules are described in `scan-radar.md`. This page is the soil-moisture contract and its rules. Built 2026-12-29, **switched off** (`685_feat_scan-radar.sql`, state `planned`).

> **DRAFT: to be confirmed with the gateway owner.** Contract version `farm.lband.v0-draft`. Nothing here has been agreed with the gateway. Code: `app/api/v1/farm/features/scan-radar/contract.mjs`.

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
