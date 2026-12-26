# Irrigation receipt

**Catalogue id:** `irrigation-receipt` (RF2, package C; board combination 1, "Delivery receipt"). Depends on `water-iq` and `response-iq`.
**Server:** `app/api/v1/farm/features/irrigation-receipt/` · **Database:** `660_feat_irrigation-receipt.sql` (no tables) · **Screen:** `app/src/crm/features/irrigation-receipt/index.tsx`

## What it does

One receipt per watering: what the meter delivered, whether rain fell around it, whether the shallow and deep probes responded, surface heat and soil-electrical estimates, the next practical check, and always **"Water loss: undetermined"**. It never says water was wasted, lost or saved (RF2 board: "Do not label any amount wasted").

| Route | Who |
|---|---|
| `GET /farm/farms/:farmId/irrigation-receipt` | everyone in the account: the 100 newest receipts and a summary |
| `GET /farm/farms/:farmId/irrigation-receipt/:windowId` | one receipt (404 for a control period or a window the caller may not see) |

Needs the farm's data agreement for its own windows; reference and simulated windows only in demonstration accounts. Every route answers 404 unless `FARM_RF2=1`.

## How each part is made

- **Delivered**: the window's metered litres (from farm-instruments, or the imported research value); unknown when part of the meter record could not be read. Shown in gallons.
- **Rain**: none / rain fell (with inches) / not known.
- **Shallow and deep**: the kit's majority rule per depth (≥ 2 of 3 probes rise ≥ 0.003) and the pre/post difference. A band responded if any depth in it did; not responded if every judged depth said no; not judged when none could be judged.
- **Surface heat and soil electrical**: read from `farm.science_estimate` (package D, 662) for the zone and the watering's local day, when that table exists. Shown only when `maturity = 'QUALIFIED'` with a value and an uncertainty: heat as a °F difference against matched neighbours (K × 1.8), moisture as percent by volume. Otherwise `unavailable('not_qualified')` or `unavailable('no_data')`. If the table is missing or cannot be read, `no_estimates_yet`. Decision D1: this app fits no model; the AGEO experimenter works those numbers out.
- **Next check** (first rule that applies): meter gap → check the meter record; rain unknown → bring in the rain record; rain → compare with a dry-day watering; overlapped → compare with a watering that stood alone; not judged → check the probes were logging and the start is timed within two hours; no shallow response → compare probe placement with where the water goes, and the flow log with the meter (the kit's "Compare port placement and flow log"); shallow yes, deep no → review the depth response; else routine review.
- **Summary**: waterings on dry days without an overlap, the gallons metered on them (waterings with a meter gap are counted apart and not added in), and how many and how many gallons had no majority rise at the shallow probes (the kit's "flagged windows", e.g. Gallipoli's 156,636 L of 565,731 L). These are the ones to look at first: not waste.

## Thresholds

The kit's 0.003 and 2-of-3, and the 45 cm shallow/deep line: **provisional triage settings**. The response rules repeat `response-iq/rules.mjs` (features may not import from each other); keep them alike.

## Left out

- No application method, probe distance or "was this expected" fields on the receipt yet (board: "Record application method, probe distance and whether this was expected"); field visits (action-cards, package B) are where those belong.
- No cost, loss, saving or yield figure, ever.

Setting: `FARM_RF2=1`. No outside services.
