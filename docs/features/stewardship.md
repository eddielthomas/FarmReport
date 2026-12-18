# Stewardship: green cover between crops

Built 2026-12-18, not switched on. Catalogue: `stewardship` (the panel) and `report.verification` (the report). `scan.optical` must be on for `stewardship`; `reports` and `stewardship` for the report.

## What it does

It answers one question from stored greenness readings: **was a zone green between one cash crop and the next?**

- For each zone and season the customer says when the cash crop came off and when the next one goes in. Until they do, default dates are used and every screen says they are defaults.
- The panel on a farm's Crop tab lists the satellite passes between the two dates with their greenness, and gives one answer per zone:
  - **Green cover seen on N of M clear passes.** When N is 1 and there were other passes, it says so: "Green cover seen on 1 of 6 clear passes only. The other 5 passes showed none."
  - **No green cover seen on M clear passes.** It adds the highest greenness counted, and that thin or young growth can stay under the line.
  - **Not enough clear passes to say.**
- The report kind `verification` ("Green cover evidence" on screen) stores the same evidence for every zone of a farm for one season. It is drawn with `ReportDoc`, prints, and can be shared by link like any report.

It is worded as what satellites saw. It never says a practice was followed, verified or certified.

## What it cannot tell

This is on the panel, in the report and in the catalogue's `limits_text`.

- Which plant was green. A sown cover crop, weeds, volunteer grain, a winter cash crop such as wheat, and grass look alike.
- Whether anything was sown, when, or how it was ended.
- How much of a zone was covered. Greenness is one average for the whole zone.
- That nothing was growing. A thin, young or late-sown cover crop can stay under the 0.40 line all season, so "no green cover seen" does not mean nothing was sown. (Hively's own lower class, 0.29 to 0.40, is "cover crop early growth".)
- **Anything about tillage, crop residue or any other practice.** Left out: see below.
- What happened under cloud, haze or snow. The crop reader gives no reading for those passes, so they are gaps, not evidence.
- Whether the dates are right. They come from the customer and are not checked.

## How each number is made

| Number | How |
|---|---|
| Greenness of a pass | The stored NDVI reading for the zone (`farm.observation`, from `scan.optical`), rounded to two decimals. Nothing is fetched or recalculated here. |
| The days looked at | The days strictly between "cash crop off" and "next crop in", and never later than today. A report also never looks outside its own period, so its heading is always true. |
| One pass per day | Several readings on the same UTC day are one pass: a reading the check trusts wins over a held one, then the latest, then the higher. |
| Counted ("clear") passes | Passes on those days that the drop check (`checkPasses` in `rules.mjs`) trusts. It is the crop-health check (`crop-series.mjs`) with one change for winter, below. The passes are checked against each other, always starting the day after the cash crop came off (also when a report's period starts later, so the panel and a report judge every pass the same way): the fall at harvest is expected, so it is not held back as a surprise. A later sharp drop (more than 0.10) waits for the next pass: if the next pass agrees (does not climb back by more than 0.10), the drop counts, **however long after that pass comes**. If the next pass climbs back within 20 days, the drop is held as likely haze ("rejected"); if it climbs back later, or there is no pass after it yet, it is held as "unconfirmed". A held pass is listed with the reason and never counted, green or not. |
| Green passes | Counted passes whose rounded greenness is at or above the green-cover line. The decision uses the rounded number, so what is shown and what is decided cannot disagree. |
| Longest gap | The longest stretch, in days, with no counted pass between the start of the days looked at, each counted pass, and the end. |
| The answer | Green if at least one counted pass is green. "None seen" only with at least 3 counted passes and no gap over 45 days. Otherwise "not enough clear passes to say", with the reason. |
| Seasons offered | This year's back to the year before the oldest reading, five at most. A season is named by the year its cash crop came off. |

A reading with no value is left out, never read as zero. When there are no days to look at (the cash crop is still on, or a report's period misses the window) the counts are `null`, not 0.

## Thresholds, and where they came from

All are constants at the top of `app/api/v1/farm/features/stewardship/rules.mjs`. **All are starting points. None has been checked on a real farm.**

| Constant | Value | Where it comes from |
|---|---|---|
| `GREEN` | 0.40 | Hively, Duiker, McCarty and Prabhakara (2015), "Remote sensing to monitor cover crop adoption in southeastern Pennsylvania", *Journal of Soil and Water Conservation* 70(6): 340–352, doi:10.2489/jswc.70.6.340. The lead author's slides of that study say: "NDVI threshold values for vegetative groundcover classes were established at minimal < low 0.29 < medium 0.40 < high 0.53", from December 2010 Landsat 7 images of fields checked by a roadside survey, where "Med = good cover crop growth; groundcover >25%" and "Low = cover crop early growth; groundcover <25%". We took the "medium" line. |
| `MIN_PASSES` | 3 | Our own cautious choice. Not from published work. |
| `MAX_GAP_DAYS` | 45 | Our own cautious choice. Not from published work. Snow and winter cloud will often exceed it in the north, and the answer is then "not enough clear passes to say". |
| `DEFAULT_OFF` | 10 November | USDA NASS, *Field Crops Usual Planting and Harvesting Dates* (Agricultural Handbook 628, October 2010): corn for grain in Iowa is "most active" in harvest 5 October to 9 November. The default is the day after. |
| `DEFAULT_NEXT` | 15 April | Same handbook: corn planting usually begins 14 April in Illinois and 19 April in Iowa. |
| `MAX_WINDOW_DAYS` | 366 | Our choice: at most a year of fallow between two crops. |
| `FIRST_SEASON` | 2016 | The first full year of Sentinel-2 images. |
| Drop of 0.10, bounce-back within 20 days | — | The platform's crop-health check (`crop-series.mjs`), not set here. The crop-health check also holds a drop when the next pass is more than 20 days later, even if it agrees; this feature does not (see "Decisions" 9). |

How sure we are of the 0.40 line:

- The numbers were read from the author's slide deck (W. Dean Hively, USGS, "Evaluating and improving cover crop performance and adoption", NESARE Cover Crop Workshop, 30 March 2016), not from the journal article, which is behind a paywall. The article's abstract was read and matches the study the slides describe. **Someone should check the numbers against the article itself.**
- It was one December image set, from Landsat 7, in Pennsylvania. Our readings are Sentinel-2, whose bands differ a little, and soils and residue differ by region. The same slides list "inter-image variability in index threshold values" as an open problem.
- A second published figure points the same way and is higher: Nowak, Michaud and Marliac (2022), "Dataset about the adoption of winter cover crops at the municipality level for mainland France", *Data in Brief*, doi:10.1016/j.dib.2022.108544 (CC BY), using Sentinel-2: "it was considered that soil cover had to exceed 50% for a plot to be considered as covered by vegetation. Based on the literature, this corresponds to a threshold NDVI value between 0.45 and 0.59". So 0.40 means "clearly more than thin growth", not "mostly covered".
- A thin stand sown late may stay under 0.40 until spring. With dates that end before spring green-up it will read as "no green cover seen".

The default dates fit corn in the central Corn Belt. They are wrong for most other crops and places, which is why the screens say they are defaults and ask for the zone's own dates.

## Sources

No outside service is called by this feature. It reads what `scan.optical` already stored. Tests use no network.

| Source | Used for | Terms |
|---|---|---|
| Copernicus Sentinel-2 (through the platform's `scan.optical`; not fetched here) | The greenness readings | "Legal notice on the use of Copernicus Sentinel Data and Service Information": users "shall have a free, full and open access to Copernicus Sentinel Data"; free use covers "reproduction; distribution; communication to the public; adaptation, modification and combination with other data and information". Where data have been adapted, "the user shall provide the following notice: 'Contains modified Copernicus Sentinel data [Year]'". The report's source line carries that notice with the years of its passes. https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice |
| Hively and others (2015), and the author's 2016 slides | The 0.40 line (a cited number, not data) | Journal article: https://doi.org/10.2489/jswc.70.6.340. Abstract: https://pubs.usgs.gov/publication/70159630. Slides: https://sare.org/wp-content/uploads/Evaluating-and-Improving-Cover-Crop-Performance-and-Adoption_Hively.pdf |
| Nowak, Michaud and Marliac (2022) | A cross-check of the line (a cited number, not data) | CC BY. https://doi.org/10.1016/j.dib.2022.108544 |
| USDA NASS, Agricultural Handbook 628 (2010) | The default dates (cited numbers, not data) | A US government publication. https://downloads.usda.library.cornell.edu/usda-esmis/files/vm40xr56k/dv13zw65p/w9505297d/planting-10-29-2010.pdf |

## What was left out, and why

- **Tillage, crop residue and every practice other than green cover.** A zone-average NDVI cannot show them. Published tillage and residue mapping uses shortwave-infrared bands or radar, which is image work this app does not do (decision D1) and readings we do not store. The catalogue summary for `stewardship` was rewritten to promise green cover only.
- **Telling a cover crop from weeds, volunteers or a winter cash crop.** Not possible from greenness alone. The published methods that try use trained classifiers on full image time series.
- **A measure of how much ground was covered, or biomass.** The studies relate NDVI to ground cover only loosely, and nobody has measured it on these farms.
- **Alerts, emails and a worker.** Nothing here is urgent news, and the task did not ask for them.
- **A schedule for the report.** It has its own "make" form (a season, not "the last 30 days"), so the report panel offers no schedule for it. The schedule API would still accept it; the report then covers only the days of its period.
- **Going back to default dates** once dates are saved. Saving different dates is always possible.

## Decisions taken without the owner

1. The line for green cover is 0.40, the study's "medium" class, not 0.29, its lowest. One green pass is enough to say "seen on 1 of M".
2. "None seen" needs 3 counted passes and no gap over 45 days. This will often give "not enough clear passes" in snowy winters. That is intended.
3. Default dates are 10 November to 15 April, and they are used (and labelled) rather than leaving a zone blank.
4. A season is named by the year the cash crop came off, and that date must fall in that year.
5. Managers and owners may set the dates (`needs: 'setup'`); viewers may read.
6. The fall at harvest is not held back by the drop check, because the customer's own date says the crop came off. The first pass after that date is trusted.
7. The report holds nothing when the customer's plan lacks `stewardship`, also when staff make it.
8. The catalogue **names** were not changed: "Stewardship and compliance proof" and "Practice verification". Both promise more than this delivers ("proof", "verification"), and customers see them in the catalogue, under Coming soon and in billing. Their summaries and limits now say what it really is. **Owner decision before switching on:** rename them, for example to "Green cover evidence" and "Green cover evidence report". On screen the panel is "Green cover between crops" and the report "Green cover evidence".
9. A sharp drop that the next clear pass agrees with counts, however far apart the two passes are. Winter clear passes are often more than 20 days apart; with the crop-health rule as it stands, one high pass held back every bare pass after it, and the answer rested on that one pass. (Found in review.)
10. A season with green cover on one pass only still answers "green cover seen", but says "on 1 of M clear passes only. The other passes showed none", and the report's first lines say how many fields showed it on one pass only. A lone high pass is not held back as suspect: nothing in the readings says why it was high.
11. A report that saw only part of the time between the crops (a season still open, or a report period that starts or ends inside it) says so in its first lines, which are also the stored summary.
12. Report input other than nothing or `{ season: <whole number> }` makes no report and costs nothing (shown as "nothing to report"), because `build` cannot answer 400.

## Needed from the platform

- **A way for a report kind to refuse bad input with 400.** Today `build` can only return a report, `null` (not found) or `{ empty: true }`, so a wrong season or input of the wrong type comes back to the customer as "nothing to report". The report is not made and nothing is charged.
- **Per-acre charging.** The catalogue prices `report.verification` at 10 credits per acre, but `buildPaidReport` charges every report one flat price, so today a report costs 10 credits whatever the acreage. The report panel will also print "10 credits per acre each" under the form. Decide the price rule before switching the report on.
- The report's period is chosen by the client. A feature's `build` cannot set it, so this report clips itself to whatever period it is given. A way for `build` to return the period would be simpler and safer.
- The schedule endpoint accepts any report kind. A kind with its own "make" form should be able to say it cannot be scheduled.

## Settings

None. The feature reads no environment variables.

## Files

- `app/api/v1/farm/features/stewardship/rules.mjs` — the rules (pure).
- `app/api/v1/farm/features/stewardship/report.mjs` — the report body (pure).
- `app/api/v1/farm/features/stewardship/feature.mjs` — two routes and the report kind.
- `app/api/v1/db/sql/420_feat_stewardship.sql` — `farm.stewardship_window`, catalogue wording. Sets `built`, never `state`.
- `app/src/crm/features/stewardship/` — `index.tsx`, `GreenCoverPanel.tsx`, `GreenCoverReport.tsx`, `shared.tsx`.
- `app/tests/unit/stewardship.test.mjs` — the rules and the report body.
- `app/tests/unit/stewardship-evidence.test.mjs` — how a farm's evidence is put together, against a stand-in for the database.
- `app/tests/integration/stewardship.test.mjs` — the routes, roles, switches, other customers, the report, sharing and charging, on a real database.

## Tests, as of 2026-12-18 (after review fixes)

- `node --test tests/unit/stewardship.test.mjs tests/unit/stewardship-evidence.test.mjs`: 48 pass, 0 fail.
- `node scripts/dev/test.mjs --features stewardship tests/integration/stewardship.test.mjs`: 22 pass, 0 fail, on a throwaway copy of the test database.
- `node scripts/dev/typecheck.mjs src/crm/features/stewardship`: no new type errors.

The migration now records "tests" evidence for both capabilities (`platform.capability_check`). Neither is switched on: that is the owner's call.

## Not verified

- Nothing was checked against a real farm or a field visit.
- The screens were type-checked but never opened in a browser.
- The 0.40 line was not checked against the journal article's own text. The report's source line cites the slides it was read from, and says so.
- How often real Sentinel-2 seasons give "not enough clear passes", a lone high pass, or a held drop.
- The per-acre price beside a flat charge in the platform report panel (see "Needed from the platform").
- Whether `recordAudit` writes a row for a saved date change.
- Days are UTC days; for farms far from the Americas a pass may land on the next or previous local day.
