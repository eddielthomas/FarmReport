-- =============================================================================
-- 630_reader_invalid_ndvi.sql: NDVI readings the crop reader could never have measured
-- are set aside, not deleted.
-- -----------------------------------------------------------------------------
-- Before the fix in services/crop-reader (docs/core/reader-fix.md) the reader took the
-- processing baseline 04.00 offset (-0.1) off again for passes Earth Search flags
-- earthsearch:boa_offset_applied = false, although their files already lack it. Dark winter
-- ground came out below zero and NDVI was stored above 1 (up to 1e14); every other reading
-- from those passes is biased too, though it may look ordinary. And a zone could be stored
-- from fewer than 25 valid pixels. The fixed reader does neither. This sets aside:
--
--   offset_subtracted_twice  the reading came from one of the passes below: the flagged-false
--                            passes this product had read by 2026-12-21 (checked against
--                            Earth Search one by one). A database that read other such passes
--                            needs them added here, or those seasons read again.
--   outside_range            the value itself is outside -1..1
--   pixels_outside_range     the value is inside, but its median, 10th or 90th percentile
--                            is not: at least a tenth of its pixels were impossible
--   too_few_pixels           fewer than 25 pixels
--
-- Set aside means: measurement 'ndvi' -> 'ndvi_invalid', external_id gets the prefix
-- 'invalid:', and props.invalid says why, when and what it was. Every view, alert, report,
-- export and the history planner asks for measurement = 'ndvi', so none of them sees these
-- rows again; the value, scene id and pixel statistics stay as evidence. A later read of
-- the same pass by the fixed reader stores under the usual 'ndvi:' id, beside it.
--
-- Change alerts still open or seen that rest on a reading set aside here are closed as
-- 'invalid_reading', with a note, never deleted. Left open, such an alert could never
-- recover (its "before" was 1e14, say) and would block every real alert for that zone.
-- Its dedup key becomes 'invalid:<alert id>:<old key>' so a real change on the same dates can open.
--
-- Reading those passes again with the fixed reader is the only way to get their true
-- values back (docs/core/reader-fix.md). Safe to re-run: only rows still marked 'ndvi',
-- and alerts still open or seen, are looked at.
-- =============================================================================

WITH twice(scene_id) AS (SELECT unnest(ARRAY[
  'S2B_10SEH_20250222_0_L2A', 'S2B_10SEH_20250225_0_L2A', 'S2B_10SEH_20250307_0_L2A',
  'S2B_17SPC_20250303_0_L2A', 'S2B_18TWL_20250218_0_L2A', 'S2B_18TWL_20250228_0_L2A',
  'S2B_18TWL_20250310_0_L2A', 'S2B_30TYQ_20250208_0_L2A', 'S2B_30TYQ_20250228_0_L2A',
  'S2B_30TYQ_20250303_0_L2A', 'S2B_30TYQ_20250310_0_L2A', 'S2B_31TFN_20250307_1_L2A',
  'S2C_10SEH_20250121_0_L2A', 'S2C_10SEH_20250128_1_L2A', 'S2C_10SEH_20250207_0_L2A',
  'S2C_10SEH_20250210_0_L2A', 'S2C_10SEH_20250220_0_L2A', 'S2C_10SEH_20250309_0_L2A',
  'S2C_17SPC_20250308_0_L2A', 'S2C_18TWL_20250220_0_L2A', 'S2C_18TWL_20250223_0_L2A',
  'S2C_18TWL_20250302_0_L2A', 'S2C_18TXL_20250302_0_L2A', 'S2C_30TYQ_20250203_0_L2A',
  'S2C_30TYQ_20250216_0_L2A', 'S2C_30TYQ_20250226_1_L2A', 'S2C_30TYQ_20250305_0_L2A',
  'S2C_31TFN_20250121_0_L2A', 'S2C_31TFN_20250131_0_L2A'
]::text[])),
bad AS (
  SELECT o.id,
         array_remove(ARRAY[
           CASE WHEN o.scene_id IN (SELECT scene_id FROM twice) THEN 'offset_subtracted_twice' END,
           CASE WHEN NOT (o.value BETWEEN -1 AND 1) THEN 'outside_range' END,
           CASE WHEN o.value BETWEEN -1 AND 1 AND EXISTS (
                  SELECT 1 FROM unnest(ARRAY['p10', 'median', 'p90']) k
                   WHERE jsonb_typeof(o.props -> k) = 'number' AND NOT ((o.props ->> k)::float8 BETWEEN -1 AND 1))
                THEN 'pixels_outside_range' END,
           CASE WHEN jsonb_typeof(o.props -> 'pixels') = 'number' AND (o.props ->> 'pixels')::float8 < 25
                THEN 'too_few_pixels' END
         ], NULL) AS reasons
    FROM farm.observation o
   WHERE o.measurement = 'ndvi' AND o.value IS NOT NULL
)
UPDATE farm.observation o
   SET measurement = 'ndvi_invalid',
       external_id = 'invalid:' || o.external_id,
       props = o.props || jsonb_build_object('invalid', jsonb_build_object(
         'reasons', to_jsonb(bad.reasons), 'was', 'ndvi',
         'set_aside_by', '630_reader_invalid_ndvi.sql', 'at', now())),
       updated_at = now()
  FROM bad
 WHERE o.id = bad.id AND cardinality(bad.reasons) > 0
   AND NOT EXISTS (SELECT 1 FROM farm.observation x
                    WHERE x.farm_id = o.farm_id AND x.external_id = 'invalid:' || o.external_id);

UPDATE farm.alert a
   SET status = 'resolved', close_reason = 'invalid_reading', closed_at = now(),
       close_note = 'Closed by 630_reader_invalid_ndvi.sql: it rested on a greenness reading the crop reader got wrong, since set aside.',
       dedup_key = 'invalid:' || a.id || ':' || coalesce(a.dedup_key, ''), updated_at = now()
 WHERE a.status IN ('open', 'ack') AND a.category IN ('greenness-drop', 'below-minimum') AND a.zone_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM farm.observation o, unnest(ARRAY['before', 'first', 'second']) k
                WHERE o.zone_id = a.zone_id AND o.tenant_id = a.tenant_id AND o.measurement = 'ndvi_invalid'
                  AND jsonb_typeof(a.evidence -> k -> 'date') = 'string'
                  AND abs(extract(epoch FROM o.acquired_at - (a.evidence -> k ->> 'date')::timestamptz)) < 1);
