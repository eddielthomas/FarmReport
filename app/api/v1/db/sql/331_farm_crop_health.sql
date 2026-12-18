-- 331_farm_crop_health.sql: one crop-health run per farm at a time.
-- The index is the lock: a second run cannot start while one is open, whichever
-- API process asks. Additive and safe to re-run.
CREATE UNIQUE INDEX IF NOT EXISTS farm_scan_one_open_crop_run
  ON farm.scan (farm_id) WHERE source = 'crop-reader' AND status = 'running';
