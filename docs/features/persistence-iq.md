# PersistenceIQ (`persistence-iq`)

Built 2026-12-23 as RF2 package A, not switched on. Needs `crop-health` (and with it `scan.optical`) to be on, and the whole RF2 family behind `FARM_RF2=1`: with the flag off no route is added and the handler answers 404.

## What it does

On the Crop tab, for every zone: whether it has read well below the farm's other zones of the same kind, pass after pass. A zone is either **flagged** ("keeps reading low"), **not flagged**, or **cannot tell yet**, with the reason. Opening a zone lists the five readings compared: the zone's value, the middle of the other zones that day and how many there were, and the difference.

Nothing is stored and nothing is alerted or sent. It is worked out from the stored readings every time it is shown.

Route: `GET /farm/farms/:farmId/persistence-iq` (`needs: view`, reading only). `?as_of=YYYY-MM-DD` replays the rule with readings up to that day only (the kit's `asof`). A day that is not a real date, more than one day ahead, before 2017-01-01, repeated, or any other parameter answers 400.

## The rule (a port of the RF2 kit)

From `panel()` in the kit's `farm.py` (AGEO board, 2026-12-23):

- **deficit** = the zone's greenness minus an independent peer's, on the same day;
- **window** = the valid deficits within 45 days up to the day judged, the last 5;
- **flag** when at least 4 of those 5 are -0.10 or lower;
- **stale** when the day judged is more than 14 days before today (the kit's "Stale · refresh coverage").

The day judged is the zone's newest day with a valid deficit. A pass counts when the unrounded gap is -0.10 or lower, compared exactly as the RF2 kit does (`x <= -.10`), so the app and the kit always agree (owner decision, 2026-12-24). Gaps are shown rounded to 3 decimals, so a shown -0.100 can be a gap that just misses (for example 0.60 against 0.70, which is -0.09999999999999998 in floating point).

Each zone answers in the RF2 frame:

| Situation | Answer |
|---|---|
| no clear reading at all | `unavailable('no_data')` |
| readings, but never a peer | `unavailable('no_reference')` |
| newest comparable day more than 14 days ago | `unavailable('stale')` |
| fewer than 5 comparable readings in the 45 days | `unavailable('no_data')`, saying how many |
| otherwise | `finding(...)`: observation, inference, alternatives (when flagged), age, support counts (readings, comparable, window, below, min_peers), next check, `provisional: true` |

`flag` is `true`, `false`, or `null` when not judged. Never zero for unknown.

## The peer, decided from what we store

The kit leaves the peer to the data, only requiring that it be independent of the zone's own outcome. Report.Farm stores one greenness value per zone per pass and nothing about crop, variety or management that could match zones. So the peer is:

> the **median** of the farm's **other** zones **of the same zone type** (case and spaces ignored) that have a clear reading on the **same UTC day**, needing at least **2** of them.

- The zone is never part of its own peer.
- Same type, so a pond or a yard is never the reference for a field.
- At least 2, because one neighbour alone could itself be the odd one out. This minimum is ours, not the kit's, and provisional. A farm needs at least three zones of one type for anything to be judged; fewer gives `no_reference`, said plainly.
- The median, so one unusual neighbour cannot move the reference much.
- Same UTC day: all zones of one farm are seen in the same satellite pass, at the same moment.
- Several clear readings of one zone on one day (overlapping scenes) are taken as their median.

What this peer cannot do (the board's acceptance list): it does not match crop, stage, cultivar or management, it is not compared with seasonal history, and it keeps no external reference for zones that are always a little lower. A zone that is normally lower than its neighbours (poorer soil, a different crop) will be flagged again and again; the alternatives say so.

## Clear readings

Only readings the kit's `checkSeries` marks `ok`, with a value inside -1..1 (the kit's `optical_ok`). Held-back drops, readings thrown out as haze and readings with no value are never used, on either side of the comparison. Readings come through `cropHealthByZone`, so the plan's history limit applies.

## Overlap with the existing history and change rules

- `change-rules.mjs` (change alerts) looks at **one zone against its own past**: two clear passes in a row both well below the highest of the previous 35 days. It fires on a sudden drop and tells someone. PersistenceIQ looks at **one zone against its neighbours on the same day**, over many passes, and alerts nobody. A whole farm drying down together can raise change alerts but no persistence flag; a zone that has always run behind can raise a persistence flag but no change alert.
- `history-rules.mjs` only decides how far back readings go for a plan. PersistenceIQ inherits that through `cropHealthByZone` and adds nothing to it. A zone's 45-day window is always well inside any plan's history.
- `crop-series.mjs` (`checkSeries`) decides which readings are trusted; both features above and PersistenceIQ use the same answer.

## Thresholds and where they came from

All are **provisional triage settings**. The kit itself says "Thresholds are exploratory". None is field-tested.

| Setting | Value | Source |
|---|---|---|
| deficit | -0.10 or lower | RF2 kit `panel()` |
| window | 45 days, last 5 | RF2 kit `panel()` |
| need | 4 of 5 | RF2 kit `panel()` |
| stale | more than 14 days | RF2 kit `panel()` |
| peers | at least 2 other zones of the same type | ours, this package |

## Consent and origins

No farm consent is asked: greenness comes from free public satellite imagery already in crop health. Customers see observed rows only: a farm marked as a public reference (`farm.public_reference`) is judged only for a demonstration account, labelled on screen; any other account gets `unavailable('simulated_only')` for every zone.

## Outside sources

None called.

## What was left out, and why

- **Replaying prior scouting flags privately** (the kit's private adapter): those are one farm's private files outside the repo; nothing of them is used or copied.
- **Matching crop, stage, cultivar, management**: not stored per zone in a way that could be matched.
- **Alerts and notification drafts**: a flag is a reason to look, not news; review drafts are another package (`review-drafts`).

## Settings

`FARM_RF2=1` to have the route at all. Nothing else.

## Tests

- `node --test tests/unit/persistence-iq.test.mjs` (12): the peer, 4 of 5, 3 of 5, too few, the 45-day window, stale, as-of, set-aside readings, same-day median, and judged on the unrounded gap like the kit (0.60 against 0.70 does not count; a gap of -0.0996 shown as -0.100 does not count).
- `node --test tests/unit/field-watch-flag.test.mjs` also checks this feature with the flag off.
- `node scripts/dev/test.mjs --features field-watch,persistence-iq tests/integration/persistence-iq.test.mjs` (17): flagged and not flagged, no reference (pond, one-field farm), no data, too few, stale, as-of replay, reading twice changes nothing, public reference hidden from a customer and shown to a demo account, another customer 404, viewer cannot change anything, bad input 400, off refused, paused readable, crop health off refused, not in plan 402, migration safe to re-run and never sets state.
