-- =============================================================================
-- 669 twin-store: twins and scan jobs outlive their farm (owner decision, 2026-12-24).
-- When a farm is deleted its twins and builds stay in the account with no farm
-- (farm_id NULL), so nothing is lost by accident. People limited to one supplier
-- do not see twins on no farm (supplier scope), as before.
-- Additive and safe to re-run. Never sets state.
-- =============================================================================

ALTER TABLE farm.twin DROP CONSTRAINT IF EXISTS twin_farm_id_fkey;
ALTER TABLE farm.twin ADD CONSTRAINT twin_farm_id_fkey
  FOREIGN KEY (farm_id) REFERENCES farm.farm_profile(id) ON DELETE SET NULL;

ALTER TABLE farm.twin_scan_job DROP CONSTRAINT IF EXISTS twin_scan_job_farm_id_fkey;
ALTER TABLE farm.twin_scan_job ADD CONSTRAINT twin_scan_job_farm_id_fkey
  FOREIGN KEY (farm_id) REFERENCES farm.farm_profile(id) ON DELETE SET NULL;
