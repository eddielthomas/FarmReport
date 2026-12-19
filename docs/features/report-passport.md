# Field passport (`report-passport`)

"Field passport: a field's history in one document." Report kind `passport`, about one farm, capability `report.passport` (catalogue: planned, 1990 credits each, depends on `reports` and `crop-health`). Built 2026-12-19. **Not switched on**: that is the owner's decision.

## What it does

Someone who may make reports chooses one field (zone) of a farm and makes a passport. It holds everything Report.Farm has about that field, oldest first, up to the moment it is made:

- **The field:** its outline (drawn from the stored shape, no map service), acres measured from it, and the day it was added to Report.Farm.
- **The land:** soil (the main soils, their share and drainage), slope (average and elevation range) and crop history year by year, each with the day it was looked up. Read from the stored land profile; nothing is fetched while making a passport.
- **Season by season:** one block per calendar year from the first year we hold anything to the year the passport is made, so empty years show. Each has:
  - greenness: how many clear passes were counted, first and last, the highest value and its day, and a stored line about the passes not counted: a sharp drop on the newest pass, under 20 days old, is "held back, waiting for a second clear pass"; any other unconfirmed drop (for example after harvest, with the next pass weeks later) is "not counted: no clear pass came soon enough after to confirm it", because it never will be; passes that bounced straight back are "ignored as likely haze";
  - crop alerts on this field (`greenness-drop`, `below-minimum`) with when they were raised and how and when they closed;
  - actions recorded with fix-check: their day and whether they came from closing an alert as dealt with.
- **Green cover between crops:** for each season, what the newest usable green-cover report (stewardship's `verification` report) said about a field with this name, with the caveat that fits its verdict (green: "not which plant or whether anything was sown"; none seen: "does not mean nothing was sown"; not enough: "too few clear passes to say either way").
- **What we do not hold:** a line for every kind of fact that is missing, and why (not in the plan, not looked up yet, map does not cover it, map could not be reached, no clear pass in a year, no green-cover report names the field), and always: yields, seed, sprays, fertilizer, ownership and anything not recorded in Report.Farm.
- **Sources:** each source named, with the day it was looked up where we have one.
- **Seal**, printed at the very end: a passport number, the moment it was made, and a SHA-256 fingerprint. The page checks that what it shows matches the fingerprint printed with it, and says only that. To check a printed or forwarded copy, open the shared link and compare the two fingerprints.

A passport is refused, stored nowhere and charged nothing when we hold nothing about the field beyond its outline. Like every report it is stored whole and never recalculated, can be shared by link, and is printed from the browser.

## How each number is made

- **Greenness per season:** stored NDVI readings for the zone up to the moment the passport is made, put through the platform's own check (`checkSeries`: a drop of more than 0.10 is held back until a second clear pass within 20 days agrees). Only counted passes make the count and the peak. A year with none says so; it is never shown as zero. An unconfirmed pass counts as "waiting" only when it is the newest pass and less than 20 days before the passport; `rules.mjs` keeps its own copy of the 20 days (`CONFIRM_DAYS`), since features import only the kit.
- **Season:** the calendar year in UTC. Chosen because US field crops grow inside one calendar year; it does not fit winter crops or the southern hemisphere. Green-cover seasons keep stewardship's own numbering (the year the cash crop came off).
- **Acres:** the zone's stored outline, measured by PostGIS, to one decimal.
- **Soil shares, crop shares, slope:** as the land profile stored them (see `docs/12_CATALOGUE_AND_SWITCHES.md`, "Soil and land profile"); rounded for print.
- **Fingerprint:** SHA-256 in hex of the stored body without its `seal`, written as JSON with every object's keys sorted (code-unit order), no spaces, undefined keys left out. `rules.mjs` `canonical()` and `fingerprint()`; the page does the same in `seal.ts`. The body already carries `version: 2` and `kind: 'passport'`, the values the platform adds when storing, so the fingerprint covers exactly what is stored. A JSON round trip through the database keeps it (tested).
- **Passport number:** `FP-XXXX-XXXX-XXXX`, random. It names this copy only and points at nothing in the database.
- **As of:** the server's clock when the passport is made. The report's period, whatever the caller sends, is not used, so a passport cannot be dated in the future (empty seasons up to that year) or before the field existed. `as_of` is inside the fingerprint, so two passports made a minute apart from the same facts have different fingerprints.

No thresholds of its own. The 0.10 and 20 days are the platform's (`farm/crop-series.mjs`), set from the December 2026 probe.

## Outside sources

None are called. The passport reads what is stored. The sources it names in print are the ones the platform already uses:

- Copernicus Sentinel-2 (greenness): printed with "Contains modified Copernicus Sentinel data <years>", as Copernicus asks.
- USDA NRCS SSURGO soil survey, USDA NASS Cropland Data Layer, USGS 3DEP 1/3 arc-second elevation: terms as recorded in `docs/12_CATALOGUE_AND_SWITCHES.md` (crop and elevation public domain; the soil survey asks for a citation and says nothing either way on commercial use, to be confirmed with USDA before launch).

## Decisions taken without the owner (easy to change)

1. **The words typed for an action are not printed.** Fix-check's "what was done" is free text that people type; docs/14 says reports must not hold notes, because outsiders read them through links. The passport prints the action's day and how it was recorded only, and says so under "What we do not hold". To print the words, add `what` in `actionOut()` in `rules.mjs` and its query in `feature.mjs`.
2. **Crop alerts only.** Only `greenness-drop` and `below-minimum` (change-alerts) are included. Weather warnings are about the farm, not the field. Alerts other features raise on a zone are not included, because the passport cannot tell which capability each one belongs to without importing other features.
3. **Green-cover evidence is read from stored green-cover reports**, matched to the field by its name (reports hold no ids), and only where the name cannot point at another field. Nothing is matched when another field of the farm has the same name now; a report naming two fields that way is skipped; a report made before this field was added is skipped (it was about an earlier field with that name). Each case is said under "What we do not hold". A field renamed since its report is not matched, and the passport says no report names it. A sturdier match (stewardship storing the acres or a shape hash per field) would need the stewardship feature's agreement. The stewardship table `farm.stewardship_window` holds only dates people gave, not evidence, so it is not read.
4. **Fix-check actions** are read only if `farm.fix_check_action` exists and the customer may use `fix-check`. In the plan with nothing recorded (or no table yet): "Actions taken: none recorded for this field." Not in the plan: "not part of this account's plan".
5. **The report's period is not used at all.** A passport is the whole history up to the moment the server makes it; the Make form sends no period. On the page the span shown is from the first dated fact to the moment it was made.
6. **No schedule.** A passport needs a field chosen, so it has its own "Make" form (like the land report), and the report panel does not offer schedules for such kinds.
7. **Nothing beyond the outline means no passport**, so nobody pays 1990 credits for a page that only says what we do not hold.
8. Each part is included only if the customer's own plan gives it (checked as the customer, also when staff make it): `crop-health`, `change-alerts`, `land-profile`, `fix-check`, `report.verification`.

## What it cannot do, and what was left out

- No yields, inputs, sprays, ownership or field visits: we do not hold them.
- Greenness shows change, not its cause.
- The fingerprint shows only that two copies with the same fingerprint say the same thing. The page's check compares what it shows with the fingerprint stored beside it, so it cannot catch a stored copy that was changed and re-fingerprinted. It does not show that the facts are true, and it is not a signature: anyone could make a new body with a matching fingerprint. A signature with a key the platform keeps would need a platform change (not asked for).
- The land profile is not refreshed when a passport is made; if it was never looked up, the passport says so.
- Up to 5,000 readings, 500 alerts, 500 actions and 200 green-cover reports are read per passport.
- The page's seal check needs the browser's crypto, which works only on https or localhost; elsewhere it says it could not check.

## Files

- `app/api/v1/farm/features/report-passport/feature.mjs`: reads, and the route `GET /farm/farms/:farmId/report-passport/zones` (needs `reports`) that lists the fields to choose from.
- `app/api/v1/farm/features/report-passport/rules.mjs`: arranges and seals (pure).
- `app/api/v1/db/sql/510_feat_report-passport.sql`: marks it built, with its wording. No tables.
- `app/src/crm/features/report-passport/`: `index.tsx`, `MakePassport.tsx`, `PassportReport.tsx`, `seal.ts`.
- Tests: `app/tests/unit/report-passport.test.mjs`, `app/tests/integration/report-passport.test.mjs`.

## Settings

None.

## Tests

```
node --test tests/unit/report-passport.test.mjs
node scripts/dev/test.mjs --features report-passport tests/integration/report-passport.test.mjs
node scripts/dev/typecheck.mjs src/crm/features/report-passport
```

The integration test loads the fix-check migration (`410_feat_fix-check.sql`) itself, in its throwaway database, to show actions are read once that table exists. It also covers: two fields with the same name, a report naming two fields so, a report older than the field, future and back-dated periods, green-cover verdicts other than green, recent and old unconfirmed drops.

Last run (2026-12-19, after review fixes): unit 26/26, integration 23/23, type-check "No new type errors".
