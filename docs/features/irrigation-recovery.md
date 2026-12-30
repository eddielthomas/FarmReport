# Repair follow-up

**Catalogue id:** `irrigation-recovery` (RF2 combination 7, "Irrigation recovery"). Depends on `response-iq`. Built 2026-12-29, not switched on (state `planned`).
**Server:** `app/api/v1/farm/features/irrigation-recovery/` · **Database:** `678_feat_irrigation-recovery.sql` (`farm.irrigation_repair`; reads `farm.irrigation_window` and `farm.irrigation_window_probe` from 657) · **Screen:** `app/src/crm/features/irrigation-recovery/index.tsx` (Water tab, "Did the repair work?")

The RF2 board's row: *"Pre/post repair matched with neighboring unchanged controls and placebo dates. Schedule follow-up and show restored response or unresolved status. Require work-order timestamps."*

## What it does

A manager or owner records a repair: the block, **when the problem was found** (or the work order opened) and **when the repair was finished**, both required with their time zone, and optionally the work-order number, a few words on what was fixed, and the field visit that found it. **Both times are entered and shown on the farm's clock** (owner, 2026-12-29): the farm's time zone is `farm.farm_profile.timezone`, sent as `time_zone` in the GET, and the screen turns the wall-clock time into an instant whatever the device's own zone is (`src/crm/features/irrigation-recovery/farm-time.ts`). They are stored as UTC instants. Across daylight saving, a time the clocks skip in spring is refused, and so is a time that happens twice in autumn (pick one just before or after that hour), as farm instruments does. An unknown zone is read as UTC. Tests: `tests/unit/irrigation-recovery-farm-time.test.mjs`, `tests/integration/irrigation-recovery.test.mjs`. For each repair the view shows, depth by depth, whether the block's soil response came back: **restored**, **not restored**, **too early to tell** (with a follow-up date), or **not enough data** (with the reason).

Where repairs could already be recorded: field visits (action-cards, 655) have an "action" with its time, but no time a repair was finished, and their tables belong to action-cards. So repairs live in this feature's own table, and a repair can name the visit that found the problem (`visit_id`, checked against `farm.field_visit` on this farm, for customers who may read field visits; no foreign key, because that table belongs to another feature).

| Route | Who | |
|---|---|---|
| `GET /farm/farms/:farmId/irrigation-recovery` | everyone; works while paused | repairs, newest finished first, withdrawn ones last, each assessed |
| `POST /farm/farms/:farmId/irrigation-recovery/repairs` | managers, owners | `{ client_id, zone_id, found_at, fixed_at, work_order?, what?, visit_id? }` |
| `POST /farm/farms/:farmId/irrigation-recovery/repairs/:repairId/withdraw` | managers, owners | takes back a repair recorded by mistake |

- `client_id` is made by the page: the same repair sent twice is stored once (200 the second time); one already used on another farm is 409.
- Times must be ISO 8601 with a zone (`Z` or `±hh:mm`); found no later than finished; finished not in the future; at most a year apart; not more than ten years ago. Words are tidied (control characters and runs of spaces removed); the work order up to 64 characters, what was fixed up to 300.
- Nothing is deleted. A withdrawn repair stays in the list, marked, and is left out of every assessment (including as a cut for another repair or a comparison block).
- The audit log records each repair and withdrawal without the words typed.
- The assessment needs the farm's data agreement; without it the repairs are listed and each says the probe records are not used. Recording a repair does not need it (the visits feature does not either): the repair is the customer's own entry, not an instrument record.
- Every route answers 404 unless `FARM_RF2=1`.

## How each number is made

**The response.** response-iq's: at one depth, a watering responds when at least 2 of its 3 probes rose by 0.003 or more (the kit's majority rule, `farm.py` `hit`). Only waterings response-iq counts in its tallies are used: rain-free (a gauge covered it and read 0), no other watering inside the response period, and the depth judged (exactly three probes, each with a rise). A depth with one or two probes cannot be followed. The rule is repeated in this folder (features do not import each other); a unit test checks it gives response-iq's answer.

**Before and after, at each depth of the repaired block.**
- *Before*: the last **5** such waterings before the problem was found, within **60 days**, and after any earlier repair of the same block was finished.
- *After*: the first **5** after the repair was finished, within **60 days**, and before any later repair of the block was found.
- Waterings while the work order was open are left out.
- The share that responded before and after is shown as "x of y".

**Nearby unchanged blocks (comparison).** Up to the **3** nearest other blocks of the farm (by the distance between their middles) with probes at the same depth, no repair recorded over the same dates, and at least **2** counted waterings in each of the two periods (from the first "before" watering to the problem being found, and from the repair to the last "after" watering). Their mean change in share is taken off the block's own change: **gain** = (after share − before share) − comparison change. A season, a change in watering across the farm, or the soil wetting up generally moves both, and cancels out.

**Placebo dates.** The same before/after split made at each earlier date of the block's own history (up to **180 days** back, after any earlier repair) when nothing was repaired, with the same comparison blocks over those dates. Up to the 12 most recent are kept. A real repair effect should be larger than every one of these.

**Verdict at a depth.**
- *was already responding*: it responded after at least 2 of every 3 waterings before the problem was found. There was no missing response to bring back, so this depth says nothing about the repair.
- *too early to tell*: fewer than **3** waterings after the repair, and the 60 days are not over.
- *not restored*: at least 3 after, and it responds after fewer than 2 of every 3 of them. The response has not come back. (This needs no comparison: it is what the block itself shows. If the comparison blocks are not responding either, that is said as an alternative.)
- *restored*: it responds after at least 2 of every 3 waterings after the repair, the gain is at least **0.5** (half the waterings more than the comparison blocks), there are at least **3** placebo dates, and the gain is larger than at every one of them.
- *not enough data*, with the reason: fewer than 3 before (`few_before`); fewer than 3 after once the 60 days are over (`few_after`); no comparison block (`no_comparison_block`); fewer than 3 placebo dates (`few_placebo_dates`); or the response is back but the gain is under 0.5 or not above every placebo date (`change_not_beyond_comparison`: "cannot be put down to the repair").

**Verdict for the repair.** Any depth not restored: not restored. Otherwise any depth too early: too early. Otherwise every judged depth restored: restored; some restored and the others not enough data: restored, marked partly ("Restored at 11.8 in; not yet clear at the other depths"). Depths that were already responding are left out of this. A block with no judged depth: not enough data ("no depth in this block has three probes judged").

**Follow-up.**
- *Too early*: the day by which 3 waterings after the repair are expected, from the median gap between the block's counted waterings before the problem (from its last 11), counted from the last watering seen since the repair. Never before today, never past the 60 days. With no pattern known: 14 days after the repair. The basis is stated.
- *Not restored*: now. The next check is a visit: the repaired part held, the flow at the emitters near the probes, and probe contact.
- *Restored*: none beyond the usual checks.
Nothing is scheduled automatically: the date is shown, and the customer can plan a return visit in Field visits.

## Thresholds and where they come from

All are **provisional triage settings** chosen here (RF2 board), not fitted to any farm:

| Setting | Value | Why |
|---|---|---|
| Responding | at least 2 of every 3 waterings | mirrors the kit's 2-of-3 probe majority |
| Before / after | 5 waterings, at least 3, within 60 days | enough to see a share move; 60 days keeps it to one season's management |
| Comparison blocks | up to 3 nearest, at least 2 waterings each period | nearest share weather and management most |
| Gain | at least 0.5 | half of the waterings: a change a person would notice, not one watering |
| Placebo dates | at least 3, within 180 days | with 3, a gain larger than all of them would happen 1 time in 4 by chance alone if the repair did nothing: a weak check, stated as such |

With so few waterings these are descriptive checks, not statistical proof. The screen says what the numbers are.

## Left out, and what it never says

- It never says why a response came back or did not, never that water was lost or saved, and never a cost. Restored findings list other explanations (a change in how long or how often the block was watered; probes moved or put back during the repair).
- Pre/post differences (the kit's general rule) are not used: they need no three probes, but response-iq keeps the two rules apart, and the majority rule is the one that says "responded".
- Blocks with one or two probes at a depth, and farms without a rain gauge, cannot be followed up.
- Comparison blocks are other blocks of the same farm; no other farm's data is used.
- Simulated and public reference records are used only for repairs of the same origin; repairs recorded through the page are always the farm's own (`observed`), so the demo histories (Gallipoli has no blocks; Pivot 07 has one probe per block) give "not enough data" or nothing.
- No automatic action and nothing sent. No alert is raised.

Settings: `FARM_RF2=1`. No outside services.

## Tests

`app/tests/unit/irrigation-recovery.test.mjs` (rules and input), `app/tests/integration/irrigation-recovery.test.mjs` (routes, roles, another customer, consent, withdrawal, the switch):

```
node scripts/dev/test.mjs "tests/unit/irrigation-recovery.test.mjs"
node scripts/dev/test.mjs --features farm-consent,farm-instruments,response-iq,irrigation-recovery tests/integration/irrigation-recovery.test.mjs
```
