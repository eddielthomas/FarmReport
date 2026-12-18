# Partner shelf

Built 2026-12-18 and finished after review the same day, not switched on. Catalogue id `partner-shelf`. It depends on nothing, and uses other features' facts only for customers who can read those features.

## What it does

- **Staff keep a list of offers.** An offer is a name, a one-line description, an https link, whether it is a paid placement, and rules for which farms it fits. The page is `/operations.html?view=partner-shelf`, for staff (`platform:admin`) only, with a link in the top bar. Staff can fill the list before the shelf is switched on.
- **The list starts empty.** No company or product ships with the code: there are no agreements with anyone. `docs/growth/data/partners.json` is background reading and nothing reads it.
- **Customers see offers that fit one of their farms**, on the start page, each with why it was shown and the words "Paid placement" when it is one. The panel appears only when something fits. At most three are shown.
- **Opening a link adds one to a count for staff.** Nothing else is recorded.

## What a partner learns about a customer

Nothing from us.

- The server never contacts a partner. A customer's facts are read only to choose what to show to that same customer.
- The link is exactly what staff entered. Nothing about the customer, the farm or the reason is added to it.
- Links open in a new tab with `rel="noopener noreferrer"` and `referrerpolicy="no-referrer"`, so the partner's site is not told which page the visit came from.
- When a customer opens a link, the partner's website sees a visit like any other (an internet address and a browser). That is the customer's own visit and we cannot hide it.
- The count has no column for a customer, a person or a farm (`platform.partner_offer_click`: offer, day, number). The click is not written to the audit log either. Staff changes to the list are.

One thing staff should know: if an offer's rules fit only one customer, a count on that offer is that customer's clicks. Staff can see farms anyway, but do not hand a partner a count for an offer that narrow.

## The rules, and how each fact is found

An offer has one or more rules. **A farm must meet every rule the offer has; within a rule, any one entry is enough.** An offer with no rules is refused, so nothing is ever shown without a reason. A fact we do not have never meets a rule: the offer is simply not shown.

| Rule | Met when | Where the fact comes from |
|---|---|---|
| Crop in a list | One of the crops the customer listed for the farm is in the list. Capitals and a final "s" are ignored ("Soybeans" meets "soybean"). | `farm.farm_profile.crops`, typed by the customer at setup. Not the USDA crop history. |
| A live alert of a kind | The farm has an alert of that kind that is open or acknowledged. Kinds: drop in greenness, greenness below its minimum, frost, heat, wind, heavy rain. | `farm.alert`. Used only if the customer can read the feature that made the alert (`change-alerts` or `weather-alerts`) **on that farm**. |
| Soil drainage class | The ticked classes together cover at least a quarter of **one** field. | The stored land profile (USDA soil survey, see `docs/12`, "Soil and land profile"). Used only if the customer can read `land-profile` on that farm. United States only. |
| US state | The middle of the farm is inside the state's outline. | The farm's middle from `farmOf` (rounded to 0.01 degree) and a state map kept in this folder (see "Outside sources"). |

Whether a customer can read a feature is asked farm by farm, because a feature in testing can be opened for one farm of a customer and not the others.

The reason shown to the customer is one sentence per rule, for example: "Your crop list for Home Farm includes corn. Home Farm is in Iowa." The crop sentence is worded so it reads right for crops with plural names ("includes grapes"). The soil sentence carries its number and source: "The USDA soil survey maps about 30% of a field on Home Farm as poorly drained." The percentage is the share of that field the survey maps in the ticked classes, summed and rounded to a whole percent; with several fields, the one with the largest share is named.

**Order.** Offers that fit are shown in the order staff added them, and nothing else moves one up: **not being paid, and not having more rules.** (An earlier version put the offer with the most rules first. Staff write the rules, so a paid offer given an extra rule that always holds, such as every state, would have climbed above a closer free one. Plain list order cannot be gamed that way, and the staff page says customers see offers in the order of the list.) If an offer fits several farms, the reasons are from the oldest farm it fits.

**The count.** One per opening of a link, per offer, per day; the staff page shows the total and the last 30 days. The browser sends at most one per offer for each visit to the start page. It is a count of openings, not of people: the same person coming back is counted again, because nothing is kept that could tell. Staff accounts are not counted. A click is counted only for an offer the caller is shown right now (one of the first three that fit); any other id answers 404, including an offer that fits but is past the first three. **When staff change an offer's link, its count is deleted in the same statement** and starts again from zero, so openings of the old link are never shown against a new one; changing anything else keeps the count. The staff page says so on the form and after saving.

## What it cannot tell

- It does not know what a farm needs. It matches simple rules. An offer is not advice, and nobody has checked that a product suits the land. The panel says so.
- The count can be raised by anyone who is shown the offer, by reloading and clicking. **Do not bill a partner by it without more checks.**
- State: the farm's middle decides, so a farm across a state line gets one state. The map is simplified, so a farm whose middle is within about a mile of a state line can be placed in the neighbouring state (see below). If two outlines both claim the point, the state is treated as unknown.
- **Names and descriptions** may not hold characters that hide or reverse text: control characters (including C1), zero-width marks, soft hyphens, line and paragraph separators, byte-order marks, and the bidirectional overrides and isolates (`HIDDEN` in `rules.mjs`). Ordinary letters, accents, punctuation and right-to-left scripts are kept.
- Crops are what the customer typed. "potato" and "potatoes" are different to it: staff enter both.
- Alert kinds are a fixed list of the six the platform makes today. A feature that adds its own alert kinds is not offered as a rule until it is added to `ALERT_KINDS` in `rules.mjs`.

## Outside sources

Nothing is fetched while the product runs. One public file is kept in the code:

**State outlines:** `app/api/v1/farm/features/partner-shelf/us-states.json`. U.S. Census Bureau, TIGERweb "States" layer, January 1, 2026 vintage (50 states, the District of Columbia and five territories), fetched once on 2026-12-18 from
<https://tigerweb.geo.census.gov/arcgis/rest/services/TIGERweb/State_County/MapServer/0> with the service's own simplification set to 0.01 degree, coordinates kept to two decimals. Nothing about the project was sent.

Terms, from the Census Bureau's 2026 TIGER/Line technical documentation, chapter 1
(<https://www2.census.gov/geo/pdfs/maps-data/data/tiger/tgrshp2026/TGRSHP2026_TechDoc_Ch1.pdf>):

> "Copyright protection is not available for any work of the United States Government (Title 17 U.S.C., Section 105). Thus, you are free to reproduce census materials as you see fit. We would ask, however, that you cite the Census Bureau as the source."

> "No warranty, expressed or implied, is made with regard to the accuracy of the data in the TIGER/Line Shapefiles ... The boundary information in the TIGER/Line Shapefiles is for statistical data collection and tabulation purposes only. Their depiction and designation for statistical purposes does not constitute a determination of jurisdictional authority or rights of ownership or entitlement and are not legal land descriptions."

> "TIGER/Line® is a registered trademark of the Census Bureau. TIGER/Line cannot be used as or within the proprietary product names of any commercial product ..."

Commercial use is allowed. Two cautions: that chapter is written for the TIGER/Line Shapefiles, and the file here came from TIGERweb, which serves the same Census boundaries but has no terms page of its own; and the Bureau asks to be cited. This page is the citation; if state is ever shown on a public page, cite the Census Bureau there. To swap the source, replace the file: `rules.mjs` only needs `{ code, name, rings }` for each state.

**How good the state map is.** The simplification allows about 1.1 km of movement in a line and the farm's middle is rounded by up to about 0.6 km, so by design a farm's middle within about a mile of a state line can land next door. As a check, 300,000 points on the same 0.01 degree grid across the lower 48 were looked up in this file and in the same layer simplified half as much (0.005 degree, three decimals): of 175,759 points inside a state, 398 (0.23%) came out in a different state, every one within 0.25 km of the finer line, and 341 came out as unknown. That compares two simplified maps with each other. It was not checked against surveyed state lines or against real farms. Outlines include coastal and Great Lakes water, which does not matter for farms.

## Thresholds, and where they came from

All are our own starting points, in `LIMITS` and `DRAINAGE_MIN_SHARE` at the top of `rules.mjs`. None was tested with customers.

| Value | Why this value |
|---|---|
| A quarter of one field for a soil rule | Our choice. Low enough that a wet corner counts, high enough that a sliver on the survey's edge does not. No agronomic source. |
| Three offers shown at once | Our choice, to keep adverts from crowding the start page. |
| 25 farms looked at per customer, oldest first | Keeps the start page fast. A customer with more farms can miss an offer that fits only a later farm. |
| 200 offers in the list | A size nobody should need; it bounds the work per page view. |
| Name 80, description 160, link 500 characters; 60 entries per rule | Lengths that fit the panel at 390 px. |
| Count window of 30 days | A month is how such placements are usually reported. |

## Decisions taken without the owner

Each is the cautious choice and is one line to change.

1. **Paused means customers see nothing.** A reviewer pointed out that `docs/14` asks that "paused keeps reading working", and that this is a choice for the owner. It is kept until the owner says otherwise, because what is "read" here is an advert, not the customer's own history. The customer route and panel are not marked `reading`. Showing an advert is this feature's work, and a customer has no history here to keep readable. Staff keep the list and counts in every state. To change: `reading: true` on the GET route in `feature.mjs` and on the panel in `index.tsx`.
2. **Paid placements are labelled and never ranked higher; offers keep the order staff added them.** To change: `pick()` in `rules.mjs`.
3. **Every offer needs at least one rule.** There is no "show to everyone".
4. **Viewers see offers and their clicks count.** A click changes nothing of the customer's. Viewers cannot touch the list.
5. **The panel says nothing when it cannot load.** The task asks for a panel that appears only when something fits, so a failure shows no card instead of an error about adverts. The staff page shows loading, failure and empty in words.
6. **Facts a customer cannot read are not used.** An offer is not shown because of soil or an alert the customer's plan does not let them see.
7. **Links:** https only, no sign-in details, no port, no bare IP address or machine name. Stored exactly as tidied by the URL parser.
8. **The same offer name twice is refused** (409), so a double submit does not make two offers.
9. **A new link resets the count.** Changing the name alone does not; a different company nearly always means a different link. To change: the `cleared` step in `change()` in `handlers.mjs`.
10. **Tracking words staff put in a link are kept** (for example `?utm_source=...`). They are typed by staff, are the same for every customer, and say nothing about who clicked. Staff should still avoid them; refusing them would also refuse partners' own landing-page addresses.
11. **The staff page reads the switch itself** (`platform.capability.state`), not what the staff member's own account may use, and says in words what customers see: on, in testing (test accounts only), paused (nobody), or not switched on.

## Files

Server, in `app/api/v1/farm/features/partner-shelf/`: `feature.mjs` (the routes), `handlers.mjs` (what each route does; the kit is handed in so it can be tested without a database), `rules.mjs` (what an offer must be and which farms it fits; pure), `us-states.json` (the state map). Screens, in `app/src/crm/features/partner-shelf/`: `index.tsx`, `ShelfPanel.tsx` (customers), `StaffPage.tsx` (staff).

## Tables

`450_feat_partner-shelf.sql` adds `platform.partner_offer` and `platform.partner_offer_click`. `451_feat_partner-shelf__more.sql` moves them there from schema `farm` in any database that ran an earlier copy of 450, keeping what staff entered and the counts; elsewhere it does nothing.

**Why schema `platform`.** `docs/14` says tables go in schema `farm` with `tenant_id` and the tenant policy. That rule is for customer data. These two tables are the operator's: one list for every customer, holding nothing about any customer, so there is no tenant to put in the column. The first version kept them in `farm` without a tenant column, which broke the rule for that schema. They now sit beside the catalogue and `platform.event` (348), which are tenant-free operator tables built the same way: customer requests (role `farm_app`) have every right on them revoked, which the tests check, and the API reads them on its own connection with `q()`. Everything about a customer is still read inside `withTenantConn` with `tenant_id = $n`. This is still a choice the platform should confirm; it is listed in the report.

## Settings

None. No environment variables, no outside service at run time, no worker, no emails, no alerts, no credits.

## Left out, and why

- **Real companies.** No agreements exist. The list is empty.
- **"Shown" counts (impressions) and click-through rates.** The task allows a click count only.
- **Rules on crop history, slope, weather forecast, greenness or farm size.** Not asked for; each is a small addition to `fits()` and `readRules()` in `rules.mjs`.
- **Switching a single offer off without removing it, start and end dates, and a preview of how many farms an offer fits.** Not asked for.
- **A per-farm panel.** The task asks for the start page only.
- **Counties and other countries.** The state map covers the United States and its territories.

## Tests

- `node --test tests/unit/partner-shelf.test.mjs`: links, what staff may enter (including hidden characters), each rule, missing facts, order, the state lookup.
- `node --test tests/unit/partner-shelf-handlers.test.mjs`: the route handlers against a stand-in for the kit (`tests/fixtures/partner-shelf-fake-kit.mjs`), with no database: what they answer, which facts they read, and what they write down. It proves nothing about the SQL.
- `node scripts/dev/test.mjs --features partner-shelf tests/integration/partner-shelf.test.mjs`: the same against the real database and the real gate: the empty start, staff routes and who is refused, each rule on stored facts, a feature tried on one farm only, two customers kept apart, the count (only for shown offers, reset by a new link), the switch as staff are told it, off, testing, paused, not in plan, both migrations run twice, the move out of schema `farm`, and the database rights.

Not checked by any test: the screens in a browser (appearance, 390 px width, that the card disappears when nothing fits, that a middle click is counted).
