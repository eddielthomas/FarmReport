# Science estimates (RF2 package D)

Report.Farm staff bring in the AGEO experimenter's per-zone estimates for one farm. ThermalIQ,
ElectricalIQ and GroundIQ show what is stored. There is no catalogue row and no screen: this is
a staff tool, used through the API.

## What it does

- `POST /api/v1/farm/farms/:farmId/science-estimates` with `{ document, zone_map, origin }`:
  - `document`: the experimenter's `zone_science` document, contract version `1.x.y`, exactly as
    delivered.
  - `zone_map`: each of the document's zone labels (`"Zone 01"`) mapped to one of this farm's
    zone ids. Every label has to be mapped, no label may be left over, and no zone can take two
    labels.
  - `origin`: `observed` (the farm's own), `public_reference` or `simulated`. Only `observed` rows
    are ever shown to a customer. A demo account sees all three, each labelled on screen.
- `GET` on the same path lists this farm's imports, newest first (50 at most).
- Staff only (`needs: 'operator'`). It works inside the account the staff member is signed in to,
  so a farm or zone from another account answers 404.
- The import is checked field by field against the rules in the experimenter's schema
  (`zone_science_v1.schema.json`). Every refusal is a 400 that names the field (`at`). The
  schema's own rule is enforced too: every null field must carry a reason code in `null_reasons`.
- Stored: one `farm.science_import` row (contract version, generated date, sha256 digest,
  origin, mapping, reason-code dictionary, zone count, who imported it) and two
  `farm.science_estimate` rows per zone (heat and moisture). The columns are the ones in
  `rf2-contract.md`.
- The digest is sha256 over the document's JSON with its keys sorted, so spacing and key order
  make no difference. Importing the same document again changes nothing and answers 200
  (`already: true`). The same document with a different mapping or origin is refused (409,
  `already_imported`), and the first import stands.
- Off unless `FARM_RF2=1`. When it is off the routes are not registered at all (404).

## How each number is made

None is made here (decision D1: the experimenter computes and qualifies them; owner, 2026-12-23).
The importer only copies values across.

| Document field | Stored as | Notes |
|---|---|---|
| `thermal_contrast_k` | kind `thermal_contrast_k`, kelvin | as given |
| `moisture_indicator` | kind `moisture_theta` | v1 does not say what unit this is. It is shown as a volumetric fraction only once the experimenter marks it `QUALIFIED`, which v1 cannot do. The unit has to be confirmed with the experimenter. |
| (none) | kind `los_mm` | v1 has no ground-movement field |
| null value | `value` NULL, `null_reason` = the document's code | never zero |
| `validation_status` | `maturity` = `DEVELOPMENT_UNVALIDATED` | v1 only allows `DEVELOPMENT_UNVALIDATED` or null, and null counts as no better |
| `measurement_uncertainty` | not used, `uncertainty` NULL | in v1 this is the vegetation index's spread over the season (`TEMPORAL_SPREAD_NOT_SENSOR_ERROR`), not the error of these values |
| `observation_period.to` | `local_day` | the end of the period the zone was observed over |
| (none) | `observed_at` NULL | v1 gives no time of observation |

**So today every estimate from v1 is shown as "not yet checked well enough", or as missing with
its reason.** That is the honest result: the experimenter's own capability note says thermal,
moisture and dry-down are withheld in this export.

## Outside sources

None. The document comes from the AGEO experimenter, and the operator supplies it. Nothing is
fetched.

## Left out, and why

- **Accepting `QUALIFIED`.** A v1 document that says it is refused (the schema does not allow
  it). When the experimenter's contract can say a value is qualified, and gives its own
  uncertainty, this importer needs a new version and the owner's yes. `maturityOf()` in
  `contract.mjs` is the one place to change.
- **Ground movement and the electrical calibration range.** Neither is in v1. They need fields in
  the experimenter's next contract version.
- **Fixing a wrong mapping.** There is no undo or replace. A corrected document (a new digest)
  can be imported, and the views show the newest import per zone.
- **The other v1 fields** (persistence, inspection prompt, evidence references, spatial support).
  They are checked but not stored. Persistence belongs to PersistenceIQ (package A).
- **A screen.** Staff use the API. A staff page can follow if it is wanted.

## Settings

`FARM_RF2=1` turns the RF2 family on. The body limit is 4 MB, at most 1,000 zones.
