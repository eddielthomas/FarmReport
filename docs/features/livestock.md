# Pasture and livestock tools

Catalogue capability: `livestock`. Built 2026-12-18, not switched on.

Tests, 2026-12-18, after an independent review and the fixes below: 60 unit tests and 25 integration tests pass, and the screens type-check with no new errors. The migration records this as the capability's `tests` evidence.

    node --test tests/unit/livestock.test.mjs
    node scripts/dev/test.mjs --features livestock tests/integration/livestock.test.mjs

**Heat warnings need Weather alerts.** The forecast this feature reads is fetched only for customers who may use `weather-alerts`. A customer with `livestock` alone gets no forecast, so no heat levels and no heat warnings. The panel says so in those words (the heat route reports `forecast_kept`). See "Needs from the platform".

## What it does

- **Heat stress for animals** (a panel on a farm's Weather tab). The customer says which animals are on the farm. Each day of the stored forecast is then shown with its worst hour: the level reached, the highest index, when, and how many hours are at or above the first level.
- **A heat alert** (category `livestock-heat`). When the forecast reaches a published level within three days, one alert is raised for the hot spell and emailed to the people who get alert emails. It closes when the spell is over.
- **Pasture** (a panel on a farm's Crop tab). The customer marks zones as pasture. Each one shows the trend of its checked greenness readings, a small chart, and the readings.

It asks no outside service. Heat comes from the hourly forecast the weather feature already stores (`forecastOf` in the kit). Greenness comes from the checked readings (`cropHealthByZone`).

## What it does not do

- **No forage amounts, no grazing days, no stocking advice.** Turning greenness into pounds of feed needs measurements on the customer's own pasture (clipping, a plate meter) for that grass, season and place. We have none, so nothing is estimated. The panel says so. The catalogue row used to promise "Forage, grazing days"; the migration replaces that wording.
- **Pigs, poultry and horses.** Pigs and poultry are mostly kept in buildings, and the forecast does not describe the air inside. For horses we found no published index level. Washington State University's table for "non-dairy cattle livestock" is adapted from the National Pork Board; we did not read the original, so pigs are not offered.
- **Sun, wind and warm nights.** The index uses air temperature and humidity only. USDA's own cattle forecast also uses wind and sunshine (see sources). The stored forecast has wind but no cloud cover, so we cannot do the same. The alert and the panel say the index is for shade.
- **More than one kind of animal per farm.** One kind per farm. The form tells people with several to choose the kind whose first level is lowest.
- **The land data.** The catalogue says `livestock` depends on `scan.land`. Nothing here uses soil, slope or crop history.

## How each number is made

**The index.** The temperature-humidity index, in the form the US weather service published for livestock, which Clemson's guide and the National Research Council also use:

    THI = Tf - (0.55 - 0.0055 x RH) x (Tf - 58)        Tf: air temperature in °F. RH: relative humidity in percent.

The forecast stores °C, so the temperature is converted first. The result is rounded to a whole number before it is compared with a level, because the levels are published in whole numbers. An hour with no temperature or no humidity has no index.

The Celsius form many papers print, `0.8 x T + (RH/100) x (T - 14.3) + 46.4`, is the same formula with rounded numbers. The two differ by at most 0.3 between 20 and 43 °C. A unit test holds them together, and checks three values against a published chart (90 °F at 50% is 81; 85 °F at 50% is 78; saturated air reads as its temperature).

**A day on the page.** The hours of one local day (the farm's time zone), from the current hour on. `peak` is the highest index among the hours that have one, `level` the level that peak reaches, `hot_hours` the hours at or above the first level, `missing_hours` the hours with no index. A day's length is counted from the clock (23 or 25 hours on the days the clocks change, otherwise 24), so hours past the end of the forecast are missing too, and a full forecast on a clock-change day misses none. A last day with fewer than 20 forecast hours is left out. A day with no usable hour reads "No forecast for this day" and has no level.

**The next three days.** `unknown_hours` is how many of the next 73 hours (this one and 72 more) have no index. When no level is reached but hours are unknown, the panel says it cannot call those hours fine.

**The pasture trend.** From `cropHealthByZone`, for the last 365 days: the newest trusted reading, and its change from the trusted reading closest to 30 days before it (none if nothing lies between 15 and 45 days before). The words are "Greener", "Less green" or "Little changed". A sharp drop that a second clear pass has not confirmed is mentioned and kept out of the trend, as everywhere else in the product. Readings are shown only to customers who can also read `crop-health`; without it the marks are kept and the panel says why nothing is shown.

## The levels, and where they came from

All three sets are defined on the same index. The index reaching a level's first number puts the hour in that level.

| Animals | Levels (index at or above) | Marked serious |
|---|---|---|
| Beef cattle | Alert 75, Danger 79, Emergency 84 | Danger, Emergency |
| Dairy cows in milk | Stress threshold 68, Mild to moderate 72, Moderate to severe 80, Severe 90 | Moderate to severe, Severe |
| Sheep | Moderate 82, Severe 84, Extreme 86 | Severe, Extreme |
| Goats | Moderate 82, Severe 84, Extreme 86 | Severe, Extreme |

**Beef cattle: the Livestock Weather Safety Index** (Livestock Conservation Institute, 1970).

- Mader, Davis, Gaughan and Brown-Brandl (2004), "Wind speed and solar radiation adjustments for the temperature-humidity index", American Meteorological Society, 16th Conference on Biometeorology and Aerobiology, paper 6B.3. <https://ams.confex.com/ams/pdfpapers/77847.pdf>. Quoted: "The Livestock Weather Safety Index (LCI, 1970) is commonly used as a benchmark to assign heat stress levels to normal, alert, danger and emergency categories. The Livestock Weather Safety Index quantitates environmental conditions using the temperature-humidity index (THI; Thom, 1959; NOAA, 1976) where THI = 0.8 * ambient temperature + ((relative humidity/100) * (ambient temperature - 14.3)) + 46.4." And: "The Livestock Weather Safety Index classifications for heat stress are as follows: Normal (≤ 74), Alert (74 < THI < 79), Danger (79 ≤ THI < 84), and Emergency (THI ≥ 84)." The ≤ and ≥ signs were lost when we extracted the text from the PDF; they are restored here from the sense and from the next source.
- Most and Yates (2021), *Animals* 11(12):3539, <https://doi.org/10.3390/ani11123539>. Quoted: "THI values above 75 place feedlot cattle in the increasingly concerning stress categories of Alert (75 to 78), Danger (79 to 84), and Emergency (greater than 84)".

**Dairy cows in milk: the levels of Zimbelman and others (2009).**

- Safa, Kargar, Moghaddam, Ciliberti and Caroprese (2019), *Journal of Animal Science* 97(1):122-132, <https://doi.org/10.1093/jas/sky408>. Quoted: "The THI categories developed for high-yielding lactating cows by Zimbelman et al. (2009) were used: thermal neutral (<68), threshold heat stress (68 to 71), mild-to-moderate heat stress (72 to 79), moderate-to-severe heat stress (80 to 89), severe heat stress (90 to 98), and extremely severe heat stress (>100)."
- Kerr (2015), "Livestock Heat Stress: Recognition, Response, and Prevention", Washington State University Extension fact sheet FS157E, Table 2 (adapted from Smith and others, 2012), <https://wpcdn.web.wsu.edu/wp-ecommerce/uploads/sites/2/product-3859-sku-FS157E.pdf>. It gives the same bands for dairy cattle, with "extreme" from 99.
- Ouellet, Toledo, Dado-Senn, Dahl and Laporta (2021), *Frontiers in Animal Science* 2:706636, <https://doi.org/10.3389/fanim.2021.706636>, on what the 68 means: "This threshold was retrieved from a series of 8 studies where milk yield of 100 multiparous high-producing Holstein cows raised in an arid climate decreased by 2.2 kg/day for each 24 h at a daily THI of 68. Hence, the THI threshold of 68 was only determined for a decrease in milk yield in Holstein dairy cows producing more than 35 kg of milk/d raised in an arid climate."

The two sources disagree on where "extreme" starts (99, or above 100), so the top level here is Severe, from 90.

**These are daily levels used hour by hour.** The 68 was found for a whole day's average index (Ouellet, above). We compare each forecast hour with it, because the forecast is hourly and the other animals' levels are hourly. That warns earlier and more often than the source would, so the panel and every dairy alert say, in these words: "These dairy levels were set for a whole day's average index in high-yielding Holstein cows. Here they are applied to single forecast hours, so they will warn earlier and more often than the source would." Comparing the daily mean instead was not built: it is the more faithful choice, and the owner may prefer it (see "Decisions").

**Sheep and goats: Livestock and Poultry Heat Stress Indices (Clemson University, 1990).**

- Morgado, Santeramo, Lamonaca, Ciliberti and Caroprese (2022), *EFSA Journal* 20(S1):e200413, <https://doi.org/10.2903/j.efsa.2022.e200413>, quoting Marai and others (2007). Quoted: "THI = db°F - [(0.55 - 0.55 RH)(db°F - 58)], where db°F is the dry bulb temperature in °F and RH is the relative humidity (RH%)/100, for sheep and goats. The obtained values indicate the following (LPHSI, 1990): THI < 82 (absence of heat stress); 82 to < 84 (moderate heat stress); 84 to < 86 (severe heat stress); and over 86 (extreme severe heat stress)."
- Most and Yates (2021), as above, give the same numbers for sheep and, in their Table 1, for sheep and goats together.
- Whaley (2024), "Heat Stress in Small Ruminants", South Dakota State University Extension, <https://extension.sdstate.edu/heat-stress-small-ruminants>. Quoted: "Specifically for sheep and goats, heat stress is experienced when THI is at moderate (82 to <84 degrees Fahrenheit), severe (84 to < 86 degrees Fahrenheit) and extreme (≥86 degrees Fahrenheit) levels."

**The formula and the chart used to check it.**

- The Fahrenheit form is the one in the EFSA quotation above. Ouellet and others (2021) give the same formula for °C input, from the National Research Council (1971); as printed there it has a plus sign where the multiplication belongs.
- Texas A&M, "Recognizing and Avoiding Heat Stress in Cattle", <https://animalscience.tamu.edu/wp-content/uploads/sites/4/2023/08/heatstress3.pdf>. Quoted: "THI = Temperature - 0.55 [(1 - Relative Humidity) × (Temperature - 58)]". Its chart ("Used with permission of the Noble Foundation") supplied the three check values. The chart itself is not copied.
- USDA Agricultural Research Service, US Meat Animal Research Center, "Forecasting Heat Stress", <https://www.ars.usda.gov/plains-area/clay-center-ne/marc/documents/heat-stress/forecastingheatstress/>. Quoted: "The estimates of heat stress are based on four specific weather parameters: temperature, wind speed, humidity, and solar radiation." This is why our index is the lesser tool.

**Not read.** The originals were not available to us: LCI (1970), NOAA (1976), Clemson's LPHSI (1990), Zimbelman and others (2009), Marai and others (2007), and the journal version of Mader and others (*Journal of Animal Science* 84:712-719, 2006). The numbers above are as the listed papers report them. Three university pages refused our request (University of Missouri G2099, University of Minnesota's dairy heat stress page, and Mader 2006 at the University of Nebraska) and are not relied on.

## Terms of the sources

No outside service is called, so there is no service whose terms bind the product. We use published numbers and a formula, and cite them. No text, chart or table from these pages is in the product.

| Source | Terms stated on it |
|---|---|
| Most and Yates 2021 | "open access article distributed under the terms and conditions of the Creative Commons Attribution (CC BY) license" |
| Ouellet and others 2021 | "open-access article distributed under the terms of the Creative Commons Attribution License (CC BY)" |
| Morgado and others 2022 (EFSA) | Creative Commons BY-ND 4.0: "permits use and distribution in any medium, provided the original work is properly cited and no modifications or adaptations are made" |
| Safa and others 2019 | Creative Commons BY-NC 4.0: "permits non-commercial re-use, distribution, and reproduction in any medium, provided the original work is properly cited. For commercial re-use, please contact journals.permissions@oup.com" |
| Mader and others 2004 (AMS) | No licence stated on the paper |
| Kerr 2015 (WSU) | "Copyright 2015 Washington State University" |
| Whaley 2024 (SDSU) | "© 2026 South Dakota Board of Regents", "All rights reserved." |
| Texas A&M sheet | None stated; its chart is "Used with permission of the Noble Foundation" |
| USDA ARS page | A US government page |

Our reading is that citing a published threshold is not re-use of the article. That reading has not been checked by a lawyer. If it matters, the dairy levels are the ones that rest on a non-commercial licence and an all-rights-reserved fact sheet; the original (Zimbelman and others, 2009) is a conference paper we could not get.

The forecast itself is the National Weather Service's, fetched by the weather feature. Its terms are in `docs/12_CATALOGUE_AND_SWITCHES.md`.

## Alerts

Decided in `rules.mjs` (`findSpell`, `follow`, `isClear`), run by `checkFarm` in `feature.mjs`.

- A **spell** is the run of forecast hours at or above the first level, where breaks shorter than 24 hours do not end it (hot afternoons on days in a row are one spell). It must begin within 72 hours. Every hot hour within those 72 hours belongs to it, even with cool days between: a mild spell now and a worse one two days later are one warning, raised at the worse level straight away, not after the mild one has passed. After 72 hours the 24-hour rule applies again.
- **One alert per spell.** It names the worst level of the next three days, the peak, and how long the spell lasts. Levels further out are not used: they move too much.
- **Told again only when it gets worse.** If a worse level than the last one told appears in the same spell, the milder alert is closed ("Withdrawn: the forecast changed") and a new one is raised. The same happens when the same level comes back more than a day after the stretch people were told about. A forecast that moves the worst hours earlier and back again is told once. Once a worse stretch is a day behind us, the level we hold people as having been told drops to what the forecast now shows, so a later return to the worse level is news again. Without this, a hot season would be one spell with three alerts in all.
- **It closes** when the forecast reaches at least a day past the spell's end, every hour up to then is known, and all of them are at least 2 below the first level ("Over" if the spell had begun, "Withdrawn" if not), or when a day has passed since the spell's end. Hours with no index never close it. One point under the level is not enough: a wobbling forecast does not flap the alert.
- **A person closing it** keeps the same spell quiet. A worse level still raises a new alert.
- **Changing the animals** closes the open alert ("Closed") and the next check starts again with the new levels.
- **The alert's words are not updated** as the forecast moves; they say what was forecast when it was raised, and point to the Weather tab. The kit has no way to change a live alert.
- A forecast older than 12 hours is not used (`forecastOf` gives none): nothing is raised from it, and the panel says there is no current forecast. When the forecast is still fresh but no longer renewed (Weather alerts off), the panel says so.
- Each alert's `dedupKey` is `livestock-heat:<n>`, where n counts the farm's heat alerts. The farm's row is locked during a check, so two checks at once take turns, and a check that is repeated raises nothing.
- While the capability is off or paused nothing is checked. An alert that is open then stays open until someone closes it or the capability is back on.

## Numbers we chose (starting points)

| What | Value | Why |
|---|---|---|
| Look ahead | 72 hours | The same as weather warnings |
| A break that ends a spell | more than 24 hours | The same as weather warnings |
| Withdraw only when below the first level by | 2 index points | Our own choice, to stop flapping |
| Rounding | to a whole number, then compare | The levels are published in whole numbers. Mader's own wording puts 74.4 in Alert and 78.6 in Alert; ours puts 74.4 in Normal and 78.6 in Danger |
| "Little changed" in a pasture | less than 0.05 | Passes one day apart differed by up to 0.021 in the December 2026 probe |
| A reading is called old | after 21 days | Our own choice |
| Trend window | about 30 days, readings from the last 365 | The window crop health already uses |
| Worker | every 15 minutes | The forecast is renewed about hourly |

None of these has been checked on a real farm. Nobody has measured how often the alert turns out right. The levels apply to each forecast hour; the dairy threshold was found for a whole day at 68, so the dairy scale will speak up early and often in summer. The customer is told this on the panel and in each dairy alert.

## Decisions taken without the owner (easy to change)

- Dairy levels are compared hour by hour, with the caveat shown, rather than against a daily mean. To change: compare `SPECIES.dairy` against each local day's mean index in `rules.mjs`.
- A worse spell within three days is told at once, merged with any milder one before it, rather than as two alerts. To change: `stretch(slots, 1, lead)` in `findSpell`.
- When Weather alerts are not on, the panel says heat levels need them; it does not offer to switch them on.

## Where things are

| What | Where |
|---|---|
| Rules | `app/api/v1/farm/features/livestock/rules.mjs` |
| Routes, worker | `app/api/v1/farm/features/livestock/feature.mjs` |
| Tables | `app/api/v1/db/sql/425_feat_livestock.sql`: `farm.livestock_farm` (animals and what people were told), `farm.livestock_pasture` (zones marked as pasture) |
| Screens | `app/src/crm/features/livestock/` |
| Tests | `app/tests/unit/livestock.test.mjs` (60), `app/tests/integration/livestock.test.mjs` (25) |

Routes: `GET …/livestock/heat` and `GET …/livestock/pasture` (everyone, also while paused), `PUT …/livestock/species` (managers and owners), `PUT …/livestock/pastures` (managers and owners).

The list of animals is `SPECIES` in `rules.mjs`. Adding one needs a cited level and no migration.

## Settings

None. The feature reads no environment variable. The worker runs where `SCAN_WORKER=1`, like every feature's.

## Needs from the platform

- The forecast is only fetched for customers who have `weather-alerts` (`runDue` in `weather/weather.mjs`). A customer with `livestock` and without `weather-alerts` gets no forecast and so no heat levels or warnings; the panel now says so plainly instead of blaming the farm's location. The owner should choose: fetch the forecast for any capability that depends on `scan.weather`, or make `livestock` depend on `weather-alerts`.
- `forecastOf` does not say why there is no forecast (outside the United States, never fetched, or too old), nor name the source. The panel therefore gives one message for all three and does not name the source.
- A kit function to change a live alert's words without a new email, so an open alert can follow the forecast.
- `depends_on` for `livestock` lists `scan.land`, which is not used, and does not list `crop-health`, which the pasture panel reads. We did not change it.
