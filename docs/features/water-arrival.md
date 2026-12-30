# Water arrival clock

**Catalogue id:** `water-arrival` (RF2 combination 5). Depends on `response-iq`. Built 2026-12-29, not switched on (state `planned`).
**Server:** `app/api/v1/farm/features/water-arrival/` · **Database:** `677_feat_water-arrival.sql` (no tables; reads `farm.irrigation_window`, `farm.irrigation_window_probe` and `farm.instrument_reading` from 657) · **Screen:** `app/src/crm/features/water-arrival/index.tsx` (Water tab, "When does water reach the probes?")

The RF2 board's row: *"Meter start + port response + depth, learned separately for each block. Notify only after expected arrival window and valid sensor coverage. Show early, delayed and unknown."*

## What it does

For each block (zone), depth and probe: how long water usually takes to reach the probe after the meter starts, learned from that block's own past waterings. For each watering, whether each probe was **on time**, **earlier than usual**, **later than usual**, still **waiting**, or **can't tell** (and why).

`GET /farm/farms/:farmId/water-arrival[?zone_id=…]` (everyone in the account; keeps working while paused):

- `blocks`: per block, depth and probe, the clock it has now (after its newest watering), or "still learning" with how many arrivals it has.
- `waterings`: the 100 newest waterings, each probe judged, with the RF2 frame (observation, inference, alternatives, support, next check) and a headline status per watering.
- `settings`: every threshold below, so the screen states them.

The farm's own records need its data agreement (`consentOf`, as response-iq). Windows another loader imported with origin `public_reference` (Gallipoli) or `simulated` (Pivot 07) are shown only to demonstration accounts, labelled; a customer sees `observed` only. Clocks never mix origins or blocks. Every route answers 404 unless `FARM_RF2=1`.

## How each number is made

**Arrival lag.** The window's `onset_h` from farm-instruments (`derive.mjs`): hours from the start of the first metered interval with water to the first good probe reading 0.003 (volumetric fraction) or more above the probe's baseline (mean of its good readings 4 to 2 hours before), within the response period: 12 hours for depths under 45 cm, 24 hours for 45 cm and deeper. The same 0.003 and periods as response-iq. A unit test checks these constants against `derive.mjs`.

**Which waterings teach the clock and can be judged.** Only waterings that are:
- rain-free: a gauge covers the period and read exactly 0 (no gauge, rain, or an unusable reading: "can't tell");
- alone: no other watering inside the response period;
- timed: for windows worked out from readings, the meter's first interval with water is two hours or shorter (derive.mjs's own limit; longer, or no reading before it: "no meter start");
- with valid sensor coverage for that probe (below).

**Sensor coverage.** For windows worked out from the farm's readings, the probe's good readings in its response period are read from `farm.instrument_reading`. A gap of more than **2 hours** between good readings (counting from the meter start) is a sensor gap. A rise counts only if there was no such gap before it. A missing rise counts only if readings continue to the point being judged; a short gap at the very end of the period (2 hours or less) counts as covered, like one inside it. Imported windows (Gallipoli, Pivot 07) carry no readings: their rise and onset are taken as the source gave them, and every finding says "as recorded by the source". Pivot 07 has only a before and an after reading a day, so its waterings cannot be timed and show "can't tell".

**The clock for one probe.** From its newest **30** qualifying waterings within **365 days** before the watering being judged:
- *middle*: the median of its arrival lags;
- *spread*: 1.4826 × the median absolute deviation from the middle (for normally spread values this equals the standard deviation; it is not pulled by a few odd waterings);
- *expected window*: middle ± max(3 × spread, 0.5 hours, the record's own time step), never before the meter start and never past the end of the response period. The time step is the median of each arrival's resolution (the gap before the onset reading plus the meter's first interval) for windows worked out from readings, or the smallest step between different lags for imported windows (Gallipoli's is 15 minutes).
- A probe needs **8 arrivals** before it gets a window ("still learning" until then).

**Each watering is judged only against waterings before it.** So the history is a replay of what would have been said at the time, and adding a later watering never changes an earlier verdict (unit tested).

**Statuses.**
- *On time*: the lag is inside the window. *Earlier than usual*: before it. *Later than usual*: after it (`arrived_late`).
- *Later than usual* with **no rise** (`no_rise`): readings continue past the window's end and the probe did not rise, and the probe rose after at least **4 of every 5** of its past judged waterings. A probe that rose less often than that gets "can't tell: this probe often does not rise" instead, so a probe outside the wetted patch does not raise false notices.
- *Waiting*: no rise yet, readings stop before the window's end, and the window's end has not come. *Can't tell* once it has passed: "readings stop" or "sensor gap".

## Thresholds and where they come from

All are **provisional triage settings** (RF2 board: "Thresholds are provisional triage settings"), not fitted to any farm.

| Setting | Value | Where from |
|---|---|---|
| Rise | 0.003 | the kit (`farm.py` `hit`), as response-iq |
| Response periods | 12 h / 24 h, 45 cm line | farm-instruments `derive.mjs` (kit README) |
| Meter start limit | 2 h | `derive.mjs` (kit's two-hour clock uncertainty) |
| Sensor gap | 2 h | chosen here, the same two hours |
| Arrivals needed | 8 | chosen here: fewer and one odd watering moves the middle and spread a lot; eight is a month of twice-weekly waterings |
| Window | middle ± 3 robust spreads | Leys, Ley, Klein, Bernard and Licata (2013), "Detecting outliers: Do not use standard deviation around the mean, use absolute deviation around the median", *Journal of Experimental Social Psychology* 49(4), 764–766, who call 3 "very conservative" (2.5 their default). Chosen to keep false notices down |
| 1.4826 | MAD to standard deviation | the usual consistency constant for normally spread values |
| Narrowest window | ± 30 min | chosen here: probe and meter clocks are rarely better than this |
| Arrival share for "no rise" | 4 of 5 | chosen here |
| History | newest 30 within 365 days | chosen here, so the clock follows the season |
| Notices | last 14 days | the kit's `notify.py` freshness (rehearsal default) |

On the Gallipoli reference record (20 rain-free waterings, 2022), checked read-only on 2026-12-29: Port 3 at 30 cm learns a window of 0 to 1 h 37 min (middle 30 min) from 18 arrivals; the 2,052 L watering of 21 September and the watering of 7 October show it "later than usual" with no rise, and 23 September "later than usual" at 9 h. Port 4 at 60 cm is "later than usual" with no rise on 21 September too (it had risen after 14 of its 17 earlier waterings); from 23 September, at 14 of 18, a missing rise there is "can't tell". Ports 1 and 5 at 30 cm and 6 at 60 cm rise after 35 to 60% of waterings, so a missing rise there is always "can't tell", not late. Port 2 never gets a window (2 arrivals). That is one research orchard, not a test of accuracy.

## Notices

A worker (`SCAN_WORKER=1`, every 15 minutes, `checkFarm` / `checkAll`) raises one farm alert of kind **`water-late`** per watering with a probe later than usual:

- only on the farm's own `observed` records (never a reference or a simulation), only with the current data agreement, only for farms whose customer may use this capability (`farmsWith`, `access`);
- only for waterings that started in the last **14 days**, and only once the window has passed with readings to show it (that is what "later than usual" already requires);
- one per watering (`dedupKey` `water-late:<window source id>`), bundling every late probe; running again raises nothing new;
- words: the block, the watering's start in the farm's time zone, each late probe with its usual window, "a reason to check, not a diagnosis", and what to check. No coordinates, no ids in the words;
- it closes itself (`closeAlert`) with `data_changed` when the watering is gone or no longer late, and `passed` when a later qualifying watering in the same block reaches every one of those probes on time or early.

`raiseAlerts` is the platform's alert path. The notices **always show on screen**, and are **emailed to the people who get farm alerts**, like other alerts: the owner decided on 2026-12-29 that late-water emails go on together with the feature (`694_feature_decisions.sql`). The emails keep their own switch, `platform.alert_kind_email` (691), the "Alert emails" block of this item on the control page: it is now **on**, and staff can turn it **off** (with a reason) without touching the feature. While it is off the notices are only shown on screen, and turning it back on emails only notices raised after that, not the ones already on screen. 691 added the switch set to off; 694 turns it on only if no member of staff has set it since. Other alert kinds are emailed as before. The customer-facing limits say so: "Late waterings of the last 14 days raise a farm alert, shown on screen and emailed to the people who get farm alerts. Report.Farm can switch these emails off." Reworded limits need approving again on the control page.

The notices appear in the platform's alert list only for customers who may read `water-arrival` (`alertKinds`). Action cards and field visits do not take this kind (their list is fixed in `action-cards/checklists.mjs`).

## Left out, and what it never says

- It never says why water was late or missing, never that water was lost, and never a leak or its place. Each late finding lists alternatives (low flow or pressure, a blocked emitter, a valve opening later than the meter shows, a small watering, a probe outside the wetted patch or out of contact) and a next check.
- It does not allow for how much water was given, the crop, the season or the soil's starting wetness. A small watering can be late or never arrive.
- Dry comparison periods (controls) are not used: they have no meter start.
- No automatic action, ever.

Settings: `FARM_RF2=1`, `SCAN_WORKER=1` for notices. No outside services.

## Tests

`app/tests/unit/water-arrival.test.mjs` (rules), `app/tests/integration/water-arrival.test.mjs` (routes, consent, origins, notices, the switch):

```
node scripts/dev/test.mjs "tests/unit/water-arrival.test.mjs"
node scripts/dev/test.mjs --features farm-consent,farm-instruments,response-iq,water-arrival tests/integration/water-arrival.test.mjs
```
