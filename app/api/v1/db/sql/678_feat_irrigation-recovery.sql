-- =============================================================================
-- 678_feat_irrigation-recovery.sql: repair follow-up (RF2 combination 7).
-- -----------------------------------------------------------------------------
--   farm.irrigation_repair   one repair of one block: when the problem was found and when the
--                            repair was finished (the work order's two times, both required)
-- Field visits (action-cards, 655) record an action but no time a repair was finished, so the
-- repair is kept here. visit_id names the visit that found the problem; it has no foreign
-- key because that table belongs to another feature and may not be there. Nothing is
-- deleted: a repair recorded by mistake is withdrawn and left out of every assessment.
-- The assessment reads farm.irrigation_window and farm.irrigation_window_probe (657).
-- Only adds. Safe to re-run.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm.irrigation_repair (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id       UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  zone_id       UUID NOT NULL REFERENCES farm.zone(id) ON DELETE CASCADE,
  client_id     UUID NOT NULL,                     -- made by the page, so a repair sent twice is stored once
  visit_id      UUID NULL,                         -- farm.field_visit, checked when recorded
  work_order    TEXT NULL CHECK (char_length(work_order) BETWEEN 1 AND 64),
  what          TEXT NULL CHECK (char_length(what) BETWEEN 1 AND 300),
  found_at      TIMESTAMPTZ NOT NULL,              -- the problem was found, or the work order opened
  fixed_at      TIMESTAMPTZ NOT NULL,              -- the repair was finished
  origin        TEXT NOT NULL DEFAULT 'observed' CHECK (origin IN ('observed', 'public_reference', 'simulated')),
  recorded_by   UUID NULL,                         -- NULL: Report.Farm staff
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  withdrawn_by  UUID NULL,
  withdrawn_at  TIMESTAMPTZ NULL,
  CONSTRAINT irrigation_repair_in_order CHECK (found_at <= fixed_at),
  CONSTRAINT irrigation_repair_client_once UNIQUE (tenant_id, client_id)
);
CREATE INDEX IF NOT EXISTS irrigation_repair_farm_idx ON farm.irrigation_repair (tenant_id, farm_id, fixed_at DESC);

ALTER TABLE farm.irrigation_repair ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.irrigation_repair;
CREATE POLICY tenant_iso ON farm.irrigation_repair
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

UPDATE platform.capability SET built = true,
  summary = 'Record a repair with its work-order times, and see whether the soil probes in that block respond again after it, compared with nearby unchanged blocks and with earlier dates with no repair.',
  limits_text = 'Needs the farm''s data agreement and soil probes brought in with Farm instruments: three probes at a depth, rain-free waterings and a rain gauge, as ResponseIQ. Needs at least 3 such waterings before the problem was found and 3 after the repair, a nearby block with probes at the same depth and no repair, and enough earlier history to check against dates with no repair. Restored means the probes rise after at least 2 of every 3 waterings again, by at least half the waterings more than the comparison blocks, and more than on any earlier date with no repair. These are provisional settings. It does not say why a response came back or did not, and it changes nothing on the farm.'
 WHERE id = 'irrigation-recovery' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('irrigation-recovery', 'tests', 'Repair follow-up unit and integration tests, 2026-12-29.') ON CONFLICT DO NOTHING;
