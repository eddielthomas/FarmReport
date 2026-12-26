# FieldWatch (`field-watch`)

Built 2026-12-23 as RF2 package A, not switched on. Needs `crop-health` (and with it `scan.optical`) to be on, and the whole RF2 family behind `FARM_RF2=1`: with the flag off no route is added and every handler answers 404.

## What it does

For every zone of a farm, on the Crop tab:

- the newest **clear** greenness (NDVI) reading, its date and how many days old it is;
- how many clear readings there are and from when, the longest gap between two of them, and each gap longer than 20 days, in words;
- how many readings were set aside as possibly hazy (not yet confirmed, or thrown out) or had no value; the next check counts only the held-back readings newer than the newest clear one (`pending`), since those are the ones the next clear pass can still settle;
- the crop stage, **only** where the grower stored one in irrigation planning (`farm.irrigation_zone`), with the day it was set. Otherwise the screen says no stage is set. FieldWatch never guesses a stage.

Choosing a zone lists every clear reading the customer's plan shows, newest first, with the days since the one before. Nothing is stored and nothing is alerted.

Routes (all `GET`, `needs: view`, reading only, so they keep working while paused):

- `/farm/farms/:farmId/field-watch`: every zone, with the newest 12 readings each.
- `/farm/farms/:farmId/field-watch/zones/:zoneId?limit=1..500`: one zone, up to 500 readings (newest kept; `more` says when older ones are left out).

Any other query parameter, a repeated one, or a limit outside 1..500 answers 400. A farm or zone that is not the customer's answers 404.

Each zone answers in the RF2 frame (`finding()` / `unavailable()` in `_rf2/shared.mjs`): observation, no inference (FieldWatch draws none), alternatives, age, support counts, the next practical check, `provisional: true`. A zone with no clear reading answers `unavailable('no_data')`, never a zero.

## How it differs from the Crop health panel

Crop health draws the season chart and gives the headline change over about 30 days, with every reading including the held-back ones. FieldWatch draws no chart and makes no change claim. It answers a narrower question: what is the newest reading we trust for each zone, how old is it, how irregular are the passes behind it, and what was set aside. It reads the very same stored readings through the kit's `cropHealthByZone`, so the two can never disagree.

## How each number is made

- **Readings**: `cropHealthByZone` from the kit: `farm.observation` rows with `measurement = 'ndvi'`, checked by `checkSeries` and already cut to the plan's history limit (`platform.history_from`). The page also returns `history_from` and says it.
- **Clear (qualified)**: `checkSeries` marks it `ok` (a sudden drop of more than 0.10 is not believed until the next pass agrees) and the value is inside -1..1. Everything else is counted as set aside, never shown as the newest.
- **Gap**: whole UTC days between one clear reading and the one before. The first shown reading has no gap (null).
- **Age**: whole days from the newest clear reading to now.
- Values are rounded to 3 decimals in the answer and shown to 2.

## Thresholds and where they came from

Both are **provisional triage settings**, not field-tested:

| Setting | Value | Why |
|---|---|---|
| Long gap | more than 20 days | The same as `CONFIRM_DAYS` in `crop-series.mjs`: past it a drop can no longer be confirmed by the next pass. |
| Old newest reading | more than 21 days | The same as `STALE_DAYS` in `change-rules.mjs`: older news is not an alert. |

## Consent and origins

No farm consent is asked: greenness comes from free public Sentinel-2 imagery already in crop health (contract, `rf2-contract.md`). Customers see observed rows only. A farm marked as a public reference (`farm.public_reference`, 640) is shown only to a demonstration account (`platform.demo_account`), with a "Demonstration" line on screen; any other account gets `unavailable('simulated_only')` for every zone and no readings.

## Outside sources

None called. The readings were fetched earlier by the crop reader from Sentinel-2 L2A (Copernicus, via Earth Search); their terms are covered in the crop reader's own notes (not re-checked for this feature).

## What was left out, and why

- **Matching source scenes and retained pixels, validating area and GPS position** (RF2 board acceptance for FieldWatch): the app does not process images (decision D1). Scene ids are stored with each reading but not checked here.
- **Crop stage per reading**: only the grower's current choice is stored, not a stage per date, so the stage is shown once per zone with the day it was set.
- **A map of zones**: the farm page already has one; zone selection here is a list.

## Settings

`FARM_RF2=1` to have the routes at all. Nothing else.

## Tests

- `node --test tests/unit/field-watch.test.mjs` (8) and `node --test tests/unit/field-watch-flag.test.mjs` (3: with the flag off, no routes and every handler answers 404 without the database).
- `node scripts/dev/test.mjs --features field-watch,persistence-iq,irrigation-planning tests/integration/field-watch.test.mjs` (19): another customer 404 on every route, viewer reads and cannot change anything, off refused, paused readable, crop health off refused, not in plan 402, bad input 400, reading twice changes nothing, missing stays missing, plan history limit, stage only where stored, public reference hidden from a customer and shown to a demo account, migration safe to re-run and never sets state.
