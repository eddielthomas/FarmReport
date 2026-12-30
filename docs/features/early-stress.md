# Early stress (RF2 innovation 9)

Built 2026-12-29 on branch `wave19/thermal-features`. Catalogue row `early-stress` (650; depends on
`thermal-iq` and `field-watch`), migration `682_feat_early-stress.sql`. **Built, not switched on (state stays
`planned`). Needs checking before switching on: not yet validated against field reports.**

Source: RF2 board, "New high-value combinations", row 9: *"Thermal anomaly preceding change in stage-adjusted
canopy observations. Test prospective lead time against blinded field reports. Offer inspection, never
automatic irrigation."* Owner's decision of 2026-12-29: build it now, switched off, labelled as needing checks.

## What it does

For each zone: did a checked heat reading come before its greenness fell? When a zone read warm recently and
its greenness is still holding, or the heat came before a fall, the zone is **offered for an inspection**,
with the lead times seen so far on the farm. It is never a prediction, never a reason to change watering on
its own, and nothing here triggers, suggests or controls irrigation. Nothing is alerted or sent.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/early-stress` | everyone; reads while paused | every zone, and the lead times seen so far |
| `POST …/early-stress/reviews` | owners, managers (`alerts`) | review one offer: `inspect` or `set_aside` |
| `PUT …/early-stress/reviews/:reviewId/outcome` | owners, managers | after the look: `found`, `normal`, `unknown` |

Every route answers 404 unless `FARM_RF2=1`. It needs the farm's data agreement (`consentOf`): without it
every zone answers `no_consent` and no heat figure is read. The panel is on the farm's Crop tab, titled
"Early stress"; hidden unless the customer can use the capability (readable while paused). The only table is
`farm.early_stress_review` (row rule; `farm_id`, so the supplier rule covers it).

## How each number is made (`rules.mjs`)

- **Heat:** the science team's heat contrast per zone, exactly the figure thermal-iq shows
  (`farm.science_estimate`, kind `thermal_contrast_k`; decision D1). Only rows marked **QUALIFIED with an
  uncertainty above zero** count; one per day (the newest import of that day); older than the plan's history
  limit is left out. A reading is **warm** at **2 K (3.6 °F)** or more **and** warmer than its neighbours by
  more than its own uncertainty. A run of warm readings with no cooler checked reading between them (and no
  gap over 45 days) is one **episode**, starting on its first warm day.
- **Greenness:** crop health's checked readings (status `ok`, `kit.cropHealthByZone`). **Stage-adjusted where
  the data allows:** the zone minus the median of the farm's other zones of the same kind on the same day,
  needing at least 2 of them (persistence-iq's peer), so the season's own rise and fall shared by those zones
  cancels out. Where there is nothing to compare on both sides of the warm day, the zone's own readings are
  used, and every answer says so: *"compared with this zone's own earlier readings only, NOT adjusted for crop
  stage: a crop ripening looks the same as a fall."*
- **A fall:** two comparable readings in a row, at most **20 days** apart (one is never enough: missed haze
  looks the same), both at least **0.10** below the usual level, the median of the readings in the **35 days**
  up to the warm day.
- **What followed each episode:**
  - **came before**: greenness was at its usual level on or after the warm day, then fell within **45 days**.
    The lead time is a **range**: from the last usual reading to the first low one, counted from the warm day,
    because passes are irregular and the fall began somewhere in between.
  - **order unclear**: it fell, but the last usual reading was before the warm day.
  - **not first**: greenness had already fallen in the 35 days up to the warm day.
  - **holding**: no fall yet, with less than 45 days of greenness since (a single lower newest reading is said
    to wait for the next clear pass).
  - **no fall**: 45 days of greenness came after it with no fall.
  - **no greenness**: nothing to compare either side.
- **The offer:** the newest episode, while its last warm reading is at most **21 days** old, and only when it
  is *holding* or *came before*.
- **Lead times seen so far** (`lead_seen`): every *came before* episode on the farm with its range, one by
  one, plus counts of *not first*, *no fall* and *order unclear*. **Never averaged**: an average would read as a
  forecast. The note says they are not a forecast and have not been checked against the field.
- **Origins:** a customer sees `observed` heat only; a demonstration account also sees `simulated` or
  `public_reference` rows, labelled, one origin per zone (observed wins). A public reference farm's greenness
  is shown to demonstration accounts only.

## "Needs checking before use"

- Every answer carries `label: "Needs checking before use: not yet validated against field reports"`,
  `validated: false`, `certainty: 'thin'` (certainty-labels' "Thinly supported").
- The panel opens with that label and badge, and says it offers zones for a look, does not tell what
  greenness does next, is never a reason to change watering on its own, and that every offer waits for review.
- **The required review**, as for pivot coverage: an offer is "Waiting for review by an owner or manager".
  Owners and managers choose **Inspect it** or **Set aside**. The server works the farm out again and keeps the
  offer as it is on screen (`shown`, with the label, the rule and the observation); an offer no longer current
  is refused (409 `offer_not_current`); the same decision again changes nothing; another is 409
  `already_reviewed`. When greenness then falls, the offer becomes *came before*: a new claim, reviewed anew.
- **What was found:** "Stress seen on the ground", "Nothing wrong found", "Couldn't tell"; corrections are
  audited with the value before. These records, with what was claimed before anyone looked, are what the lead
  time must be tested against.
- **Nothing at all is shown until checked heat exists:** without a QUALIFIED figure a zone shows no episode
  and no offer, and says a missing figure is not an all-clear.

## Today

The experimenter's v1 export holds no validated satellite heat figure at zone scale
(`NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE`), and v1 rows are stored as DEVELOPMENT_UNVALIDATED, so every
zone shows nothing. The simulated **Pivot 07** example in the demo account stores its heat figures with no
uncertainty and no greenness (the loader skips NDVI), so it shows nothing either.

**Pivot 07 (simulated example), as a development check** (`tests/fixtures/early-stress-pivot07.mjs`, unit
tested): zone East's heat contrast rises from -2 K (Aug 10) to +3 K (Aug 30) while its greenness falls from
0.65 to 0.52 on Aug 14. With a made-up uncertainty of 0.5 K the warm spell starts Aug 26 and the answer is
**"greenness had already fallen by Aug 14: the heat did not come first"**, so nothing is offered. As stored
(no uncertainty) it is not shown at all.

## Thresholds, and where they came from

All provisional starting points, none field-tested.

| Setting | Value | Where it came from |
|---|---|---|
| `WARM_K` | 2 K (3.6 °F), and clear of its uncertainty | The RF2 kit's review mark (thermal-iq); the uncertainty test is ours. |
| `FALL` | 0.10 | persistence-iq's deficit; change-alerts' "small" level. |
| `BACK_DAYS` | 35 days | change-rules (`BACK_DAYS`). |
| `AGREE_DAYS` | 20 days | change-rules (`AGREE_DAYS`) and crop-series `CONFIRM_DAYS`. |
| `LEAD_MAX_DAYS` | 45 days | Ours; persistence-iq's window length. |
| `STALE_DAYS` | 21 days | field-watch. |
| `MIN_PEERS` | 2 | persistence-iq. |

## Customer wording (examples)

- "Heat contrast reached 3.2 K (5.8 °F) on Dec 23. Greenness has not fallen in the 4 days of readings since."
- "Worth an inspection: this zone read warm while its greenness has held so far. This does not tell what greenness does next, and it is not a reason to change watering on its own."
- "Heat contrast reached 3 K (5.4 °F) on Dec 15. Greenness was lower on Dec 24 and Dec 27: the heat came 5 to 9 days before the fall was seen."
- "Worth an inspection: the heat came before the greenness fell. This does not say why, and it is not a reason to change watering on its own."
- "…, but greenness had already fallen by Aug 14. The heat did not come first."
- "Lead times seen on this farm so far, one by one. They are not a forecast, and they have not been checked against what was found in the field."

## Validation needed before switching on

The owner decides. Before the switch, at least:

1. **Checked heat at zone scale.** The experimenter's export must carry QUALIFIED heat contrasts with their
   uncertainty, dated per pass (today v1 has none, and its period end is used as the day).
2. **Prospective, blinded lead-time test** (the board's words): freeze these settings, then on a consenting
   farm or a later untouched season, record each offer **before** anyone looks, inspect offered zones **and a
   random sample of zones not offered, blind to the scores**, and record what was found (the review records
   here). Report, by farm and season: how often a fall followed, the lead times seen, false offers per
   verified finding, missed stress, abstention (zones with no checked heat or no comparison), and how often
   the comparison was not stage-adjusted.
3. **Stage adjustment checked:** that zones of the same kind really share crop and stage on the farms tested
   (planting dates, varieties), or a stored crop stage is used instead.
4. **The grower agrees** the smallest worthwhile lead time and the most false visits they accept, before the
   labels are read.
5. Wording of limits approved; `tests` and real-run gates recorded on the control page.

## Left out, and why

- **Any irrigation link**: by the board's rule ("never automatic irrigation"), no watering advice, schedule
  change or controller command, now or later from this feature.
- **A predicted lead time or probability**: only lead times seen, one by one.
- **Crop-stage curves** from irrigation planning's stage: too coarse (four stages) to adjust greenness; the
  peer comparison is used instead.
- **Field visits** in action-cards: the review records the decision and the finding itself.
- **Alerts, emails, notification drafts.**

## Needs from the platform, or from others

- **The experimenter:** QUALIFIED heat contrasts with uncertainties at zone scale, one per pass and day.
- **`tests/unit/long-lists-render.test.mjs`** (shared): the early-stress zone list is registered there in a commit
  of its own (see docs/features/pivot-coverage.md).
- **The screen cannot tell whether `FARM_RF2` is on:** with it off and the capability on, the panel says
  "Early stress is not available for this farm yet."

## Settings

`FARM_RF2=1`. No environment variable of its own, no outside service, no worker.

## Tests

- `node --test tests/unit/early-stress.test.mjs`: 22 pass (2026-12-29). Checked heat only; warm with its
  uncertainty; episodes; stage-adjusted greenness and its fallback; came before with the lead range, order
  unclear, not first, holding (with a waiting lower reading), no fall, no greenness; one low reading is never a
  fall; the offer and its words; no word predicts, forecasts or tells anyone to water; lead times listed, not
  averaged; Pivot 07 (simulated) both as stored and with a made-up uncertainty; impossible days.
- `node scripts/dev/test.mjs --features early-stress,thermal-iq,field-watch,science-estimates tests/integration/early-stress.test.mjs`:
  14 pass (2026-12-29). Nothing until checked; unchecked or uncertainty-less heat never used; holding offered
  and stage-adjusted; came before with its lead range and in lead_seen; not first not offered; a zone with no
  peers says it is not stage-adjusted; the whole review step and the new claim after a fall; set aside takes
  no outcome; consent; origins; another customer 404 on every route; viewer changes nothing; off, field-watch
  off, thermal-iq off, paused, looking twice; bad input; the migration (planned, built, twice, row rule,
  another customer sees nothing as `farm_app`).
- `node scripts/dev/typecheck.mjs src/crm/features/early-stress`: no new type errors.
- `tests/unit/long-lists-render.test.mjs` (shared): the zone list is cut to the first 10 (offers first, then
  zones with an answer, then the rest) with "Show all" (owner decision 2026-12-26), registered there.
- The whole unit suite: 2,649 of 2,649 pass (2026-12-29).
- **Browser check** (2026-12-29), on this branch's own API with a throwaway database and made-up readings,
  Edge headless at 1280 px (owner) and 390 px (viewer): the label first; the holding zone offered with its
  words; the came-before zone with "5 to 9 days"; "Seen so far on this farm"; no prediction or irrigation
  words on the page; "Set aside" confirmed in words and no outcome buttons after it; viewers see no review
  buttons; no sideways scroll at 390 px; no page errors and no refused call to this feature.

## Not verified

- No checked heat figure exists, so it has never run on real data. Every test number is made up or simulated.
- Whether a 0.10 fall against peers is the right size for stress rather than ripening, on any crop.
- The lead-time ranges against what was found in a field: never done.
- "Inspect it" and the outcome buttons were clicked in the browser for pivot coverage, not here (the API
  tests cover them). Print layout and dark colours were not looked at.
