-- =============================================================================
-- 430_feat_orchard.sql: orchard and vineyard tools.
-- -----------------------------------------------------------------------------
-- No tables: the feature only reads the greenness readings and the land profile
-- that are already stored. Built, not switched on: that is done from the control
-- page. Safe to re-run.
--
-- No 'tests' evidence is recorded here. The rule tests and the 17 API tests
-- (tests/integration/orchard.test.mjs) pass as of 2026-12-18; the owner records
-- that evidence from the control page. Until then the capability cannot be
-- switched on. See docs/features/orchard.md.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Compares greenness between your blocks, names the ones well behind the rest, and hints which blocks sit lowest for frost.',
  limits_text = 'Compares greenness only and cannot say why a block is behind: young trees, another variety or spacing, and ground cover between the rows all change it. Needs three blocks with a recent clear pass. The gap that counts as lagging (0.15) is a starting point, not checked in the field. Frost is not forecast block by block: there is one forecast for the whole farm, so the panel only hints which blocks sit lowest, from a public elevation map of the United States. Missing trees are not counted: that needs sharper imagery than we have.'
 WHERE id = 'orchard' AND NOT built;
