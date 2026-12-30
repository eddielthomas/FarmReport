-- =============================================================================
-- 676_feat_eox-tiles.sql: the switch for our own EOX satellite tile cache.
-- -----------------------------------------------------------------------------
-- The owner's decision of 2026-12-29: serve EOX s2cloudless 2016 tiles from our own
-- cache, so the web app and the planned phone app ask us, and our server asks EOX at
-- most once per tile, gently. Code: api/v1/farm/features/eox-tiles/.
-- Notes: docs/core/eox-tile-cache.md
--
-- One catalogue row, never listed to customers and in no plan: it is how maps are
-- delivered, not something sold. Its state alone decides (rules.switchVerdict): 'on' for
-- every account, 'testing' for chosen accounts and staff. It starts 'planned'; switching
-- it on is the owner's decision, from the control page.
-- calls_outside: the server asks EOX for tiles it does not have, so a trial without a
-- checked card keeps loading EOX in its own browser instead (docs/core/card-gate.md).
-- Additive and safe to re-run. Never sets state.
-- =============================================================================

INSERT INTO platform.capability (sort, id, kind, name, summary, state, built, depends_on, credits, unit, limits_text, visible) VALUES
(900, 'eox-tile-cache', 'feature', 'Satellite map tile cache',
 'Satellite map pictures served from Report.Farm''s own copy of the EOX 2016 imagery.',
 'planned', false, '{}', NULL, NULL, '', false)
ON CONFLICT (id) DO NOTHING;

UPDATE platform.capability SET built = true,
  summary = 'Satellite map pictures (EOX 2016 imagery, CC BY 4.0) come from Report.Farm''s own copy instead of straight from EOX. The pictures and their credit do not change.',
  limits_text = 'Only the EOX 2016 layer, zoom 0 to 15. A picture not yet in the copy is fetched from EOX once, a few at a time for the whole service, so the first look at a new place can be slower. While EOX asks us to slow down, pictures not yet copied wait and are asked for again.'
 WHERE id = 'eox-tile-cache' AND NOT built;

UPDATE platform.capability SET calls_outside = true WHERE id IN ('eox-tile-cache') AND NOT calls_outside;

INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('eox-tile-cache', 'tests', 'EOX tile cache tests (tests/unit/eox-tiles.test.mjs, tests/integration/eox-tiles.test.mjs), 2026-12-29.')
ON CONFLICT DO NOTHING;
