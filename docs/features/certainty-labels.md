# Certainty and freshness labels

Built 2026-12-18, finished after review the same day. Not switched on. Catalogue id: `certainty-labels`. The `tests` gate is recorded; the other gates are not.

## What it does

On a farm's Crop, Weather and Land tabs a panel titled "How sure is this?" says, for each kind of number shown there, how fresh it is and how much stands behind it. Each label is one of three levels with its reasons in plain sentences:

| Level | Shown as | Means |
|---|---|---|
| `strong` | Well supported | Recent, with several clear satellite passes in the last month. |
| `fair` | Partly supported | It rests on few passes, a public map or a forecast, or it is getting old. |
| `thin` | Thinly supported | Old, partial, or waiting for a second look. Check before you rely on it. |
| none | Nothing to label yet | There is no number, and the reason says why. |

The wording says only what the rules check. "Well supported" does not claim that the passes agree with each other: the rule counts recent clear passes, and the platform's drop check flags sharp falls only, not rises or scatter.

**A level is not a measured accuracy.** It describes how much evidence there is and how old it is. Nothing here has been checked against a customer's fields, and every panel says so. There is no percentage, score or probability anywhere in a label. The one accuracy figure quoted is USDA's own statement about its crop map, given as USDA's.

The feature stores nothing, fetches nothing from outside, starts no lookup and sends no alert or email. It reads what crop health, the forecast and the land profile already keep.

## Where it is

| What | Where |
|---|---|
| Rules (pure) | `app/api/v1/farm/features/certainty-labels/rules.mjs` |
| Route | `app/api/v1/farm/features/certainty-labels/feature.mjs` |
| Catalogue wording | `app/api/v1/db/sql/440_feat_certainty-labels.sql` (no tables) |
| Tests gate | `app/api/v1/db/sql/441_feat_certainty-labels__more.sql` |
| Panels | `app/src/crm/features/certainty-labels/index.tsx` |
| Reusable component | `app/src/crm/features/certainty-labels/Certainty.tsx` |
| Tests | `app/tests/unit/certainty-labels.test.mjs` (rules), `app/tests/unit/certainty-labels-route.test.mjs` (route, failed access check), `app/tests/integration/certainty-labels.test.mjs`, `app/tests/fixtures/certainty-labels-outside.mjs` |

One route: `GET /farm/farms/:farmId/certainty-labels/:kind`, kind `greenness`, `forecast` or `land`. Everyone in the account may read it. It keeps answering while the feature is paused.

A kind is answered only if the customer can use what it is built on (`crop-health`, `weather-alerts`, `land-profile`), checked as the customer even when staff are looking, and exactly as the platform's own route for those numbers is checked:

| Kind | Built on | While that part is paused |
|---|---|---|
| greenness | `crop-health` | still labelled: the crop-health route keeps reading while paused, so the numbers are still shown |
| forecast | `weather-alerts` | not labelled: the weather route stops while paused, so there is no forecast on screen to label |
| land | `land-profile` | not labelled: the land route stops while paused |

When a kind cannot be used, the answer is `{ kind, available: false }` and the panel says that part is not available. When the access check itself cannot be asked (the database did not answer), the answer is 503, and the panel says to reload, as the platform's own routes do.

## How each label is made

Every date in a sentence is written like "Dec 18" (with the year when it is not this year). Satellite and lookup dates are UTC days; the forecast's time is on the farm's own clock, or in UTC and marked so when the time zone is unknown.

### Greenness, one label per zone

From the zone's checked readings (`kit.cropHealthByZone`): only readings the platform's drop check trusts count.

- **Newest reading we trust:** its date and age in days.
- **Clear passes in the last 30 days:** how many trusted readings fall in that window.
- **The newest sharp drop in the last 30 days**, and what became of it:
  - *waiting*: it is the newest pass and is held back until a second clear pass agrees.
  - *confirmed*: the next clear pass agreed. The sentence adds that two hazy passes in a row can still look like that, and that it does not say what caused the drop.
  - *set aside*: the next pass bounced straight back, so it was treated as haze and is not counted.
  - *unsettled*: the next clear pass came too late to say either way; it is left out.

  Whether a pass was a "sharp drop" is not decided here. Each recent pass is shown to the platform's own check (`kit.checkSeries`) as if it were the newest, so the two can never disagree about the size of a drop.

| Level | When |
|---|---|
| strong | newest trusted reading at most 10 days old, and at least 3 clear passes in the last 30 days |
| fair | newest trusted reading at most 30 days old |
| thin | older than 30 days, **or** a sharp drop is waiting for its second pass |
| none | no reading yet |

An unsettled drop keeps a zone from `strong`.

What it cannot tell: why greenness changed, or whether the reading matches the field. A zone with no reading in 30 days says "every pass was cloudy, or new passes are not being checked", because the stored readings cannot tell those apart.

### The forecast, one label per farm

From the stored forecast row (`farm.weather_forecast`): when the service issued it, when we last got it, and who issued it.

| Level | When |
|---|---|
| fair | we got it within the last 12 hours and it was issued within the last 24 |
| thin | we could not get a newer one for more than 12 hours, or it was issued more than 24 hours ago |
| none | never fetched, the farm has no outline, or the farm is outside the United States |

Every forecast label also says that it is one forecast for the whole farm, made for the area around the farm's middle, and that a forecast is a prediction that we have not checked against what happened on the farm.

### Soil, crop history and slope, one label each per outline

From the land profile (`kit.landOf`): the source, the day we looked it up, and what the stored answer holds.

| Part | fair | thin | Always said |
|---|---|---|---|
| Soil | survey covers at least 90% of the outline, looked up within a year | covers less than 90%, or looked up more than a year ago, or no lookup date | A survey of whole mapped areas, made for planning; not measured on the land; no substitute for a soil test. |
| Crop history | at least 5 years held, looked up within a year | fewer than 5 years, or looked up more than a year ago, or no lookup date | How many years it holds and which; USDA's stated accuracy (below). |
| Slope | whenever there is an answer | never | One height about every 30 feet; not surveyed for this farm; does not show terraces or ditches. |

No label (level none) when the part has not been looked up yet, the map does not cover the field, the outline is too small or too large, or the map could not be reached.

**The stated accuracy for crop history.** The sentence is: "USDA reads each year's crop from satellite images. It states that the main crops in a state are normally 85% to 95% right in this map, and other crops less, so a single year can be wrong for your field." This is USDA's statement, not ours: see the source below.

## The top level each kind can reach

`TOP` in `rules.mjs`: greenness `strong`; forecast, soil, crop history and slope `fair`.

Only greenness is measured on the farm itself, again and again. A forecast is a prediction, and the three land maps were not made from this farm. Showing "Well supported" on a forecast or on a public map would read as a promise nobody has tested, so they stop at "Partly supported". **This is a product decision taken cautiously without the owner.** To change it, change one word in `TOP`.

## Thresholds, and where they came from

All are starting points in `RULES` in `rules.mjs`. None has been tested with growers.

| Setting | Value | Where it came from |
|---|---|---|
| `greenness.freshDays` | 10 days | Sentinel-2 revisits every 5 days at the equator (source below), so 10 days is at most one missed pass. Our choice. |
| `greenness.windowDays` | 30 days | The same month the crop-health headline compares against (`summarize`, `backDays = 30`). |
| `greenness.enoughPasses` | 3 | Half of the six passes a 5-day cycle gives in 30 days. Our choice. |
| `forecast.fetchedHours` | 12 hours | The platform's own limit: after 12 hours it stops spray advice and warnings (`STALE_H` in `farm/weather/weather.mjs`, and `kit.forecastOf`). |
| `forecast.issuedHours` | 24 hours | Our choice: a forecast more than a day old has lost its first day. Not checked against how often the service really updates. |
| `land.soilMapped` | 90% | The land panel already tells the customer when the survey covers less than 90% of a field. |
| `land.cropYears` | 5 years | Half of the ten years the platform asks for. Our choice. |
| `land.lookupDays` | 365 days | Both USDA maps are republished every year (sources below), so a lookup older than a year has missed an edition. Slope is exempt: the ground changes slowly and that map is not yearly. |

## Outside sources

**The feature calls no outside service.** It only reads what the platform has already stored. The tests point every outside address the platform knows at a stand-in and check it was never called.

The sentences do repeat facts published by the sources of the stored data. Each was read on 2026-12-18:

- **USDA NASS, Cropland Data Layer FAQ**, <https://www.nass.usda.gov/Research_and_Science/Cropland/sarsfaqs2.php>. Accuracy: "The major crop types for a CDL state will normally have a classification accuracy of 85% to 95%." The same page lists the map's overall accuracy across all crops for the continental United States, for example "75.4% OVERALL CROP ACCURACY" for the 2025 map and 77.5% for 2024. Terms: the data "is considered public domain and free to redistribute", and "The USDA NASS does not warrant any conclusions drawn from these data." A new map each year: the 2025 one "was released February 27, 2026".
- **Copernicus, Sentinel-2 mission page**, <https://sentiwiki.copernicus.eu/web/s2-mission>. The mission "is designed to give a high revisit frequency of 5 days at the Equator."
- **USDA NRCS, SSURGO, as listed on data.gov**, <https://catalog.data.gov/dataset/soil-survey-geographic-database-ssurgo>. "Soil surveys can be used for general farm, local, and wider area planning." Update frequency is listed as yearly (`R/P1Y`). The licence field is the U.S. public domain label, <https://www.usa.gov/publicdomain/label/1.0/>. NRCS's own SSURGO page refused an automated read (HTTP 403), so it was not read.
- **USGS, 3D Elevation Program products**, <https://www.usgs.gov/3d-elevation-program/about-3dep-products-services>. For the 1/3 arc-second map: "Ground spacing is approximately 10 meters north/south". The page does not say how any one place was surveyed, so the slope sentence does not either.

Two things for whoever owns `docs/12_CATALOGUE_AND_SWITCHES.md`:

- That page says USDA states "about 91 to 92% for corn and 90 to 91% for soybeans in the 2025 map". Those figures are not on the FAQ page; they would be in the per-state accuracy files, which were not read. The labels use only the sentence quoted above.
- That page says the soil survey's terms do not mention commercial use. The data.gov listing gives a public-domain licence. Worth confirming before launch; it does not affect this feature.

## What was left out, and why

- **Labels inside the platform's own panels.** A feature may not edit the platform's panels, so the labels sit in their own panel on each tab. `Certainty.tsx` is exported so those panels can adopt it (see below).
- **Labels in reports.** Reports are stored whole and built by the platform; nothing was added to them.
- **The portfolio and the start page.** Not asked for. A buyer sees labels farm by farm only.
- **Alerts.** A label does not say whether a live alert rests on thin evidence.
- **Whether a zone's reading is noisy.** The spread of greenness inside a zone and the cloud share of a pass are stored but not used: there is no evidence yet for what spread or cloud share should lower a level.
- **Forecast lead time.** The label says a forecast is less than a measurement, not how much less on day 1 than on day 7: nobody has measured that for our farms.
- **Why there was no pass.** Cloud and "new passes are not being checked" (paused, or out of credits) look the same in the stored readings, and the sentence says so.
- **Crop map pixel size.** Years before 2024 are in 30 m squares, which matters for small fields. The platform already refuses fields under 25 squares; nothing more is said.

## Settings

None. No environment variables, no tables, no worker.

## Screens

- Three farm panels titled "How sure is this?", on the Crop, Weather and Land tabs, order 900 so they come after the numbers they describe and after other features' panels. They stay visible while the feature is paused.
- Each panel ends with "Labels worked out Dec 18, 3:04 PM": every "days ago" and "hours ago" in it counts from then.
- Keeping the labels in step with the numbers beside them. The platform panels mostly refresh by polling their own query (every 4 seconds while a crop scan runs, every 3 seconds while a land lookup runs, every 30 minutes for the forecast), which would not touch ours. So each label panel watches the platform panel's query (`['farm', 'crop-health' | 'weather' | 'land', farmId]`) and asks again whenever new data lands there and is newer than its own. Its own query sits under that key (`[…, 'certainty-labels']`), so the platform invalidating its key refreshes ours too.
- As a fallback, each label also asks again every 30 minutes. If the platform renames its keys the labels still work and still refresh half-hourly; they only stop following the panel beside them.
- The land panel asks again every 5 seconds while a lookup is still to come, for two minutes at most.

## For the platform: adopting the component

```tsx
import { Certainty, CertaintyLevel, CertaintyNote } from '@crm/features/certainty-labels/Certainty';

<Certainty name="North field" label={{ level: 'fair', reasons: ['…'] }} />   // level and reasons
<CertaintyLevel level="thin" />                                             // the level alone, beside a number
<CertaintyNote />                                                           // once per page: what the levels mean and are not
```

`label` is exactly what the route returns for a zone, a forecast or a land part. A panel that adopts it should check `useCapability('certainty-labels')` first, since the route refuses customers who do not have the feature.

**Asked of the platform:** adopt `Certainty` / `CertaintyLevel` from `@crm/features/certainty-labels/Certainty` inside `CropHealthPanel`, `WeatherPanel` and `LandPanel`, gated on `useCapability('certainty-labels')`, so each label sits beside its own number. Until then the labels sit in their own panel on each tab.

## Tests

Seen to pass on 2026-12-18:

- `node --test tests/unit/certainty-labels.test.mjs`: 26 tests of the rules.
- `node --test tests/unit/certainty-labels-route.test.mjs`: 3 tests. The route as the platform loads it, and a 503 (not "not available") when the access check cannot reach the database.
- `node scripts/dev/test.mjs --features certainty-labels tests/integration/certainty-labels.test.mjs`: 18 tests through the API. They cover each kind's levels; an unsettled drop; a farm with two zones; a farm with no outline and no zones; another customer's 404; viewers changing nothing; off refused; paused keeps reading; paused weather and land are no longer labelled while paused crop health is; bad input; asking twice; the migrations run twice; no outside call.
- `node scripts/dev/typecheck.mjs src/crm/features/certainty-labels`: no new type errors.

The `tests` gate is recorded in `441_feat_certainty-labels__more.sql`. The other gates (real run, approved wording of limits) are the owner's to record.

## Not verified

- No screen was opened in a browser. The layout at 390 px, print, dark colours, and how the label panels follow the platform panels' refreshes were checked by reading the code only.
- The 503 path was tested by calling the route with the database unreachable. It was not tested through the running API, because that needs the database to fail partway.
- The thresholds have not been tried on real farms or shown to a grower. The 12-hour and 24-hour forecast limits were not compared with how often the National Weather Service really reissues forecasts.
- Whether every stored reading is really a clear pass depends on the crop reader, not on this feature.
- Land "withheld" reasons other than `no_map`, `outline_too_small` and `outline_too_large` fall back to a general sentence. Others were not looked for.
- The quoted outside-source statements were read on 2026-12-18 by the first builder and were not re-read in the review round.
