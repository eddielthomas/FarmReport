# Farm instruments

**Catalogue id:** `farm-instruments` (RF2, package C). Depends on `farm-consent`.
**Server:** `app/api/v1/farm/features/farm-instruments/` · **Database:** `657_feat_farm-instruments.sql` · **Screen:** `app/src/crm/features/farm-instruments/index.tsx`

## What it does

Owners and managers bring in a CSV of a farm's own water meter, soil probe and rain gauge readings. Each file is kept as an import: who brought it in, when, its SHA-256 checksum, the row counts, the rows turned away with a reason and line number, and the failed readings kept empty. Taking an import out deletes its readings (the import record stays, marked removed). After every import and removal the farm's irrigation windows (waterings and dry comparison periods) are worked out again from everything stored, so ResponseIQ and the irrigation receipt follow at once.

Nothing is read or brought in without the farm's data agreement (`consentOf`, 650): the page answers `unavailable('no_consent')` and an import answers 409 `no_consent`. Every route answers 404 unless `FARM_RF2=1`.

| Route | Who |
|---|---|
| `GET /farm/farms/:farmId/instruments` | everyone in the account |
| `POST /farm/farms/:farmId/instruments/imports` (body `text/csv`, or JSON `{csv, name}`) | managers and owners (`setup`) |
| `GET /farm/farms/:farmId/instruments/imports/:importId` | everyone in the account |
| `DELETE /farm/farms/:farmId/instruments/imports/:importId` | managers and owners |

## The file

Header (any order, any case; other columns are ignored and listed): `instrument,kind,zone_id,depth_cm,observed_at,value,unit[,quality_ok]`

- `kind`: `meter_total` (the meter's register, a running total), `meter_interval` (what passed in the interval ending at the reading), `probe` (volumetric soil moisture at one fixed depth), `rain` (rain in the interval ending at the reading). Since 680: `energy_total` and `energy_interval`, a pump's electricity meter as a register or per interval, stored as kind `energy_kwh` with a meter mode (`680_feat_farm-instruments__energy-meters.sql`; read by pump efficiency, `docs/features/pump-efficiency.md`). Windows ignore them.
- `unit`: meters `L`, `litres`, `liters`, `m3`, `gal` (US gallons); probes `m3/m3`, `fraction`, `%`; rain `mm`, `in`; electricity `kWh`, `Wh`, `MWh`. Stored as litres, volumetric fraction, mm and kWh.
- `zone_id`: a zone of this farm. Needed for water meters and probes; a rain gauge or an electricity meter may be farm-wide.
- `depth_cm`: whole centimetres for probes; empty otherwise. An instrument keeps its kind, zone and depth: a later row that changes them is turned away (`instrument_changed`).
- `observed_at`: with an offset (`2026-07-01T06:00:00Z`, `+02:00`) it is exact. Without one it is read as the farm's own clock (`farm_profile.timezone`). A clock time skipped when the clocks go forward is refused (`time_does_not_exist`); one that happens twice when they go back is refused (`time_ambiguous`). Each reading also stores its farm-local day.
- `value`: empty, not a number, outside what the instrument can read (probe 0–1, rain 0–2,000 mm, meter not negative; electricity 0 to 10¹⁰ kWh for a register, 0 to 10⁶ kWh per interval), or `quality_ok` other than `1` → kept as a failed reading with value NULL and `quality_ok = false`. Never zero. A real `0` is a measurement and stays `0`.
- Limits: 2 MB and 20,000 rows a file (413 / 400 `too_many_rows`), 500,000 readings a farm. The first 500 turned-away and failed rows are kept with the import; all are counted.
- The same file again (same checksum, import not removed) is the same import: 200, nothing changes. Readings an earlier import already holds are turned away (`already_imported`). A file where nothing can be used stores nothing (422 `nothing_imported`).

## How the windows are made (`derive.mjs`)

From the RF2 kit README ("Data lineage and scope", QFE-201 rules) and `farm.py`:

- A **watering** (`kind = 'event'`) is a run of metered intervals with water for one meter. It starts at the start of its first interval. Register meters deliver the difference between consecutive good readings (a failed reading in between is bridged; a register that went down is unknown). A run next to an unreadable interval has unknown litres (NULL).
- **Probe baseline**: mean of good readings from 4 to 2 hours before the start. **Rise**: highest good reading in the next 12 hours (shallow) or 24 hours (deep) minus the baseline. **Onset**: hours to the first of those readings at least 0.003 above the baseline. **Pre/post** (`post_minus_pre`, the kit's general rule): the good reading nearest the end of that period, within an hour, minus the baseline.
- **Rain** covers 4 hours before to 24 hours after the start. A gauge counts only with readings on both sides and every reading inside good; the wettest covering gauge (the zone's own or a farm-wide one) is used; none → NULL.
- A **control** (`kind = 'control'`) is a rain-free period at 08:00 farm time with no metered water for 24 hours either side, measured the same way, so rises without watering show beside the waterings.
- Windows are stored with `derived_from = 'readings'`, `origin = 'observed'`, and a stable `source_id`, so working them out again changes nothing. Windows another loader imported (`derived_from = 'imported'`, e.g. Gallipoli) are left alone.

## Thresholds and settings

The 0.003 rise, the 4–2 h baseline, the 12 h / 24 h horizons and the 4 h + 24 h rain span are the kit's. These are **provisional triage settings** (RF2 board), not fitted to any farm. Chosen here, also provisional: the 45 cm line between shallow and deep (Gallipoli's 30 cm is shallow and 60 cm deep); a first metered interval longer than 2 hours leaves probes untimed (the kit notes clock uncertainty up to two hours); controls at 08:00, at least 28 hours apart, with 24 hours dry either side; another watering within 24 hours marks a window `overlapped`.

Setting: `FARM_RF2=1` switches the RF2 family on. No outside services are used.

## Left out

- No reading of the farm's controller, telemetry or live loggers: files only.
- No volume-weighted or depth-specific wetted-area model: water reaching a probe is not modelled.
- Windows across two meters in one zone are kept per meter, not merged.
- The rejected rows of a 422 (nothing imported) are returned in the answer but the screen shows only the summary, because the app's request helper keeps only the error code.

## Not verified

The daylight-saving and local-day rules use the Node runtime's time-zone data for the farm's zone; Postgres's own is not used. Not tried on a real logger export.
