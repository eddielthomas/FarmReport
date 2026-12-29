# Drainage watch

**Catalogue id:** `drainage-watch` (RF2 board, combination 8). Depends on `response-iq` and `land-profile` in the catalogue (`land-profile` added by 691, owner 2026-12-29): with the soil and land profile off, this is off too.
**Server:** `app/api/v1/farm/features/drainage-watch/` (`feature.mjs` route and reads, `rules.mjs` pure rules and words) · **Database:** `679_feat_drainage-watch.sql` (no tables; marks the row built, state left `planned`) · **Screen:** `app/src/crm/features/drainage-watch/index.tsx` (water tab, order 325)

Built 2026-12-29, not switched on.

## What it does

The RF2 board's row 8: "Weather + depth-specific recession + topography + repeated canopy response. Map slow recovery relative to similar soil. Check low areas in person."

After each rain on the farm's own gauge, and each watering, it follows every soil probe as it dries back. Each zone is compared with zones whose probes sit at the same depth on the same (or similar) soil. A zone that took clearly longer to dry, again and again, goes on a ranked **"Check these areas in person"** list with its evidence:

- how many rains or waterings were compared, and in how many it was slower;
- how much slower, in hours or days, against the middle of the comparison zones;
- the soil unit (or drainage class) it was matched on;
- whether it is low ground on the farm, and how much of it is nearly level;
- whether its greenness fell behind the same comparison zones after the slow-drying spells (only with crop health);
- the newest comparison's date and age, a "how sure" note, a next check in person, and what else could explain it.

Every other zone and depth is listed under it, either "dries about as fast as similar soil" or plainly not judged, with the reason in words.

`GET /farm/farms/:farmId/drainage-watch` (everyone in the account; still answers while paused). No query parameters (anything else is 400). Nothing is stored, alerted, emailed or switched: it is worked out on every request from what is stored. The whole RF2 family answers 404 unless `FARM_RF2=1`.

## How it relates to `report.drainage`

`report.drainage` (the drainage report, built inside `water-map`, `docs/features/water-map.md`) says **where water is likely to collect**, from public maps: FEMA flood zones, wet-prone soils in the USDA soil survey, USGS streams and drainageways, slope and the coming rain. It says plainly that it "does not show where water is now or how long it stays after rain".

Drainage watch is that missing half, **measured on the farm**: how long the soil actually stayed wet after rain or watering, from the farm's own probes, compared with similar soil on the same farm. The two do not overlap and neither changes the other:

- Both read the same USDA soil survey. Drainage watch reads it from the soil and land profile already stored (`landOf`); it asks no outside service itself.
- A zone the maps call wet-prone and a zone drainage watch lists are separate facts. Neither confirms the other, and drainage watch never combines them into a score.

**The "Measured on your farm" section (owner decision, 2026-12-29).** The drainage report carries drainage watch's answer as a section of its own, after the map findings, **only when drainage watch is usable for that customer on that farm**: RF2 on, and `platform.access('drainage-watch', …)` answering `ok` for the customer (asked as the customer, as the route does: staff making the report do not add what the customer did not buy). Otherwise the report has no such section and is exactly as before.

- `rules.reportSection(out)` (pure) turns the route's answer into the section; `feature.mjs measuredSection(req, farmId)` decides whether it is offered and calls the same `measured()` the route uses. `water-map` calls it from `buildDrainage`, stores it as `measured` beside the map part, and adds one line to the sources.
- The section lists the check-in-person zones in drainage watch's own order, each with the same observation, inference ("This does not say why"), other explanations, uncertainty and next check as the screen; low ground and greenness after the slow-drying spells as separate facts (greenness only when the customer can use crop health); how many zone depths dried about as fast as similar soil and how many could not be judged. Example records (simulated, public research) are labelled, as on the screen. With no consent, no probe records or no zoned probes it says so in a line.
- **Kept apart, never a score.** It opens with: "This is kept apart from the map findings. The maps say where water is likely to collect; this says how long the soil at your own probes stayed wet after rain or watering, compared with zones on similar soil on this farm. Neither confirms the other, and they are never combined into a score." It adds no highlight, finding or rank to the map part, and the map part adds nothing to it. Unit tests check that the map part is unchanged with the section, and that the section carries no score.
- A report with nothing from any of the three maps is still not made, even if probes exist: the report is the map report, and this is a section in it.
- If working the section out fails, the report is made without it (logged), rather than not at all.

## How each number is made

All in `rules.mjs`, with unit tests in `tests/unit/drainage-watch.test.mjs`.

**What it reads.** The last 400 days of the farm's probe (`probe_theta`) and rain gauge (`rain_mm`) readings, its waterings (`farm.irrigation_window`, kind `event`, worked out by farm-instruments from the meter), the stored land profile (soil and terrain parts) and checked greenness readings (`cropHealthByZone`, which already applies the plan's history limit). Probe readings are taken as the mean of each hour's good readings, at the mean time they were taken. A failed reading (empty value, `quality_ok = false`) is left out, so the hour is missing. It is never zero.

**Wettings.** A rain counts when the gauge records at least 0.25 in (6.35 mm). A gauge reading's rain fell since the gauge's reading before it, at most 24 hours back, and a dry spell of more than 6 hours ends a rain. A failed gauge reading inside a rain makes its total "at least". A watering is a metered watering. Rains and waterings that start within 24 hours of the last one's end count as one wetting. A farm-wide gauge serves every zone; a zone's own gauge serves that zone too.

**Drying back, for one probe after one wetting.**

1. Baseline: the mean of its readings from 4 to 2 hours before the wetting starts (the RF2 kit's baseline, as in farm-instruments).
2. Peak: its highest reading up to 12 hours (shallow) or 24 hours (deep) after the wetting ends (the kit's response periods). A deep probe that is still climbing when that period ends is followed to its top.
3. The rise must be at least 0.6 percentage points (0.006), twice the kit's 0.003, so that the half-way fall is itself at least the smallest change the kit counts. A smaller rise is not a wetting at that depth.
4. The answer is the hours from the peak until the reading falls half-way back to the baseline, read between the two readings either side (straight line).
5. It stops, and the answer becomes "at least" so many hours, if the soil is wetted again first: the next recorded wetting starts, or the probe itself rises by 0.003 from its lowest since the peak (rain the gauge missed, or water from elsewhere). It also stops after 7 days, or where the records end.
6. A stretch of more than 6 hours without a good reading, anywhere from the baseline to the answer, breaks it: no answer for that probe, never a guess.

**A zone's value** for one wetting and one depth band (shallow under 45 cm, deep from 45 cm, as in farm-instruments and response-iq) is the median of its probes' answers. It is "at least" when a lower bound sits at or below the middle (then the true middle can only be higher).

**Similar soil.** A zone's soil is the soil survey unit covering at least half of it. Zones are compared with the farm's other zones that have probes in the same band and the same soil unit. When fewer than two such zones exist, the soil survey's drainage class (also covering at least half of each zone) is used instead, and the screen says "similar soil (moderately well drained)" instead of naming the soil. At least **two** comparison zones are needed: with one, there is no way to tell which of the two is unusual. A zone whose soil is not known is never compared, and is not used as a comparison either.

**One comparison.** For each wetting of a zone, each comparison zone's own wetting closest in time, within 36 hours, is taken (rain is farm-wide, so usually the very same one). The middle (median) of those zones' values is the reference. Slower means **at least 1.5 times as long and at least 12 hours more**. An "at least" value decides only what it can: a zone that took more than 100 hours against 30 is slower; more than 20 against 30 cannot be told and is not counted.

**The flag.** Of the zone's newest six comparisons that could be decided, it is listed when it was slower in **at least 3 and in at least two thirds** of them. Fewer than three decided comparisons: no answer yet.

**The words of a listed zone.** "After 4 of the last 5 rains we could compare, the soil at 12 in took longer to dry half-way back than in 3 zones on the same soil (Clarion loam, 2 to 6 percent slopes). Those 4 times it typically took 2.9 times as long, about 2.3 days against about 20 hours." The typical figures are medians over the slower comparisons only, and the sentence says so whenever not all were slower.

**Rank.** By how many comparisons were slower, then the share slower, then the typical ratio, then low ground first; then by name. A zone with both bands listed appears once, ranked by its stronger band.

**Low ground** follows the orchard frost hint (`docs/features/orchard.md`): each zone's middle height, (lowest + highest) / 2 from the USGS elevation map in the land profile, against the lowest zone's. Within 10 ft of the lowest zone is "low ground"; further up, "about N ft above the lowest zone"; when all zones lie within 10 ft of each other, "too close in height to tell". 10 ft is about three and a half times the elevation map's stated average error (orchard.md quotes USGS: RMSE about 0.82 m). "Nearly level" is the share of the zone under 2% slope, as the land reader gives it. Low ground changes only the order among equals and the wording of the next check ("walk the lowest part of this zone").

**Greenness after the slow-drying spells** (only when the customer can use crop health): for each slower comparison, the first day 5 to 30 days after the wetting on which the zone and at least two of the same comparison zones have a trusted greenness reading. "Behind" means 0.10 or more below their middle (PersistenceIQ's deficit, the kit's). Shown beside the flag as a separate fact. It never makes a zone listed and never changes the count, because the board says independent reasons never multiply confidence.

## Thresholds and where they came from

All are **provisional triage settings**, not checked on any farm. They are in `rules.mjs` (`SETTINGS`, also returned by the route).

| Setting | Value | Where from |
|---|---|---|
| Baseline | 4 to 2 h before | RF2 kit README, as farm-instruments |
| Peak window | 12 h shallow / 24 h deep after | RF2 kit README, as farm-instruments |
| Smallest rise followed | 0.006 | ours: twice the kit's 0.003, so the half-way fall is at least 0.003 |
| Wetted again | a rise of 0.003 | the kit's smallest counted change |
| Followed for | 7 days | ours |
| Gap that breaks it | over 6 h | ours |
| Rain that counts | 0.25 in | season-weather's "real rain" (docs/features/season-weather.md) |
| Rain ends after | 6 dry hours | ours |
| Wettings joined | within 24 h | ours, the same length as the deep response period |
| Shallow / deep | 45 cm | farm-instruments and response-iq |
| Paired in time | within 36 h | ours |
| Slower | 1.5 times and 12 h more | ours: the 12 h floor stops 3 h against 2 h counting as "slower" |
| Comparison zones | at least 2 | ours, as PersistenceIQ's `MIN_PEERS` |
| Answer needs | 3 decided comparisons | ours |
| Listed | 3 of the last 6, and two thirds | ours, in the spirit of PersistenceIQ's 4 of 5 |
| Soil names a zone | at least half of it | ours |
| Low ground | within 10 ft of the lowest zone | orchard's `MIN_SPREAD_FT` (USGS stated error) |
| Greenness looked at | 5 to 30 days after | ours |
| Greenness behind | 0.10 | PersistenceIQ (the kit's deficit) |
| Records read | last 400 days | ours |

## Consent and origins

As response-iq: the farm's own records need its data agreement to the current words (`consentOf`). Without it the route answers `unavailable('no_consent')` and shows nothing of the farm's own. A customer sees `origin = 'observed'` rows only. A demonstration account (`platform.demo_account`) also sees `simulated` and `public_reference` rows, labelled once at the top of the panel (and on each row when one panel mixes origins). Zones are only ever compared with zones of the same origin. Greenness and the land profile are public data and need no agreement, but are used only when the customer can use `crop-health` and `land-profile` themselves (staff looking see what the customer sees).

Pivot 07 (the RF2 kit's simulated example) has one zone and one probe read twice a day (12:00 and 21:00 UTC, the loader's times), with a watering at 15:00. Fed that shape, the rules say the probe records stop for more than 6 hours around all 6 waterings, so drying could not be followed. With one zone there would be nothing to compare with anyway. This was worked out from the loader's times with the pure rules, not run on the demo database, and no values were added to Pivot 07.

## What it never does

- It never says why soil stays wet. It never decides that tile lines, ditches, compaction or anything else are at fault. The inference says "This does not say why", and the alternatives list the probe's spot, more water reaching the zone, the crop, and the soil map's limits.
- It takes no action: no alerts, no emails, no notification drafts, no changes to anything.
- Missing is never zero: a failed reading is missing, a gap breaks a comparison, an unknown soil is not compared, and every "cannot tell" is said in words.

## Outside services

None. It reads only what is stored. The soil survey and elevation data come from the soil and land profile, whose sources and terms are in `docs/12_CATALOGUE_AND_SWITCHES.md` ("Soil and land profile"). The USDA soil survey's commercial terms are still marked "confirm with USDA before launch" there; that applies here too. The panel credits "Soil Survey Staff, NRCS, USDA, Soil Survey Geographic (SSURGO) Database" and the USGS 3D Elevation Program, and shows the Copernicus notice for the years of any greenness reading it used.

## Left out, and why

- **Weather beyond the farm's own rain gauge.** Evaporation and temperature change how fast all soil dries. Comparing zones after the same wetting on the same days cancels that out, so no weather model is used. NASA POWER daily rain (season-weather) is not used to find rains: it is the average over a square about 35 miles across, and the board asks about this field.
- **One comparison zone.** Not enough to tell which of two zones is unusual, so it is not used.
- **Matching exact depths.** Probes are matched by band (shallow or deep), not centimetre by centimetre.
- **Alerts and a report of its own.** Nothing here is urgent, and the board asks for an in-person check, not a notification. Its answer is a section of the drainage report (above).
- **A map.** Zones are named, not drawn. Drawing slow-drying zones on the farm map would need a platform change.

## Settings

`FARM_RF2=1` switches the RF2 family on. No other settings.

## Not verified

- Run only on made-up records: unit tests, integration tests through the farm-instruments import, and a browser check on a throwaway database with simulated records. Never on a real farm's probes, so how often a listed zone turns out to have standing water or soft ground is unknown.
- All thresholds above are untested starting points.
- Performance on a farm with many probes reading every 15 minutes for a year was not measured. Readings are averaged per hour in the database first; at the farm-instruments limit of 500,000 readings that is at most 500,000 hourly rows.
- The drainage report's section is tested with unit tests (`reportSection`, `composeReport`) and an integration test of the report; not seen in a browser or on paper.

## Files

- `app/api/v1/farm/features/drainage-watch/feature.mjs`, `rules.mjs`
- `app/api/v1/db/sql/679_feat_drainage-watch.sql`
- `app/src/crm/features/drainage-watch/index.tsx`
- `app/tests/unit/drainage-watch.test.mjs`, `app/tests/integration/drainage-watch.test.mjs`, `app/tests/fixtures/drainage-watch-data.mjs`
- Also edited: `app/tests/unit/long-lists-render.test.mjs` (one entry and one export, because that test requires every 10-first list to be registered in it)
