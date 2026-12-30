# Orchard and vineyard tools

Built 2026-12-18. Not switched on. Catalogue id `orchard`; it depends on `scan.optical`.

## What it does

A panel on a farm's **Crop** tab, "Orchard and vineyard blocks". It treats the farm's zones as blocks and shows two things:

1. **Block vigor.** Each block's newest trusted greenness, how far that is from the farm's middle value, and how it has moved against itself since about two months earlier. Blocks well behind the others are named and tagged "Well behind".
2. **Frost: which blocks sit lowest.** A list of blocks, lowest first by the middle of each block's height range, labelled "A hint, not a forecast".

It only reads. There is one route, `GET /farm/farms/:farmId/orchard` (anyone in the account; still answers while the capability is paused). It stores nothing, calls no outside service, raises no alerts, sends no emails and costs no credits. There is no migration table: `430_feat_orchard.sql` only marks the catalogue row as built and gives it honest wording.

| File | What is in it |
|---|---|
| `app/api/v1/farm/features/orchard/rules.mjs` | Every decision, as pure functions |
| `app/api/v1/farm/features/orchard/feature.mjs` | The route |
| `app/api/v1/db/sql/430_feat_orchard.sql` | Catalogue wording |
| `app/src/crm/features/orchard/index.tsx`, `OrchardPanel.tsx` | The panel |
| `app/tests/unit/orchard.test.mjs`, `app/tests/integration/orchard.test.mjs` | Tests |

## How each number is made

**Which zones are blocks.** Every zone, except those drawn with the type `barn` or `wetland`. The panel says how many were left out. Zone types are free text, so a yard or a pond drawn as a "field" still counts as a block and will look well behind. The panel's small print says so.

**A block's reading.** The newest reading the platform trusts (`cropHealthByZone`, status `ok`) from the last 180 days. A sharp drop that is still waiting for a second clear pass is not used; the block keeps its earlier trusted reading and the panel says a drop is waiting. A pass that bounced straight back (haze) is never used.

**Which blocks are compared.** Only blocks whose reading is within 10 days of the newest reading on the farm. A block read much earlier than the others is shown with its date and "not compared", because greenness moves with the season and an old reading would look like a lag.

**The farm's middle value.** The median of the compared blocks' readings: half are above it, half below. With an even number it is the average of the two in the middle. The median is used, not the average, so one very low block does not pull the reference down towards itself.

**The gap.** The block's reading minus the middle, rounded to two decimals. That rounded number is what the panel shows and what is judged.

**Well behind.** The gap is −0.15 or lower.

**Against itself earlier in the season.** The block's reading minus its own trusted reading closest to 60 days before, taken from anywhere between 30 and 90 days before. If there is none in that span, the panel says there is nothing to compare with. It never falls back to the nearest reading.

**How old.** The days since the newest reading on the farm. Over 21 days the panel puts that first, whatever else it shows (also when there is nothing to compare), says the blocks may have changed, and adds that when trees or vines are bare the reading is mostly ground cover. The comparison is still shown, but in the past tense ("On Jul 21, North was well behind"), and the tag turns from a red "Well behind" to a grey "Was well behind on Jul 21".

**Nothing to compare.** Said in words, with no lagging block named, when the farm has fewer than three blocks, when no block has a clear reading in the last 180 days, or when fewer than three blocks have a reading within 10 days of the newest on the farm (the panel says "within 10 days of the newest", not "recent", because the newest itself may be months old).

**Frost hint.** For each block, the lowest and highest ground in feet above sea level from the stored land profile (`landOf`, the terrain part; the land reader gives the true minimum and maximum of the elevation map inside the outline). Each block is ranked by the middle of that range, (lowest + highest) / 2, and the panel says how many feet that middle sits above the lowest block's. Ranking by each block's lowest spot was tried first and is wrong: a long block running down a slope always came first because of one low corner, even when most of it sat well above a small block in a hollow (review, 2026-12-18; now a unit test). The middle is still only a stand-in for a mean height, which the land reader does not give. The panel adds that in a block running down a slope the lower end is the colder part.

A block whose middle is less than 10 ft above the lowest block's is shown as "About as low as the lowest" rather than "3 ft higher", because the map cannot tell them apart. Blocks further up are still ranked against each other by their middle heights, even when two of them are only a few feet apart.

A block whose height is not known (not looked up yet, the look-up failed, or the map does not cover it) is listed last as "Height not known yet". It is never zero. A stored height that is not a number is treated as not known.

No hint is given when:
- the customer cannot use `land-profile` (off, or not in the plan). No heights are sent at all in that case, even if some are stored;
- no block, or only one block, has a height;
- the middle heights of all blocks lie within 10 ft (the spread is rounded to whole feet first, and judged as shown). The panel says the blocks are too close in height to tell.

Asking for the panel never starts a land look-up. Heights appear once the Land tab (its "Soil and land" panel), or its worker, has filled them in. United States only, as for the land profile.

## Thresholds and where they came from

All of these are starting points. None has been checked against orchards or vineyards on the ground. They are constants at the top of `rules.mjs`; the route sends them with every answer and the panel prints the ones it quotes, so changing one changes the words too.

| Constant | Value | Why this value |
|---|---|---|
| `LAG_GAP` | 0.15 NDVI below the middle | The cautious end. The platform's own drop levels are 0.10, 0.15 and 0.25 (`farm/change-rules.mjs`), and passes a day apart never differed by more than 0.021 in the December 2026 probe (`farm/crop-series.mjs`). 0.10 is where a single block's drop starts to be believed; blocks also differ for standing reasons (tree age, variety, spacing, ground cover), so the gap between blocks is set one level higher. No field evidence. |
| `MIN_BLOCKS` | 3 | Given in the task. With two blocks there is no "the others". |
| `FRESH_DAYS` | 10 days | Two visits of the two-satellite Sentinel-2 pattern. Copernicus: "the nominal constellation operations configuration revisit is 5 days" (https://sentiwiki.copernicus.eu/web/s2-mission). One cloudy visit should not drop a block from the comparison; more than that and the season has moved. Our choice. |
| `STALE_DAYS` | 21 days | The same age at which the platform stops treating a drop as news (`STALE_DAYS` in `farm/change-rules.mjs`). |
| `EARLIER_DAYS` | 60 days, accepting 30 to 90 | Tree and vine canopies change slowly, the Crop health panel already shows the change over about 30 days, and stored history begins about four months back. Our choice. |
| `HISTORY_DAYS` | 180 days | Far enough to hold a reading and its earlier one. Our choice. |
| `MIN_SPREAD_FT` | 10 ft, between the middle heights of the lowest and highest block; also how far above the lowest a block must be to be ranked above it | About three and a half times the elevation map's stated average error. USGS gives the 1/3 arc-second seamless elevation model a root-mean-square error of about 0.82 m (2.7 ft) against some 25,000 survey points as of 2022, and says "Accuracy has improved from a RMSE of 1.55 meters tested in 2013, due to the addition of lidar projects over the years." It also notes accuracy varies with terrain and land cover (https://www.usgs.gov/faqs/what-vertical-accuracy-3d-elevation-program-3dep-dems). Our choice of multiple. |
| `NOT_PLANTED` | `barn`, `wetland` | The two zone types the app offers that are plainly not planted (`ZoneIntentEditor.tsx`). |

**The frost rule of thumb.** "Cold air is denser than warm air, so it flows downhill and accumulates in low spots much like water", and "Typically, low spots in the local topography have colder temperatures and hence more damage." Both from FAO, *Frost Protection: fundamentals, practice, and economics*, volume 1, chapter 6, "Passive protection methods" (https://www.fao.org/4/y7223e/y7223e0c.htm). The book describes this for radiation frosts: clear, calm nights. In a windy (advective) freeze the pattern can differ, which is why the panel says "on still, clear nights" and "usually".

## Outside sources

This feature calls no outside service and has no base-address setting. It reads two things the platform already stores:

- **Greenness readings**, made by the crop-health scan (`scan.optical`) from Copernicus Sentinel-2 images. The European Commission's legal notice says "users shall have a free, full and open access to Copernicus Sentinel Data", for "reproduction", "distribution", "communication to the public" and "adaptation, modification and combination with other data and information", "in so far as it is lawful". It does not single out commercial use, and it gives no warranty. Where the data have been adapted and are shown to others it asks for the notice 'Contains modified Copernicus Sentinel data [Year]' (https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice). The panel prints that notice with the year of the newest reading.
- **Heights**, made by the land profile from the U.S. Geological Survey's 1/3 arc-second elevation data. USGS: "USGS-authored or produced data and information are considered to be in the U.S. Public Domain", and it asks that "proper credit be given" (https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits). The panel credits the U.S. Geological Survey.

The terms of both belong to the platform parts that fetch them (`docs/12_CATALOGUE_AND_SWITCHES.md`).

The FAO book is a reference for a rule of thumb, not a data source. Its sentences are quoted in this note only. FAO's terms allow copying "for private study, research and teaching purposes, and for use in non-commercial products or services" with acknowledgement, and send commercial reuse to its rights office (https://www.fao.org/contact-us/terms/en/). So the panel states the physical fact in our own words and does not reproduce the book.

The Copernicus notice was read in full on 2026-12-18. The FAO, USGS and Copernicus-mission quotations were read from the linked pages the same day through an automated page reader. Check those against the pages before publishing them anywhere.

## What it cannot tell

- **Why a block is behind.** Greenness is compared, nothing more. Young trees, another variety, wider spacing, a mown or bare alley, harvest and pruning all lower it. The panel says so.
- **Trees apart from the ground between them.** A Sentinel-2 dot covers about 33 by 33 ft, so a block's reading mixes canopy with whatever grows between the rows. When trees or vines are bare, the reading is mostly ground cover.
- **Whether a block was already behind earlier.** The panel shows each block's own change, not how its gap to the others has changed.
- **Frost in a block.** The hint ranks the middle of each block's height range only; it cannot say how much of a block is low. It knows nothing about tonight's weather, air drainage paths, trees, hedges, buildings or wind machines, and nothing was measured to check that the lowest blocks really are the coldest on these farms.

## Left out, and why

- **Missing trees.** Not built. Counting or finding single trees needs imagery far sharper than the free 33 ft pixels we have, and decision D1 rules out image work in this app. The catalogue's limits text and the panel both say so. The old catalogue summary promised it; the migration replaces that wording.
- **Frost forecast by block.** Not possible: there is one forecast for the whole farm. Only the height hint is offered, and the forecast is not repeated in this panel.
- **Alerts and emails for lagging blocks.** Not asked for. A standing difference between blocks would raise the same alert for ever.
- **A setting for the gap.** Not asked for. The gap is one constant.
- **A report kind.** Not asked for.

## Decisions taken without the owner

Each is the cautious option and each is one constant or one line to change.

1. A block is "well behind" at 0.15 below the middle, not 0.10.
2. Zones typed `barn` or `wetland` are not blocks.
3. A block is compared only if read within 10 days of the newest reading on the farm.
4. "Earlier in the season" means about 60 days before.
5. A comparison older than 21 days is still shown, with a line saying it is old.
6. The frost hint is given only to customers who can use `land-profile`, though `orchard` does not depend on it in the catalogue. Without it the panel says what is missing.
7. No frost hint when blocks' middle heights lie within 10 ft of each other; a block within 10 ft of the lowest is shown as about as low.
8. The catalogue summary was reworded to drop "missing trees" and "frost by block" as promises.
9. Blocks are ranked for frost by the middle of their height range, not their lowest spot. A true mean height would be better; the land reader does not give one.
10. When the newest reading is over 21 days old, the panel leads with its age and speaks of the lagging blocks in the past tense.

## Needs from the platform

Nothing is required for it to work. Two things to consider:

- The catalogue lists `orchard` as depending on `scan.optical` only. The frost hint also needs `land-profile`. Either add it to `depends_on`, or leave it as is: the panel copes either way.
- The catalogue's name, "Orchard and vineyard tools", is unchanged. The limits text needs the owner's approval before switching on (the `limits` gate).

## Settings

None. No environment variables.

## Tests

All run on 2026-12-18, after the review fixes:

- `node --test tests/unit/orchard.test.mjs tests/unit/orchard-feature.test.mjs`: the rules, the whole answer built from the shapes the platform stores, and the module as the platform's own loader reads it (one route, GET only, a real farm id only). 38 tests, all passing. Includes the review cases: a sloping block against a block in a hollow, and blocks 1 ft apart.
- `node scripts/dev/test.mjs --features orchard tests/integration/orchard.test.mjs`: through the API, on its own database. 17 tests, all passing. The two USDA services and the land reader are stand-ins; nothing uses the network. They show: another customer, an unknown farm and a malformed id get 404; no route changes anything; off, a switched-off dependency and not-in-plan are refused and nothing is asked of any service; paused keeps it readable; asking twice gives the same answer and changes no table; missing readings and missing heights stay missing.
- `node scripts/dev/typecheck.mjs src/crm/features/orchard`: no new type errors.

The migration records no `tests` evidence: that is the owner's to record on the control page (`/tenants.html?view=platform`, the tests check for "Orchard and vineyard tools"), for example: "Orchard rule tests (38) and API tests (17), 2026-12-18." Until then the capability cannot be switched on.

## Not verified

- No run on a real orchard or vineyard. The demo farm is a corn field with one zone.
- The 0.15 gap, the 10-day window and the 10 ft spread have no field evidence. Nor does ranking by the middle of the height range: it is better than the lowest spot, but whether it picks the coldest block on real farms is not known.
- The panel has not been looked at in a browser, at 390 px or any width: not its loading, failure or empty states, nor how the rows wrap. It was type-checked only.
- The FAO, USGS and Copernicus quotations were read through an automated page reader and not checked again since.
