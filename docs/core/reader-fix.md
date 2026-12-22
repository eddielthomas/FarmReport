# Crop reader fix: impossible NDVI and silent hangs (2026-12-21)

Branch `farm/security-and-crop-health`. Found while reading real Sentinel-2 history for the demo portfolio (`farm_demo_test`, see `demo/acceptance/acceptance.md`).

## 1. NDVI outside -1..1, and readings from fewer than 25 pixels

**What was stored.** In `farm_demo_test`, 347 NDVI readings were outside -1..1 (346 above 1, the largest 9.8e13; 1 below -1). All are dated January to March 2025 and come from 25 scenes. Another 20 readings had fewer than 25 valid pixels (6 of them also outside the range).

**Cause (confirmed, 2026-12-21 review): the offset was taken off twice.** Since processing baseline 04.00, ESA's L2A files hold reflectance x 10000 + 1000 (BOA_ADD_OFFSET). Earth Search's items still say so in their metadata: red and NIR list `scale 0.0001, offset -0.1, nodata 0`, both on items flagged `earthsearch:boa_offset_applied: true` and on items flagged `false`. The old reader added the -0.1 for `false` items only. But Earth Search's files already have the offset taken off, whatever the flag says. This was measured, by reading the red band's overview from public Earth Search files (DN = the stored number):

| item | baseline | flag | median DN | share of pixels under 1000 |
|---|---|---|---|---|
| `S2B_10SEH_20210226_0_L2A` | 02.14 (no offset exists) | false | 340 | 98% |
| `S2B_10SEH_20210226_2_L2A` (the same pass, reprocessed) | 05.00 | true | 347 | 98% |
| `S2B_10SEH_20250225_0_L2A` | 05.11 | false | 402 | 98% |
| `S2B_10SEH_20250222_0_L2A` (a bad scene) | 05.11 | false | 578 | 91% |
| `S2C_30TYQ_20250216_0_L2A` (a bad scene) | 05.11 | false | 616 | 89% |
| `S2A_30TYQ_20250317_0_L2A` | 05.11 | true | 631 | 90% |
| `S2C_17SPC_20250308_0_L2A` (a bad scene) | 05.11 | false | 1476 | 36% (hazy) |
| `S2C_17SPC_20250311_0_L2A` | 05.11 | true | 703 | 92% |

The same pass with no offset (02.14) and flagged true (05.00) has the same numbers, so flag-true files lack the offset and the old reader was right to leave it out there. Flag-false files look the same as their flag-true neighbours. In files that still had the offset, a DN under 1000 would mean negative reflectance, so most of a scene could not be under 1000. So flag-false files lack it too, and taking 0.1 off again made every reflectance 0.1 too low. On dark winter ground red went below zero and NDVI went above 1 (enormous when the sum was near zero). The eoreader project reached the same conclusion for Element84 files (github.com/sertit/eoreader/discussions/120), noting that the flag is unreliable. Element84's own page says to add any non-zero listed offset. That is wrong for these files.

Across `farm_demo_test`, each stored scene's flag was looked up on Earth Search (974 scenes, read only). 29 scenes are flagged false, all from 21 Jan to 10 Mar 2025, behind 427 readings. All 347 out-of-range readings come from them, and none of the 22,228 readings from flag-true scenes is out of range. The 80 in-range readings from those 29 scenes are biased as well.

Separately, the minimum-pixel check ran before the masks (25 pixels in the outline). Only 80% of those then had to be clear, so a reading could be stored from as few as 20 pixels. 11 such readings come from flag-true scenes.

The first version of this fix (before the review) assumed the offset handling was right and only masked the negative pixels. That would have hidden the symptom on dark ground and kept every other reading from those passes 0.1 too dark in both bands.

**Fix (`app/services/crop-reader/crop_reader.py`).**

- `OFFSET_IN_FILES = True`: `measure()` never adds the listed offset to Earth Search files, whatever the flag says. Results for flag-true items are unchanged, and those are all but 29 of the scenes read so far. `ndvi()` still takes the choice as an argument, so a future source whose files do carry the offset can pass `False`.
- `has_data()`: a pixel holds data only if it is not the asset's `nodata` value (0 when the asset names none) and not saturated (the top of an integer file's range, 65535).
- `ndvi()`: a pixel counts only when red and NIR both hold data, are both finite and both above 0 after scaling. The denominator must be positive, and the division happens only where it is. Every valid value is therefore within -1..1, and a final `abs(v) <= 1` check makes sure no later change can break that.
- `measure()`: the 80% clear rule now applies after these masks. When the scene map says the outline is clear but too many pixels have no usable reflectance, the pass is held back with the new reason `invalid_reflectance`. When fewer than 25 pixels are left after all masks, it is held back as `too_few_pixels`.
- One original reader test encoded the bug: `test_offset_is_added_only_when_the_file_lacks_it` expected 0.5 for DN 2000/4000 on a flag-false item. That is the double subtraction. It is now `test_the_listed_offset_is_never_taken_off_again`, which expects 0.333 for both flags. The other eight original tests are unchanged and pass.

**Defence in depth.**

- `opticalRow()` in `scans/adapters.mjs` turns a reading outside -1..1 (or not a number), or one with fewer than 25 pixels, into a held-back row (`invalid_ndvi` or `too_few_pixels`). This covers the scan engine and the history backfill.
- `storeReading()` in `scans/engine.mjs` never stores NDVI outside -1..1, whichever adapter sent it, and logs `[scans] impossible value not stored` with the value, zone, date and scene. The scan run counts it as held back. `history.mjs` now checks first as well (2026-12-22): a refused impossible value is not stored, not counted as read, logged as `[history] impossible value not stored`, and counted in `read()`'s new `refused`.

**Readings already stored: `app/api/v1/db/sql/630_reader_invalid_ndvi.sql`.** Nothing is deleted. A reading is set aside when it came from one of the affected passes, or when its stored numbers show it is wrong:

| reason | rule | rows in `farm_demo_test` (dry run, read only) |
|---|---|---|
| `offset_subtracted_twice` | its scene is one of the 29 flag-false passes listed in the migration | 427 |
| `outside_range` | the value is outside -1..1 | 347 (all also in the row above) |
| `pixels_outside_range` | the value is inside the range, but its p10, median or p90 is not | 27 (all also in the first row) |
| `too_few_pixels` | under 25 pixels | 20 (11 from flag-true scenes) |

In total, 438 rows are set aside: 427 from the affected passes, plus 11 with too few pixels.

How a row is set aside:

- `measurement` changes from `ndvi` to `ndvi_invalid`.
- `external_id` gets the prefix `invalid:`.
- `props.invalid` records the reasons, the old measurement, the migration name and the time.
- The value, scene id and pixel statistics stay.

Every view, alert, report, export and the history planner selects `measurement = 'ndvi'` (checked one by one: crop-readings, change alerts, attention, executive, lender, passport, season, stewardship, data export, report-command and history). So none of them sees these rows. If the fixed reader reads the same pass again, it stores the reading under the normal `ndvi:` id, next to the set-aside row. The migration is safe to run again.

**Alerts built on those readings.** 630 also closes every greenness-drop or below-minimum alert that is still open or seen and whose evidence (`before`, `first` or `second`) is a set-aside reading in the same zone (matched to the second):

- `status` becomes `resolved`, `close_reason` becomes `invalid_reading`, and `close_note` says why.
- The evidence is kept.
- The dedup key becomes `invalid:<alert id>:<old key>`, so a real change on the same dates can open its own alert.

Left open, such an alert could never recover, because its "before" could be 1e14, and it would block every real alert in that zone. In `farm_demo_test` no alert of any status points at a set-aside reading (dry run), so nothing would close there. The development database `farm` was not looked at. Reports show the closed alert's outcome as plain "Closed", and the data export shows "invalid reading". A wording of its own would go in the report features' `CLOSED` maps, which are outside this change.

**The raw observations list (changed 2026-12-22).** `GET /farm/observations` leaves out set-aside rows (any measurement ending `_invalid`). Only platform staff get them, and only when they ask: `?measurement=ndvi_invalid`, or `?include_set_aside=1` for every measurement. A customer asking either way gets the list without them. The rows stay in the database as evidence.

**Not covered: other databases.** The list of 29 scenes is what `farm_demo_test` had read. A database that read other flag-false passes still has their readings as `ndvi`, unless they are out of range or have too few pixels. To find them, look up each stored `scene_id`'s `earthsearch:boa_offset_applied` on Earth Search, then add the scenes to the list in a later migration or read those seasons again. To get true values back for the set-aside passes, read them again with the fixed reader, for example by putting the affected `farm.history_chunk` seasons back in the queue. That changes data, so it is the owner's decision, and the migration does not do it.

**Tests.**

- `services/crop-reader/test_crop_reader.py`, using small made-up arrays:
  - `ndvi()` adds a listed offset only when told the file lacks it;
  - negative and zero reflectance is left out;
  - nodata (the default and the asset's own value) and saturated pixels are left out;
  - a zero denominator is left out without dividing (numpy warnings are turned into errors);
  - random arrays never give a value outside -1..1.
- In the same file, through `measure()`:
  - the listed offset is never taken off again, for either flag (0.333 for DN 2000/4000);
  - dark winter ground (red DN 900) on a flag-false pass is read as 0.09, not pushed below zero;
  - a few saturated pixels are left out of the mean;
  - a clear outline with no usable reflectance (a source whose files carry the offset) is held back as `invalid_reflectance`;
  - 24 valid pixels are held back as `too_few_pixels`.
  - 18 tests pass.
- `tests/unit/reader-fix.test.mjs` tests `opticalRow` with the real stored value 97705212254824.69, the range edges, NaN and the pixel counts.
- `tests/integration/reader-invalid-ndvi.test.mjs`:
  - as a control, the impossible values raise a greenness-drop alert whose "before" is 9.8e13;
  - 630 closes that alert (`resolved`, `invalid_reading`, with a note, evidence kept, not deleted); `checkFarm` then opens nothing, and the crop-health series and `/farm/observations?measurement=ndvi` leave the readings out;
  - a real drop in the same zone then opens a new alert;
  - set-aside rows keep their evidence and reasons, and running 630 again changes neither readings nor alerts;
  - the in-range rules work, including an ordinary-looking reading from a listed pass;
  - `storeReading` refuses 2.84, logs it, and stores 0.31.

## 2. The reader going silent

**What was seen.** In the demo run the reader stopped printing for RF-05, RF-13 and RF-14, using no CPU. The driver stopped it after about 4 minutes. Without the driver, the engine would have waited until its 45-minute limit.

**Cause: not established.** The `_rasterize(` that was read as the hang location is the last stderr line. That line is the source line Python prints under a `ShapeSkipWarning` raised in `rasterio.features.rasterize` (reproduced with an empty polygon). Python prints a warning only once per location, so that line may have been printed long before the silence. RF-05's run had no stderr at all. The zones of the three runs are all valid, small, single polygons (5 to 98 points), so a huge or degenerate outline is ruled out. Two causes remain possible, and neither can be proved without catching it in the act:

- a stalled HTTPS range read (`GDAL_HTTP_TIMEOUT=60` with 3 retries already allows about 4 minutes of silence for one file);
- a deadlock between GDAL and Python threads (six reader threads).

**What changed.**

- **Idle watchdog (`scans/adapters.mjs`).** The constant `IDLE_LIMIT_MS` is 10 minutes. Each line the reader prints resets it. When it runs out:
  - only that reader is stopped;
  - the run fails with `reader_stalled: no output for 600 s, stopped`, which `farm.scan.error` records;
  - the last 4,000 characters of the reader's stderr go to the server log.
  - Readings already stored are kept. The 45-minute limit stays as well.
- **Progress lines (`crop_reader.py`).** After each search page and each file read, the reader prints `{"type":"progress"}`, at most every 30 seconds. `runReader` reads them to reset the watchdog and passes nothing on. So a slow but working reader is never stopped, and a silent one really is stuck.
- **Stack dump on stall.** After 240 seconds with no output, the reader writes every thread's Python stack to stderr (`faulthandler.dump_traceback_later`, re-armed on each line). The watchdog's log line then shows where it was stuck. The next occurrence will name the cause.
- **Network bounds.**
  - GDAL gives up on a connection after 20 s (`GDAL_HTTP_CONNECTTIMEOUT`) and on a transfer slower than 1 byte/s for 30 s (`GDAL_HTTP_LOW_SPEED_TIME` and `_LIMIT`).
  - The STAC search uses `timeout=(20, 60)`.
  - All of these are defaults, so the environment can override them.

**Tests (`tests/unit/reader-fix.test.mjs`).**

- A silent reader is stopped with `reader_stalled`.
- Run side by side, only the silent reader is stopped. One that prints progress for longer than the idle limit finishes, and its progress lines are not passed on.
- A reader that has said `done` is not counted as stalled.
- The existing `tests/unit/reader.test.mjs` passes unchanged.

**Not verified.** The reader was not run against real imagery after the fix, so the hang has not been reproduced. Context7 was over its monthly quota, so the GDAL HTTP option names come from GDAL's configuration-option list as I know it and were not checked against current docs.

## 3. Follow-up: NDRE/NDMI on `wave5/acr01-prep`

**Done 2026-12-22** on that branch (commit `62cdcb6`, not merged): `OFFSET_IN_FILES`, `has_data()` on every band and each B08 pixel, one `ratio()` with `where=` and the -1..1 check for NDVI, NDRE and NDMI, 25 NDVI pixels after the masks, the clearest image per day (NDVI is measured for each image, the 20 m bands are read for the kept one only), the adapter's last check, and the exporter's duplicate rule moved to the clearest image (`acr01-export-r3`, reader `crop_reader.acr01-r2`). Its engine still has no `POSSIBLE` check of its own; main's (NDVI only) arrives at the merge, and NDRE/NDMI should then be added to it. The notes below are what was found before.

When the notes below were written, the branch `wave5/acr01-prep` (worktree `D:/Projects/FarmReport-wt/acr01-prep`) had only been read.

- **Its offset handling has the same double subtraction, in NDVI and in NDRE/NDMI.** `_reflectance()` adds the listed offset when `earthsearch:boa_offset_applied` is false (`crop_reader.py` line 129). Its tests `test_offset_is_added_only_when_the_file_lacks_it` (in both `test_crop_reader.py` and `test_crop_reader_coarse.py`) encode the bug. Take this branch's `OFFSET_IN_FILES` rule and change those tests the same way. Its test of "B05 below the offset" needs the same rewrite.
- **`measure()` on that branch still has the old NDVI mask.** It uses `ok = clear & (nir > 0) & (n + r > 0)`. When the branches meet, take this branch's `has_data()`, `ndvi()` and the `invalid_reflectance` / `too_few_pixels` reasons. The extra `indices` part should only run after a valid NDVI reading, as it does now.
- **`coarse()` (NDRE = (B8A - B05)/(B8A + B05), NDMI = (B08 - B11)/(B08 + B11)) already requires every band above 0 and holds back fewer than 25 pixels.** Three masks are missing:
  1. Nodata and saturation are tested as `raw > 0` only. Use `has_data()` on B05, B8A, B11 and each B08 pixel, so the asset's own `nodata` value is respected and 65535 is excluded.
  2. B08 at 20 m is the mean of four 10 m pixels, and only their raw DN is checked. All four should hold data and be above 0, not just their mean.
  3. The division has no explicit denominator check or `abs(v) <= 1` guard. It should share `ndvi()`'s pattern (divide with `where=`, then the final check), with tests like the NDVI ones (no double offset, nodata, saturation, zero denominator, under 25 pixels).
- **Defence on that branch.** Once NDRE and NDMI are stored as their own measurements, add them to `POSSIBLE` in `scans/engine.mjs` (both within -1..1). If any were stored from the 29 passes before the fix, extend 630's rule to them in a later migration.

## 4. More than one image of a zone on one day: the clearest is kept (owner, 2026-12-22)

Neighbouring Sentinel-2 tiles overlap, and a pass is sometimes published twice (`_0_` and `_1_` scene ids), so a zone can have several images on one UTC day. The store keeps one reading per zone and day (`ndvi:<zone>:<day>`).

- **Before:** `read_day` sorted the day's scenes by `s2:nodata_pixel_percentage` (ties in the catalogue's order) and stored the first that gave a reading. Which scene that was could depend on the order the catalogue listed them in.
- **Now (`crop_reader.py` `clearest()` / `read_day`):** every scene of the day is measured, and the one with the most usable 10 m pixels over the zone after every mask is kept. Equal counts go to the lowest scene id. A reading always beats a withheld image; when none gives a reading, the withheld one with the highest clear fraction is reported (equal fractions to the lowest scene id). A scene that fails to read is skipped if another gives a reading.
- **One image on a day:** the reading is that image's, exactly as before (tested: same numbers as `measure()` on it).
- **The adapter (`scans/adapters.mjs` `clearer()`, `keepClearest()`):** the same rule for any reader that sends one zone and day twice in a run. A later reading goes on only when it is clearer (it then replaces the stored row, which has the same id); a less clear one is dropped.
- **Cost:** a day with several images now reads each of them instead of stopping at the first good one: more downloads on overlap days. Nothing else changes.
- **Not determined across runs:** the rule holds within one run only. `storeReading` (`scans/engine.mjs`) overwrites the stored row whatever its pixel count, so the most recent run's choice wins in both directions: if the clearest image fails to download on a later run, that run stores the next image and replaces a clearer stored reading; if it failed earlier and succeeds later, the clearer one replaces the less clear. The upsert was left unconditional on purpose, so a corrected reader can still replace an older reading. On the ACR-01 branch the exporter's last stage cannot repair this, because only one row per zone and day is stored.
- **Tests:** `test_crop_reader.py` (the clearest kept, not the first; equal counts to the lowest scene id in either order; one image unchanged; a reading beats a withheld image and a broken file is skipped; the clearest withheld reported; `clearest()` alone), `tests/unit/reader-fix.test.mjs` (`clearer`, `keepClearest`, one image unchanged).

## 5. `farm_demo_test` after 630 and the re-read (2026-12-22)

- **630 applied** with the migrator pointed at `farm_demo_test` (it was the only pending migration). It set aside 438 readings, as the dry run said: 427 from the 29 passes (347 of them outside -1..1) and 11 with too few pixels from flag-true passes. `ndvi` rows went from 22,655 to 22,217. No alert rested on them, so none was closed.
- **Re-read** with the fixed reader through `history.read()` (reader, adapter, `storeReading`), one farm at a time, only for the set-aside zone-days (other days in each window were dropped before the store step; `farm.history_chunk` was not touched). 423 of the 427 zone-days from the 29 passes now hold a valid reading with at least 25 pixels; 4 are withheld as `too_few_pixels`. None of the 11 small-pixel zone-days gained a reading (all withheld as `too_few_pixels` again). No reader errors; no impossible value refused. 8 of the 423 come from a different scene than the set-aside row (the clearest of that day). `ndvi` rows: 22,640; the 438 set-aside rows stay.
- Per-farm counts: `demo/acceptance/acceptance.md` ("The re-read after the reader fix").
- The development database `farm` was not touched.
