# ResponseIQ

**Catalogue id:** `response-iq` (RF2, package C). Depends on `farm-instruments`.
**Server:** `app/api/v1/farm/features/response-iq/` · **Database:** `659_feat_response-iq.sql` (no tables; reads `farm.irrigation_window` and `farm.irrigation_window_probe` from 657) · **Screen:** `app/src/crm/features/response-iq/index.tsx`

## What it does

For each watering and depth: whether the soil probes rose, by the RF2 kit's two rules, with the dry comparison periods (controls) shown beside the waterings and tallied apart.

`GET /farm/farms/:farmId/response-iq[?zone_id=…]` (everyone in the account): the 200 newest windows, each depth judged, the nearest control to each watering (same zone, within 14 days), and per zone and depth: waterings with a rise / waterings judged, and controls with a rise / controls judged.

The farm's own windows need its data agreement. Windows another loader imported with `origin = 'public_reference'` or `'simulated'` (Gallipoli, Pivot 07) are shown only to demonstration accounts, labelled; a customer sees `origin = 'observed'` only. Every route answers 404 unless `FARM_RF2=1`.

## How each number is made

- **Majority rule** (`farm.py` `hit`, the orchard rule): a depth responds when at least 2 of its 3 probes rose (peak minus baseline) by 0.003 volumetric fraction (0.3 percentage points) or more. Applied only where a depth has exactly three probes, each with a rise; otherwise `unavailable('no_data')` with `needs_three_probes` or `probe_reading_missing`.
- **Pre/post difference** (`farm.py` `panel`, the general rule): the reading at the end of the response period minus the baseline, averaged over the depth's probes. Below 0.003 the kit asks to "verify flow and probe contact". Imported windows carry no pre/post value: shown as unavailable.
- **Rain state**: `dry` (0 mm), `rain` (more), `unknown` (no covering gauge: no reading, or a blank one), `unusable` (a reading is there but is not a number, not finite or below zero).
- **Next check with rain**: the kit judges only rain-free waterings (`panel`: `rain == 0`). When rain fell in a watering's window, or no gauge covers it, the depth is still shown, but the next check says rain was in the window (or could not be ruled out) and to look again after the next rain-free watering, instead of asking to check the flow and the probes. When the window's rain reading is `unusable`, the next check is its own: "The rain reading for this period can't be used; check the gauge record." In all three cases the pre/post "ask for a check" inference is left out, and a majority rise is not credited to the watering. Only the recorded `rain_mm` is used: the window holds no forecast.
- **Next check with an overlap**: a rain-free watering with another watering inside its response period is shown, but the next check says so and asks to look again after a watering that stood alone, instead of asking to check the flow and the probes; a rise is not credited to this watering alone.
- **Tallies** count only rain-free waterings without another watering inside their response period, and only depths the majority rule could judge. A watering with rain, no gauge or an unusable rain reading is left out.
- Depth 45 cm or more is "deep", less is "shallow".

## Thresholds

0.003 and the 2-of-3 rule are the kit's; the 45 cm line and the 14-day nearest control are chosen here. All are **provisional triage settings** (RF2 board), not fitted to any farm.

## Left out, and what it never says

- No interpretation across depths or probes (kit README: "No automatic interpretation across depths or probes").
- It never says water was lost, wasted or leaked, or why a depth did not respond. Each finding lists alternatives (probe placement, late arrival, probe contact) and a next check.
- No arrival-lag learning (that is `water-arrival`: built, switched off).

Setting: `FARM_RF2=1`. No outside services.
