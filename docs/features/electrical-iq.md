# ElectricalIQ (RF2 package D)

For each zone: the soil moisture our science team (the AGEO experimenter) estimated from
calibrated electrical soil readings. It is shown only when they have checked it.

## What it does

- `GET /api/v1/farm/farms/:farmId/electrical-iq` (capability `electrical-iq`, everyone in the
  account, keeps reading while paused). Per zone: a finding, or unavailable with a reason. The
  rules are the same as ThermalIQ's: there must be a row, a value, `QUALIFIED`, and an
  uncertainty.
- A finding shows **the delivered estimate and its calibration range only**: `theta`
  (m³/m³, the source unit), `uncertainty_theta`, `inches_per_foot`, and `calibration`
  (`{min, max}` or null).
- The screen shows it as "% water by volume (about N inches of water per foot of soil)".
  Inches per foot = θ × 12.
- An estimate outside 0 to 1, or outside the calibration range when one is given, is not shown
  (`not_qualified`).
- No review mark. The kit sets none for this view. Comparing the estimate with a probe is the
  sensor-disagreement view's job (package F).
- The panel is on the Water tab, titled "Soil moisture from electrical readings".
- It needs the farm's data agreement, shows customers observed rows only, and is off unless
  `FARM_RF2=1`. These work as in ThermalIQ.

## How each number is made

The experimenter applies the RF2 kit's local fit, θ = intercept + slope × ln(ρ25 in Ω m), only
inside the calibration's range. This app fits nothing (D1).

## Today

The v1 export has no moisture figures (`MOISTURE_BANDS_NOT_EXPORTED`), so every zone shows "No
usable reading". v1 also does not carry the calibration range, so `calibration` is always null
and the screen says the range was not supplied.

## Outside sources

None.

## Left out

- **The calibration range.** It needs a field in the experimenter's next contract version. The
  constant `CALIBRATION` in `feature.mjs` is where it gets read in.
- **The unit of v1's `moisture_indicator`.** v1 does not state it. It is treated as a volumetric
  fraction only once qualified, and the unit has to be confirmed with the experimenter.
- **Probe comparison and drift checks.** Those belong to package F.
