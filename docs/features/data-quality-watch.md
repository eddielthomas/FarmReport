# Data quality watch

**Catalogue id:** `data-quality-watch` (RF2, package C; board combination 11). Depends on `farm-instruments`.
**Server:** `app/api/v1/farm/features/data-quality-watch/` · **Database:** `661_feat_data-quality-watch.sql` (no tables) · **Screen:** `app/src/crm/features/data-quality-watch/index.tsx`

## What it does

A list of instrument faults for whoever looks after the instruments: stuck probes, meters that went backwards, missing and failed readings, loggers that stopped, and clocks that are ahead or drifting. It raises **no alerts and sends nothing** (RF2 board: "Route telemetry faults to technicians instead of farmer alarm queues"). The panel is shown to managers and owners; the route answers anyone in the account.

`GET /farm/farms/:farmId/data-quality?from=YYYY-MM-DD&to=YYYY-MM-DD` (farm days, at most 366; with no `to`, the period ends on the newest reading's day, or on today if there is no reading or the newest is not in the past; with no `from`, it is 30 days long). Needs the farm's data agreement. Reference and simulated instruments only in demonstration accounts. Every route answers 404 unless `FARM_RF2=1`.

## How each flag is made (`rules.mjs`)

Per instrument, from its own readings in the period:

| Flag | Rule |
|---|---|
| cadence | median gap between consecutive readings (needs 3 or more; else `too_few_readings`) |
| `missing_interval` | a gap longer than 3 cadences and at least 1 hour more than one cadence; "missed" ≈ gap ÷ cadence − 1 |
| `failed_readings` | readings kept with no value or marked failed |
| `stopped` | no reading for 3 cadences and at least a day before the end of the period (the period's last day + 1, or now) |
| `stuck` | probes only: 12 or more good readings running within 0.000001 of each other, over 24 hours or more |
| `meter_reset` | register meters only: a good reading lower than the one before (reset, rollover or a replaced meter) |
| `clock_ahead` | a reading stamped more than 10 minutes after its file was brought in |
| `clock_drift` | the offset of readings within their logging step (the usual step nearest the cadence: 1, 2, 5, 10, 15, 20, 30 min, 1, 2, 3, 4, 6, 12, 24 h) moves by more than 2 minutes or a tenth of the step between the first and last quarter of the period; cadences of a day or less, 12 readings or more |

## Thresholds

Every number above is a **provisional setting** chosen for this first version, not fitted to any instrument (`SETTINGS` in `rules.mjs`). A flag says what the records show, not what broke.

## Left out

- Missing satellite scenes (board item 11 lists them): those belong with the crop-health readers, not instrument records.
- Cross-instrument checks (a probe that rises with no meter delivery, two meters that disagree): `sensor-disagreement` (package F) covers electrical against probe.
- No routing to a named technician: there is no technician role yet. Ask the platform if one is wanted.

Setting: `FARM_RF2=1`. No outside services.
