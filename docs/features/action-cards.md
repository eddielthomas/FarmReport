# Action cards

Written 2026-12-18. Not switched on. Catalogue capability: `action-cards` (depends on `change-alerts`).

**State: built and tested, not switched on.** Unit tests (35) and API tests (31) pass, the migration applies and runs twice cleanly, and the screens type-check. Reviewed on 2026-12-18; the review's findings and what was done about them are under "Review" below. Not yet seen in a browser, and the lists have not been read by an agronomist.

## What it does

For each open alert on a farm, a card on the farm's Overview tab:

- **A short list of things to check on the ground**, chosen by the kind of alert: a drop in greenness, greenness below the zone's minimum, frost, heat, wind and rain. A general list for any other kind is written (`general` in `checklists.mjs`) but not used yet: alerts raised by other features get no card for now, because the server cannot tell who may read them (see "Needs from the platform"). The panel says how many open alerts have no card.
- **Ticks and notes.** Managers and owners tick steps off and write notes. Each tick and note shows who and when. Viewers read.
- **What is at stake.** The acres of the alert's zone times a value per acre the customer typed in. With no figure, no amount is shown and managers and owners are offered a button to add one.

The steps are checks to make. None of them says what is wrong, and none names a product, a rate or a dose. A unit test fails if a step starts to.

## Where it lives

| What | Where |
|---|---|
| The lists and their sources | `app/api/v1/farm/features/action-cards/checklists.mjs` |
| The rules (pure) | `app/api/v1/farm/features/action-cards/rules.mjs` |
| Routes | `app/api/v1/farm/features/action-cards/feature.mjs` |
| Tables | `app/api/v1/db/sql/405_feat_action-cards.sql` |
| Screens | `app/src/crm/features/action-cards/` |
| Tests | `app/tests/unit/action-cards.test.mjs`, `app/tests/integration/action-cards.test.mjs` |

Routes, all under `/api/v1`:

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/action-cards` | everyone in the account; still answers while paused | `{ cards, more }`: a card for each open greenness or weather alert the customer may read, newest first, at most 200; `more` is true when older open alerts were left without a card |
| `PUT /farm/farms/:farmId/action-cards/:alertId/steps/:step` | managers and owners | `{ "done": true }` ticks, `{ "done": false }` clears |
| `POST /farm/farms/:farmId/action-cards/:alertId/notes` | managers and owners | `{ "text": "…" }` |
| `PUT /farm/farms/:farmId/action-cards/value` | managers and owners | `{ "zone_id": id or null, "value_per_acre": dollars or null }`; null zone means the farm's figure, null value removes it |

Tables: `farm.action_card_step` (a row is a tick), `farm.action_card_note`, `farm.action_card_value`. Nothing is stored until someone ticks, writes or enters a figure. Removing an alert removes its ticks and notes.

## How the one number is made

**What is at stake = acres × value per acre.**

- **Acres** are the area of the alert's zone, from the outline the customer drew. Shown to two decimals under 10 acres and one decimal from 10 acres up.
- **Value per acre** is typed in by a manager or owner, in US dollars, between $0.01 and $1,000,000. A figure entered for the zone is used first. If the zone has none, the figure entered for the farm is used. The card says which, who entered it and when.
- The amount is the *shown* acres times the figure, rounded to the dollar, so a reader can redo the sum from what is on the screen.

What it cannot tell: it is what is at stake in the zone by the customer's own figure (the form suggests "what you expect an acre to bring in this season"); it is not a land valuation. It is not a forecast of loss, it says nothing about how much of the zone is affected, and it does not grow or shrink with time. The card says so in words. We have no data from which a "cost of waiting" could be worked out honestly, so none is shown.

No amount is shown when:

- no figure has been entered (the card offers to add one);
- the alert is about the whole farm and has no zone (weather warnings);
- the alert was about a zone that has since been removed (greenness alerts keep their row with no zone when the zone is deleted). The card says "The zone this alert was about has been removed", not that it is about the whole farm;
- the zone's area is unknown or rounds to zero.

## Where the checks come from

We wrote the steps in our own words from the university extension pages below, read on 2026-12-18. The quotes are the sentences each step leans on. Nothing is fetched from these sites when the product runs; the card links to them under "Where these checks come from", with a line saying the universities have not reviewed the list and do not endorse Report.Farm.

| Source | What we took from it |
|---|---|
| Iowa State University Extension and Outreach, [Crop Scouting Basics](https://crops.extension.iastate.edu/encyclopedia/crop-scouting-basics) (Rieck-Hinz, Anderson, Vittetoe; reviewed May 8, 2026) | Walk "in a pattern whether that be a "Z" or "W" pattern, or a diamond pattern"; look for "any unusual patterns or odd areas that may require a closer investigation"; symptoms "related to tillage, sprayer, or planter widths"; take notes; collect samples "to be professionally identified"; "Reach out to your local ISU Extension and Outreach field agronomist". |
| University of Delaware Cooperative Extension, [How to Scout and Troubleshoot Problems in Crops](https://www.udel.edu/content/dam/udelImages/canr/pdfs/extension/factsheets/Problems-Crops.pdf) (Gregory, Rushton; revised by Pollok, February 2025) | "Look at the big picture first, then the details"; "What does the crop normally look like? Is it appropriate for this stage in the planting?"; recall "Planting date", "Any chemical applications", "Weather conditions", "Gradual or sudden"; assess "Wet/dry area", "Pattern - Specific row(s)/edge of field/circular spots"; "Old growth/new growth", "Roots"; a sample should "Include moderate symptoms or margin between healthy and affected"; "Submit to County Cooperative Extension Office". |
| University of Minnesota Extension, [Strategic Farming: Let's talk crops! session talks drones in row crop agriculture](https://blog-crop-news.extension.umn.edu/2025/03/strategic-farming-lets-talk-crops_25.html) (Peltier, Miller and others; March 25, 2025) | "NDVI images are essentially a roadmap pointing a farmer to those areas of a given field to investigate further (ground truth) in-season." This is why the greenness lists begin on the ground. |
| Penn State Extension, [Frost, Critical Temperatures, and Frost Protection](https://extension.psu.edu/frost-critical-temperatures-and-frost-protection) (Crassweller; updated March 18, 2024) | "Cold air is heavier than warm air; therefore, it will naturally flow down to lower elevations."; "Place thermometers in lowest sites in the orchard at tree canopy height of fruit."; "Thermometers should be calibrated each season."; sensitivity changes with "Flower development stage". |
| North Dakota State University Extension, [Farmers should assess corn and soybeans for frost and freeze damage](https://www.ag.ndsu.edu/news/newsreleases/farmers-should-assess-corn-and-soybeans-for-frost-and-freeze-damage) (September 12, 2025) | Wait "five to seven days after the frost event"; "tissue might still look green when it is actually dying". |
| Penn State Extension, [Preventing Heat Illnesses in Agriculture](https://extension.psu.edu/preventing-heat-illnesses-in-agriculture) (Murphy; updated June 18, 2025) | "Save strenuous work for the cool times of the day, such as early morning or evening"; "take 15-minute breaks in the shade every two hours"; "observe your employees for heat-related problems". |
| University of Delaware Cooperative Extension, Weekly Crop Update, [More Heat](https://sites.udel.edu/weeklycropupdate/?p=3175) (Johnson; June 10, 2011) | "Providing adequate moisture through irrigation is critical in these high heat periods."; "However, water cannot completely compensate for extreme heat."; "Reduced pollination can result in smaller fruit or misshapen fruit."; "Sunscald of fruits will increase, especially where leaves wilt and reduce fruit cover." |
| University of Connecticut Extension, [Preparing Farm Operations for Extreme Fall and Winter Weather](https://extension.uconn.edu/?p=20117) (Dorfer, Tomis, Ghimire; December 2025) | "Collect and secure outbuildings and objects that could become airborne."; "Seal up greenhouses and high tunnels as temperatures allow"; "add additional sandbags for row cover as needed"; "Ensure that all animals, equipment, and supplies are moved away from trees"; "Walk fence lines and inspect buildings". |
| University of Nebraska-Lincoln Extension, CropWatch, [Wind-Damage to Corn](https://cropwatch.unl.edu/2020/wind-damage-corn) (Brhel, Elmore, Dutcher; July 16, 2020) | Lodged plants "lie down without breaking"; "Plants snapped below the ear are obviously a complete loss."; "Be patient and wait, observe, call crop insurance." |
| University of Vermont Extension, [Preparing Farms for Potential Flooding](https://uvm.edu/vtvegandberry/factsheets/PreparingFarmsPotentialFlooding.pdf) (Grubinger; July 10, 2024) | "forecasts and predictions are based on models and can be wrong in either direction"; "Get equipment, irrigation pumps, tractors and any harvested feed out of low-lying fields, structures, and away from stream banks"; "Make sure livestock can move out of areas before they flood"; "Elevate, secure, and protect materials"; "Ensure that drainage systems are clear of debris"; "Plan to document losses." |
| University of Connecticut Extension, [Preparing for Heavy Rain: What Residents and Farmers Can Do](https://extension.uconn.edu/?p=17221) (Stearns; July 31, 2025) | "Check and clear drainage systems around barns, fields, and silos."; "Move equipment, feed, and livestock to higher ground."; "Document any damage with photos for insurance claims." |
| Purdue University Extension, [Effects of Flooding or Ponding on Corn Prior to Tasseling](https://www.agry.purdue.edu/ext/corn/news/timeless/pondingyoungcorn.html) (Nielsen; updated June 2025) | "young corn can survive up to about 4 days of outright ponding if temperatures are relatively cool"; "Within 3 to 5 days after water drains from the ponded area, look for the appearance of fresh leaves". |

**Terms.** We did not read each university's terms of use. We copy no text beyond the short quotes in this file, show none of their text in the product, and link to each page by its title. If a university objects to being named on the card, delete its entry from a list's `sources` in `checklists.mjs`; the steps stay.

**What is ours, not theirs.** These parts of steps are our own common-sense additions and have no page behind them:

- "If you irrigate, check that water is reaching this zone" (greenness lists) and "check that the system works and can keep up" (heat).
- "Check that the minimum still fits" (below-minimum). It follows from our own limit: ripening and harvest look the same as trouble.
- "If you use covers, wind machines or frost irrigation, check that they are ready and working." Penn State's page describes such methods; checking them beforehand is our addition.
- "Look at the forecast again the evening before" (frost) and "Keep an eye on the forecast" (rain), from the limits of our own forecast.
- "Read what the alert says was seen, and when" (general).

**Where we were looser than the source.** The frost step says "wait several days" because the sources differ: North Dakota State says five to seven; search results for Nebraska, Purdue and Minnesota pages said three to five, but we did not open those pages. The rain step says "a few days" where Purdue says three to five, because Purdue's page is about young corn only. Several sources are about corn, soybeans or orchards; the steps are worded for any crop and so say less than the sources do.

**Not reviewed by an agronomist.** The lists should be read by one before the feature is switched on.

## Thresholds and limits we chose

Starting points, not findings:

| What | Value | Why |
|---|---|---|
| Value per acre | more than $0, at most $1,000,000, kept to the cent | Wide enough for greenhouse and nursery crops; stops a slip of the keyboard. |
| Note length | 1,000 characters | Room for a paragraph. |
| Notes on one card | 50 | An alert lives days or weeks; this stops a runaway script. |
| Cards per farm | 200 open alerts, newest first | The same as the platform's alert list. The platform allows one live greenness alert per zone and one per weather kind, so only a farm with about 200 zones reaches it; the panel then says older alerts have no card. |
| Request body | 8 KB | Larger is refused. |
| Acres shown | two decimals under 10 acres, one from 10 up | So a market garden's bed is not rounded to nothing. |

## Decisions taken without the owner

1. **Whole-farm alerts show no amount.** The task says "acres in the alert's zone". Weather warnings have no zone. The farm's total acres include land that grows nothing, so multiplying them would overstate. To change it, edit `stake()` in `rules.mjs`.
2. **Only open alerts have a card.** When an alert is closed its ticks and notes stay in the database but are no longer shown, and nothing more can be added (the API answers 409).
3. **Notes are added, never edited or removed.** They are a record. A typing mistake is fixed with a second note.
4. **A tick keeps the first person and time.** Ticking again changes nothing. Clearing a tick asks first, because it removes who did it and when from the card; the audit log keeps it.
5. **The same person saving the same note twice in a row adds nothing.** This makes a double click or a retry harmless. Someone with no id (a staff token without a user id) is stored as nobody, and two such people cannot be told apart, so their notes always count (`isRepeat` in `rules.mjs`).
6. **Staff are shown as "Report.Farm staff", not by name.** Someone who has left the account is shown as "someone no longer in this account".
7. **The card does not repeat the alert.** The server sends no alert title or summary. The screen takes those from the platform's alert list and shows a card only beside an alert in that list. The server also decides on its own: only the six kinds the platform makes get a card, only when the customer may read `change-alerts` or `weather-alerts` (paused counts as readable), and ticks and notes on any other alert are refused with 404.
8. **Sources are shown on the card**, with a line that the universities have not reviewed the list.
9. **The figure is in US dollars only.**
10. **Alerts raised by other features get no card for now** (review finding). The server cannot check who may read them, and serving or writing them when their feature is switched off would break "off means refused". The cautious choice is no card until the kit can answer. To change it, add those kinds in `readableKinds()` in `feature.mjs`; they then get the general list.

## What was left out, and why

- **Cards for alerts raised by other features.** See decision 10 and "Needs from the platform".
- **A cost of waiting.** There is no honest way to work it out from what we store. Only "what is at stake" is shown.
- **An amount for whole-farm alerts.** See decision 1.
- **Cards for closed alerts**, and a history of them.
- **Editing or removing a note.**
- **Steps for particular crops, regions or growth stages.** The lists are general.
- **A step about spraying in wind, and steps about livestock in heat.** We found no page we had read that supports a general wording, so they were left out instead of being written from memory.
- **Emails or reminders about unticked steps.**
- **Action cards in reports.** Reports must not hold people's names or notes.

## Needs from the platform

- **Which alert kinds a customer may read.** `alerts.mjs` knows this for features' alerts (through each feature's `alertKinds`); the kit does not offer it. Until it does, alerts raised by other features get no card and writes on them are refused. With `readableAlertKinds(req, farmId)` in the kit (→ the categories this customer may read), `readableKinds()` in `feature.mjs` becomes one call and those alerts get the general list.
- **The screen uses `useAlerts` and `useAlertFeatures` from `components/farm/AlertList.tsx`**, so the card and the alert list share one request and refresh together. If that export changes, the panel must follow.

## Settings

None. No environment variables, no outside service at run time, no worker, no emails.

## Tests

Run on 2026-12-18, after the review fixes:

- `node --test tests/unit/action-cards.test.mjs`: which list an alert gets; which kinds get a card and which are always about a zone; the lists' own shape, including that no step names a product, rate or dose; what is at stake, including a zone alert whose zone was removed; reading a figure and a note; when a note is a repeat; a whole card. **35 of 35 pass.**
- `node scripts/dev/test.mjs --features action-cards tests/integration/action-cards.test.mjs`: a card per open alert; an alert from another feature gets no card and refuses ticks and notes; 200 cards at most with `more`; ticks, notes and figures with who and when; a viewer cannot change anything; another customer gets 404 on every route; off means refused and nothing stored; paused keeps reading working; bad input is refused; doing anything twice changes nothing; unknown people and missing figures stay missing; a removed zone is said to be removed; the migration runs twice and does not switch anything on; under the role the API uses (`farm_app`, no RLS bypass) another customer's tenant setting sees none of the three tables' rows. **31 of 31 pass.**
- `node scripts/dev/typecheck.mjs src/crm/features/action-cards`: no new type errors.

## Review (2026-12-18)

Fixed:

- A greenness alert whose zone was deleted was called a whole-farm alert. Now `zone_gone`, with its own words on the card and heading. Tested.
- Alerts raised by other features were served and accepted ticks and notes even when that feature was off. Now no card and 404. Tested.
- "Action cards are paused" showed while the catalogue loaded or failed. Now only when the catalogue says paused; buttons stay hidden until it says the cards may be changed, and a failure says so.
- "No open alerts" could show before the alerts were fetched, or when the plan has no alerts. Now "Loading…" until they answer, and a plain line when the plan has no alerts.
- The amount was called "the value of the land". Now "what is at stake in this zone by your own figure". "1 acres" is now "1 acre".
- Any 404 was explained as "this alert has been closed". Now only `alert_closed` says that; 404 says the alert or zone is no longer there.
- Dates followed the browser's language and had no year. Now US style, with the year when it is not this year.
- Cards stopped at 100 silently. Now 200 like the alert list, and `more` is said on screen. Tested.
- Notes from two people with no id were merged. Fixed in `isRepeat`. Unit-tested. (The reviewer's case, two posts by the dev `admin` persona, is one person with one id, so the second post is still a repeat; that is correct.)
- The notes and the migration comment said the API tests had never run. Updated.
- Row-level security is now shown to isolate rows under `farm_app`. (The reviewer's point that no test applies the policies was half right: every API request already runs as `farm_app` through `withTenantConn`, but no test showed it directly.)

## Not verified

- The screens have not been opened in a browser, at any width: the 390 px layout, the tick and clear confirmation, the value form, focus and keyboard use.
- No agronomist has read the lists. The university pages were read once while writing; the quotes were not re-checked.
- The universities' terms of use were not read.
- Audit-log entries were not inspected in the database.
- Whether the panel and the alert list stay in step after an alert is acknowledged or closed from the alert list depends on query invalidation across the two; not seen running.
- The over-size body case (a note body over 8 KB resets the connection rather than answering 413) is in the shared `readBody`, not this feature.

## To finish

1. Record the `tests` gate for `action-cards` on the control page (the migration deliberately does not).
2. Open the Overview tab of a farm with an open alert, as a manager and as a viewer, at phone width.
3. Have an agronomist read the lists in `checklists.mjs`.
4. When the kit can say which alert kinds a customer may read, let other features' alerts have a card (decision 10).

## Field visits (RF2, added 2026-12-23)

**State: built and tested, behind `FARM_RF2=1`, not switched on.** Owner's decision of 2026-12-23: field visits grow action cards instead of being a feature of their own, so they use the `action-cards` capability and add no catalogue row. Everything above works as before; with `FARM_RF2` off the feature adds no visit route at all (404) and the action cards' own four routes and tests are unchanged. Not seen in a browser.

Source: the RF2 board directive, "Notification and field loop" and the ScoutIQ row: "For each inspection save assigned, acknowledged, visited, verified finding, normal, unknown, action and recheck as separate fields with event times and reviewer. Preserve negative visits. [...] Randomly sample unflagged areas as well." and "Build persistent authenticated assignments, offline conflict handling, photo consent, inspection outcomes, due dates, release and revisit states."

### What it does

A "Field visits" panel on the farm's Overview tab, under the action cards.

- **A visit** is someone going to one zone of the farm to look. It may name an alert it is about (the alert must be on that zone, or about the whole farm, and of a kind the customer may read), and it may name an earlier visit it follows (a return visit).
- **Each part is its own field, with its own person and time:** given to (assigned, to a manager or owner of the account), seen by the person it was given to (acknowledged), visited, finding (**problem seen on the ground** `verified`, **nothing wrong found** `normal`, or **couldn't tell** `unknown`, with an optional note), what was done (action taken), look again by (recheck due day), and reviewed. Giving the visit to someone else, or releasing it, clears "seen by", because the new person has not seen it.
- **Order:** a finding or "what was done" needs the visit first; a review needs a finding; "seen by" needs someone it was given to, and only that person can record it.
- **Nothing is deleted.** A visit that found nothing is kept like any other. A correction records the new value with its own person and time; the audit log keeps what was there before (not the words of notes).
- **A random check of a quiet zone** ("sample" visit): see below.
- **Export:** a JSON file of the farm's visits for passing on.

### Routes

All under `/api/v1`, all behind `FARM_RF2=1`, all with capability `action-cards`.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/visits` | everyone in the account; still answers while paused | `{ visits, more, zones, limits, photos: 'not_collected' }`. Open visits first (no finding yet), then the soonest recheck, then the newest; at most 200. |
| `GET /farm/farms/:farmId/visits/people` | managers and owners | who a visit can be given to |
| `GET /farm/farms/:farmId/visits/export` | managers and owners (`reports`); still answers while paused | JSON for passing on (below) |
| `POST /farm/farms/:farmId/visits` | managers and owners | `{ client_id, zone_id, alert_id?, follows_id?, assign_to? }` |
| `POST /farm/farms/:farmId/visits/sample` | managers and owners | `{ client_id, assign_to? }` a random quiet zone |
| `PUT /farm/farms/:farmId/visits/:visitId/:step` | managers and owners | `{ version, ... }`; steps `assign {user_id or null}`, `acknowledge {at?}`, `visit {at?}`, `finding {finding, note?, at?}`, `action {text, at?}`, `recheck {due or null}`, `review {}` |

Viewers read and change nothing. Another customer gets 404 everywhere. Table: `farm.field_visit` (`655_feat_action-cards-visits.sql`).

### Offline and conflicts

- **`client_id`** is made by the device when the form opens. A visit sent twice (a retry, or sent again after coming back online) is stored once; the second answer is 200 with the same visit. A `client_id` already used on another farm is refused (409 `client_id_used`).
- **`version`** goes up by one with every change. A change names the version it was made from. If the visit has changed since, the answer is **409 `stale_version`** with the visit as it is now, and the screen reloads it and says so. Sending a change that is already what is stored is not a conflict: it answers 200 with `changed: false`, whatever version it names.
- **`at`** (for seen, visited, finding and what was done) is when it happened, as the device says, with a time zone. It may be up to one hour ahead of the server (clock drift) and up to 400 days old (entered late). Without it, the server's time is used. Assigning, the recheck day and the review always use the server's time.

### The random check of a quiet zone

A "quiet" zone has no open or acknowledged alert of any kind and no open visit (one with no finding yet) on a customer's real rows. One is picked at random so quiet zones are looked at too and missed problems can be counted.

**How the randomness is chosen and recorded:** the server draws 16 random bytes from the operating system's generator (`crypto.randomBytes`) as the seed. The quiet zones' ids are sorted; the chosen zone is number (seed read as a whole number) mod (how many quiet zones there were). The seed, the count and a SHA-256 of the sorted ids joined by commas are stored with the visit and shown, so anyone can redo the choice and see it was not picked by hand (`pickSample` in `visits-rules.mjs`; a unit test redoes it, and checks that every zone is picked about equally often). No quiet zone: 409 `no_unflagged_zone`.

**Not blind.** The RF2 directive asks to "blind assessors to scores on the evaluation subset". The visit shows no greenness score, but it does say it is a random check, so the person going knows the zone was quiet. Hiding that from the person going is a design decision left for the owner.

### The export

`GET .../visits/export` gives `{ farm, exported_at, count, more, leaves_out, visits }`, oldest first, at most 5,000. Each visit: its number in the file, the zone's name, kind, origin, stage, the times of each part, the finding word, whether a note and an action were recorded (not their words), the recheck day, the sample's seed, count and digest, and `follows` as the number of an earlier visit in the same file. **It leaves out** people's names and ids, notes, the words of what was done, and ids of visits, zones and alerts, because a file can be passed on. Each export is written to the audit log.

### What customers see

Rows carry `origin`: `observed`, `public_reference` or `simulated`. Visits made through the API are always `observed`. A customer sees and changes only `observed` rows; a demonstration account (`platform.demo_account`) sees all three, each labelled in words on the screen. Tested.

### Limits we chose

Starting points, not findings:

| What | Value | Why |
|---|---|---|
| Note on a finding | 1,000 characters | The same as a card note. |
| What was done | 500 characters | A line or two. |
| Visits on the page | 200, open first | The same as the cards. |
| Visits in one export | 5,000 | More than a season's visits on a large farm. |
| Visits kept per farm | 20,000 | Stops a runaway script. |
| Device time ahead of the server | 1 hour | Clock drift on phones. |
| Device time in the past | 400 days | About a season and a half offline or entered late. |
| Recheck day | from yesterday to a year ahead | The farm's day can be behind the server's. |
| Request body | 8 KB | Larger is refused. |

### Left out, and why

- **Photos.** They need the farm's agreement to pictures (the data agreement does not cover them yet) and a storage design. The answer says `photos: 'not_collected'` and the panel says photos can't be added yet.
- **Capture of application depth, meter reading, weather, intervention and competing causes** (RF2 directive). Not asked for in this package; "what was done" and the note hold free words for now.
- **Feeding de-identified visit summaries into the discovery ledger**, with prediction lock and correction history (RF2 directive). The export is the first step; the ledger is outside this app.
- **Blinding** (see above).
- **Notifications or reminders** when a visit is given or a recheck is due. RF2 notifications are review-only drafts and belong to `review-drafts`.
- **Offline storage on the device.** The server handles the conflicts; the screen does not yet keep changes while offline.
- **Changing the catalogue wording of action cards** to mention visits. It stays as it is until visits are switched on for customers, so nobody is told about something they cannot use.

### Needs from the platform

- **`farm_app` cannot read `platform.demo_account`.** `visibleOrigins()` fails inside `withTenantConn` with "permission denied". Like `field-watch` and `farm-instruments`, visits ask through the pool (`q`) with the signed-in request's tenant id, before the transaction opens. A `GRANT SELECT ON platform.demo_account TO farm_app` would let it run in the tenant connection.
- **The migration's name binds it to a feature called `action-cards-visits`**, as the RF2 contract fixes it. Tests of action cards alone (`--features action-cards`) therefore leave the visits table out; the visits tests use `--features action-cards,action-cards-visits`. Named `655_feat_action-cards__visits.sql` it would go with action cards.
- **The capability check comes before the RF2 flag.** With `FARM_RF2` off no visit route exists, so the answer is 404. (Were routes registered while off, a switched-off capability would answer 403 before the handler's own 404.)
- **The screen cannot tell whether `FARM_RF2` is on.** With it off and action cards on, the "Field visits" panel shows and says visits are not available on this farm yet. A flag the screens can read would let it hide.

### Tests

- `node --test tests/unit/visits.test.mjs`: reading every step's body (versions, times with zones, clock drift, recheck days, findings, notes, actions); what may be recorded when; when a change is the same again; the columns each step writes; stages; the random sample (redone from the seed, order and duplicates do not matter, every zone about equally likely); what the page shows (people unnamed when gone, staff unnamed); the export leaves out names, ids, notes and action words; ranking; with `FARM_RF2` off no visit route exists and every handler answers 404 without touching the database. **20 of 20 pass.**
- `node scripts/dev/test.mjs --features action-cards,action-cards-visits tests/integration/action-cards-visits.test.mjs`: making visits (empty parts stay empty; sent twice stored once, also at the same moment; a client id from another farm refused); from an alert (another zone, an unreadable kind, an unknown alert refused); return visits; every part with its own person and time through to reviewed, and a negative visit kept; the same change again changes nothing even with an old version; a stale version answers 409 with the current visit; order rules; only the assignee acknowledges; reassigning or releasing clears it; only managers and owners of this account can be given visits; someone who left stays unnamed; a removed zone leaves the visit; the random sample picks only quiet zones and can be redone from what is stored, is idempotent, and answers 409 when no zone is quiet; the export leaves out names, notes, action words and ids, and only managers and owners get it; a viewer changes nothing; another customer gets 404 on every route, both ways; switched off refuses everything; paused keeps reading and exporting; bad input refused and nothing stored; a customer sees observed rows only and cannot change others, a demo account sees all three; simulated visits do not make a zone busy for the sample; the migration runs twice, has row-level security, and under `farm_app` another customer sees nothing. **27 of 27 pass.**
- The original `tests/unit/action-cards.test.mjs` (35 of 35) and `tests/integration/action-cards.test.mjs` (31 of 31, without `FARM_RF2`) still pass.
- `node scripts/dev/typecheck.mjs src/crm/features/action-cards`: no new type errors.

### Not verified

- The panel has not been opened in a browser, at any width, as any role.
- The device's own clock and time zone on a phone in the field.
- Audit entries other than `farm.visit.finding`, `farm.visit.created` and `farm.visit.exported` were not read back in the tests.
