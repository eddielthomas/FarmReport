-- =============================================================================
-- 440_feat_certainty-labels.sql: certainty and freshness labels.
-- -----------------------------------------------------------------------------
-- The feature stores nothing: it reads what crop health, the forecast and the land
-- profile already keep, so there is no table here. Built, not switched on: that is
-- done from the control page. Safe to re-run.
-- =============================================================================

UPDATE platform.capability SET built = true,
  summary = 'Beside crop health, the forecast and the land facts: how fresh each number is and how much stands behind it, with the reasons in plain words.',
  limits_text = 'A label says how much evidence there is and how old it is. It is not a measured accuracy: nothing here has been checked against your fields. Only greenness can reach the top level; a forecast and public maps cannot. Labels cover only the parts your plan includes. United States only for the forecast and the land facts.'
 WHERE id = 'certainty-labels' AND NOT built;

-- The 'tests' evidence is recorded in 441_feat_certainty-labels__more.sql.
