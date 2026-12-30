# Canal and grade watch (`canal-watch`)

RF2 board row 10, built 2026-12-29 on branch `wave19/canal-watch`. Catalogue row `canal-watch` (650, depends on `ground-iq`), migration `683_feat_canal-watch.sql`.

**State: built, not switched on, labelled "Needs checking before use".** The owner chose on 2026-12-29 to build this planned capability now, switched off. The migration marks it built and leaves `state` at `planned`. It is behind `FARM_RF2=1` like every RF2 view. Unit and API tests pass on made-up records. Nothing has been tried on a real canal.

Source: the RF2 board directive (`RF2-Board.md`, read-only copy under `C:\Users\eddie\Documents\Codex\2026-12-18\new-chat\RF2`), row 10: *"Canal and grade watch | Ground movement, survey elevations, delivery balances and structure inventory | Prioritize survey sections. Do not infer grade from single LOS or identify seepage automatically."* The GroundIQ row: *"Signed LOS relative to approved reference, exploratory review at three sigma. ... No safety or causal inference."* And for every view: *"Reasons never multiply confidence."*

## What it does

A panel titled "Canal and grade watch" on a farm's Water tab, shown only to customers who can use the capability.

- **An inventory.** Owners and managers add the farm's canal, lateral, ditch and drain sections (name, kind, lining, an optional note) and the structures on them (headgate, check, turnout, measuring point, culvert, drop, siphon, bridge, other; optionally how far along the section). A section may have a line on the map: copied from a line drawn in the Studio, or pasted as GeoJSON. The line is used to find the zones it runs through.
- **Records the customer keeps.** Survey elevations (a point's name, what was measured, the elevation in feet, its stated accuracy, the datum, the date, and whether it came from a survey or a design or as-built drawing). Water balances for a period (water in at the top, water out at the bottom, water taken out between, each in acre-feet with its stated accuracy in percent, and optionally which structures measured them).
- **A suggested survey order.** Every section is placed, or not placed, from three kinds of record: checked ground movement, the survey elevations, and the water balances. Each placed section says what was seen, the suggestion ("Suggested for an early survey ... a reason to look, not a finding"), what else could explain it, how old the newest record is, what it rests on, and the next check ("Survey this section: take elevations at the points recorded before, on the same datum, and look over its banks and structures").
- **A survey plan.** Managers mark a section "survey planned", optionally with a date. When a survey elevation dated on or after that day is recorded, the panel says so.

The label "Needs checking before use" is on the panel, in the catalogue wording and in every answer (`label`, `validated: false`). The order is never called a finding.

## Routes

All under `/api/v1`, capability `canal-watch`, 404 unless `FARM_RF2=1`.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/canal-watch` | everyone; reads while paused | the order, the inventory, structures on no section |
| `GET /farm/farms/:farmId/canal-watch/sections/:sectionId` | everyone; reads while paused | one section's zones, structures, elevations (newest 500) and balances (newest 200, each judged) |
| `GET /farm/farms/:farmId/canal-watch/studio-lines` | managers and owners | the farm's Studio lines to copy: id, name, length (no coordinates) |
| `POST .../canal-watch/sections` | managers and owners | `{ name, kind, lining?, note?, path? \| from_twin? }` |
| `PUT .../canal-watch/sections/:sectionId` | managers and owners | any of those; `path: null` takes the line away |
| `DELETE .../canal-watch/sections/:sectionId` | managers and owners | with its elevations, balances and plan; its structures stay, on no section |
| `POST .../canal-watch/structures` | managers and owners | `{ name, kind, section_id?, station_ft?, note? }` |
| `DELETE .../canal-watch/structures/:structureId` | managers and owners | |
| `POST .../canal-watch/sections/:sectionId/surveys` | managers and owners; needs the data agreement | one elevation |
| `DELETE .../canal-watch/surveys/:surveyId` | managers and owners | always allowed |
| `POST .../canal-watch/sections/:sectionId/balances` | managers and owners; needs the data agreement | one period |
| `DELETE .../canal-watch/balances/:balanceId` | managers and owners | always allowed |
| `PUT / DELETE .../canal-watch/sections/:sectionId/survey-plan` | managers and owners | `{ due_day? }` |

Another customer gets 404 everywhere. A viewer reads and changes nothing (403). The same thing sent twice is stored once (200 with the stored record); the same name or record key with different values is 409 (`name_taken`, `already_recorded`). Without the data agreement, recording is 409 `no_consent`. Bad input is 400 with a reason; a body over the limit is 413.

## Data model (`683_feat_canal-watch.sql`)

Every table has `tenant_id` with the `tenant_iso` row policy and `farm_id`, so the supplier rule (380) covers it.

| Table | Holds |
|---|---|
| `farm.canal_section` | name (unique per farm, compared without case in the API), kind, lining, `path geography(LINESTRING, 4326)` or NULL, `path_from` (`studio` / `pasted`), the Studio twin's id and name it was copied from, note |
| `farm.canal_structure` | name (unique per farm), kind, `section_id` (NULL when on no section; set NULL when the section is removed), `station_ft`, note |
| `farm.canal_survey_point` | section, point name, station, measured (`bed`, `bank`, `water`, `structure`), source (`survey`, `design`), `elevation_ft`, `accuracy_ft` (NULL = not stated), datum, `surveyed_on`, method, `origin`; one per section, point, measured, source, datum and day |
| `farm.canal_balance` | section, `from_day`..`to_day` (at most 366 days), `inflow_af`, `outflow_af`, `taken_out_af` (NULL = not recorded, never zero), three accuracies in percent (NULL = not stated), the structures measured at, note, `origin`; one per section and period |
| `farm.canal_survey_plan` | one per section: `due_day` or NULL, who planned it, when |

Units are kept as entered (feet, acre-feet, percent). The API writes `origin = 'observed'` only. Limits per farm: 200 sections, 1,000 structures, 20,000 elevations, 5,000 balances; a line has at most 5,000 points and 200 km.

**Studio lines: copied, not linked.** The Studio's twins (`farm.twin`) were looked at as the inventory. They are not used as it, because: the Studio has no canal or ditch type (its Row line is "Crop Row"); twins are a separate capability (`twin-objects`) that the Buyer plan does not have; the Studio saves twins with its own versions, so another feature writing to a twin would collide with it; and demo twins must not be changed. Instead, when the customer's plan has `twin-objects`, a manager may copy a Studio line's points into a section. The twin is only read, never changed (tested). Later edits in the Studio do not move the section; the panel says the line was copied.

## How a section is placed

The rules are pure functions in `app/api/v1/farm/features/canal-watch/rules.mjs`.

### Ground movement

- The figures are the AGEO experimenter's line-of-sight estimates (`farm.science_estimate`, kind `los_mm`), read exactly as ground-iq reads them (decision D1: this app processes no radar image). Only `QUALIFIED` figures with an uncertainty count, from the newest science export per zone, and only origins the account may see.
- They are used only when the customer's plan has `ground-iq`, asked as the customer even when staff are looking. Otherwise the page says ground movement is not part of the plan.
- A section's figures are those of the zones its line runs through (PostGIS: the line's length inside each zone is more than zero; a line touching a zone at one point does not count).
- **Mark:** a place is at or beyond the mark when `|movement| >= 3 x uncertainty`. This is ground-iq's exploratory review mark, from the RF2 kit (`farm.py`: `abs(los) >= 3*sig` → "Review displacement reference") and the board ("exploratory review at three sigma").
- **Counted only when two or more places along the section are each at or beyond the mark.** One place beyond the mark is shown, with the words "One figure alone is never used to place a section", and does not place it. This follows the board: "Do not infer grade from single LOS".
- Considered and left out: comparing two places' figures (a difference at three times their combined uncertainty, within one science export, the board's "same-file differences"). It was left out because one large figure next to a quiet one would count, which comes close to placing a section on one figure. The owner may want it; it is a few lines in `groundEvidence`.

### Survey elevations

- For each point (same point name ignoring case and spacing, same thing measured, same datum ignoring spaces), the two newest records are compared. Older records are history.
- **Counted when they differ by more than their stated accuracies added together** (`|a - b| > accuracy_a + accuracy_b`). Each reading could be off by its own accuracy in opposite directions, so that is the most measuring alone can explain. A point with no stated accuracy on either record is not compared, and the page says so. A survey compared with a design or as-built drawing of the same point counts the same way.
- This rule is ours, a starting point.

### Water balances

- Per period: not accounted for = in − out − taken out between. The accuracy band = in × its % + out × its % + taken out × its %: the largest amount the measurements alone could explain.
- Beyond the band one way is "not accounted for, beyond the accuracy"; the other way is "more out than in": the page says to check the measuring points, and it does not place the section.
- Water taken out between that is not recorded (NULL) means the period is not judged. It is never read as zero. A missing accuracy also means not judged (none is needed for "taken out" when it is 0).
- **Counted when at least two separate (not overlapping) periods are beyond the band.** One period is shown with the words "A second, separate period is needed before this counts": water on its way between the two points, or held in the channel, can upset a single period. This minimum of two is ours, a starting point.

### The order

- **Placed** (`ranked`): at least one kind of record counted. **No signal** (`no_signal`): something could be judged but nothing passed a mark ("That is not an all-clear"). **Not placed** (`abstain`): no checked ground figure and nothing else that can be judged ("Not enough to place this section"). Without the data agreement: `unavailable`, `no_consent`.
- Placed sections come first, by: more kinds of record; then never surveyed; then surveyed longest ago; then name. Then no signal, then not placed, by name. Each kind is counted once and the words say more kinds do not make the reason surer (board: "Reasons never multiply confidence"). Structures are listed in the next check, never counted as a reason.
- The page abstains as a whole ("Not enough to suggest an order yet ...") when nothing is placed and no section has a checked ground figure.

### Thresholds, all provisional

| Mark | Value | Where it comes from |
|---|---|---|
| Ground, each place | `|LOS| >= 3 x sigma` | RF2 kit and board (ground-iq's exploratory mark) |
| Ground, places needed | 2 | RF2 board row 10, "not from single LOS" |
| Survey | `|a - b| > accuracy_a + accuracy_b`, newest two | ours |
| Balance, each period | beyond the summed stated accuracies | ours |
| Balance, periods needed | 2 separate | ours (in transit and storage) |
| Line in a zone | more than 0.01 ft | ours (touching is not crossing) |

None has been tested against real canals.

## Customer wording

- Label: **"Needs checking before use"**, with: "This order has not yet been checked against surveys on real canals. Use it to choose where to survey first. It is not a finding about any section."
- Status per section: "Survey early (suggested)", "Nothing puts it ahead", "Not enough to place it", "Not used without the data agreement".
- The suggestion always says to survey ("Suggested for an early survey ... This is a reason to look, not a finding about the section"; "Next check: Survey this section ..."). It never says the grade changed, never names seepage or leaks, never speaks of safety or failure. A unit test fails if any generated words do.
- Water is "not accounted for", never "lost". Ground movement is "along the satellite's line of sight, not straight up or down", "for the whole zone, not the canal bank itself".
- What else could explain it: for ground, a change at the reference point, an equipment or processing step, seasonal soil swelling and shrinking, changing moisture or crop cover, and the figure being for the whole zone. For survey, a different benchmark or datum, a different spot under the same name, silt, weeds or water on the bed, a slip in taking or writing a reading, a drawing that differs from what was built. For water, a change in water held in the channel, water still on its way, an unrecorded turnout or user, a meter reading high or low, evaporation or rain. Where water went is not named.
- Caveat under the panel: "Canal and grade watch suggests which canal and ditch sections to survey first ... It does not say whether a section's slope or banks have changed, or where any water went: only a survey on the ground can tell ..."

## Data agreement, origins, plans

- The inventory needs no agreement. Recording elevations and balances, showing them, using them, and using ground figures need the farm's data agreement (`consentOf`, current version only). Without it the inventory still shows, every section says its records are not used, and recording is refused. Removing a record is always allowed.
- A customer sees and uses only `observed` rows; a demonstration account (`platform.demo_account`) sees all origins, each labelled. No simulated value is used on a customer farm (tested).
- Plans (draft): `canal-watch` is in exactly the plans `ground-iq` is in, Pro and Business (691, owner 2026-12-29; 650 had put it in Business and Buyer). Buyer has neither. If a customer's plan lacks `ground-iq` the order is made without ground figures, and the page says so.

## What must be validated before switching on

1. **The order against real surveys.** On farms or districts with surveyed canals: does the order put first the sections where a survey then found a difference? Record what each survey found, including nothing, and the sections not suggested (random checks of unflagged sections, as the board asks for field visits).
2. **The marks.** Survey (sum of stated accuracies), balance (summed accuracies, two periods) and the two-place ground rule, with someone who surveys canals or runs a district's water accounting.
3. **Ground figures.** The science export (contract v1) has no ground-movement field, so no customer farm has a ground figure today. The experimenter's next contract must carry it, and whether a zone's figure means anything for a canal running through it must be checked. Zones drawn along the canal itself may be needed.
4. **The words**, read by the owner, especially "Survey early (suggested)", the alternatives and the caveat.
5. **The screens** on a phone, as a manager and a viewer, with real-sized inventories.
6. **Units.** Acre-feet and feet only. Gallons or cubic feet per second may be needed.
7. **The catalogue gates**: tests (recorded by the migration), a run on real farms, approved limits wording.

## Left out, and why

- **Comparing two places' ground figures** (a same-export difference): see above. For the owner to decide.
- **A time series of ground figures.** Only the newest checked figure per zone is used, as in ground-iq.
- **Meter readings from Farm instruments.** Balances are typed in per period. Features may not import each other, and the instrument meters are per zone, not per canal point.
- **Converting line of sight to up or down, or working out a grade.** Never done (board, D1).
- **Alerts, emails and reports.** The order needs checking first.
- **A map** of the sections. The panel lists them; the line is used only to find zones.
- **Field visits** (action cards) for a section: visits are per zone and belong to action cards, which this feature may not write. The survey plan here is its own small record.

## Outside sources

None. Nothing is fetched or sent.

## Settings

`FARM_RF2=1` (the RF2 family). No other settings.

## Tests

- `node --test tests/unit/canal-watch.test.mjs`: input checks; ground (qualified only, the three-sigma edge, one place never counted, two places counted, differences not used, no line, not in plan); survey (beyond the summed accuracies, the edge, history, no accuracy, other datum, design drawings); balances (the band, missing taken-out and accuracies stay missing, one period not counted, two separate counted, overlapping counted once); abstain and no-signal; the full finding frame; the order; the summary; the page with and without the agreement; records; forbidden words. **26 of 26 pass.**
- `node scripts/dev/test.mjs --features canal-watch,ground-iq,science-estimates,farm-consent,twin-store tests/integration/canal-watch.test.mjs`: the inventory and the zones a line crosses; Studio lines copied, the twin unchanged, nothing offered without twins in the plan; no agreement; abstain; survey, balance and ground placing, unchecked figures never counted; ground not in the plan, also for staff; origins for customers and demo accounts; the survey plan; removing records; viewer, owner, another customer (404 on every route); row security under `farm_app`; off, depends on ground-iq, paused; looking twice; bad input and 413; the migration built, not switched on, runs twice. **22 of 22 pass.**
- `tests/integration/canal-watch-off.test.mjs`: with `FARM_RF2` off every route is 404 and nothing is stored. **2 of 2 pass.**
- `tests/unit/long-lists-render.test.mjs` draws the section list with 25 sections: the first 10 in the server's order, "Show all" for the rest, and a section with a form open (a survey plan, a line, a structure, an elevation or a balance) kept shown after "Show fewer". A section just saved stays shown if it moved.
- `node scripts/dev/typecheck.mjs src/crm/features/canal-watch`: no type errors.

## Not verified

- Nothing has been tried on a real canal, a real survey or a real water balance.
- Zone crossing is PostGIS on geography; a line running exactly along a zone's edge may count for both zones. Not tried.
- Audit entries were written but not inspected.
