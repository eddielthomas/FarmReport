-- =============================================================================
-- 441_feat_certainty-labels__more.sql: the 'tests' evidence for certainty labels.
-- -----------------------------------------------------------------------------
-- The rule tests (tests/unit/certainty-labels.test.mjs) and the API tests
-- (tests/integration/certainty-labels.test.mjs) were seen to pass on 2026-12-18.
-- This records only that gate. It does not switch anything on: that stays the owner's
-- decision on the control page. Safe to re-run.
-- =============================================================================

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('certainty-labels', 'tests', 'Certainty label rule tests and API tests, 2026-12-18.')
ON CONFLICT DO NOTHING;
