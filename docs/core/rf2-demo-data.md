# RF2 demonstration data ("load-rf2-demo")

RF2 package F, written 2026-12-23 on branch `wave6/rf2`. Not committed, not pushed, and
**never run against any database except the test harness's throwaway one**. The loader is
`app/scripts/demo/load-rf2-demo.mjs`.

It loads the two histories the RF2 board asks to show into **one demo account**:

| | Gallipoli orchard | Pivot 07 |
|---|---|---|
| What it is | real research data from an orchard in Gallipoli, southern Italy, not a customer | a made-up example from the RF2 kit, never a real farm |
| Kit file | `gallipoli.csv` (sha256 `b0d515ed…2d92`) | `fixture.csv` (sha256 `8035e8f2…f9d`) |
| Stored as origin | `public_reference` | `simulated` |
| Where | `farm.irrigation_window`, `farm.irrigation_window_probe` (`derived_from = 'imported'`) | `farm.instrument`, `farm.instrument_reading`, `farm.irrigation_window(_probe)`, `farm.science_import`, `farm.science_estimate`, `farm.sensor_pair`, `farm.farm_consent` |
| Who sees it | demo accounts only, labelled on every RF2 view | demo accounts only, labelled on every RF2 view |

The owner's decision (2026-12-23): Gallipoli is shown as a labelled public reference in
demo accounts only, **after its licence and credits are checked**. The check is below.

## Running it

```
DEMO_PORTFOLIO=1 NODE_ENV=development node scripts/demo/load-rf2-demo.mjs \
    --database farm_demo_test --kit <the RF2 kit folder> [--account pro_160] [--only gallipoli|pivot]
... --remove     removes the two RF2 demo farms of that account and everything in them, nothing else
```

It refuses (and writes nothing) unless:

- `DEMO_PORTFOLIO=1`;
- the database is named exactly `farm_demo_test` (and, from the command line, also
  `NODE_ENV=development` and a database on this computer: `scripts/demo/target.mjs`).
  Only the tests may use another name, and then only one ending in `_test`;
- the account is in `platform.demo_account` (load the demo portfolio first);
- from the command line, each file's sha256 is the kit's own (pinned in the loader), so no
  other file can be relabelled as public reference or simulated.

Running it twice changes nothing. A different file for a farm already loaded is refused
until `--remove`. Each farm is found by `custom_context.rf2_demo` and keeps the source
checksum, licence and citation there.

## (a) Gallipoli: licence and credits (checked 2026-12-23)

Both Zenodo records were fetched on 2026-12-23.

**Record 1, https://zenodo.org/records/15745040** (DOI 10.5281/zenodo.15745040, v1,
published 26 June 2025; the page says a newer version exists).
Title: "Time–Series Analysis and Learning Approaches for Soil Moisture Prediction in
Precision Irrigation: Dataset and Code".
Creators: Bruni, Mariateresa (National Research Council; Water Research Institute);
Selicato, Laura (University of Bari Aldo Moro); Vivaldi, Gaetano Alessandro; Vurro,
Michele; Berardi, Marco (Consiglio Nazionale delle Ricerche).
Licence: **Creative Commons Attribution 4.0 International**,
https://creativecommons.org/licenses/by/4.0/legalcode.
Description, in short: soil water content at 30 and 60 cm every 15 minutes, precipitation
and temperature, and irrigation events, from an experimental field in Gallipoli, southern
Italy. No coordinates are given.

**Record 2, https://zenodo.org/records/24192818** (DOI 10.5281/zenodo.24192818, v4,
published 13 November 2026). This is the "later probe file" the kit's README names.
Title: "Data Driven Learning Approaches for Short-Term Soil Moisture Forecasting in a
Mediterranean Orchard: Dataset and Code".
Creators as listed: Selicato, Laura (University of Bari Aldo Moro); Bruni, Mariateresa
(National Research Council; Water Research Institute); Vivaldi, Gaetano Alessandro;
**"Vincenzo"** (checked 2026-12-24: this is the whole name as published, on Zenodo and on
the creator's public ORCID record 0000-0001-7486-4918, which gives no family name; credit
him as "Vincenzo" with that ORCID, and do not add a surname); Vurro,
Michele; Berardi, Marco (Consiglio Nazionale delle Ricerche).
Licence: **Creative Commons Attribution 4.0 International**, as above.
It says odd-numbered sensor ports are at 30 cm and even-numbered at 60 cm, which is how the
loader stores Port1/3/5 (30 cm) and Port2/4/6 (60 cm). Files include
`SoilWaterContent_all_porte.csv` and `TREND_Portata_Uliveto_date_convertito.csv`.
Neither page shows a suggested citation text, so the citation below is built from the metadata.

What CC BY 4.0 asks: credit the creators, link the licence, say if changes were made, and
imply no endorsement. Commercial use is allowed.

**Credit to show** (stored on the farm as `custom_context.citation`):

> Bruni, M., Selicato, L., Vivaldi, G. A., Vurro, M., & Berardi, M. (2025). Time–Series
> Analysis and Learning Approaches for Soil Moisture Prediction in Precision Irrigation:
> Dataset and Code. Zenodo. https://doi.org/10.5281/zenodo.15745040. Later probe file:
> Selicato, L., Bruni, M., Vivaldi, G. A., Vincenzo, Vurro, M., & Berardi, M. (2026).
> Data Driven Learning Approaches for Short-Term Soil Moisture Forecasting in a
> Mediterranean Orchard: Dataset and Code (v4). Zenodo.
> https://doi.org/10.5281/zenodo.24192818. Licence CC BY 4.0. Adapted by AGEO QFE-201
> (rain-free windows, port rises and timing). No endorsement.

**Changes made** (to be stated with the credit): AGEO QFE-201 selected rain-free,
non-overlapping windows and worked out each port's rise and onset (kit README). The kit's
`gallipoli.csv` holds those processed rows, not the raw logger data. This loader stores
them as they are; it does not reconstruct the raw processing.

**Checked 2026-12-24 (Zenodo API):** record 2 is a later version of record 1. Both belong
to concept record 15745039 (DOI 10.5281/zenodo.15745039); record 1 is the first version.
Record 1 was published 2025-06-26 and record 2 on 2026-11-13, as cited above.

**Not verified:** that the kit's processed rows match the raw files
(that is the experimenter's reconciliation, RF2 board step 1). The data is shown in demo
accounts only until the owner has reviewed this.

### What is stored

One window per row: `kind` event or control, `starts_at` = the row's `t0` read as Italian
local time (the record gives no time zone; the kit warns of clock uncertainty up to two
hours), `local_day` = `day`, `rain_mm`, `litres` = `supply_l` (a control's 0 is a metered
zero, a measurement), `zone_id` NULL (no outline or coordinates are published, so the
farm has no zones), `source_id` `gallipoli:qfe-201:<day>`. Six probes per window,
`Port1..6`, `rise` = the port value, `onset_h` = the port's onset or NULL when blank.
`day_volume_l` is not stored (the kit uses `supply_l`). The kit's own checks are kept:
one row per day, rain-free only, an event metered at 2,000 L or more, a control at zero,
rises from -1 to 1.

### The board's figures, reproduced from the loaded rows

`tests/integration/load-rf2-demo.test.mjs` (with `RF2_KIT_DIR` set to the kit folder)
loads the kit file and applies the kit's orchard rule (`farm.py` `hit`: a depth responds
when at least 2 of its 3 probes rose by 0.003 or more) to the stored rows. Every figure
reproduced exactly; no rule was changed:

| Figure | Board | From the loaded rows |
|---|---|---|
| events / controls | 20 / 9 | 20 / 9 |
| shallow (30 cm) majority rise | 12/20 | 12/20 |
| deep (60 cm) majority rise | 6/20 | 6/20 |
| controls rising, 30 cm / 60 cm | 0/9, 0/9 | 0/9, 0/9 |
| events with no shallow rise ("to review") | 8 | 8 |
| litres in all selected events | 565,731 L | 565,731 L |
| litres in those 8 events | 156,636 L | 156,636 L |
| 7 September 2022 | 53,091 L, no majority rise | 53,091 L, no rise at either depth |

These are selected cases, not a season total, and repeated windows on one site are not
independent. No amount is called wasted.

## (b) Pivot 07: the simulated example

From the kit's `fixture.csv` (6 rows, zone "East", 10 to 30 August 2026). Every row must
say `synthetic`; it is stored as origin `simulated`. Made-up choices, all labelled:

- **NDVI is skipped.** The file's `ndvi` and `peer_ndvi` would have to go into the crop
  health readings, which carry no origin label, so they could mix with real greenness.
  FieldWatch and PersistenceIQ therefore show nothing for Pivot 07.
- **Probe depth 30 cm.** The file gives "one fixed depth" without saying which.
- **Clock times.** Before reading 12:00 UTC, meter 15:00 UTC, after reading and rain
  21:00 UTC, each on the row's day. The farm's time zone is America/Chicago.
- **A made-up zone outline** (a small square in Nebraska), tagged `simulated`.
- **The "experimenter" numbers are the kit's own arithmetic on made-up inputs**, replayed
  only for this example (never for a farm): heat contrast = `lst_c - peer_c` when
  `thermal_ok`; moisture = `intercept + slope × ln(rho25)` only inside `rho_min..rho_max`
  and 0..1; ground movement = `los_mm` with `sigma_mm` as its uncertainty when
  `reference_ok`. Otherwise the value is empty with a reason code. One simulated science
  import per day (contract version `0.0.0`).
- **Marked `QUALIFIED`.** In the made-up example the calibration is accepted
  (`electrical_ok = 1`), so the example's estimates are marked QUALIFIED so the views can
  be demonstrated. This is part of the simulation, not a real check. Heat and moisture
  have no uncertainty in the file, so ThermalIQ and ElectricalIQ still show them as not
  checked well enough, and so does sensor disagreement, which since 2026-12-24 compares only
  an estimate with an uncertainty. GroundIQ shows ground movement, which has one.
- **A sensor pairing** (East, the example probe, 30 cm), because every row says `matched`;
  the moisture estimate's time is the after reading's.
- **A data agreement** for the example farm, so its views can be shown. It is to the current
  words (`CONSENT_VERSION` in `_rf2/shared.mjs`), because the views count an agreement to
  older words as none. If the words have changed since an earlier load, the loader withdraws
  the old agreement and gives the current one (`consent: 'replaced'` in its answer);
  otherwise it leaves it as it is (`'kept'`). Only the example farm's agreement is touched.

On Pivot 07 the kit flags only the last day (estimate 0.2311 against the probe's 0.171,
"Check calibration mismatch"). Sensor disagreement shows that day as the zone's newest but
holds it back as not checked well enough (`not_qualified`), because the made-up estimate has
no uncertainty.

## Left out

- The restricted private farm replay (43 zones): never loaded here; the board keeps it on
  the approved workstation only.
- A farm-page banner for these two farms. The demo-portfolio banner reads
  `farm.public_reference`, whose rows are portfolio properties (`RF-NN`); these farms are
  not in it. Every RF2 view labels the rows, but the farm page itself does not (reported
  to the platform).
- Running it against `farm_demo_test` or any real database: not done.
