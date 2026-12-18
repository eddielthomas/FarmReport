# Irrigation planning (`irrigation-planning`)

Built 2026-12-18, not switched on. Needs `scan.weather` to be on. In practice it also needs a stored forecast, which today only exists where `weather-alerts` is usable (see "Needs from the platform").

## What it does

- For every zone of a farm it estimates how much water the crop will use on each of the next seven days, and for the week, in inches. The panel is on the Water tab.
- A manager or owner chooses the zone's crop and growth stage. Everyone in the account can read the estimate. Without a crop and stage a zone gets no number.
- It is an estimate from a forecast. It is never called a measurement, on the page or in the catalogue.
- When the land profile has the soil for the zone, the panel shows how much water that soil can hold. This is context only. It is not used in any number.

Only the choice is stored (`farm.irrigation_zone`: crop, stage, who, when). The estimate is worked out from the stored forecast every time the page is opened. Nothing is fetched from outside, and nothing is charged.

## How each number is made

The rules are pure functions in `app/api/v1/farm/features/irrigation-planning/rules.mjs`. The crop figures are in `crops.mjs` beside it. Both are covered by `app/tests/unit/irrigation-planning.test.mjs`.

The method is FAO Irrigation and Drainage Paper 56: Allen, Pereira, Raes and Smith, *Crop evapotranspiration: guidelines for computing crop water requirements*, FAO, Rome, 1998. <https://www.fao.org/4/x0490e/x0490e00.htm>

| Step | What we do | Where it is in the paper |
|---|---|---|
| The days | The seven local days after today, in the farm's time zone. Today is left out: the stored forecast no longer holds its first hours, so its low and high cannot be known. | |
| Low and high | The lowest and highest of the day's hourly forecast temperatures. Every hour of the day must have a temperature (24 hours; 23 or 25 when the clocks change). | |
| Sun | Extraterrestrial radiation `Ra` for the farm's latitude and the day of the year. | Equations 21, 23, 24, 25 (chapter 3) |
| Reference use | `ETo = 0.0023 (Tmean + 17.8) (Tmax - Tmin)^0.5 Ra`, with `Tmean = (Tmax + Tmin) / 2` and `Ra` in mm a day (MJ x 0.408). This is the water use of well-watered short grass. If the formula goes below zero (hard frost) we use zero. | Equation 52, the Hargreaves equation (chapter 3, "An alternative equation for ETo when weather data are missing"); Equations 9 and 20 |
| Crop use | `ETc = Kc x ETo`. `Kc` is the crop coefficient for the chosen crop and stage. | Equation 58 and Table 12 (chapter 6) |
| Rain taken off | See "Forecast rain" below. | Chapter 8 for the small-rain rule; the rest is ours |
| To supply | Crop use less the rain taken off, never below zero. | |
| The week | The sum of the days that have a number. The page says how many days that is ("6 of the next 7 days"). | |

Inches are millimetres divided by 25.4, rounded to a hundredth. A day's row is rounded first and the week is the sum of the rounded rows, so the table adds up.

### Checked against the paper

- **Example 8** (chapter 3): `Ra` for 3 September at 20°S is 32.2 MJ m-2 day-1, or 13.1 mm a day. Our function gives 32.19 and 13.14.
- **Example 20** (chapter 4): Lyon, 45°43'N, July, highs of 26.6 °C and lows of 14.8 °C. The paper gives `Ra` = 40.55 and says "the Hargreaves equation (Equation 52) predicts ETo = 5.0 mm/day". Ours gives 40.55 and 5.03.

Both are unit tests, and a third test runs Example 20's temperatures through the whole chain to a corn field at full cover: 5.0 mm x 1.20 = 0.24 in.

### The crop coefficient

`crops.mjs` holds 28 crops from Table 12 of the paper ("Single (time-averaged) crop coefficients, Kc ... for non stressed, well-managed crops in subhumid climates"): the initial, mid-season and end figures. Where the table leaves a crop's initial figure blank we use its group's figure, as the paper says to.

The customer picks one of the paper's four growth stages (chapter 5):

| Stage on the page | In the paper | Coefficient used |
|---|---|---|
| Just planted | Initial: planting to about 10% ground cover | `Kc ini` |
| Growing | Crop development: 10% cover to full cover | Halfway between `Kc ini` and `Kc mid` |
| Full cover | Mid-season: full cover to the start of maturity | `Kc mid` |
| Ripening | Late season: start of maturity to harvest | Halfway between `Kc mid` and `Kc end` |

The paper moves the coefficient in a straight line through the growing and ripening stages (Equation 66). We are told the stage, not the day within it, so we use the middle of that line, which is also the stage's average. Early in the stage the true figure is nearer the stage before; late, nearer the one after. The page shows both ends ("it runs from 0.30 to 1.20 through the stage, and we use the middle").

Where the table itself gives a range we use its middle and keep the range. These are: field corn at the end (0.35 dried in the field to 0.60 harvested moist), wheat at the end (0.25 to 0.40), winter wheat at the start (0.4 frozen soil, 0.7 not), cotton, grain sorghum, sunflower, canola, rice, tomatoes and sugar beets at the end (0.70 with no irrigation in the last month; the table's footnote 5 says "higher, up to 1.0, when irrigation or significant rain occurs during the last month", which is the usual case for a field being irrigation-planned, so we keep 0.70 to 1.0 and use 0.85).

Every crop's three figures are pinned in a table-driven unit test (`TABLE_12` in `irrigation-planning.test.mjs`) written out from the FAO page, so a mistyped figure in `crops.mjs` fails.

**Just after planting.** Table 12's initial figures assume the soil surface is wetted only now and then. Its footnote 1: "For frequent wettings such as with high frequency sprinkle irrigation or daily rainfall, these values may increase substantially and may approach 1.0 to 1.2." We do not know the wetting interval, so we do not apply the paper's adjustment (Figures 29 and 30). Instead, when the stage is "Just planted" and the figure is under 1.0, the API returns `caution: { used, may_reach: [1.0, 1.2] }` for the zone (`wettingCaution()` in `crops.mjs`) and the panel shows a warning beside the week's total that the number may be well short if the field is watered often.

### Forecast rain, counted cautiously

The rule is `countRain()` in `rules.mjs`. For each day:

1. Rain counts only if the forecast gives an amount for **every hour** of the day. Otherwise nothing is taken off, the day says "the forecast gives no amount", and the rain figure stays empty. It is never written as zero.
2. Rain counts only if the forecast puts the chance of rain at **50% or more** at some hour of that day.
3. A day's rain **under a fifth of that day's reference use** is ignored. FAO-56, chapter 8: "Daily precipitation in amounts less than about 0.2 ETo is normally entirely evaporated and can usually be ignored in the water balance calculations".
4. Of rain that passes all three, **half** is taken off.
5. Never more than the crop uses that day. The rest is **not carried to the next day**.

What the forecast actually gives: the National Weather Service publishes rain amounts (`quantitativePrecipitation`) only for about the first 72 hours, in 6-hour blocks that the weather module spreads evenly over their hours, while the chance of rain runs all week. So in practice rain can be taken off only on the first two or three days. From then on every day says "the forecast gives no amount" and nothing is taken off, even at a high chance of rain. This errs towards more water, never less. The amount is precipitation, so it includes melted snow and ice; a frost day with snow can count as "rain" but takes nothing off, because the crop then uses nothing.

## Thresholds and where they came from

All are starting points. They are the `RAIN` constants at the top of `rules.mjs` and one line in `crops.mjs`.

| Value | Where it came from |
|---|---|
| Half of forecast rain is counted (`RAIN.share`) | Our own cautious choice. Forecast amounts are often wrong, and part of any rain runs off or drains past the roots. Needs an agronomist's check. |
| 50% chance of rain (`RAIN.minChance`) | Our own choice: count only rain that is at least as likely as not. |
| A fifth of the day's reference use (`RAIN.minShareOfEto`) | FAO-56, chapter 8, quoted above. |
| The middle of the line for growing and ripening | Follows from FAO-56 Equation 66 when only the stage is known. |
| The middle of a range in Table 12 | Our own choice. The table's footnotes say which end fits which practice; we do not ask. |
| A forecast older than 12 hours is not used | The platform's rule (`forecastOf` in the kit). |

Nobody has compared these estimates with measured water use, with a soil probe or with a local evapotranspiration network. The paper itself says Equation 52 "should be verified in each new region by comparing with estimates by the FAO Penman-Monteith equation". That has not been done.

## What it leaves out, and why

The panel says the first five of these under every estimate, and for "Just planted" also shows the frequent-wetting warning beside the week's total.

- **Measured water use.** The catalogue listed this capability as depending on `scan.thermal`, the water-use scan, which is not built. Nothing here measures what the crop used. This is in the catalogue's limits text.
- **Your irrigation system.** It does not know the system, its losses, or what has been applied. The number is water at the crop, not water to pump.
- **How wet the soil is now.** There is no soil water balance. That is also why rain is not carried from one day to the next: after a soaking rain the real need is lower than shown.
- **Humidity and wind.** Hargreaves uses temperature alone. FAO-56: "Equation 52 has a tendency to underpredict under high wind conditions (u2 > 3 m/s) and to overpredict under conditions of high relative humidity."
- **Climate and condition of the crop.** Table 12 is for a healthy, well-watered crop in a sub-humid climate with moderate wind. The paper adjusts the mid and end figures for dry or windy places (Equation 62) and the initial figure for how often the soil is wetted (Figures 29 and 30). We do neither; the panel says so, and warns at the initial stage (see "Just after planting"). Its footnote says the initial figures "may increase substantially and may approach 1.0 to 1.2" under frequent sprinkling or daily rain.
- **Today.** No number, for the reason given above.
- **The seventh day, usually.** The National Weather Service forecast normally ends a few hours short of the end of the seventh day. Checked on a live forecast on 2026-12-18: six whole days were covered. That day then shows "No estimate" and the week says "6 of the next 7 days".
- **The true high and low.** We use the highest and lowest hourly temperature. The real extremes can be a degree or two further out, which makes the estimate slightly low.
- **Whether anything is growing.** In winter, or after harvest, the stage chosen weeks ago still produces a number. The page shows when the stage was chosen and asks for it to be kept up to date.
- **Orchards, vines, citrus and pasture.** Table 12 has several rows for each (ground cover, frost, canopy, grazing). We cannot tell which applies, so they are not offered.
- **Farms outside the United States, and very high latitudes.** The forecast is US only. The paper says its radiation equations "have limited validity" in winter above 55° latitude; nothing special is done for Alaska.
- **Gallons, run times, schedules, alerts and reports.** Not asked for. The panel gives inches only.

## Outside sources

This feature calls no outside service. It reads what the platform has already stored.

| Source | Used for | Terms |
|---|---|---|
| FAO Irrigation and Drainage Paper 56 | The equations, and the Table 12 figures copied into `crops.mjs` | **Unclear for commercial use of the table.** The paper says "© FAO 1998 ... All rights reserved". FAO's terms (<https://www.fao.org/contact-us/terms/en/>) say content "may be copied, printed and downloaded for private study, research and teaching purposes, and for use in non-commercial products or services, provided that appropriate acknowledgement of FAO as the source and copyright holder is given and that FAO's endorsement of users' views, products or services is not stated or implied in any way", and "All requests for translation and adaptation rights, and for resale and other commercial use rights should be addressed to copyright@fao.org". A method and its equations cannot be owned, and single figures are facts, but a paid product that carries 28 rows of the table is the kind of use the terms ask permission for. Ask FAO before launch, or replace `crops.mjs` with figures from a public-domain source such as the USDA NRCS National Engineering Handbook, Part 623. Only that file changes. |
| National Weather Service forecast | The hourly temperatures, rain amounts and chances, already stored by the weather module | "The information on National Weather Service (NWS) Web pages are in the public domain, unless specifically noted otherwise, and may be used without charge for any lawful purpose" (<https://www.weather.gov/disclaimer>). Not called from here. |
| USDA soil survey (SSURGO) | The water-holding figure shown as context, already stored by the land profile | See `docs/12_CATALOGUE_AND_SWITCHES.md`: citation asked for, commercial use not mentioned either way. Not called from here. |

## The soil figure

`soilWater()` takes the land profile's soil part for the zone. Each soil there has the survey's available water storage for the top 100 cm, in inches. We weight them by the share of the zone each soil covers and say what share of the zone the figure speaks for. It is shown only to customers who can use `land-profile`, and only when the profile has already been looked up: this feature never starts a lookup.

## Who can do what

| Route | Who | While paused |
|---|---|---|
| `GET /farm/farms/:farmId/irrigation-planning` | Everyone in the account | Still works |
| `PUT /farm/farms/:farmId/irrigation-planning/zones/:zoneId` with `{ crop, stage }`, or both `null` to clear | Managers and owners (`setup`) | Refused |

Another customer's farm or zone answers 404. Choosing the same crop and stage again changes nothing, not even the date. A change is written to the audit log.

## Settings

None. The feature reads no environment variables.

## Catalogue change

The migration `415_feat_irrigation-planning.sql` sets `built = true`, rewrites `summary` and `limits_text`, and changes `depends_on` from `{scan.thermal,scan.weather}` to `{scan.weather}`, as the task instructed. It does not touch `state`, prices or plans. Today the capability is in the Pro and Business plans only.

## Needs from the platform

1. **A forecast under `scan.weather`.** The forecast is fetched and stored only where `weather-alerts` is usable (`refreshFarm` in `farm/weather/weather.mjs` checks that capability). A customer with `irrigation-planning` and `scan.weather` but without `weather-alerts` in use will never have a forecast. Until this is settled the panel checks `weather-alerts` in the catalogue and, when it is not available, says the forecast comes only with Weather alerts and that coming back later will not help, instead of the usual "come back later". Either fetch the forecast for any farm that has `scan.weather`, or add `weather-alerts` to this capability's `depends_on`.
2. **Why there is no forecast.** `forecastOf` returns null for "not in the United States", "too old" and "never fetched" alike, so the panel has one message for all three. A reason would let it say which.
3. **The day's forecast high and low.** The National Weather Service publishes them (`maxTemperature`, `minTemperature`). Storing them would remove the small low bias noted above.
4. **Today's earlier hours**, if a number for today is wanted.

## Not checked

- The estimates against any measurement.
- The screen in a browser, at 390 px or otherwise. It was type-checked only.
- The rain thresholds with an agronomist.
- The quoted FAO and NWS terms, and the observation that a live NWS forecast covered six whole days, were recorded by the first session on this feature and not fetched again since.
- Table 12 was fetched again on 2026-12-18 (third session) to write the `TABLE_12` test and the sugar beet and footnote 1 wording. The page was read through a tool that summarises it, and its table layout is irregular, so a person should compare `crops.mjs` with the printed table once.
- The frequent-wetting warning says "up to about N times", with N = 1.2 / the figure used (4.0 for corn, 1.7 for lettuce). That is the paper's upper figure, not a measurement; the real rise depends on how often and how deeply the soil is wetted.
