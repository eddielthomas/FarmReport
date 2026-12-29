# GroundIQ (RF2 package D)

For each zone: how far the ground moved along the satellite's line of sight, against an approved
stable reference point. It is shown only when our science team (the AGEO experimenter) has checked
the figure. It is a screening aid, **not a safety assessment**.

## What it does

- `GET /api/v1/farm/farms/:farmId/ground-iq` (capability `ground-iq`, everyone in the account,
  keeps reading while paused). Per zone: a finding, or unavailable with a reason. The rules are
  the same as ThermalIQ's, and here the uncertainty is the experimenter's sigma.
- A finding carries `los_mm` and `sigma_mm` (source units), `los_in` and `sigma_in` (inches, mm ÷
  25.4), and `review`.
- The panel is on the Land tab, titled "Ground movement".
- It needs the farm's data agreement, shows customers observed rows only, and is off unless
  `FARM_RF2=1`.

## How each number is made

The experimenter adjudicates the line-of-sight estimate, its sigma, and the reference (D1:
GroundIQ uses adjudicated estimates, not raw radar). The sign follows the source's convention.
The app does not turn line of sight into up or down.

## The review mark (provisional)

**|movement| ≥ 3 × sigma**, either sign. It comes from the RF2 kit: `farm.py` flags "Review
displacement reference" there, and the board table says "exploratory review at three sigma". It
is a provisional triage setting, not a tested threshold. The words never say the ground is
unsafe, why it moved, or that a structure, canal or pipe is failing. The alternatives listed are a
change at the reference point, an equipment or processing step, seasonal swelling and shrinking
of the soil, and changing moisture or crop cover.

## Today

The experimenter's contract v1 has no ground-movement field. No import can fill this view yet,
so every zone shows "No usable reading".

## Outside sources

None.

## Left out

A ground-movement field in the import. It needs the experimenter's next contract version, and
`contract.mjs` then maps it to kind `los_mm`. Comparison with survey elevations, and canal and
grade work, belong to `canal-watch` (built, switched off; in the same draft plans as this, 691).
