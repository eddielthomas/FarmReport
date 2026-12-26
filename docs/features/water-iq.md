# WaterIQ

**Catalogue id:** `water-iq` (RF2, package C). Depends on `farm-instruments`.
**Server:** `app/api/v1/farm/features/water-iq/` · **Database:** `658_feat_water-iq.sql` (`farm.water_wetted_area`) · **Screen:** `app/src/crm/features/water-iq/index.tsx`

## What it does

For each zone and a period of the farm's own days (at most 366; with no `to`, the period ends on the newest reading's day, or on today if there is no reading or the newest is not in the past; with no `from`, it is 30 days long): what the meters delivered, the rain, and what the soil probes read. The page shows gallons and inches; the data keeps litres and mm. Applied depth (inches) is shown only for a zone with a wetted area someone has checked (RF2 board: "Show applied mm only with verified wetted area").

| Route | Who |
|---|---|
| `GET /farm/farms/:farmId/water-iq?from=YYYY-MM-DD&to=YYYY-MM-DD` | everyone in the account |
| `PUT /farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area` `{area_acres | area_m2, method}` | managers and owners |
| `DELETE /farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area` | managers and owners |

Needs the farm's data agreement (else every zone is `unavailable('no_consent')`). Every route answers 404 unless `FARM_RF2=1`.

## How each number is made

- **Delivered**: register meters deliver the difference between consecutive good readings; a register that went down (reset, rollover) leaves that interval unknown. Interval meters: each reading is what came through. Each interval counts on the farm-local day of the reading that ends it. One unknown interval makes the total unknown (`litres: null`); what could be read is given as `at_least_litres`, never as the total. No meter: `unavailable('no_instrument')`; no reading in the period: `unavailable('no_data')`.
- **Rain**: the zone's own gauge, or the farm-wide ones; the gauge with the fewest failed readings speaks. Any failed reading → total unknown with `at_least_mm`.
- **Probes**: per probe, the number of readings and failed readings, the newest good reading, and the low and high (volumetric fraction; the screen shows percent by volume).
- **Applied depth**: delivered litres ÷ checked wetted area in m² (1 L/m² = 1 mm), shown in inches. An average over that area, not what any one spot received. Only when delivery is known.
- **Wetted area**: what a manager says they checked, in acres or m², with how (3–200 characters). Refused if larger than the zone (10% allowance for drawing). The same values again change nothing.
- Gallons = litres ÷ 3.785411784; inches = mm ÷ 25.4.

## Thresholds

None of its own. Interval rules are the same as `farm-instruments/derive.mjs` (features may not import from each other, so the code is repeated; keep them alike).

## Left out

- No reconciliation against a controller or a second meter (the board's next field acceptance).
- No regional microwave soil moisture.
- No claim of loss, waste, efficiency or sufficiency for the crop.
- Readings before the period: up to 31 days are read so a register meter's first interval in the period has its start; a longer silence loses that first interval.

Setting: `FARM_RF2=1`. No outside services.
