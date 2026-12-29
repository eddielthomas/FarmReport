# RF2: shared contract for the agricultural views

The source is the AGEO board's RF2 directive and kit (2026-12-23, read-only copy at
`C:\Users\eddie\Documents\Codex\2026-12-18\new-chat\RF2`: README.md, RF2-Board.md, farm.py,
notify.py, gateway.py, fixture.csv, gallipoli.csv). The owner's decisions (2026-12-23):

1. **Heat, soil-electrical and ground-movement numbers are worked out by the AGEO experimenter.** This app stores and shows them; it fits no model and processes no image (decision D1).
2. **Gallipoli** is a labelled public reference in demo accounts only, after its licence and credits are checked.
3. **Field visits extend `action-cards`**, not a new feature.
4. **One consent per farm** covers everything: `farm.farm_consent` (650), `consentOf()` in `_rf2/shared.mjs`.

## Shared pieces (`app/api/v1/farm/features/_rf2/shared.mjs`)

- `rf2On()`: every RF2 route answers 404 unless `FARM_RF2=1`. Tests set it.
- `consentOf(c, farmId, tenantId)`: any view that uses the farm's **own instrument records** (meter, probe, electrical, thermal, ground estimates) answers `unavailable('no_consent')` without it. Only an agreement to the current words counts (`version = CONSENT_VERSION`); one to older words is treated as none until the owner agrees again. `liveAgreement()` returns the newest agreement whatever its version, for the consent page only. Greenness from public satellite images needs no consent; it is already part of crop health.
- `unavailable(reason)` and `finding({...})`: every view answers per zone with one or the other. Never zero for unknown.
- `visibleOrigins(c, tenantId)`: rows have `origin` in `observed | public_reference | simulated`. A customer sees `observed` only; a demo account (`platform.demo_account`) sees all three, each labelled on screen.

## Catalogue (650): one row per view, all planned and not built

`field-watch`, `persistence-iq`, `thermal-iq`, `electrical-iq`, `water-iq`, `response-iq`,
`ground-iq`, `farm-instruments`, `farm-consent`, `irrigation-receipt`, `sensor-disagreement`,
`data-quality-watch`, `review-drafts`. Coming soon (no code): `pivot-coverage`, `water-arrival`,
`pump-efficiency`, `irrigation-recovery`, `drainage-watch`, `early-stress`, `canal-watch`,
`regional-intel`. Field visits use the existing `action-cards` capability.

## Tables other packages read (exact columns; the owner package creates them)

`farm.instrument_reading` (package C, migration 657):
`id uuid, tenant_id uuid, farm_id uuid, zone_id uuid NULL, instrument_id uuid,
kind text ('meter_litres' | 'probe_theta' | 'rain_mm' | 'energy_kwh' (680, a pump's electricity meter)), depth_cm int NULL,
value double precision NULL (NULL = failed reading, never 0),
observed_at timestamptz (UTC), local_day date (farm-local), quality_ok boolean,
origin text, source_id text, import_id uuid`.

`farm.irrigation_window` and `farm.irrigation_window_probe` (package C, migration 657): one
row per watering ("event") or rain-free comparison period ("control"), and one row per probe
in it. ResponseIQ and the irrigation receipt read these. C derives them from
`instrument_reading`; the Gallipoli loader (F) inserts the research data's own windows
directly (`derived_from = 'imported'`).
`irrigation_window`: `id uuid, tenant_id uuid, farm_id uuid, zone_id uuid NULL,
kind text ('event' | 'control'), starts_at timestamptz, local_day date, rain_mm double precision NULL,
litres double precision NULL, origin text, source_id text, derived_from text ('readings' | 'imported')`.
`irrigation_window_probe`: `window_id uuid, tenant_id uuid, probe_label text, depth_cm int,
rise double precision NULL (volumetric fraction change), onset_h double precision NULL`.
The kit's orchard rule (farm.py `hit`): a depth "responds" when at least 2 of its 3 probes
rise by 0.003 or more. Gallipoli ports 1, 3, 5 are 30 cm; 2, 4, 6 are 60 cm (check the kit).

`farm.science_estimate` (package D, migration 662):
`id uuid, tenant_id uuid, farm_id uuid, zone_id uuid,
kind text ('thermal_contrast_k' | 'moisture_theta' | 'los_mm'), value double precision NULL,
uncertainty double precision NULL, null_reason text NULL, observed_at timestamptz NULL,
local_day date NULL, maturity text ('DEVELOPMENT_UNVALIDATED' | 'RESEARCH_PREVIEW' | 'QUALIFIED'),
contract_version text, source_digest text, origin text`.
Only `QUALIFIED` rows are shown as findings on a customer farm; the rest show
`unavailable('not_qualified')`.

## Migration numbers

650 base (done). 652 field-watch, 653 persistence-iq (A). 651 farm-consent, 655 action-cards visits (B).
657 farm-instruments, 658 water-iq, 659 response-iq, 660 irrigation-receipt, 661 data-quality-watch (C).
662 science estimates, 663 thermal-iq, 664 electrical-iq, 665 ground-iq (D). 666 review-drafts (E).
667 sensor-disagreement (F).

## Rules that apply to all

Follow `docs/14_BUILDING_FEATURES.md` exactly. Thresholds from the kit are provisional
triage settings, labelled so. No view claims waste, savings, yield, leak location, safety
or a cause from a single flag. Screens use US units (gallons, inches, °F) and keep the
source units in the data. Nothing is sent: notification drafts are review-only.
