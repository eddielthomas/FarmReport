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
