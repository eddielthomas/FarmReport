# Season so far

Built 2026-12-18, not switched on. It is part of the `weather-alerts` capability, which needs `scan.weather` on as well.

**It has no switch of its own. Switching on `weather-alerts` (frost and spray warnings) switches this on too,** for every customer whose plan has it, and from that moment each of their farms' rounded locations is sent to NASA once a day. Two things listed below are still open for that: a line in the privacy notice, and NASA's view on how often we may ask. The customer-facing wording of `weather-alerts` ("A forecast, not a measurement … United States only") also does not describe this panel, which looks back and works worldwide. **Owner's decision:** whether this should get its own catalogue row (for example `season-weather`, depending on `weather-alerts`) so it can be switched on separately. A feature may not add one without that decision (docs/14), so none was added.

## What it does

A panel on a farm's Weather tab that shows the weather that has already happened, which the forecast cannot show:

- **Rain** since the season started.
- **Days since a real rain.**
- **Growing degree days** since the season started, for the crop the customer chooses.
- Each beside **the same dates in the ten years before**, averaged, for the same place.

Managers and owners set when the season starts and which crop the degree days are for. Everyone in the account can read it. It raises no alerts and sends no email.

It works anywhere in the world. The forecast it sits beside is United States only.

## What it is not

The figures are for the **area around the farm, not a gauge in the field**. Each is the average over a square about 35 miles across, worked out by a NASA weather model. A thunderstorm can soak one field and miss the next, and neither shows here. The panel says this in its small print, every time.

## Where things are

| What | Where |
|---|---|
| The sums (pure) | `app/api/v1/farm/features/season-weather/rules.mjs` |
| The source | `app/api/v1/farm/features/season-weather/power.mjs` |
| Routes, refresh, worker | `app/api/v1/farm/features/season-weather/feature.mjs` |
| Tables | `app/api/v1/db/sql/435_feat_season-weather.sql` |
| Panel | `app/src/crm/features/season-weather/index.tsx` |
| Tests | `app/tests/unit/season-weather.test.mjs`, `app/tests/integration/season-weather.test.mjs`, stand-in `app/tests/fixtures/season-weather-fake-power.mjs` |

Routes, both gated by `weather-alerts`:

- `GET /farm/farms/:farmId/season-weather` (everyone; still answers while paused)
- `PUT /farm/farms/:farmId/season-weather` with `{ season_start: "MM-DD", crop }` (managers and owners)

## How each number is made

A day counts only when the source gave its high, its low and its rain. A day missing any of the three is a missing day; nothing is filled in and nothing missing is read as zero.

**The season** starts on the customer's date (month and day) and runs to the latest day the source has, which is two or three days ago. The start day is counted. If today is before this year's start date, the season is the one that began last year. Right after the start date the season has no days yet: the panel says so and shows only the dry spell.

**Rain** is the sum of the daily rain over the season, in inches, shown to a tenth.

**Days without a real rain** counts back from the latest day the source has (normally two or three days ago), not from today, to the last day with 0.25 inch or more. The panel says so in the row's name ("up to Dec 16"), and says how many days after that are not in yet, because rain on them would not show. When rain fell on the latest day the panel says "None", not "0 days". It looks back past the start of the season. If it meets a missing day before it finds rain, the answer is "at least" that many days, never a guess.

**Growing degree days** follow North Dakota State University's weather network (NDAWN), which publishes the rule crop by crop. For each day: the high and the low are each held between the crop's base and its cap, the two are averaged, and the base is taken off. Corn is the usual 86/50 method. NDAWN's own worked examples are in the unit tests.

| Crop | Base | Cap on the high | NDAWN page |
|---|---|---|---|
| Corn (default) | 50 °F | 86 °F | [corn](https://ndawn.ndsu.nodak.edu/help-corn-growing-degree-days.html) |
| Soybeans | 50 °F | 86 °F | [soybean](https://ndawn.ndsu.nodak.edu/help-soybean-growing-degree-days.html): "The standard corn minimum threshold temperature of 50 °F and maximum threshold temperature of 86 °F were used" |
| Sugarbeets | 34 °F | 86 °F | [sugarbeet](https://ndawn.ndsu.nodak.edu/help-sugarbeet-growing-degree-days.html) |
| Sunflowers | 44 °F | none | [sunflower](https://ndawn.ndsu.nodak.edu/help-sunflower-growing-degree-days.html) |
| Canola | 41 °F | none | [canola](https://ndawn.ndsu.nodak.edu/help-canola-growing-degree-days.html) |
| Wheat | 32 °F | 70 °F until 395 degree days have built up, then 95 °F | [wheat](https://ndawn.ndsu.nodak.edu/help-wheat-growing-degree-days.html) |
| Barley | 32 °F | 70 °F until 384 degree days have built up, then 95 °F | [barley](https://ndawn.ndsu.nodak.edu/help-barley-growing-degree-days.html) |

Three small differences from NDAWN, all stated here so nobody is surprised:

- NDAWN starts counting the day after planting. We count the start day itself. A customer who wants to match NDAWN sets the start to the day after planting.
- NDAWN caps only the high. We hold the low under the cap too. It makes no difference unless a night stays above 86 °F.
- The wheat and barley switch from 70 °F to 95 °F is tied to degree days "since planting". It is only right when the season start is the planting date. The form says to use the planting date.

**Usual by this date** is the same sum over the same calendar dates in each of the ten years before, then averaged. If the latest day is Feb 29, earlier years stop at Feb 28 unless they have a Feb 29. A day missing from this season is left out of every earlier year as well, so like is compared with like. An earlier year with any other day missing is not used, and the panel says how many years the average is made of. For the dry spell, "usual" is how long it had been dry on this same date in each earlier year, averaged.

**Today** is the date at the farm by the sun (from its longitude), because that is how the source counts its days.

## The source: NASA POWER

`https://power.larc.nasa.gov/` (NASA Langley Research Center, "Prediction Of Worldwide Energy Resources"). Free, no key, the whole world, daily from 1981. We ask for three things per day: highest temperature, lowest temperature, and rain (`T2M_MAX`, `T2M_MIN`, `PRECTOTCORR`).

### Terms: commercial use is allowed

Read 2026-12-18. From NASA POWER's entry in the Registry of Open Data on AWS, <https://registry.opendata.aws/nasa-power/>, under "License":

> There are no restrictions on the use, access, and/or download of data from the NASA POWER Project. We request that you cite the NASA POWER Project when using the data provided from NASA POWER Project.

The same section links the licence as [Creative Commons BY 4.0](https://creativecommons.org/licenses/by/4.0/), which allows commercial use as long as credit is given. The panel names and links the source.

From POWER's own Referencing Guide, <https://power.larc.nasa.gov/docs/referencing/>:

> When POWER data products are used in a publication include both POWER's Reference and POWER's Data Reference in any work product or publication.

> The data was obtained from National Aeronautics and Space Administration (NASA) Langley Research Center's Prediction Of Worldwide Energy Resources (POWER) project funded through the NASA Earth Science Division.

> The POWER Project kindly requests that users of POWER data products send a reference, web link and/or a reprint of any published papers, reports, or a brief description of other uses (for example posters, oral presentations, etc.) of POWER data products to larc-power-project@mail.nasa.gov.

> To assist the POWER Project in providing the best service to the scientific community, the Project requests notification if POWER data is transmitted to other researchers.

These last two are requests, not conditions. **For the owner:** before launch, send them the brief description they ask for, and use the full credit line above in any printed report that shows these numbers.

One thing I could not read: NASA's general Earth-science data policy page on earthdata.nasa.gov answered "403 Forbidden" to a plain client. The licence above is specific to POWER, so the general page is not needed, but it was not checked.

### How often we may ask

From the Daily API page, <https://power.larc.nasa.gov/docs/services/api/temporal/daily/>:

> If you are going to be using the Daily API to download the entire catalog, please remember that with the 0.5° x 0.5° global grid you only need to submit one request per cell. If your application persists in requesting the same relative location, it will potentially be blocked.

The service also answers "429 Too Many Requests" when pressed. What we do about it:

- One request per farm per day, one farm at a time, never in parallel.
- The first request for a farm takes twelve years (about 215 KB, under a second when tried). After that, only the last 120 days and the days since.
- On a 429 the worker stops for that round. After three failures in a row it stops for that round too.

**Not confirmed:** whether one small request per farm per day, for thousands of farms, is within what they accept. It is far from "downloading the catalog", but the page gives no number. Ask them at the address above before there are many farms. If they say no, the same data is published in bulk on AWS (the registry page above) and the adapter can be changed to read it.

### What the data is

From <https://power.larc.nasa.gov/docs/methodology/data/sources_meteorology/> and <https://power.larc.nasa.gov/docs/faqs/data/>:

- "Values from MERRA-2 are on a ½° x ⅝° global grid." and "All of the MERRA-2 parameters represent the average value over the spatial grid." That is about 35 miles north to south and 28 to 39 miles east to west across the lower 48 states. The panel says "about 35 miles across".
- "Collectively, the POWER Data Archive has a latency of 2–3 days for meteorological parameters". On 2026-12-18 the latest day was Dec 15.
- The newest months come from a faster model run and are replaced later: "The time series of daily meteorological data will include MERRA-2 or GEOS-IT data within a few months of Near Real Time; accordingly, it is recommended to end the analysis 2 months behind NRT when assessing climate trends." So this season's latest months are first figures, compared with final figures for earlier years. The panel says so. We re-read the last 120 days at every refresh to pick up the final figures.
- Days are counted in local solar time ("LST"). The adapter refuses an answer counted any other way.

### How good it is

We have not measured this ourselves. NASA publishes its own comparison with weather stations (same methodology page, daily values, 1981 to 2020):

| | Average error | Typical error (RMSE) |
|---|---|---|
| Daily high | 1.2 °C too low (2.2 °F) | 3.1 °C (5.6 °F) |
| Daily low | 0.3 °C too high (0.6 °F) | 3.2 °C (5.7 °F) |
| Daily rain | 0.55 mm too high | 3.7 mm (0.15 in), R² 0.39 |
| Rain over a month | | R² 0.61 |

Two things follow, and they are why the wording on the panel is careful:

- **Rain day by day is weak, and totals over weeks are better.** NASA also reports that on about 20% of days the model shows some rain where the station shows none, 3.5 mm on average. That is why a "real rain" is set well above a trace.
- **A high that reads low makes degree days read low.** On NASA's worldwide averages that is a little under one degree day a day in warm weather; nobody has checked it for our farms. The comparison with earlier years suffers less, because the same model made both sides.

### Other sources looked at

| Source | Result |
|---|---|
| NOAA daily summaries (GHCN-Daily, `ncei.noaa.gov/access/services`) | Real gauges, no key needed. Not used: it is by station, so each farm needs a search for a nearby station that reports all three values, and station records have gaps. Around the point tried there was one station in a box about 25 miles across. **Terms not confirmed:** the dataset's readme has no statement on use, and NOAA's metadata page was down (503) when tried. It would be the better rain source for United States farms and is worth a second adapter. |
| NOAA National Weather Service API (`api.weather.gov`) | Free for any use, already used for the forecast. Its station observations go back about a week only, so it cannot give a season or ten years. |
| Open-Meteo | Not allowed: its free service is for non-commercial use only. |

### Swapping the source

`power.mjs` is the only file that knows about NASA. Another source is another file with the same two exports, `SOURCE` (`name`, `url`, and `about`, the sentence the panel shows) and `daily(lat, lon, from, to)`, and one changed import line in `feature.mjs`. When the source's name changes, each farm's stored days are dropped and fetched again, so two sources are never mixed in one sum. A source that covers only some countries would also need a "not covered here" answer, which is not built.

## What leaves us

Only the farm's middle point rounded to two decimals (about a kilometre), the dates wanted, and the client name `ReportFarm`. No names, ids or account details. A test checks the whole request. **Tell customers in the privacy notice** that a rounded location is sent to NASA.

## Storing and refreshing

- `farm.season_weather` holds one row per farm: the daily series as the source gave it (°C and mm), when the source last answered, and when to try next. `farm.season_weather_setting` holds the season start and crop; no row means April 1 and corn.
- The first time someone opens the panel the history is fetched there and then. After that the worker refreshes each farm once a day. The worker runs only where `SCAN_WORKER=1`, every 30 minutes, and does only the farms that are due.
- **When the source fails,** what is stored stays and is shown, with the latest day and the time it was last updated. It is tried again in an hour. After 48 hours without an answer the panel says, as an alert, that it cannot get new weather and where the numbers stop.
- **When the source answers but has nothing recent** (its latest day more than five days before today, where two or three is normal), the panel says, as an alert, where the numbers stop and that the source has nothing newer yet. Without this the page would look up to date while every number stopped weeks ago. The decision is `statusOf()` in `rules.mjs`.
- **The first look** fetches the history while the person waits, but gives up after 8 seconds (the worker waits 20). A page that gave up says the history cannot be had right now, and the worker tries again within the hour.
- A day the source knew yesterday and does not know today is kept.
- Days older than twelve years back from January are dropped at each refresh, so a farm's stored series stays about the same size (roughly 4,400 days).
- **If the farm's outline moves** to a different rounded point, the stored days are dropped at once and fetched again: the old place's weather is never shown for the new place.
- **Paused:** the stored numbers stay readable, nothing is fetched, settings cannot be changed, and the panel says updates are paused.
- A change of units in the source's answer is treated as a failure, not as data.

## Thresholds, and where they came from

All are starting points and are constants at the top of `rules.mjs` or `feature.mjs`.

| What | Value | From |
|---|---|---|
| A "real rain" | 0.25 in or more in one day | **Our own choice.** Chosen above the light rain the model reports on dry days (see "How good it is"). I looked for an extension publication that sets a figure and did not find one. Needs an agronomist's view, and may suit dry regions badly. |
| Season start when not set | April 1 | Our own choice. The customer is asked to set their planting date. |
| Crop when not set | Corn, 86/50 | The task. It is not guessed from the farm's crop list. |
| Years compared | 10 | The task. |
| Fewest whole earlier years for a "usual" | 5 | Our own choice. With fewer, the panel shows this season alone. |
| Most missing days before a season is not added up | 10% | Our own choice. |
| History kept | 12 years back from January | Ten seasons, a season that began last year, and a year to spare for dry spells. |
| Days re-read at each refresh | 120 | NASA's "within a few months". |
| "Old" warning | 48 hours without an answer | Our own choice: two missed daily refreshes. |
| "Behind" warning | latest day more than 5 days before today | Our own choice, above NASA's stated 2 to 3 days. |
| Waiting for the source | 8 s while someone looks at the page, 20 s in the worker | Our own choice. A twelve-year answer took under a second when tried. |

## Settings

| Variable | For |
|---|---|
| `NASA_POWER_BASE_URL` | The source's address. Default `https://power.larc.nasa.gov`. Tests point it at a stand-in. |
| `SCAN_WORKER=1` | Already exists. Without it nothing refreshes on its own, only when someone opens the panel. |

## The catalogue

Nothing in the catalogue is changed by this feature's migration, and nothing is switched on. `weather-alerts` was already marked built, and its limits wording belongs to the owner: changing it through the control page correctly withdraws the "limits approved" check, and a migration would not. **Suggested addition** to the `weather-alerts` limits, for the owner to make there:

> Season totals are for the area around the farm, about 35 miles across, from a NASA weather model. They are not a gauge in your field, and run two to three days behind.

## Left out, and why

- **A chart of the season.** Three numbers and their comparison were asked for. A running-total chart would be a good next step.
- **Numbers per zone.** Every zone on a farm falls in the same 35-mile square, so they would be the same number repeated.
- **Alerts for long dry spells or heat.** Not asked for, and daily rain from this source is too weak to alert on.
- **A season end date.** The season runs until the next start date. After harvest the totals keep counting, which is true but less useful.
- **Gauge data.** See NOAA above.
- **A section in the field report.** The report is the platform's file; see "Needs from the platform".
- **Sharing one request between farms in the same grid square.** We send each farm's own rounded point. Snapping points to NASA's grid would share requests, but their grid's exact edges are not documented well enough to do it safely.

## Needs from the platform

- Nothing was missing from the kit.
- If the field report should carry these numbers, `report-field.mjs` needs a way for a feature to add a section.
- The suggested limits wording above, entered on the control page.
- The privacy notice line above.

## Not checked

- The panel has been type-checked but never opened in a browser, at 390 px or any width, and there is no test that draws it: its wording is checked by reading only. The numbers and statuses it shows are tested through the API.
- The real NASA service was called by hand for one neutral point to learn its answer's shape and to time it. The adapter itself has only run against the stand-in.
- The worker has been run through its function in tests, not on its timer.
- How well these numbers match a real farm's rain gauge. Nobody has compared them.
- Whether one request per farm per day, for thousands of farms, is acceptable to NASA. Their page gives no number.
- How the worker performs with thousands of farms. Each round looks at every farm with the capability (about two database calls each, even when not due).
- NASA's live answer for days past its lag (whether they come back as -999 or as an error), and the NDAWN base and cap values, were not re-checked in this round.
