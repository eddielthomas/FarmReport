# Pivot coverage (RF2 innovation 4)

Built 2026-12-29 on branch `wave19/thermal-features`. Catalogue row `pivot-coverage` (650), migration
`681_feat_pivot-coverage.sql`. **Built, not switched on (state stays `planned`). Needs checking before
switching on: not yet validated against field reports.**

Source: RF2 board, "New high-value combinations", row 4: *"Convert pivot track and nozzle sectors to actual
irrigated footprint. Stack matched thermal residuals over rotations. Flag repeating arcs for nozzle
inspection. Control for tracks, crop rows and shadows."* Owner's decision of 2026-12-29: build it now,
switched off, labelled as needing checks before use.

## What it does

For each centre pivot a manager describes, it places the science team's per-pixel heat figures under the
pivot, compares every part of the pivot with the rest of the same pivot on the same pass, and lists the
parts that read warm again and again as places to check on the ground: the nozzles along a stretch of the
arm (a ring warm all the way round), a sector's settings (a wedge warm across the rings), or one part.

It never says what is wrong. Nothing is alerted, emailed or sent, and nothing controls a pivot.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/pivot-coverage` | everyone; reads while paused | every pivot: its checks, or why there are none |
| `POST …/pivot-coverage/pivots` | owners, managers (`setup`) | describe a pivot |
| `PUT …/pivot-coverage/pivots/:pivotId` | owners, managers | change it (`changed: false` when nothing changed) |
| `DELETE …/pivot-coverage/pivots/:pivotId` | owners, managers | remove it; its reviews are kept |
| `POST …/pivot-coverage/pivots/:pivotId/reviews` | owners, managers (`alerts`) | review one check: `inspect` or `set_aside` |
| `PUT …/pivot-coverage/reviews/:reviewId/outcome` | owners, managers | after the look: `found`, `normal`, `unknown` |
| `GET …/pivot-coverage/passes` | Report.Farm staff | the passes brought in |
| `POST …/pivot-coverage/passes` | Report.Farm staff | bring in one pass document |

Every route answers 404 unless `FARM_RF2=1`. It needs the farm's data agreement (`farm.farm_consent`,
`consentOf`): without it every pivot answers `no_consent` and no heat figure is read. The panel is on the
farm's Water tab, titled "Pivot coverage", after "Heat contrast"; it is hidden unless the customer can use
the capability (and stays readable while paused).

Tables: `farm.pivot_layout`, `farm.pivot_thermal_pass`, `farm.pivot_thermal_pixel`,
`farm.pivot_coverage_review`. All have `tenant_id` with the row rule and `farm_id`, so the supplier rule
(380) covers them.

## The pivot description

- **Shape:** a pivot drawn in the Twin Studio (`farm.twin`, kind `pivot`, circle geometry: its centre and
  radius are read from the twin every time, so they follow the drawing), **or** a centre and radius entered
  here. Never both. A twin that is deleted or stops being a circle makes the pivot answer "no centre and
  radius" (`no_reference`, `missing: 'geometry'`) and shows nothing.
- **Towers:** distances from the centre (1 to 20). Each span between towers is one **ring**; the towers'
  wheel tracks are left out (below). Optional `rings_m` sets coarser ring edges instead.
- **Arc:** full circle, or where the arm starts and stops (degrees clockwise from north).
- **Sectors:** width in degrees (10 to 90, default 30).
- **Zone** (optional): the zone it waters, shown beside it.
- The screen works in feet and degrees; the server keeps metres.

## How each number is made

The heat figures are the AGEO experimenter's (decision D1): per pixel and per satellite pass, a matched
surface-temperature residual in kelvin with its uncertainty, and masks for pixels they set aside. This app
fits nothing and processes no image. `rules.mjs`:

1. **Place each pixel:** distance from the centre and bearing (a flat-earth approximation, off by far less
   than a pixel within a kilometre). It falls in one ring and one sector: a "part".
2. **Set pixels aside:** outside the radius or the swept arc; masked by the experimenter (`track`, `row`,
   `shadow`, `cloud`, `edge`, `other`); within the track buffer of a tower's wheel track (default 10 m, about
   33 ft); within half a pixel of the outer edge (the pixel mixes in land outside); no value or no
   uncertainty. Counts of each are returned in `support.set_aside`.
3. **Parts too small for the pixels are not read:** a part's length along the arm and its width along the
   arc (at its middle) must both be at least one native pixel (`pixel_m` of the pass). With 70 m pixels,
   55 m spans cannot be read at all; the answer says so.
4. **One pass:** a part needs at least 3 usable pixels. Its **excess** is its median residual minus the
   median of every usable pixel elsewhere under the same pivot on the same pass. That comparison shares the
   crop, the weather and the time of day. It is **warm** on that pass when the excess is at least **2 K
   (3.6 °F)** and larger than the median uncertainty of its pixels (per-pixel uncertainty, used as is:
   neighbouring pixels' errors are not independent, so dividing by the pixel count would overstate the
   support). A pass is **comparable** only if it read at least half of the parts that its pixel size can read.
5. **Repeats:** a part's last **5** comparable passes within **60 days** of its newest one. It is flagged
   when at least **3** of the 5 were warm. Fewer than 5: not judged ("too few passes"). One pass per day
   (the newest import of that day). Passes older than **21 days** at the newest make the pivot "stale".
6. **The watering order:** the part the arm reached last before a pass is the driest and reads warm. When
   the arm's position at every warm pass is known (`pivot_bearing_deg`) and they all lie within **90°** of
   each other, the flag is **held back** and said why. When any is unknown, the flag stands and the
   alternatives say the order could not be ruled out.
7. **Grouping into checks:** a **ring** with at least half of its judged sectors flagged (and two or more):
   "Check the nozzles along that stretch of the arm: blocked, worn or wrong nozzles, missing or bent drops,
   and the pressure there." A **sector** with at least half of its judged rings flagged: "Check what is set
   for that wedge: the speed or depth setting, the end gun if it runs there, and whether the arm stopped or
   slowed there." Any other flagged part is a check of its own. These are checks to make, not causes.
8. **Origins:** a customer sees `observed` passes only. A demonstration account also sees `simulated` and
   `public_reference` passes, labelled, and one pivot is never read from two origins: observed wins.

Every answer carries the RF2 frame (observation, inference, alternatives, date and age, support, next
check, `provisional: true`).

## "Needs checking before use"

- Every answer carries `label: "Needs checking before use: not yet validated against field reports"`,
  `validated: false` and `certainty: 'thin'` (the certainty-labels vocabulary: "Thinly supported").
- The panel opens with that label in a box, with the certainty-labels "Thinly supported" badge, and says
  that every check waits for review, that a warm part is a reason to look and not a diagnosis, and that
  nothing here controls a pivot.
- **The required review** (modelled on review-drafts' held drafts): every check is shown as "Waiting for
  review by an owner or manager". Only owners and managers decide: **Inspect it** or **Set aside**. The
  server works the pivot out again and stores the check **as it is now** (`shown`, with the label and the
  rule), not as the browser sent it; a check that is no longer on screen is refused (409
  `check_not_current`). Reviewing again with the same decision changes nothing; another decision is 409
  `already_reviewed`. A newer pass shows the old review as "reviewed before newer passes" and the check may
  be reviewed again. Changing the pivot's description starts its reviews again (ring and sector numbers may
  then mean other parts); deleting the pivot keeps its reviews with no pivot (`layout_id` NULL).
- **What was found** after an inspection: "Fault seen on the ground", "Nothing wrong found", "Couldn't
  tell". A check set aside takes none (409 `not_sent_to_look`). A correction is kept and written to the audit
  log with what it was before. These are the field reports the checks must be tested against.
- **Nothing at all is shown until checked figures exist.** No pass, or none QUALIFIED: no drawing, no parts,
  no checks; the pivot says "Nothing is shown until our science team has checked them. A missing figure is
  not an all-clear." The drawing appears only with a finding: a pivot the passes do not cover, a stale one,
  or one with too few passes shows its note and nothing else.

## The pass document (a proposal; needs the experimenter's agreement)

The experimenter's agreed contract (`zone_science` v1, science-estimates) holds one heat figure per zone and
no pixels or passes, so it cannot place anything under a pivot. A zone's contrast against its neighbours
also measures something else than a part against the rest of its own pivot, so zone figures are not used.
This feature therefore **proposes** `pivot_thermal_residuals` v1 (`contract.mjs`), checked field by field:

```
{ contract: 'pivot_thermal_residuals', version: '1.x.y', generated: 'YYYY-MM-DD', development_only: bool,
  pass: { day, observed_at | null, sensor | null, pixel_m, pivot_bearing_deg | null },
  maturity: 'DEVELOPMENT_UNVALIDATED' | 'RESEARCH_PREVIEW' | 'QUALIFIED',
  quantity: 'surface_temperature_residual_k',
  pixels: [{ lng, lat, residual_k | null, uncertainty_k | null, mask | null, null_reason | null }] }   (1 to 10,000)
```

Every missing value carries a reason code, and only a missing value does. The same document twice is stored
once; with another origin it is refused (409). **`ACCEPTS_QUALIFIED = false`**: a document that calls itself
QUALIFIED is refused (400 `qualified_needs_agreement`), so nothing brought in through the API can reach a
customer's screen until the experimenter agrees to this shape and the owner says yes. Development documents
are kept for staff to look at.

## Thresholds, and where they came from

All are provisional starting points in `rules.mjs`. None has been tested against field reports.

| Setting | Value | Where it came from |
|---|---|---|
| `WARM_K` | 2 K (3.6 °F) | The RF2 kit's review mark ("review at +2 K"), as thermal-iq uses it. |
| `NEED` of `WINDOW_N` | 3 of the last 5 | The task brief's example, in persistence-iq's last-five form. |
| `WINDOW_DAYS` | 60 days | Ours: satellite thermal passes are sparser than greenness passes; 45 days (persistence-iq) seldom holds five clear ones. |
| `MIN_PIXELS` | 3 per part per pass | Ours. |
| `PASS_COVER` | half of the readable parts | Ours: a fair "rest of the pivot" needs most of it seen. |
| `GROUP_SHARE` | half, and at least two parts | Ours. |
| `ORDER_SPREAD_DEG` | 90° | Ours. |
| `STALE_DAYS` | 21 days | field-watch. |
| Track buffer | 10 m default, 0 to 50 m | Ours; set per pivot. |

## Customer wording (examples)

- "Needs checking before use: not yet validated against field reports."
- "5 checked passes from Nov 28, 2026 to Dec 26, 2026 saw this pivot clearly. 64 of its 96 parts had 5 of them to judge by."
- "2 places under this pivot read at least 2 K (3.6 °F) warmer than the rest of the pivot in at least 3 of 5 passes. Worth checking on the ground. This does not say what is wrong."
- "Ring 4, 541 to 722 ft from the centre. Warm in at least 3 of its last 5 passes in 12 of the 12 sectors that could be judged, all along the same stretch of the arm."
- "Sector 4, 90° to 120° (east to south-east). Warm in at least 3 of its last 5 passes in 5 of the 5 rings that could be judged, across the whole wedge."
- "None of the 5 checked passes cover this pivot: no pixel fell under it. Nothing can be said about it yet."
- Review states: "Waiting for review by an owner or manager." / "Reviewed Dec 29: to be inspected. Found: nothing wrong found." Buttons: "Inspect it", "Set aside"; after the look: "Fault seen on the ground", "Nothing wrong found", "Couldn't tell".
- "No part read warm in at least 3 of its last 5 passes. That is not an all-clear: parts with too few passes, and anything smaller than a pixel, were not judged."
- Alternatives: the watering order; bare or lighter soil, a thinner stand, another crop or planting date; slope or soil holding less water; wheel tracks, crop rows or shadows the masks missed; pixels close to the size of the part.

## Validation needed before switching on

The owner decides. Before the switch, at least:

1. **The data.** The experimenter agrees to the pass document (or a replacement) and produces qualified
   per-pixel residuals, with masks for tracks, rows and shadows and the native pixel size. Then, with the
   owner's yes, `ACCEPTS_QUALIFIED` is changed (one constant, and its unit test).
2. **A consenting pivot farm** with a known nozzle chart and tower positions, the controller's log of arm
   position and speed at pass times, and a maintenance log. Thresholds frozen (this table) **before** any
   outcome is read; a later season or another farm kept untouched for the test.
3. **Field reports against the checks:** every reviewed check inspected and its finding recorded, **plus a
   random sample of unflagged parts inspected blind** to the scores (the board's "sampled negatives"), so
   missed faults can be counted. Report precision at a fixed number of visits, missed faults, false visits,
   hours per verified finding, and abstention (pivots and parts not judged), clustered by farm and season.
   Passes, rotations and adjacent parts are not independent farms.
4. **The controls checked:** that wheel tracks, crop rows and shadows do not make checks on their own (a
   pivot with no known fault should give none), and how often the watering order is the reason.
5. **The grower agrees** the smallest worthwhile improvement and the most false visits they will accept,
   before the labels are read.
6. The wording of limits approved, and the `tests` gate plus a real-run gate recorded on the control page.

A study that shows no gain over usual scouting leaves the feature off.

## Left out, and why

- **Zone-level heat** (science-estimates rows): one number per zone against neighbours outside it cannot
  place a weak arc under a pivot (above).
- **Field visits.** The review records "to be inspected" and what was found; it does not create a visit in
  action-cards. Linking the two needs the visits API to accept a reason from another feature.
- **Alerts, emails and notification drafts:** the board asks for review first; nothing is sent.
- **Any pivot control**, and any amount of water, cost, yield or savings.
- **Per-nozzle positions:** rings follow the towers (spans), not individual nozzles; the nozzle chart is
  not stored.

## Needs from the platform, or from others

- **The experimenter:** agreement to the pass document above (or a replacement), and qualified per-pixel passes.
- **`tests/unit/long-lists-render.test.mjs`** is shared, and its coverage check fails for any new list that uses
  the limiter until the list is registered there. This branch adds the three entries (pivots, pivot checks,
  early-stress zones) in a commit of its own, additions only; drop it if the platform owner prefers to add them.
- **A bug outside this feature:** `isDay()` in `science-estimates/contract.mjs` throws on an impossible month
  (`'2026-13-01'` gives "Invalid time value") instead of returning false, so such a document would answer 500,
  not 400. The same pattern here was fixed and tested.
- **Field visits:** linking a reviewed check to a visit needs the visits API to take a reason from another feature.
- **The screen cannot tell whether `FARM_RF2` is on:** with it off and the capability on, the panel says
  "Pivot coverage is not available for this farm yet."

## Settings

`FARM_RF2=1` (the RF2 family). No environment variable of its own, no outside service, no worker.

## Tests

- `node --test tests/unit/pivot-coverage.test.mjs`: 30 pass (2026-12-29). Placing pixels (bearing,
  rings from towers, part circles, every reason a pixel is set aside, parts smaller than a pixel); one pass
  against the rest of the pivot; uncertainty; coverage; 3 of 5 and too few; the watering-order hold; ring,
  sector and part checks; nothing shown without passes; stale; no word claims a cause, loss or prediction;
  the layout and pass-document checks; QUALIFIED refused; impossible days refused, not thrown; passes that
  do not cover the pivot.
- `tests/unit/long-lists-render.test.mjs` (shared): the pivots list and each pivot's checks are cut to the
  first 10 by need with "Show all" (owner decision 2026-12-26), registered there; a pivot being changed stays
  shown after "Show fewer".
- `node scripts/dev/test.mjs --features pivot-coverage,thermal-iq,twin-store tests/integration/pivot-coverage.test.mjs`:
  17 pass (2026-12-29). Nothing until checked; unchecked passes kept for staff only; a QUALIFIED document
  refused; a warm ring through the API; the whole review step (viewer refused, server-side snapshot without
  names, same again, other decision, out-of-date check, outcome, correction, newer pass); set aside takes no
  outcome; changing hides old reviews and deleting keeps them; studio pivots (shape followed, deleted twin,
  not a pivot, towers past its edge); consent; origins never mixed; another customer 404 on every route;
  viewer changes nothing; staff-only passes; off, thermal-iq off, paused, looking twice; bad input; the same
  document twice; the migration (planned, built, twice, row rule, another customer sees nothing as `farm_app`).
- `node scripts/dev/typecheck.mjs src/crm/features/pivot-coverage`: no new type errors.
- The whole unit suite, `node scripts/dev/test.mjs "tests/unit/*.test.mjs"`: 2,649 of 2,649 pass (2026-12-29).
- **Browser check** (2026-12-29), on this branch's own API with a throwaway database and made-up passes,
  Microsoft Edge headless at 1280 px (owner) and 390 px (viewer): the label first; ring and sector checks;
  the abstaining studio pivot; the drawing's words for screen readers; "Inspect it" then "Nothing wrong
  found" confirmed in words; the form's labels; viewers see no review or setup buttons; no sideways scroll at
  390 px; no page errors and no refused call to this feature. Screenshots are kept outside the repository.

## Not verified

- No real heat figure has been through it: there is none (see above). Every test number is made up.
- The pass document has not been seen by the experimenter.
- Timing on a full 10,000-pixel pass with many parts was not measured (the "rest of the pivot" median is one
  linear walk per part over a sorted list).
- The pivot form was opened in the browser but not submitted there (adding, changing and removing are covered
  by the API tests); the remove confirmation and the part-circle fields were not seen in a browser.
- Print layout and dark colours were not looked at.
- The thresholds have not been tried on any farm or shown to a grower or irrigation dealer.
