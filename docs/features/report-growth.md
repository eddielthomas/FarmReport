# Season growth curve (`report-growth`)

"Whether the crop is tracking a normal season." Built 2026-12-19, finished after review the same day. **Not switched on**: that is the owner's decision.

## What it does

- A report kind `growth`, about one farm, capability `report.growth` (depends on `reports` and `crop-health`; included in plans, no credits, as the catalogue already says).
- A panel on a farm's **Crop** tab, "This season against earlier ones", that shows the same comparison as of now. Everyone in the account can read it. When it has nothing to show it says why: no readings yet, or crop health is not available on the account.

For every zone it takes this season's newest clear greenness reading and compares it with **the same zone's own earlier seasons on the same date**. It shows the band between the lowest and the highest of those seasons, whether this season sits above, within or below the band, and by how much. A small chart shows about six months of this year's clear passes against the band, and six weeks of the band ahead.

Nothing is fetched and nothing new is stored, except the report itself when one is made. It reads only what the platform already holds: checked greenness readings (`cropHealthByZone`) and, when the customer has the land profile, crop history (`landOf`).

## How each number is made

All rules are in `app/api/v1/farm/features/report-growth/curve.mjs` (pure, unit-tested).

- **Trusted readings only.** The platform's check (`crop-series.mjs`) decides which passes count. A sharp drop that no second pass has confirmed is named but is in none of the numbers.
- **Now** is the zone's newest trusted pass up to the report's end date, if it is no older than **45 days**. Otherwise the zone says "no clear satellite pass in the 45 days up to …" and nothing is compared.
- **Aligning by date.** An earlier season k years back is read at the same calendar date k years earlier (Feb 29 becomes Feb 28). Shifting whole years, instead of grouping by calendar year, means a date in early January can still use the late-December passes before it.
- **Reading one date.** A clear pass on that moment, or a straight line between the clear passes either side of it when they are no more than **20 days** apart. Further apart, or nothing on one side: the value is `null`, never a guess.
- **Which earlier seasons count (the rule asked for).** A season counts when it has at least **3 clear passes within 30 days either side** of the same date, *and* the date itself can be read as above. Up to **10** seasons back are looked at.
- **Enough history.** At least **2** seasons must count. With fewer, the zone says "Not enough history yet", and how many earlier seasons we hold for this time of year and how many have enough clear passes.
- **The band** is the lowest and the highest value of the seasons that count, on now's date. **Above** means higher than every one of them; **below** lower than every one; otherwise **within**. "By how much" is the distance past the nearest edge (above/below), or the distance from each edge (within). Values are stored readings rounded to two places.
- **The chart's band** on other dates uses the same seasons, read the same way, and is left blank wherever fewer than two of them can be read.
- **The chart's line** joins two of this year's passes only when they are at most 20 days apart (the same rule as reading a date); further apart they are separate dots. The scale is 0 to 1 and reaches below 0 when a value is negative (water or bare ground), so no point is drawn off its value.
- **Only this zone.** No other zone, farm or customer is ever used. The integration tests put another customer's readings, and a second farm of the same customer with four years of history, in the same database and check they change nothing.

### Crops

- An earlier season's crop is the main class on the USDA Cropland Data Layer for that year in the zone's outline (from the land profile).
- **This year's crop comes from the crop map only.** The map for a year comes out early the next year, so during the season it is usually not there. Then nothing is marked (`differs` is null) and the zone says this year's crop is not on the crop map yet.
- The farm's own crop list is a farm-wide entry, possibly years old, not this zone's crop this year. In a corn and soybean rotation it is wrong for about half the fields every year. So it is never used as this year's crop. When the farm lists exactly one crop, it appears only as an "if": "Your farm's details list corn. If this zone grows corn this year, 2024 (soybeans) is a weaker comparison."
- A season with a different crop (both known from the map) is named: "In 2024 the crop map shows soybeans, not corn as this year, so that season is a weaker comparison." It stays in the band. Leaving it out would hide data; naming it lets the reader judge.
- **Classes that are not a named crop** (grass or pasture, fallow or idle, forest, developed, water, wetlands, no data, and every "Other …" class, which is also what an unknown map code becomes) are never called the same or a different crop. The zone says the map shows that class rather than a named crop, so we cannot tell.
- **Names that may mean the same crop** are not called different. Names are compared word by word, lower case, with a final "s" dropped. If one name holds the other ("wheat" and "Winter Wheat", "corn" and "Sweet Corn"), or a two-crop year shares a crop with the other, the answer is "cannot tell", and the zone says so. "Winter Wheat" and "Spring Wheat" are different crops.
- Without the `land-profile` capability no crop history is used, and the report says so in "What is missing". With it, a zone without crop history says why: the crop map does not cover it (outside the US, or an outline too small or too large), the map could not be read (it will be tried again), or it has not been looked up yet.

## What it says it cannot tell

Stored in each report's "How to read this", and in the catalogue's limits text (which also says history starts when a field is first watched, so a new field shows "not enough history yet" for about two seasons):

- It compares with the field's **own past, which may itself have had good or bad years**. Within the band means "like those years", not "doing well".
- A different crop in an earlier year makes that comparison weaker; such years are named.
- It says how greenness compares, never why (planting date, variety, weather, irrigation, pests, disease).
- Greenness is a satellite index, not checked against measurements on the farm.

## Thresholds and where they came from

All are starting points, not field-tested values.

| Number | Value | Where it came from |
|---|---|---|
| Join passes up to | 20 days | The platform's own `CONFIRM_DAYS` (crop-series) and report-change's `AGREE_DAYS`: passes further apart are not treated as one story. |
| Comparable weeks | 30 days either side | Our choice: about four Sentinel-2 revisits in summer each side. Wide enough to find three clear passes most years, narrow enough to stay in the same growth stage. |
| Passes a season needs | 3 | Our choice: two passes are needed just to read the date; a third gives some sign the season was seen and not a lone pair. |
| Seasons needed | 2 | Asked for in the task. One season is a single year, not a range. |
| Now no older than | 45 days | Our choice: allows for long cloudy spells; the date is always printed. |
| Seasons looked at | 10 | Crop history goes back ten years. |
| Tiny difference note | 0.02 | The December 2026 probe: passes one day apart differed by up to 0.021 (`crop-series.mjs`). |
| Chart span | 182 days back, 42 ahead, weekly | Our choice, for a readable chart. |

## Outside sources

This feature calls no outside service. It uses data the platform already holds. The terms below were read and quoted by the features that bring the data in (report-change, report-land, on 2026-12-18); I did not re-read them.

| Source | Terms | Commercial use |
|---|---|---|
| Copernicus Sentinel-2 (EU), [legal notice](https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice) | "users shall have a free, full and open access to Copernicus Sentinel Data and Service Information without any express or implied warranty". Notice required when modified: "Contains modified Copernicus Sentinel data [Year]". | Allowed. The report's source line carries the notice with the years of the readings used. |
| USDA NASS Cropland Data Layer, [FAQ](https://www.nass.usda.gov/Research_and_Science/Cropland/sarsfaqs2.php) | "The USDA NASS Cropland Data Layer is considered public domain and free to redistribute." | Allowed. Named in the report's sources when a season's crop is shown. |

## What was left out, and why

- **Seasons by planting date.** Aligning by date, not by days since planting, means an early or late planting shows as above or below. We do not hold planting dates.
- **Other farms as a reference ("normal for the region").** Not allowed by the task, and it would need other customers' data.
- **A stated crop per zone for this year.** There is nowhere to store it, and asking for one would be a new option. Until the crop map has this year, earlier seasons are not marked as a different crop (see Crops).
- **History is short today.** A new zone gets only **120 days** of readings (`firstRunDays` in `farm/scans/adapters.mjs`). So almost every zone will say "not enough history yet" until it has been watched for two more seasons, unless the platform fills in older Sentinel-2 history (see the report).
- **Southern hemisphere.** The alignment works anywhere, but crop history is US only.

## Database

`515_feat_report-growth.sql` marks `report.growth` built with its summary and limits text (never its state) and records the tests. A second statement replaces the first version's shorter limits text, only where that exact text is still stored, so wording the owner has edited is left alone.

## Settings

None.

## Tests

- `node --test tests/unit/report-growth.test.mjs` (39): alignment by date (leap day, across New Year), reading a date (on a pass, a line, too far apart, nothing past the ends), which seasons count, the band and the three positions (the edge counts as within), a season with a value that does not count stays out of the band when the others are enough, not enough history with the counts, now too old, passes after the end, held-back and rejected passes, ten years at most, the chart curve and where this year's line is broken, crops (this year from the map only, the farm's crop only as an "if", unknown, classes that are not a crop, names that may be the same crop, marking), the words, and the stored report (no ids, sources, each reason for missing crop history).
- `node scripts/dev/test.mjs --features report-growth tests/integration/report-growth.test.mjs` (26): the migration (built, switch untouched, repeatable, old wording upgraded, hand-edited wording kept), the report's contents, crop marking from the land profile, the farm's single crop never taken as this zone's crop, why a zone has no crop history, no crop history without the capability, another customer's readings never used, another farm of the same customer never used, no ids or notes inside, never changes after, twice changes nothing, empty is refused and free, staff cannot add crop health the customer lacks, the panel matches the report, says why when crop health is missing and writes nothing, another customer gets 404 everywhere, a viewer reads but cannot make/schedule/share, off and not-in-plan refused (panel too), paused keeps the panel and old reports readable, bad input refused, weekly schedule emails once, shared link.
