# ThermalIQ (RF2 package D)

For each zone: how much warmer or cooler it read than matched neighbours on the same satellite
pass. It is shown only when our science team (the AGEO experimenter) has checked the figure.

## What it does

- `GET /api/v1/farm/farms/:farmId/thermal-iq` (capability `thermal-iq`, everyone in the account,
  keeps reading while paused). For each zone it returns either a **finding** (`state: 'shown'`)
  or **unavailable** with a reason (`state: 'unavailable'`, `reason`, `note`, and the
  experimenter's `code` when there is one).
- A finding carries the RF2 frame: observation, inference, alternatives, date and age, support,
  next check, and `provisional: true`. It also carries the numbers: `contrast_k` and
  `uncertainty_k` (source units) and `contrast_f` and `uncertainty_f` (°F). `review` says whether
  the zone is at or above the review mark.
- The panel is on the farm's Water tab, titled "Heat contrast".
- It needs the farm's data agreement (`farm.farm_consent`, one for everything). Without it, every
  zone answers `no_consent` and no estimate is read.
- A customer sees `observed` rows only. A demo account also sees `public_reference` and
  `simulated` rows, each labelled on screen.
- Off unless `FARM_RF2=1` (the route is then not there: 404).

## How each number is made

The experimenter works out the contrast (decision D1). The app shows it only when all of these
hold, and otherwise answers unavailable:

1. a row exists for the zone (otherwise `no_data`);
2. it has a value (otherwise the experimenter's reason code, mapped: no validated thermal →
   `not_qualified`, no comparison group → `no_reference`, anything else → `no_data`);
3. its maturity is `QUALIFIED` (otherwise `not_qualified`);
4. it has an uncertainty above zero (otherwise `not_qualified`, `missing: 'uncertainty'`).

When there are several imports, the newest one decides for each zone. °F = K × 1.8, because it is
a difference, not a temperature.

## The review mark (provisional)

**+2 K (3.6 °F)**, taken from the RF2 kit: `farm.py` flags "Inspect warm area" when the contrast is
2 or more, and the board table says "review at +2 K". It is a provisional triage setting. Nobody
has tested it as a threshold. When the value is past the mark but within its uncertainty of it,
the words say so.

The view never claims a leak, crop stress, yield, waste, savings or a cause. A warmer zone is a
reason to walk it. The alternatives listed are bare or drier soil, a thinner canopy or different
crop stage, wind, sun angle or pass time, and roads, buildings or water at the edge.

## Today

The experimenter's v1 export holds no validated satellite heat figure at zone scale
(`NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE`), so every zone shows "Not yet checked well enough
to show". The screen says that a missing figure is not an all-clear.

## Outside sources

None. The estimates come from the science-estimates import.

## Left out

The kit's matched-pass contrast calculation, and all adjustment for radiation, wind, canopy and
pass time. That is the experimenter's work, not this app's (D1). Alerts are left out too: the board
asks for review drafts first, and that is package E.
