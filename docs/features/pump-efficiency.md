# Pump efficiency

**Catalogue id:** `pump-efficiency` (RF2 board, combination 6). Depends on `water-iq` (and through it `farm-instruments`).
**Server:** `app/api/v1/farm/features/pump-efficiency/` · **Database:** `680_feat_pump-efficiency.sql`, and `680_feat_farm-instruments__energy-meters.sql` for the electricity reading kind · **Screen:** `app/src/crm/features/pump-efficiency/`

Built 2026-12-29 and left switched off: the migration sets `built = true` and does not touch `state` (still `planned`).

## What it does

For each pump a manager sets up: the electricity its meter recorded per acre-foot of water its water meter(s) recorded, what that electricity cost at the tariff the customer entered, and a note when the pump starts using more electricity for the same water than it did in its own earlier weeks.

The RF2 board: "Electricity kWh / metered m³ by pump at comparable head, valve setting and tariff. Flag rising energy intensity. Provide auditable costs from verified tariff and delivery."

It shows; it never acts. No alert, no email, no command to a pump or valve (RF2 board: "No automated valve, pump, chemical or dispatch commands"). It claims no savings, waste or cause.

## Electricity meter readings (change to farm-instruments)

`farm.instrument_reading.kind` had `meter_litres`, `probe_theta`, `rain_mm`. It now also has **`energy_kwh`**.

- `680_feat_farm-instruments__energy-meters.sql` widens the three CHECKs of 657 that list the kinds (the instrument's kind, the reading's kind, and "water meters have a mode"). It is named under farm-instruments because that feature's importer accepts the new kind, so a farm-instruments test database gets it too. Every row 657 allowed is still allowed. The 657 CHECKs had no names, so they are found by what they say and replaced; safe to re-run.
- The CSV importer (`farm-instruments/csv.mjs`) accepts `energy_total` (the register: a running total of kWh) and `energy_interval` (kWh in the interval ending at the reading), in `kWh`, `Wh` or `MWh`, stored as kWh. An electricity meter may be farm-wide (no `zone_id`). Out-of-range values (below 0; above 10¹⁰ kWh for a register, 10⁶ kWh for an interval) are failed readings kept empty, as for the other kinds. Everything else the importer did is unchanged.
- Irrigation windows (`derive.mjs`) and WaterIQ only look at the kinds they know, so electricity meters do not affect them (tested).
- The farm-instruments screen names them "Electricity meter" and its format help mentions them.

## Routes

| Route | Who |
|---|---|
| `GET /farm/farms/:farmId/pump-efficiency?from=YYYY-MM-DD&to=YYYY-MM-DD` | everyone in the account |
| `POST /farm/farms/:farmId/pump-efficiency/pumps` `{name, energy_meter, water_meters}` | managers and owners |
| `PUT /farm/farms/:farmId/pump-efficiency/pumps/:pumpId` (any of those three) | managers and owners |
| `DELETE /farm/farms/:farmId/pump-efficiency/pumps/:pumpId` | managers and owners |
| `POST …/pumps/:pumpId/tariffs` `{effective_from, price_per_kwh, bands, source}` | managers and owners |
| `DELETE …/pumps/:pumpId/tariffs/:tariffId` | managers and owners |
| `POST …/pumps/:pumpId/settings` `{from, valve, head_ft or head_m}` | managers and owners |
| `DELETE …/pumps/:pumpId/settings/:settingId` | managers and owners |

Every route answers 404 unless `FARM_RF2=1`. Another customer's farm, pump, tariff or setting is 404. The GET keeps working while paused; changes are refused.

**Data agreement** (as WaterIQ): without the farm's agreement the GET returns `unavailable('no_consent')`, the pump names only (no meter, reading, tariff or setting), and a period that does not reveal the newest reading day. Creating a pump or changing its meters reads the farm's records, so it answers 409 `no_consent`. Renaming or removing a pump, and tariffs and settings, are the customer's own entries and need no agreement.

## Data

- `farm.pump`: name (1–60, unique per farm ignoring case), `energy_meter` (the electricity meter's label; one electricity meter per pump, one pump per electricity meter).
- `farm.pump_water_meter`: the water meter label(s) of a pump, 1 to 8. A water meter counts towards one pump only, so no water is counted twice.
- `farm.pump_setting`: a valve setting (in the person's words, 1–60) and optional head (stored in metres, entered in feet) from a time onwards; it holds until the next one.
- `farm.pump_tariff`: a price per kWh from a farm-local day onwards, optional time-of-use bands, where the person took it from (`source`, 3–200), who entered it and when. `price_per_kwh` is a NUMERIC with no fixed scale, so `0.1420` stays `0.1420`: it is always shown **as you entered it**. US dollars only.

Meters are linked **by label** (`farm.instrument.label`, unique per farm), not by id: farm-instruments deletes an instrument when its last import is taken out, and a corrected file brought in again makes a new id. By label, the pump finds its meter again. A label that is no longer there, or is now another kind, is shown as "not found" and the pump shows no figures.

Limits: 50 pumps a farm, 8 water meters a pump, 50 tariffs and 200 settings a pump, 12 bands a tariff. Every change is in the audit log, with the old values for a replaced tariff or setting.

**Running twice changes nothing**: the same pump again answers 200 `again: true`; the same tariff for the same first day (also written `0.15` instead of `0.1500`) answers `again: true`; a different tariff for the same first day replaces it (a correction, old one in the audit log); the same setting at the same time is `again: true`; a second delete is 404.

## How each number is made (`rules.mjs`, `tariff.mjs`)

1. **Each meter as a running count** at its own reading times. A register meter counts the difference between good readings; a failed reading in between is bridged (the register kept counting). A register that went down (reset, rollover or a new meter) makes that step **unknown**. An interval meter adds what each reading says came through; a failed reading, or readings missing (a gap of more than 1.5 of the meter's usual step), makes that step unknown. Unknown is never zero.
2. **Matched periods.** The times at which the electricity meter and every linked water meter all have a reading, within 5 minutes (never more than a quarter of the shortest reading step, so a meter reading every minute is matched within 15 seconds). Between two such times, kWh and m³ are exactly what the meters recorded; no share of anything is worked out by us. A meter that reads more often is matched at the other's times. Meters that never read together cannot be matched, and the pump says so (`meters_not_aligned`).
3. **Totals** count the matched periods ending on the period's days (the farm-local day of the reading that ends them, as WaterIQ). One unknown period leaves the total unknown, with what could be read as "at least". A period holding a long gap (more than 3 usual periods and an hour) that began on an earlier day cannot be split, so it leaves that day's or week's totals unknown.
4. **Electricity per acre-foot** = kWh in periods with water flowing ÷ m³, shown per acre-foot (1 acre-foot = 1,233.48 m³). Electricity with no water flowing (standby, or another load on the same meter) is shown apart and counted in the cost. Water recorded while the electricity meter recorded nothing is pointed out ("check the two meters belong to the same pump").
5. **Cost**, from the tariff as entered: each matched period is priced at every price in force during it. Band edges are on the quarter hour, and every time zone's offset is a whole number of quarter hours, so looking at each quarter hour of UTC inside a period finds every price it touched; daylight saving is followed. A period inside one price costs kWh × price exactly. A period that runs across two prices is priced as a range (all its kWh at the lowest, and at the highest) because how its kWh split is not known. The screen shows the working line by line (kWh to two decimals × price as entered = cost, the range for periods across prices, the total, and the total ÷ acre-feet). Cost per acre-foot includes electricity used while no water flowed. No tariff → no cost (`no_tariff`); a tariff that starts after some of the days → no cost (`tariff_gap`); unknown electricity → no cost, with what the readable part cost at least.
6. **Week rows**, Monday to Sunday, cut to the period, each with its own totals and cost.

## The rise check, its thresholds and why

Compared only like with like, against the pump's own record:

- **Steady pumping only**: matched periods with water flowing before, during and after (so the pump ran the whole period and the flow is its running flow), no gap, and one valve setting throughout. Flow = m³ per hour of the period.
- **Recent** = the last **14 days** shown. **Baseline** = the **90 days** before them.
- Each recent steady period is compared with baseline steady periods at the **same valve setting** (the same words, ignoring case and spaces; and when head is recorded on both, heads within **10%**; recorded on one only → not compared) and a **flow within 10%**. Its ratio is its kWh per m³ ÷ the median of those baseline periods.
- It needs, for one recent period, at least **12 matching baseline periods on 3 different days**; for the check to say anything, at least **6 compared recent periods on 2 different days**. Otherwise it says how much it had and what it needs (`not_enough_comparable`).
- The rise is the **median** of the ratios, minus 1. **10% or more is pointed out** ("Using more electricity for the same water"). A smaller change is said in plain numbers and not pointed out; 10% less is said as "less".
- A reset or rollover in either meter in the last 14 days stops the check (`meter_reset_recent`: the meter may have been replaced, and two meters may not measure alike). One earlier in the baseline starts the baseline afresh after it.

Why these numbers (all **provisional**, chosen for this first version, not fitted to any pump; change them in `SETTINGS` in `rules.mjs`):

- **10% rise**: farm flow and electricity meters are each commonly in the 1–2% class, so the ratio of the two carries a few percent of meter error before anything changes in the pump; 10% is about three times that, and a median over at least 6 periods damps single-reading noise. Not checked against pump tests.
- **Flow within 10%**: at a fixed speed a pump's electricity per unit of water depends on where it runs on its curve; keeping flow within 10% keeps it near the same point. Similar flow is taken as similar head when head is not recorded, and the screen says so.
- **14 and 90 days**: two weeks hold several irrigation sets and show a change within a season; ninety days is the earlier part of a season. A longer baseline mixes seasons (a well's water level can fall through the summer, which raises head).
- **12 periods on 3 days, 6 on 2 days**: so one unusual day cannot make the baseline or the recent figure. With hourly readings, 12 periods are 12 hours of comparable pumping.
- **5-minute matching**: loggers on the same schedule differ by a minute or two of clock; 5 minutes is less than a third of a 15-minute step, so it cannot pair the wrong reading.
- **1.5 steps for missing interval readings, 3 periods and an hour for a long gap**: as data-quality-watch's gap rule, scaled down so a single missing interval reading is caught.

## What the customer reads (RF2 frame)

Every figure carries observation, inference (only when pointed out), alternatives, age, support and next check (`finding()` in `_rf2/shared.mjs`). Examples:

- Observation: "In steady pumping from Sep 5 to Sep 18, the pump used 426 kWh per acre-foot, 15% more than its own 370 kWh per acre-foot from Jun 7 to Sep 4 at similar flow and the same valve setting."
- Inference: "The pump is using more electricity for the same water than it did." The screen adds "This does not say why."
- Alternatives: a lower water level in the well or higher delivery pressure (more head); a partly closed valve, clogged screen or filter, or different zones open; wear in pump or motor; a water meter reading low or an electricity meter also counting something else; plus "No valve setting is recorded…" or "Head is not recorded, so similar flow is taken to mean similar head; it may not be." when that applies.
- Next check: "Compare the pressure gauge and the pumping water level with earlier readings, check the screen and filters, and consider a pump efficiency test before changing anything."
- Abstaining: "Some of the meter record from Aug 20 to Sep 18 could not be read (water: 1 period), so the totals are not known. What could be read comes to at least …"; "A meter went down on Sep 12 (a reset, a rollover or a new meter), so the latest days are not compared with earlier ones."; "Enter this pump's tariff to see what the electricity cost."; "The electricity and water meters never read within a few minutes of each other, so their readings cannot be matched."
- Tariff block heading: "Tariff, as you entered it", with "Where it comes from: …". Cost working ends "From the tariff as you entered it: energy charges only. It includes electricity used while no water flowed."

US units on screen (acre-feet, gallons, kWh per acre-foot, dollars, feet of head); the data keeps m³, kWh and metres.

## Left out, and why

- **Fixed, demand and other charges, taxes, holidays.** Not known from what is entered. Costs are energy charges only and say so; holidays are priced like other days of their kind. A band cannot run past midnight; enter two bands.
- **Currencies other than US dollars.** The farm has a currency field, but nothing else in RF2 uses it yet.
- **Measured head or pressure.** There is no pressure reading kind; head is only what a person records with a valve setting.
- **Savings, waste, pump efficiency as a percentage.** Wire-to-water efficiency needs head and a pump test; savings need contemporaneous controls (RF2 board). Not claimed.
- **Alerts or emails.** RF2 notifications are review-only drafts; this shows on screen only.
- **The tariff in Farm details (farm-settings).** That panel edits the farm record under the `farm-setup` capability and is another feature's file. A tariff belongs to the electricity supply of a pump (agricultural pumping rates are per service), so it lives with each pump here.

## Not verified

- No real meter export, pump test or utility bill has been run through it. All tests use made-up readings; the browser check used made-up readings stored as `simulated` in a throwaway database marked as a demo account, so every screen labelled them.
- The thresholds are reasoned, not measured on any pump.
- The daylight-saving and local-day rules use the Node runtime's time-zone data.
- Speed with large files: about 0.4 s for a year of 15-minute readings on one pump on the development machine; 50 pumps at that size were not tried. More than 400,000 readings for one pump in one answer is refused with words.

## Settings

`FARM_RF2=1` switches the RF2 family on. No outside services.

## Files

- `app/api/v1/db/sql/680_feat_pump-efficiency.sql`, `680_feat_farm-instruments__energy-meters.sql`
- `app/api/v1/farm/features/pump-efficiency/feature.mjs`, `rules.mjs`, `tariff.mjs`, `inputs.mjs`, `time.mjs`
- `app/api/v1/farm/features/farm-instruments/csv.mjs` (the new kinds), `app/src/crm/features/farm-instruments/index.tsx` (label and help)
- `app/src/crm/features/pump-efficiency/index.tsx`, `PumpCard.tsx`, `Forms.tsx`, `words.ts`
- `app/tests/unit/pump-efficiency.test.mjs`, `pump-efficiency-energy-import.test.mjs`, `app/tests/integration/pump-efficiency.test.mjs`, `app/tests/fixtures/pump-efficiency-data.mjs`

## For the platform and other features

- **data-quality-watch** flags a register that went down only for `meter_litres`; an electricity register reset is not listed there yet, and its screen names an electricity meter "Instrument". Both are one-line changes in that feature.
- **WaterIQ** adds an interval meter's readings without checking for missing rows between them, so a gap in an interval meter's file undercounts silently there (pump efficiency treats it as unknown).
