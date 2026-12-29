# Regional trends (regional-intel)

Built 2026-12-29 for RF2 (board row 12: "Opt-in crop-stage cohorts, event coverage and response percentiles. Irrigation districts and cooperatives receive aggregate trends and uncertainty, with small and dominant contributors suppressed."). Catalogue capability: `regional-intel`, named "Regional trends" for customers (added as "Regional intelligence" in 650, renamed in `692_quick_fixes.sql`; the id is unchanged). Behind `FARM_RF2=1`.

**State: built and tested, not switched on. The wording farms say yes to is approved (version `r1`, owner, 2026-12-29).** Migration `684_feat_regional-intel.sql` marks the row built; its state stays `planned`. `694_feature_decisions.sql` takes "the wording is a draft" out of the catalogue limits.

## What it does

Two sides.

- **A farm** (any account): on the farm's Overview tab, a "Regional trends" panel lets an owner say yes to adding the farm to regional trends, or stop. It is off until an owner says yes. The panel shows where the yes stands, the words, and the farm's own numbers that are being added.
- **An organization** (a county office, irrigation district or cooperative account): staff give the account one or more areas. A "Regional trends" page (top-bar link, shown only to accounts that have areas) shows, for each area, groups of farms by measure, crop and growth stage, month by month: a rough count of farms, the middle value, and the range the middle half of farms fall in. Nothing about any single farm, zone or customer.

## How it relates to regional outlook

`regional-outlook` (`scan.regional`, 465) is a different thing and is not changed or reused. It shows a **buyer** public drought maps and NOAA's outlook over the buyer's **own sourcing regions**, from public sources, with no farm data at all. Regional trends is made **from farms' own numbers**, only of farms that said yes, and is shown to **other organizations**. They share no table and no code. A sourcing region (`farm.sourcing_region`) belongs to a buyer and describes where it buys; an area here (`farm.regional_area`) is the permission for one organization to see trends inside it. Joining the two would have meant a buyer's sourcing regions doubling as a permission to see other customers' farms, which they were never meant to be.

## Saying yes (the opt-in)

- **Its own yes, separate from the data agreement.** The approved data agreement (farm-consent v1) says "We do not show them to other customers". Regional trends are shown to other organizations, so they are never treated as covered by it. A farm's yes is its own row in `farm.regional_share`, to its own words (`agreement.mjs`).
- **And the data agreement too, for records.** Greenness comes from public satellite pictures and needs only this yes. The three measures made from the farm's own meter and probe records also need the data agreement to its current words. If the data agreement is withdrawn, those three are left out of every result at once (the database function checks it when it adds up) and deleted from the farm at the worker's next run.
- **Off by default.** No row means no. Nothing is added for a farm that has not said yes.
- **Only from the moment of yes onward.** Readings and waterings before the yes are not used, even in the same month.
- **Who.** Only an owner of the account, signed in as a person, can say yes (staff and tokens with no person get 403 `owner_must_agree`). Owners and Report.Farm staff can stop it (staff for a farmer who asks). The yes must name the version of the words shown (`not_the_current_version` otherwise).
- **Stopping works whatever the switch or plan says.** The `DELETE` route has no capability, like farm-consent's, so the platform lets only owners and staff through. It removes every number the farm added in the same transaction, so from that moment the farm is in no result worked out for anyone. Results an organization already looked at cannot be taken back; the words say so.
- **A draft yes never becomes a real yes.** The draft was version `r1-draft`; the owner approved the same words on 2026-12-29 as version `r1` with `draft: false`. Only a yes to the current version counts, so any yes given to the draft (only possible while testing: the capability was off) reads as "outdated", is left out when adding up, and the farm's numbers made under it are swept away by the worker. The owner has to say yes again, to `r1`. Integration tests check each of these with a real `r1-draft` row.
- Every yes and stop is in the audit log (`farm.regional_share.given`, `farm.regional_share.revoked`, the stop with how many numbers were removed).

### The words, version r1 (approved)

**Approved by the owner as written, 2026-12-29** (the words of draft `r1-draft`, unchanged). The same words are in `app/api/v1/farm/features/regional-intel/agreement.mjs` (`draft: false`, so the screen no longer says "Draft wording: not approved yet"). A unit test fails if the two differ. Changing their meaning needs a new version.

> **Adding this farm to regional trends**
>
> This is separate from your data agreement. It is about one thing: adding numbers from this farm into trends for a whole area, such as a county, an irrigation district or a cooperative. Report.Farm shows those trends to other organizations that pay for this view, such as irrigation districts and cooperatives.
>
> If you say yes, each month we work out a few numbers for each crop and growth stage you have set for this farm's zones: how green the crop looked in satellite pictures and, if you have also given the data agreement and brought in meter and probe records, how many waterings your probes could check, how many of those showed the soil getting wetter, and how many inches of water you applied where you have checked the wetted area. We add them to the same numbers from other farms in the area.
>
> Other organizations see only results for groups of farms: the middle value, the range the middle half of farms fall in, and a rough count such as "10 to 19 farms". They never see your farm's name, where it is, its own numbers, or which farms are in a group. We show a group only when it has at least 5 farms from at least 3 different customers, and no one customer has more than half of its farms or more than half of its acres. Numbers are rounded.
>
> Only readings from the moment you say yes onward are used. You can stop at any time on this page. When you stop, we remove this farm's numbers straight away, and the farm is left out of every result worked out from then on. Results other organizations looked at before you stopped cannot be taken back from them.
>
> Only an owner of the account can say yes or stop. Report.Farm staff can stop it for you if you ask. We keep a record of who said yes or stopped, and when.

**Points the owner looked at while reviewing** (decided 2026-12-29: the words are approved as written):

- "that pay for this view": since 691 (owner, 2026-12-29) `regional-intel` is in every draft plan, so every paying plan has it. Say it differently if that changes.
- The words promise the thresholds. Raising them later is fine; lowering them would need new words and a new version.
- The data agreement v1 already lists "add them into totals for a whole region, where no single farm can be picked out" as use four, and promises "Regional totals leave out any group too small to hide a single farm". This feature keeps that promise, and asks for its own yes as well because v1 also says the records are not shown to other customers. The owner may want to reword v1's fourth use to point here.
- Whether the farm should be told **which** organizations see trends that include it. **Decided 2026-12-29: no.** Farms are not told; this is how it already works, and it stays so. Naming them would show one customer's name to another.
- No lawyer has read the words.

## Cohorts and measures

A group ("cell") is one **area**, one **month**, one **crop**, one **growth stage** and one **measure**.

- **Area:** an outline staff give an organization's account (`farm.regional_area`, kind `county`, `district` or `cooperative`). A farm is in it when the middle of the farm (its outline's centre, or its zones' when it has no outline) lies inside. A farm on the edge counts for the side its middle is on.
- **Month:** the farm's own calendar month, in its time zone. The last 12 are shown.
- **Crop and growth stage:** what the grower chose for each zone in irrigation planning (`farm.irrigation_zone`): one of the four FAO-56 stages, shown as "Just planted", "Growing", "Full cover", "Ripening". A zone with no crop and stage set adds nothing. The stage stored is the current one, so a month's group is the stage the grower had set when the worker last ran in that month; once the month is over its numbers are not worked out again.
- **Each farm counts once per group.** A farm with several zones of the same crop and stage gives one number, so a large farm does not weigh more than a small one in the quartiles.

| Measure | A farm's own number | From | Least behind it |
|---|---|---|---|
| Greenness (`greenness`) | Each zone's middle clear reading in the month, then the middle of its zones' | crop health readings (`farm.observation`, `ndvi`), checked by `checkSeries` as field-watch counts them: status `ok`, value from -1 to 1 | 1 clear reading |
| Waterings the probes could check (`event_coverage`) | Of the farm's waterings in the month, the share that could be judged: rain-free (rain recorded as exactly 0), no other watering inside the period, and at least one depth with exactly three probes each with a rise | `farm.irrigation_window` (`kind = 'event'`, `origin = 'observed'`) and its probes | 3 waterings |
| Waterings with a probe response (`probe_response`) | Of the judged waterings, the share where at least one judged depth responded under the kit's majority rule: at least 2 of 3 probes rose by 0.003 or more | as above; the rule is response-iq's `majority`, copied (features may not import each other) | 3 judged waterings |
| Water applied (`water_in`) | Litres the zones' meters delivered in the month (since the yes), over the wetted area someone checked, in inches | `farm.instrument_reading` (meters), `farm.water_wetted_area`; the interval rules are water-iq's, copied | 1 zone with a checked wetted area and a known delivery |

- **Nothing is invented.** No number means no row. A meter interval that could not be read makes that zone's delivery unknown and the zone is left out; it is never counted as part of the whole. A month with no clear greenness reading gives no greenness number, not zero. A known zero delivery is zero inches.
- **"Event coverage" and "response percentiles"** (the board's words) are the second and third measures. The quartiles of each are what the organization sees.
- **Only observed records.** Rows with origin `public_reference` or `simulated` are never read. Farms of demonstration accounts (`platform.demo_account`) and public reference farms (`farm.public_reference`) never take part, so no simulated or borrowed number reaches a real group.
- **Inches need a checked wetted area**, as the RF2 board says for WaterIQ ("Show applied mm only with verified wetted area"). A meter measures what passed it, not where the water went.
- The probe thresholds (0.003, three probes) are the kit's provisional triage settings, as in response-iq.

## Disclosure control

A group is shown only when all of these hold. Otherwise it is **not listed at all**, so its existence is not shown either.

| Rule | Value | Why |
|---|---|---|
| Farms in the group | at least 5 | A common minimum cell size in published statistics. With 3, any one farm that knows its own number and the middle value has learned a great deal about the other two; 5 leaves each contributor among at least four others. |
| Separate customers (accounts) | at least 3 | So no one account, and no two comparing notes, can take their own farms away and be left with one other customer's. A buyer's account with many supplier farms counts as one customer, the strict reading. |
| Largest customer's share of the group's farms | at most half | Dominance: a group that is mostly one customer describes that customer. |
| Largest customer's share of the group's acres | at most half | The same, by size: one large operation should not be most of a district's figure. |
| Values | rounded: greenness to 0.02, shares to 5 points, inches to 0.1 | So a small change between months, or one farm arriving or leaving, does not show as an exact difference. |
| Count | a band: 5 to 9, 10 to 19, 20 to 49, 50 or more | An exact count would let two months, or two areas, be subtracted to see one farm come or go. |
| What is published | three quartiles (25th, 50th, 75th percentile), never a total, a mean, a minimum or a maximum | Totals and means add up, so overlapping groups (two areas, or this month and last) could be subtracted to recover a farm. Quartiles do not add up. The minimum and maximum are a single farm's own number. |

All thresholds are starting points of ours, written as constants in the SQL function (they cannot be passed in) and mirrored in `rules.mjs`; a unit test fails if the two differ. The data agreement leaves the minimum group size to the owner; these words promise at least these. **Uncertainty** is shown by the count band and the spread (the middle half of farms), and the page says that the farms in a group can change from month to month, so a change in the middle value may be a change of farms.

**Residual risks, said plainly:**

- With an odd number of farms, the middle value is one farm's own number (rounded); with 5 farms, so are the 25th and 75th percentiles. Nobody can tell whose. Raising the minimum to 10 would remove most of this and hide many more groups; it is the owner's choice.
- An organization that is also a contributor knows its own farms' numbers, which narrows what the others could be. The 3-customer and half-share rules are what limit this.
- Areas are drawn by staff only. Two heavily overlapping areas for the same account would let groups be compared; with quartiles and bands that shows little, but staff should not give one account near-duplicate areas. Nothing checks it.
- Results are worked out when asked for, so an organization that looks very often could see the moment a farm stops (a group falls below 5 and disappears). It learns that a farm stopped, not which.

## How the numbers cross accounts safely (row security)

Every table has the standard `tenant_iso` policy, and the platform adds `supplier_scope` to the two with a `farm_id`.

1. **A farm's numbers are made inside its own account.** The worker lists the farms that said yes (ids only, on the platform's connection, the way `farmsWith` does), then for each farm opens a transaction as **that** account (`withTenantConn({ tenant: { id } })`, role `farm_app`), so row security limits every read to that account. It writes the farm's numbers back into the same account (`farm.regional_contribution`). The farm's own people can read them on the farm page; nobody else can.
2. **One function reads across accounts: `farm.regional_intel_cells(area, share_version, consent_version, months)`** (684). It is `SECURITY DEFINER`, owned by the migration role, so it can see every account's numbers. It:
   - answers only for the account in `rwr.tenant_id` (set by `withTenantConn`), and only for an area that account holds; any other area returns nothing, and no account at all is an error;
   - rechecks, when adding up, that each farm's yes is live and to the current words, that its data agreement is live for the record measures, that the farm is active, its account open, not a demonstration account and not a public reference farm, and that its middle is inside the area;
   - returns only `period, crop, stage, metric, farms (band), low, middle, high`: no column could carry a farm, a zone, an account, a name or an exact count;
   - drops every group that fails the rule before returning;
   - has its thresholds as constants, a pinned `search_path`, and `EXECUTE` for `farm_app` only (revoked from PUBLIC).
3. **Areas are a permission only staff give.** Customer transactions cannot write `farm.regional_area` (684 revokes it from `farm_app`); staff routes write it on the platform's connection. An account without an area sees nothing, whatever its plan.
4. **The organization's page reads through the function only**, inside its own `withTenantConn`. People limited to one supplier's farms are refused (403 `whole_account_only`): this is not about the account's farms, and the cautious choice grants them nothing more.

If the migration role were ever not the tables' owner (and so bound by their policies), the function would see only the asking account's own rows and show less, never more.

**Tests that nothing farm-level crosses accounts** (integration, `tests/integration/regional-intel.test.mjs`): the organization, as `farm_app`, sees none of the contributors' rows in `farm.regional_contribution` or `farm.regional_share`, and a contributor sees only its own; the function returns nothing for another account's area and refuses with no account set; the page's answer contains no contributor farm id, account id or farm name and no unrounded value; the function's results match `cellOf()` computed by hand on the same rows; groups at each boundary (4 farms, 2 customers, a customer with 3 of 5 farms, a customer with most acres) are not listed; stopping removes a farm at once; a withdrawn data agreement removes the record measures at once; demonstration and public reference farms never count; the function is `SECURITY DEFINER` with a pinned `search_path` and no PUBLIC execute right; every table has `tenant_iso`.

## Routes

All under `/api/v1`. With `FARM_RF2` not `1`, the feature adds no routes and no worker, so every one answers 404.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/regional-share` | everyone in the account; still answers while paused | `{ state, current_version, live, history, data_agreement, adds, agreement_text, rule }`. `state` is `given`, `outdated` or `not_given`. `adds` is the farm's own numbers for the last 12 months. |
| `POST /farm/farms/:farmId/regional-share` | owners, as a person | `{ "version": "r1" }`. Saying it again changes nothing. Over an older version, the older one is stopped (and its numbers removed) in the same step. |
| `DELETE /farm/farms/:farmId/regional-share` | owners and staff; no capability | Stops, and removes the farm's numbers. Again changes nothing. |
| `GET /farm/regional-intel` | everyone in the account except people limited to one supplier; reading | `{ areas: [{ id, name, kind, acres, created_at }], rule }` |
| `GET /farm/regional-intel/areas/:areaId` | as above | `{ area, groups: [{ metric, crop, crop_name, stage, stage_name, months: [{ month, farms, low, middle, high }] }], rule, wording_draft }`, months newest first. Another account's area is 404. |
| `GET /farm/regional-intel/accounts/:accountId/areas` | staff | the account's areas |
| `POST /farm/regional-intel/accounts/:accountId/areas` | staff | `{ name, kind: county\|district\|cooperative, outline: GeoJSON Polygon or MultiPolygon }`. At most 50 areas an account, 5,000 points an outline, from 640 acres (one square mile) to 50,000 square miles, valid shapes only. |
| `DELETE /farm/regional-intel/accounts/:accountId/areas/:areaId` | staff | removes it |

Staff changes are in the audit log under the account they are about (`farm.regional_area.created`, `farm.regional_area.removed`).

## Worker

`contribute`, every 6 hours where `SCAN_WORKER=1`. It first removes numbers made under a yes that is withdrawn or to older words (whoever's they are: it only deletes), then refreshes this month's numbers for every farm whose live yes is to the current words and whose customer may use `regional-intel` now (`platform.access` = `ok`: switched on and in the plan). Off or paused, nothing new is made. Each farm is its own transaction; one failing does not stop the rest. A number that did not change is not written again, so running twice changes nothing. A run and a stop take the same per-farm lock, so a run cannot put back numbers a stop has just removed.

## Screens

- `app/src/crm/features/regional-intel/SharePanel.tsx`: the farm's Overview tab, "Regional trends". Shown only when the capability is usable (or paused, to read). Owners see "Yes, add this farm" and "Stop adding this farm" (which asks first, on the page). Says plainly when the data agreement is missing, so only greenness can be added. "What this farm adds" shows the first 10 numbers, newest first, with one "Show all" button (the owner's 10-first rule).
- `…/TrendsPage.tsx`: `/operations.html?view=regional-intel`, top-bar link "Regional trends", hidden unless the capability is usable, the person sees the whole account, and the account has at least one area (asked once per page load). Areas are listed by name and the first opens. One table per measure, crop and stage: month, farms, middle, middle half; each measure shows its first 10 crops and stages with "Show all".
- `…/words.ts`: the measure names and number formats (pure).

## Settings

`FARM_RF2=1` turns the routes and the worker on. `SCAN_WORKER=1` runs the worker. No outside service, no emails, no credits.

## Left out, and why

- **A staff screen for areas.** Staff use the API. Drawing an outline needs a map editor; the routes are there.
- **Outlines for counties and districts.** Nothing in the app holds public county or district boundaries, and adding an outside source was not asked for. Staff paste the outline (for example from the district's own map, or the Census Bureau's county files).
- **Telling a farm which organizations see trends that include it.** The owner decided not to (2026-12-29). See "Points the owner looked at".
- **Months before a farm said yes, and past months worked out again.** A month's numbers are the last made during that month; data arriving after the month ends is not added.
- **Alerts, emails, a report kind, a download.** Not asked for.
- **Trends in words** ("greener than last month"). The page shows the months side by side and says the farms can differ between months; a sentence comparing two different groups of farms would claim more than the numbers show.

## Needs from the platform and the owner

- **Plans.** Decided 2026-12-29: `regional-intel` is in every draft plan (Free trial, Basic, Pro, Business, Buyer; `691_catalogue_tweaks.sql`), so any farm can say yes. The organization's page is still limited by the area permission, which only staff give. The plans are drafts: nothing is charged until the owner approves them.
- **The screen cannot tell whether `FARM_RF2` is on** (as farm-consent notes). With the flag off and the capability on, the farm panel says the feature is not available here.
- **The words are approved** (`r1`, 2026-12-29). The capability is still not switched on: that is a separate decision.
- **A run on real farms**, with real areas, before switching on.

## Files

- `app/api/v1/farm/features/regional-intel/feature.mjs`: routes and the worker.
- `…/contribute.mjs`: one farm's numbers, made inside its own account; the worker's pass.
- `…/rules.mjs`: every decision, pure.
- `…/agreement.mjs`: the approved words (`r1`).
- `app/api/v1/db/sql/684_feat_regional-intel.sql`: the three tables, the function, the catalogue row.
- `app/src/crm/features/regional-intel/`: `index.tsx`, `SharePanel.tsx`, `TrendsPage.tsx`, `words.ts`.
- `app/tests/unit/regional-intel.test.mjs`, `app/tests/integration/regional-intel.test.mjs`.

## Tests

- `node --test tests/unit/regional-intel.test.mjs`
- `node scripts/dev/test.mjs --features regional-intel,irrigation-planning,farm-instruments,water-iq,farm-consent tests/integration/regional-intel.test.mjs` (the file sets `FARM_RF2=1`; the other features are there for their tables).
- `node scripts/dev/typecheck.mjs src/crm/features/regional-intel`

### Test results (2026-12-29)

- Unit: **32 of 32 pass**. The rule at each boundary and its rounding and bands; that the SQL holds the same thresholds, steps and bands and returns only group columns; each farm number (greenness from clear readings only, the watering rule with rain, overlap, missing rain and probe counts, meters with resets and failed readings, inches only over a checked wetted area); the yes and its words (a draft, its own version, the same in code and notes, stating the rule with the code's numbers); staff area input; FARM_RF2 off meaning no routes, no worker, and 404 without the database.
- Integration (throwaway database): **45 of 45 pass**. Covers everything under "How the numbers cross accounts safely", plus: another customer gets 404 on every farm route both ways; managers and viewers cannot say yes or stop; staff cannot say yes and can stop; off refuses reading and the yes, makes nothing, and stopping still works; paused keeps reading and makes nothing new; not in the plan is refused and the farm is not added; bad input refused; two yeses at once make one row; running twice writes nothing new; missing data stays missing; readings before the yes are not used; only staff manage areas, at most 50; the migration runs twice and never sets state.
- The shared feature sweeps (`features-loader`, `long-lists-render`, `copy-pages`, `join-screens`, `list-forms-kept`, `data-export-routes`): 193 of 193 pass.
- Type-check of the screens: no new errors.
- **Browser** (Edge, the worktree's own API on a throwaway database and its own vite, signed in with locally made tokens, made-up test rows): the trends page at 1280 and 390 px with four measures, count bands, a one-customer group not listed and no farm name anywhere; the area chooser; the top-bar link shown for an account with areas and hidden for one without (asked once per page load), whose page says no areas are set up; the farm panel marked as a draft, the note that only greenness is added without the data agreement, the first 10 numbers with "Show all", stopping after asking on the page, and the viewer's view with no buttons at 390 px. No page scrolls sideways at 390 px.

## Not verified

- **Real farms and real areas.** Every number in the tests and screenshots is made up, in throwaway databases. No real farm has said yes and no real area exists.
- **The thresholds against a real attack.** The rule follows common practice for published statistics; nobody has tried to recover a farm from real groups. The residual risks above are reasoned, not measured.
- **Speed** with many farms and areas. The function adds up on every page view; it was not timed on more than a few dozen farms.
- **The stage a grower sets changing during a month** beyond the unit test: a farm moves to its new group at the next run and its old row for that month is removed.
- **Time zones near month ends**: the farm's month is its own time zone; the 12-month window uses the database's clock. At a month boundary the window can be a day off.
- **A lawyer's reading of the words.**
