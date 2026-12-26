# Sensor disagreement ("sensor-disagreement")

RF2 package F, built 2026-12-23 on branch `wave6/rf2`, since merged into `farm/security-and-crop-health`. Off unless
`FARM_RF2=1`, and the catalogue row stays `planned` until the owner switches it on.

## What it does

For each zone where a manager has paired a soil probe with the zone's electrical
soil-moisture estimate, it shows both readings side by side for the same day, and says
"the sensors disagree" when they are more than 5 percentage points of water by volume
apart (0.05 m³/m³). Then it gives the next check: drift, depth, salt and how the probe
was installed. It never says to change irrigation, and it never says which sensor is right.

This is combination 2 of the RF2 board ("Sensor disagreement: matched calibrated
electrical estimate versus probe difference above 0.05 m³/m³. Check drift, depth, salinity
and installation ... Preserve both raw readings").

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/sensor-disagreement` | everyone in the account | every zone: its pairing, the newest comparison and up to 30 earlier days, or why there is none |
| `PUT /farm/farms/:farmId/sensor-disagreement/zones/:zoneId/pair` | managers and owners (`setup`) | `{probe_id, estimate_depth_cm, support_note}` pairs one probe with the zone |
| `DELETE …/zones/:zoneId/pair` | managers and owners | removes the pairing |

Screen: `app/src/crm/features/sensor-disagreement/index.tsx`, a panel on the Water tab,
"Do the soil sensors agree?". The pairing form is shown only to managers and owners, and
removing a pairing asks first, on the page.

## Where the numbers come from

- **Electrical estimate**: `farm.science_estimate`, kind `moisture_theta` (package D, 662).
  The AGEO experimenter works it out from soil resistivity and a local calibration; this
  app fits no model (decision D1). Only rows marked `QUALIFIED`, with an uncertainty above
  zero, are compared. For each day the newest import wins, as in ElectricalIQ.
- **Probe reading**: `farm.instrument_reading`, kind `probe_theta` (package C, 657), from
  the paired probe only, on the estimate's own farm-local day, with `quality_ok` and a
  value. Of those, the one nearest in time to the estimate's `observed_at` (a reading of
  the same origin first). A failed reading is never used and never becomes 0.
- **Pairing**: `farm.sensor_pair` (667, this package). One per zone. It holds the depth
  the estimate stands for and, in the manager's words, why the probe measures the same
  soil ("support"). The estimate itself carries no depth in contract v1, so the depth is
  stated by a person and never guessed.

### What "matched" means

| Kit's word | Here |
|---|---|
| same depth | the probe's depth equals the paired depth; the server refuses any other (`depth_not_matched`) and checks again on every read |
| same support | the person's `support_note`, shown with every comparison as given; not checked by the app |
| same time | the same farm-local day; the estimate must have a time, and the gap in hours is shown |
| (added) same origin | a simulated or public-reference estimate is never set against a real probe, nor the other way round (`origins_differ`) |

### Each number

- `estimate_theta`, `probe_theta`: the raw stored values, unchanged.
- `difference_theta` = estimate minus probe, rounded to 4 places; `difference_points` the
  same in percentage points, one decimal.
- `flagged` when the absolute difference is more than 0.05 (exactly 0.05 is not flagged,
  as in the kit's `abs(em-post) > .05`).
- Inches of water per foot of soil = fraction × 12, for both readings.
- The estimate's uncertainty is shown with every comparison. An estimate without one (or with
  zero) is not compared (2026-12-24): it answers `not_qualified` with detail `no_uncertainty`,
  although the kit's own rule does not use the uncertainty.

## Threshold

0.05 m³/m³ is from the RF2 kit (`farm.py`, `panel`: "Check calibration mismatch") and the
board directive. It is a **provisional triage setting**: nobody has fitted it to any farm,
soil or probe. It is marked `provisional: true` in every answer and in the catalogue wording.

## Rules kept

- Needs the farm's data agreement (`farm.farm_consent`). Without it every zone is
  `no_consent`, no probe is listed, and a pairing is refused (409).
- A customer sees `observed` rows only (pairings, probes, readings, estimates). A demo
  account (`platform.demo_account`) also sees public-reference and simulated rows, each
  labelled "Simulated example" or "Public research example" on screen. A customer cannot
  pair a probe of another origin (`unknown_probe`).
- Every route answers 404 unless `FARM_RF2=1`; with it off the routes are not registered.
- Another customer gets 404 on every route; a viewer can read but not pair (403).
- Missing stays missing: an unavailable zone carries no numbers, only its reason and a
  `detail` code with words (`no_pair`, `depth_not_matched`, `no_estimate`,
  `estimate_missing`, `no_estimate_day`, `no_estimate_time`, `no_probe_reading_that_day`,
  `origins_differ`, `probe_out_of_range`, and `not_qualified` from the shared reasons, with
  detail `no_uncertainty` when the estimate has no uncertainty; that code has no words of its
  own yet, so the screen shows the shared reason).
- No claim of waste, savings, yield, leaks, safety or a cause.

## Left out, and why

- **Today nothing is compared on a real farm.** The experimenter's contract v1 can only
  say "development, unvalidated" (package D's report), so no estimate is `QUALIFIED`. The
  view says "Not yet checked well enough to show" until a later contract and the owner's
  yes.
- **No time from the experimenter yet.** v1 has no observation time; an estimate without
  one is not compared (`no_estimate_time`). Comparing with "some reading that day" would
  be a guess.
- **No calibration range.** v1 does not carry it (see ElectricalIQ). The view does not
  check it; the experimenter's `QUALIFIED` mark is relied on for that.
- **Support is not checked**, only recorded as the person states it.
- **No alerts and no emails.** A disagreement is a reason to look at a sensor, which the
  board routes to technicians, not to a farmer's alarm queue. The notification drafts
  package can draw on this later.
- **Only one pairing per zone**, because 662 holds one estimate per zone and kind.

## Settings

None of its own. `FARM_RF2=1` turns the RF2 family on. The capability depends on
`electrical-iq` and `farm-instruments` (650).

## Tests

- `node --test tests/unit/sensor-disagreement.test.mjs` (rules, the switch)
- `node scripts/dev/test.mjs --features sensor-disagreement,farm-instruments,science-estimates,electrical-iq tests/integration/sensor-disagreement.test.mjs`
- the same with `tests/integration/sensor-disagreement-off.test.mjs` (FARM_RF2 off, migration safe to re-run)
- the simulated Pivot 07 example is exercised in `tests/integration/load-rf2-demo.test.mjs`
  (see `docs/core/rf2-demo-data.md`).
