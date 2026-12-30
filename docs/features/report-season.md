# Season review

Built 2026-12-19, not switched on. Catalogue row `report.season` (290 credits each, depends on `reports` and `crop-health`). The migration marks it built and gives its wording; it does not touch its state, price, plans or dependencies.

## What it does

A report kind, `season`, about one farm: "how the season went, zone by zone". The person picks the season (a year, and its first and last day). For each zone, from the greenness readings the platform trusts:

- a small chart of the season (the `Season` chart from `CropHealthPanel.tsx`, read only), with every reading listed in words under it;
- the **peak** greenness and its date;
- when greenness **rose** and when it **fell**;
- **sharp drops** confirmed by a second clear pass, and how long each lasted;
- how many **clear passes** counted, how many did not, and the **longest gap** without one.

Then the **alerts** raised on the farm during the season and how each ended, and, where the season-weather feature has stored them, the season's **rain** and **growing degree days** beside the usual. Where it has not, the report says weather is not included and why.

It is a review of greenness, **not a yield estimate**, and it says so in its summary, its method and the catalogue wording. It never says why greenness changed.

A season with no pass that counts in any zone makes no report and costs nothing (the platform answers "nothing to report"). The same answer, also free, is given when crop health is not part of the account, when the dates cannot be reviewed, when the dates were not chosen (see "Making one"), and for every scheduled run. The form's message names these reasons, because the platform gives them all one code.

## Where things are

| What | Where |
|---|---|
| The rules (pure) | `app/api/v1/farm/features/report-season/rules.mjs` |
| Reading, the report kind, the default-season route | `app/api/v1/farm/features/report-season/feature.mjs` |
| Catalogue wording | `app/api/v1/db/sql/500_feat_report-season.sql` (no tables) |
| The report page and the form | `app/src/crm/features/report-season/index.tsx`, `MakeSeasonReview.tsx` |
| Tests | `app/tests/unit/report-season.test.mjs`, `app/tests/integration/report-season.test.mjs` |

Making one: `POST /farm/reports/generate { type: 'season', farm_id, period: { start, end }, input: { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } }`. The period is the season: its first and last day (UTC dates). `input` repeats the same two days. The platform fills a missing period with the last 30 days, and a 30-day "season review" for dates nobody chose should not cost 290 credits, so when `input` is missing or does not match the period's days, nothing is made and nothing is charged. Only on-demand requests are made: a scheduled run always makes nothing (see "Schedules" below).

`GET /farm/farms/:farmId/report-season/season?year=YYYY` (capability `report.season`, managers and owners, still answers while paused) gives the usual season for the farm's crops in that year, the years we hold readings for, today's date, and `first_year`: the first year whose usual season starts in 2016 or later (2017 for winter wheat and for farms south of the equator, whose season starts the year before). Without `year` it gives the latest usual season that has ended. A year before `first_year` or after next year is refused with 400. The form offers only years from `first_year`.

## How each number is made

Readings come from `cropHealthByZone()` in the kit, already checked by `crop-series.mjs`: a sharp drop is not trusted until the next clear pass agrees, and a pass that bounces straight back is taken as haze. Only trusted passes (`ok`) go into any number. To check the season's first and last passes properly, readings are read from 60 days before the season to 20 days after it (20 days is the platform's own confirmation window); passes outside the season are used only for that check and are not drawn or counted.

- **Clear passes:** trusted passes inside the season. "Not counted" are the season's other passes.
- **Longest gap:** the most days between two consecutive trusted passes, with the season's first day and its last day (or today, if it has not ended) as the edges. A zone with no pass has the whole season as its gap.
- **Peak:** the highest trusted pass, the earliest if two are equal, rounded to two places.
- **Rose:** the lowest trusted pass before the peak is found. The first pass after it that is at least halfway from that low to the peak is the "rose by" date; the pass before it is stored too, because the change happened somewhere between them. **Fell** is the same after the peak, halfway down to the lowest pass after it. This half-way rule is the same idea as the "midpoint of green-up / green-down" used in satellite phenology products (for example NASA's MODIS land cover dynamics product, MCD12Q2), applied here to a handful of passes rather than a fitted curve. With no pass before (or after) the peak, or a swing smaller than 0.15, no date is given and the report says why.
- **Sharp drops:** a fall of more than 0.10 from one trusted pass to the next, compared on the raw readings exactly as `checkSeries()` in `crop-series.mjs` compares them (values are rounded to two places only where they are stored), so the report and the platform's own check agree on what is a sharp drop. It lasts until the first trusted pass back within 0.10 of the level it fell from; its length is the days between the drop pass and that pass, so it is only as exact as the passes around it. A drop that has not come back by the last pass of the season is marked open, and its length runs to that last pass ("at least"). A drop on the season's last pass is said to be on the last pass, so whether it came back is not known. An open drop at or after the peak is the season's own fall and is said apart from the others ("ripening and harvest look like this"), never as a problem.
- **Alerts:** rows of `farm.alert` on this farm raised between the season's first and last day, of the kinds this customer's own capabilities make: `greenness-drop` and `below-minimum` (change-alerts) and `frost`, `heat`, `wind`, `rain` (weather-alerts). How each ended comes from its close reason, a fixed list, and its close date; a note a person typed is never included. At most 200 are listed. The total, and how many are still open, are counted in the database over every alert of the season, not only the listed ones.
- **"No sharp drop":** when no drop was found the report says what was measured ("no fall in greenness of more than 0.10 from one clear pass to the next"), not that nothing happened. Crop alerts use a different measure (`change-rules.mjs`: a fall from the highest clear pass of the 35 days before, held by two passes, at the zone's level, from 0.10), so a slow fall over several passes can raise an alert the review does not count as a sharp drop. When crop alerts were raised, the sentence says so, and "How to read this" explains the difference.
- **Weather** (only if the customer has `weather-alerts`, which the season-weather panel belongs to, and only if `farm.season_weather` exists, holds days from NASA POWER and is for this farm's current rounded location): rain is the sum of daily rain, in inches to a tenth. Growing degree days follow North Dakota State University's NDAWN method, exactly as `features/season-weather/rules.mjs` counts them (copied, because a feature may import only the kit and its own folder). The crop is the one chosen on the farm's weather panel, else the first of the farm's crops that has a rule, else corn. A day counts only with its high, low and rain; if more than a tenth of the season's days are missing there are no totals. "Usual" is the same calendar dates in each of the ten years before, averaged, using only years with every day; fewer than five such years gives no usual. Missing days are left out of the season and of every earlier year alike, by their full date, each moved back by the same number of years (in a season longer than a year, a day missing in one year does not also remove the same date in the next). For a season still running the weather stops at today.

### The default season

The form starts with the usual season for the farm's crops in the latest year whose usual season has ended, and says it is a default and why. The dates can be changed.

| Crops (as typed on the farm, loosely matched) | Usual dates |
|---|---|
| corn | Apr 1 to Oct 31 |
| soybeans, sorghum, sunflowers | May 1 to Oct 31 |
| cotton | Apr 15 to Nov 30 |
| rice | Apr 1 to Sep 30 |
| sugarbeets | Apr 1 to Oct 31 |
| spring wheat, barley, oats, canola | Apr 1 to Aug 31 |
| winter wheat | Oct 1 the year before to Jul 31 |
| wheat (not said which) | Oct 1 the year before to Aug 31 |
| hay, alfalfa, pasture | Mar 15 to Oct 31 |
| none of these | Mar 1 to Nov 30 |
| farm south of the equator | Jul 1 the year before to Jun 30 |

With several crops the season runs from the earliest start to the latest end. If that is longer than a year (autumn-sown wheat beside a late crop), it is cut to the year before the end.

**These windows are our own rough starting points for US farms, not taken from a source.** They should be checked against USDA NASS's "Usual Planting and Harvesting Dates for U.S. Field Crops" (Agricultural Handbook 628) and, better, against what customers actually choose. They live in `WINDOWS` in `rules.mjs`.

### Thresholds and where they came from

| Value | Where it came from |
|---|---|
| Sharp drop: more than 0.10 | The platform's own drop check (`crop-series.mjs` `DROP`), from the December 2026 probe: passes a day apart differed by at most 0.021; a known haze case fell by 0.22. Eight pairs: a small sample. |
| Rise and fall need a swing of 0.15 | Our own starting point: half again the drop step, so that a couple of noisy passes are not called a season's rise. Not tested on real farms. |
| Halfway from low to peak | The usual "midpoint" convention of satellite phenology (see above). |
| Context 60 days before, 20 after | 20 is the platform's confirmation window (`CONFIRM_DAYS`); 60 is our choice, enough for at least one earlier clear pass in most places. |
| Season length 28 to 399 days, from 2016 | 399 keeps under the platform's 400-day report limit; 28 is our choice; Sentinel-2 passes are regular from about 2016. |
| The longest gap is named in the summary when it is 30 days or more | Our choice: about six missed passes at Sentinel-2's usual five-day revisit. It is always shown per zone. |
| Weather: 10 years back, at least 5, at most a tenth of days missing | The same as the season-weather panel, so the two agree. |

## Outside sources

None is asked. The report reads only what is already stored.

- **Greenness:** Copernicus Sentinel-2, via the platform's crop-health scans. The report carries the notice "Contains modified Copernicus Sentinel data <years>", as Copernicus asks when its data is passed on after being changed (the terms are quoted in `docs/features/report-change.md`).
- **Rain and temperature:** NASA POWER, as stored by the season-weather feature. Its terms ("There are no restrictions on the use, access, and/or download of data from the NASA POWER Project. We request that you cite the NASA POWER Project when using the data provided", <https://registry.opendata.aws/nasa-power/>) are quoted in `docs/features/season-weather.md`; the report cites the project in its sources.

## What it cannot do, and what was left out

- **Not a yield estimate.** Nothing here has been compared with any harvest.
- **No causes.** Greenness falling does not say why; ripening, harvest, mowing, weather, pests and disease look alike from above.
- **Rise, fall and drop lengths are only as exact as the clear passes around them.** A cloudy month can move them by weeks; the longest gap is shown so the reader can judge.
- **Alerts from other features** (kinds added through a feature's `alertKinds`) are left out: the kit does not say which capability makes which kind, and putting in an alert from something the customer no longer has would break the report rule. Only the change-alerts and weather-alerts kinds are included.
- **Weather is included only where the season-weather feature already stored it.** The review never fetches it. If `farm.season_weather` is missing (that feature not installed), empty, for an old location or from another source, the report says weather is not included.
- **Schedules.** The page hides "make one every week/month" for this kind, because its form needs a season. The schedule API still accepts one (a feature cannot refuse it there), but every scheduled run makes nothing: it is skipped as "nothing to report" and not charged. Nobody asked for scheduled season reviews, so nothing more was built. A platform option to refuse schedules for such report kinds would stop them being set up at all.
- **No yield, rain-to-greenness or degree-day-to-greenness links** were attempted: none can be shown honestly from what we hold.

## Settings

None. It reads no environment variables.

## Decisions taken without the owner (easy to change)

- Default season windows (table above): cautious, wide, and labelled as a default on the form and in the report.
- A drop that never came back after the peak is shown but said apart as the season's own fall, not counted with the other drops.
- A season still running can be reviewed up to today; the report says so.
- Alerts limited to the change-alerts and weather-alerts kinds, as the field report does.
- Scheduled runs, and requests whose `input` does not repeat the period's days, make nothing and cost nothing.
- The years offered start at the first year whose usual dates begin in 2016 or later.

## Tests

- `node --test tests/unit/report-season.test.mjs`: the default season and the first year offered, season checks, one zone's season (peak, rise, fall, drops on raw values, a drop on the last pass, passes, gap, haze), weather sums (a usual that differs year by year, a season longer than a year with a missing day), and the stored report (more than 200 alerts with open ones after the 200th, the "no sharp drop" wording beside a crop alert).
- `node scripts/dev/test.mjs --features report-season tests/integration/report-season.test.mjs`: the migration (built, planned, re-runnable); what is in it; alerts and how they ended; weather missing and present (it creates the season-weather tables from that feature's own migration in the throwaway database); more than 200 alerts; weather that differs by year; the default-season route and its first year; empty and invalid seasons are not charged; no period, days that do not match, and a scheduled run make nothing and cost nothing, while the same 30 days chosen are made and charged; another customer gets 404; a viewer cannot make it; off, paused and not-in-plan; bad input; shared links.
