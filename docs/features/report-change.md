# Vegetation change report

"Vegetation change: what changed since last week." Built 2026-12-18, reviewed and fixed the same day, not switched on. Catalogue id `report.change`; it needs `reports` and `crop-health` to be on.

## What it does

A report about one farm, kind `change`. For every zone it shows the latest trusted greenness reading, the reading about a week before it and the reading about a month before it, with the zone that changed most first. Each change says whether two clear satellite passes agree or only one shows it so far. Zones with no clear pass in the period are named. Each zone has a small season chart.

It can be made on the farm's Reports tab, scheduled every week or month, and shared by link, like the field report. Nothing new was added for that: the platform does it for every report kind.

It reports change, never cause. Nothing in its words names a reason, and the report says so.

With no readings at all there is no report and nothing is charged. A farm whose zones all sat under cloud this period does get a report: it names them, which is news too.

## Where it lives

| What | Where |
|---|---|
| The comparison, the words and the stored report (pure) | `app/api/v1/farm/features/report-change/compare.mjs` |
| Reading the stored readings | `app/api/v1/farm/features/report-change/feature.mjs` |
| Catalogue | `app/api/v1/db/sql/460_feat_report-change.sql` (no tables; marks it built and records the tests evidence) |
| The page | `app/src/crm/features/report-change/index.tsx` |
| Tests | `app/tests/unit/report-change.test.mjs`, `app/tests/integration/report-change.test.mjs` |

It has no routes, workers, alerts, emails or settings of its own.

## How each number is made

Everything comes from the greenness (NDVI) readings already stored per zone. `cropHealthByZone` marks each reading as trusted, waiting or rejected (`crop-series.mjs`); this feature does not change that check. Readings are taken from 120 days before the end of the period, or from the start of the period if that is earlier, up to the end of the period.

- **Latest.** The newest trusted reading up to the end of the period. If it lies before the start of the period, the zone counts as "no clear pass in this period": its last reading is shown with its date and no change is worked out.
- **About a week before.** The trusted reading closest to 7 days before the latest one, if one lies 4 to 10 days before it. Otherwise missing.
- **About a month before.** The trusted reading closest to 30 days before the latest one, if one lies 20 to 40 days before it. Otherwise missing.
- **Change.** The latest value minus the earlier value, both first rounded to two places, so the change on the page is always the difference of the two numbers printed beside it.
- **Steady.** A change smaller than 0.05 is shown with its number and called steady.
- **Two clear passes agree.** The trusted pass just before the latest one also shows at least half of the change, in the same direction, and is within 20 days of it. It must be later than the pass compared against. A newer pass that is still held back never counts as the second pass: the platform does not trust it yet, and the report names it separately.
- **One clear pass shows this so far.** Anything else. Only the latest pass shows the change.
- **Held back.** When the newest pass is a sharp drop that no second pass has confirmed, it is in none of the numbers and backs up no change. The report says so, gives its date and value, and the chart draws it hollow. "How to read this" says what hollow dots mean, and "Every reading" under each chart lists every pass with what it was taken as.
- **Order.** Zones with a pass in the period first, by the size of their change over about a week, up or down. Then zones with no reading from a week before, by their change over about a month. Zones with no pass in the period come last, by name.
- **In short (the summary and the email).** One line per zone that changed, up to five, over about a week; where the week held steady or is missing but the month moved, the line gives the month change instead (and says the week held steady). Then counts of steady zones, and the zones with nothing to compare. Lists of more than five zones become a count; each zone's block still says it.
- **Zones with the same name.** Zone names need not be unique, so a repeated name gets a number in the order the zones were made: "North (1)", "North (2)". Never an id.
- **Missing.** A number we do not have is `null` in the stored report and words on the page. Nothing is filled in and nothing is shown as zero.

The dates of both readings are printed beside every change, so "about" is never hidden.

## What it cannot tell

- Why greenness changed. Growth, ripening, harvest, mowing, weather, pests and disease can look alike from above.
- Anything about a zone under cloud.
- A change that happened 11 to 19 days before the latest pass when there is no reading from about a month before. The chart shows it; the two comparisons do not.
- Whether "two clear passes agree" is right how often. Nobody has measured that. Two hazy passes in a row can still mislead it, as they can the crop-health check itself.

## Thresholds

All four are starting points, not field-tested values. They are constants at the top of `compare.mjs`, and the wording in the report is built from them.

| Number | Value | Where it came from |
|---|---|---|
| About a week | 7 days, give or take 3 | Our own choice. Sentinel-2 passes every few days, so a 7-day window usually holds a clear pass. |
| About a month | 30 days, give or take 10 | Our own choice. Tighter than the farm page's month headline (`summarize`, give or take 15), so that a reading from two weeks back is not called "a month". When both find a reading they find the same one. |
| Steady | under 0.05 | The line the field report already uses for "held steady". It is a little over twice the largest difference seen between passes a day apart in the December 2026 probe (0.021, eight pairs: see `crop-series.mjs`). |
| Passes agree within | 20 days | The same span the crop-health check and the change alerts use for two passes confirming each other. |
| Agreement | half of the change | Our own choice, in the spirit of the change alerts, where the milder of two passes decides. |

They need checking on real farms with people who know what happened there.

## Outside sources

This feature calls no outside service. It reads only what is stored.

The readings it reports were made by the platform's crop-health reader from Copernicus Sentinel-2 images. Because the report can be passed on to outsiders by link, its source line ends with the notice Copernicus asks for.

- **Source:** Copernicus Sentinel-2 (European Union). Legal notice: <https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice> (read 2026-12-18).
- **Terms, quoted:** "users shall have a free, full and open access to Copernicus Sentinel Data and Service Information without any express or implied warranty, including as regards quality and suitability for any purpose." Free access is granted for "(a) reproduction; (b) distribution; (c) communication to the public; (d) adaptation, modification and combination with other data and information; (e) any combination of points (a) to (d)."
- **Commercial use:** the notice puts no limit on purpose. It does not use the word "commercial".
- **Notice required:** "Where the Copernicus Sentinel Data and Service Information have been adapted or modified, the user shall provide the following notice: (1) 'Contains modified Copernicus Sentinel data [Year]'". The report prints this with the years of the readings it used.

## Decisions taken without the owner

Each is the cautious choice and is one line to change.

1. **A zone counts for the period only if its latest trusted pass is inside the period.** An older reading is shown as "the last pass that counts", never as the latest.
2. **Order is by the change over a week**, with the month used only where there is no reading from a week before. The other reading of "biggest change" (the larger of the two) would keep a three-week-old drop at the top of a weekly report. See `order` in `compare.mjs`.
3. **Under 0.05 is called steady**, so that noise is not reported as news.
4. **"Two passes" is strict**: the second pass must show at least half of the change. A smaller move in the same direction counts as one pass.
5. **A report with zones but no clear pass in the period is still made** (and charged, if a price is ever set). Only a farm with no readings at all gives no report. This follows the task as written.
6. **No account name in the report.** Outsiders read it by link; the farm's name, acres and crops are enough.
7. **No price was set.** The catalogue has none for `report.change`, so today it costs no credits.
8. **The Copernicus notice was added** to the source line, since the report is passed on to others.

## What was left out

- **A panel on the farm page.** The task asked for a report. The crop-health panel already shows each zone's month change.
- **A choice of spans or thresholds per customer.** Nobody asked for one.
- **A farm with no zones.** Greenness is measured per zone, so such a farm has no readings and gets no report.
- **Its own period picker.** The standard one is used so the report can also be scheduled. It offers 7, 30, 90 or 365 days and starts at 30; for this report 7 days is the natural choice, and the page cannot set that default from a feature.

## Settings

None. It reads no environment variables.

## Tests

- `node --test tests/unit/report-change.test.mjs`: the comparison, the edges of each window, how sure a change is (including that a held-back pass never makes "two"), the order, the words (a month change behind a steady week reaches the summary; long lists become a count), the report as it is stored (no ids, the Copernicus notice, empty when nothing was read, repeated zone names numbered). **35 tests, all passing on 2026-12-18.**
- `node scripts/dev/test.mjs --features report-change tests/integration/report-change.test.mjs`: the report through the API. The migration applies and re-applies without change; another customer gets 404; a viewer cannot make, schedule or share it; off, paused and not-in-plan are refused; bad input is refused; making it twice says the same and changes nothing else; missing numbers stay missing; no ids or notes in the body; empty costs nothing; crop health the customer lacks is left out; the weekly schedule, its email and the shared link work. **18 tests, all passing on 2026-12-18**, after the review fixes.
- Type-check: `node scripts/dev/typecheck.mjs src/crm/features/report-change` gave "no new type errors" after the review fixes.

The migration records the `tests` evidence.

## Review, 2026-12-18

An independent review found, and these were fixed:

- "Two clear passes agree" could rest on a newest pass that the platform holds back as a possible haze drop, while the same report said that pass was not counted. A held-back pass no longer counts as the second pass. Unit tests lock this.
- A large change over about a month behind a steady week was missing from the summary and the email. It now gets its own line.
- The chart's screen-reader text says a table below lists every reading, and there was none; hollow dots were explained only on hover. Each chart now has an "Every reading" table, and "How to read this" explains hollow dots.
- Two zones with the same name gave lines nobody could tell apart. Repeated names are now numbered.
- The "no pass from about a week / month before" lines listed every zone. They now become a count above five.

## Before it can be switched on

1. Look at one real report on screen, at phone width and in print, and through a shared link. Nobody has seen the page drawn yet.
2. The usual gates: a run on real farms, the wording of its limits approved, and a price if it is to have one.
