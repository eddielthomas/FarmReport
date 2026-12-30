# Heat and crop stress report (`report.stress`)

Built 2026-12-29, switched off (state `planned`). Needs `reports` and `scan.thermal`. Report kind `stress`, about one farm.

## What it does

From the water-use and heat scan's stored readings only (`scan-thermal.md`). For each zone, its newest reading of each measurement in the 30 days before the end of the period:

| Status | When |
|---|---|
| At or past a provisional stress mark | a qualified (T1 or above) heat contrast of +2 K (3.6 °F) or more, or a qualified water shortfall of 0.5 (50 out of 100) or more |
| Below both provisional marks | qualified readings, none at a mark (never called "healthy") |
| Not yet qualified | readings exist but none is T1 or above: listed with no number, and in "missing" |
| No reading in the period | nothing in the 30 days: listed in "missing" |

A zone under stress gets ThermalIQ's list of what else could explain it and a next check (walk the zone and compare it with its neighbours). The report says plainly: "This report never starts, stops or changes watering, and it does not say how much to water. Any watering decision is yours."

A report with no reading at all is refused as empty (422) and costs nothing. Today, with no gateway, that is every report.

## Thresholds

- **+2 K (3.6 °F):** ThermalIQ's review mark, from the RF2 kit. Provisional.
- **0.5 water shortfall:** our choice, half the water the crop could have used. Provisional, untested.
- **30 days:** our choice, about two Landsat revisits.

## Body

`farm`, `period`, `asOf`, `highlights`, `zones` (name, acres, status, items as on the scan's panel, alternatives, next check), `method`, `watering`, `missing`, `sources`, `marks`. No ids, people or notes (outsiders read reports through shared links). Public research examples are labelled; simulated readings never reach it.

## Code and tests

`app/api/v1/farm/features/report-stress/` (`rules.mjs` pure, `feature.mjs`), `app/api/v1/db/sql/687_feat_report-stress.sql`, layout `app/src/crm/features/report-stress/index.tsx`. Tests: `app/tests/unit/report-stress.test.mjs`, and "the report…" in `app/tests/integration/scan-thermal.test.mjs`.

## Not verified

- No real reading has ever gone through it.
- The marks have not been tried on any farm or shown to a grower.
- The printed layout was not checked in a print preview.
