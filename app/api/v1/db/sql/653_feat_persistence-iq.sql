-- =============================================================================
-- 653_feat_persistence-iq.sql: PersistenceIQ is built (RF2, package A, 2026-12-23).
-- -----------------------------------------------------------------------------
-- No table: the rule is worked out from the stored greenness readings every time it
-- is shown (api/v1/farm/features/persistence-iq/rules.mjs). Nothing is alerted.
-- Marks the catalogue row (650) built with honest words. Never sets state: switching
-- on is the owner's decision. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Zones whose greenness read well below your other zones of the same kind in at least 4 of their last 5 comparable clear passes.',
  limits_text = 'Compares each zone with the middle of the farm''s other zones of the same kind on the same day, so it needs at least three such zones. It does not match crop, variety, planting date or management, and it cannot tell why a zone reads low. The settings (0.10 below, 4 of 5 readings, 45 days) are provisional triage settings from the RF2 kit, not field-tested.'
 WHERE id = 'persistence-iq' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('persistence-iq', 'tests', 'PersistenceIQ unit and API tests, 2026-12-23.') ON CONFLICT DO NOTHING;
