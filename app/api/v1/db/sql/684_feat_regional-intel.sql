-- =============================================================================
-- 684_feat_regional-intel.sql: regional trends for districts and co-ops, from farms that say yes.
-- -----------------------------------------------------------------------------
--   farm.regional_share          a farm's own yes to being added to regional trends. Separate
--                                from the data agreement (farm.farm_consent), never read as it.
--   farm.regional_contribution   the farm's own monthly numbers per crop, stage and measure,
--                                worked out inside the farm's own account. Only that account
--                                can read them (and staff).
--   farm.regional_area           an area one organization's account may see trends for.
--                                Set by Report.Farm staff only; it is the permission itself.
--   farm.regional_intel_cells()  the one thing that reads across accounts. It answers only
--                                for an area of the account that asks, and only with groups
--                                that pass the disclosure rule, rounded, with a count band:
--                                never a farm, a zone, an account or an exact count.
-- Built, not switched on: that is the owner's decision. Only adds. Safe to re-run.
-- The same rule in JavaScript, with the reasons: farm/features/regional-intel/rules.mjs and
-- docs/features/regional-intel.md.
-- =============================================================================

-- A new row each time a farm says yes; stopping stamps revoked_at. One live row per farm.
CREATE TABLE IF NOT EXISTS farm.regional_share (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  version    TEXT NOT NULL CHECK (version ~ '^[a-z0-9][a-z0-9.-]{0,31}$'),
  given_by   UUID NOT NULL,                     -- always a person: staff cannot say yes for a farm
  given_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by UUID NULL,                         -- NULL with revoked_at set: staff, or the system
  revoked_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS regional_share_farm_idx ON farm.regional_share (tenant_id, farm_id, given_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS regional_share_live_uq ON farm.regional_share (farm_id) WHERE revoked_at IS NULL;

ALTER TABLE farm.regional_share ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.regional_share;
CREATE POLICY tenant_iso ON farm.regional_share
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- One farm's number for one month (the farm's own month), crop, growth stage and measure.
-- No row means no number: nothing is ever stored as zero for "unknown".
CREATE TABLE IF NOT EXISTS farm.regional_contribution (
  tenant_id   UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id     UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  share_id    UUID NOT NULL REFERENCES farm.regional_share(id) ON DELETE CASCADE,   -- the yes it was made under
  period      DATE NOT NULL CHECK (extract(day FROM period) = 1),
  crop        TEXT NOT NULL CHECK (crop ~ '^[a-z][a-z0-9-]{1,40}$'),
  stage       TEXT NOT NULL CHECK (stage IN ('initial', 'development', 'mid', 'late')),
  metric      TEXT NOT NULL CHECK (metric IN ('greenness', 'event_coverage', 'probe_response', 'water_in')),
  value       DOUBLE PRECISION NOT NULL,
  acres       DOUBLE PRECISION NOT NULL CHECK (acres > 0),     -- the zones behind the number
  zones       INT NOT NULL CHECK (zones >= 1),
  support     INT NOT NULL CHECK (support >= 1),               -- readings, waterings or zones behind it
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (farm_id, period, crop, stage, metric),
  CHECK (CASE metric WHEN 'greenness' THEN value BETWEEN -1 AND 1
                     WHEN 'water_in' THEN value >= 0 AND value < 1000
                     ELSE value BETWEEN 0 AND 1 END)
);
CREATE INDEX IF NOT EXISTS regional_contribution_tenant_idx ON farm.regional_contribution (tenant_id, farm_id, period DESC);
CREATE INDEX IF NOT EXISTS regional_contribution_period_idx ON farm.regional_contribution (period, metric);
CREATE INDEX IF NOT EXISTS regional_contribution_share_idx ON farm.regional_contribution (share_id);

ALTER TABLE farm.regional_contribution ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.regional_contribution;
CREATE POLICY tenant_iso ON farm.regional_contribution
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- An area an organization's account may see trends for. tenant_id is the VIEWING account.
CREATE TABLE IF NOT EXISTS farm.regional_area (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120),
  kind       TEXT NOT NULL CHECK (kind IN ('county', 'district', 'cooperative')),
  outline    geography(MULTIPOLYGON, 4326) NOT NULL,
  acres      DOUBLE PRECISION NOT NULL CHECK (acres > 0),
  created_by UUID NULL,                         -- the staff member who set it up
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS regional_area_tenant_idx ON farm.regional_area (tenant_id, name);

ALTER TABLE farm.regional_area ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.regional_area;
CREATE POLICY tenant_iso ON farm.regional_area
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- Only staff set areas up (operator routes, on the platform's own connection); a customer
-- transaction may read its own areas and nothing more.
REVOKE INSERT, UPDATE, DELETE ON farm.regional_area FROM farm_app;

-- -----------------------------------------------------------------------------
-- The groups an account may see for one of its areas.
--
-- Why this is safe across accounts, under row security:
--   * It is SECURITY DEFINER, so it runs as its owner (the migration role, which owns the
--     tables and is not bound by their policies) and can see every account's contributions.
--     That is the only cross-account read in the feature, and it is here, in one place.
--   * It answers only for the account in rwr.tenant_id (set by withTenantConn), and only for
--     an area that account holds. Anything else returns nothing.
--   * What it returns has no column that could carry a row: no farm, zone or account id, no
--     name, no exact count, no exact value. Each row is a whole group: a count band and three
--     rounded quartiles.
--   * A group that fails the rule is not returned at all, so its existence is not shown.
--   * The thresholds are written here and cannot be passed in: nobody can loosen them by
--     calling it differently.
--   * search_path is pinned, so no one can put a look-alike function in front of it.
--   * Only farm_app (the customer-transaction role) may call it; PUBLIC may not.
-- The versions are passed in by the server (the current wording of the yes and of the data
-- agreement). They choose which yeses count; they cannot widen what is shown.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION farm.regional_intel_cells(p_area UUID, p_share_version TEXT, p_consent_version TEXT, p_months INT DEFAULT 12)
RETURNS TABLE (period DATE, crop TEXT, stage TEXT, metric TEXT, farms TEXT, low DOUBLE PRECISION, middle DOUBLE PRECISION, high DOUBLE PRECISION)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
#variable_conflict use_column
DECLARE
  v_min_farms     CONSTANT INT := 5;      -- rules.mjs MIN_FARMS
  v_min_customers CONSTANT INT := 3;      -- rules.mjs MIN_CUSTOMERS
  v_max_top_share CONSTANT FLOAT8 := 0.5; -- rules.mjs MAX_TOP_SHARE
  v_viewer  UUID := NULLIF(current_setting('rwr.tenant_id', true), '')::uuid;
  v_outline geometry;
  v_from    DATE;
BEGIN
  IF v_viewer IS NULL THEN
    RAISE EXCEPTION 'regional_intel_cells: no account' USING ERRCODE = '42501';
  END IF;
  IF p_months IS NULL OR p_months < 1 OR p_months > 24 THEN
    RAISE EXCEPTION 'regional_intel_cells: months must be 1 to 24' USING ERRCODE = '22023';
  END IF;
  SELECT a.outline::geometry INTO v_outline FROM farm.regional_area a WHERE a.id = p_area AND a.tenant_id = v_viewer;
  IF v_outline IS NULL THEN RETURN; END IF;
  v_from := (date_trunc('month', now()) - make_interval(months => p_months - 1))::date;

  RETURN QUERY
  WITH farms_in AS (
    -- Real, active farms of open accounts whose middle lies inside the area. Demonstration
    -- accounts and public reference farms never count: no simulated or borrowed numbers.
    SELECT f.id, f.tenant_id
      FROM farm.farm_profile f
      JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial') AND t.deleted_at IS NULL
      LEFT JOIN LATERAL (SELECT COALESCE(ST_Centroid(f.boundaries::geometry),
             (SELECT ST_Centroid(ST_Collect(z.geom::geometry)) FROM farm.zone z WHERE z.farm_id = f.id AND z.tenant_id = f.tenant_id)) AS p) x ON true
     WHERE f.status = 'active'
       AND f.id IN (SELECT DISTINCT k.farm_id FROM farm.regional_contribution k WHERE k.period >= v_from)
       AND NOT EXISTS (SELECT 1 FROM platform.demo_account d WHERE d.tenant_id = f.tenant_id)
       AND NOT EXISTS (SELECT 1 FROM farm.public_reference r WHERE r.farm_id = f.id)
       AND x.p IS NOT NULL AND ST_Covers(v_outline, x.p)
  ), c AS (
    -- Each farm's numbers made under a yes that is live and to the current words, checked
    -- here as well as when they were made. The three measures from the farm's own records
    -- also need its data agreement to the current words, live now.
    SELECT k.tenant_id, k.farm_id, k.period, k.crop, k.stage, k.metric, k.value, k.acres
      FROM farm.regional_contribution k
      JOIN farms_in fi ON fi.id = k.farm_id AND fi.tenant_id = k.tenant_id
      JOIN farm.regional_share s ON s.id = k.share_id AND s.farm_id = k.farm_id AND s.tenant_id = k.tenant_id
                                AND s.revoked_at IS NULL AND s.version = p_share_version
     WHERE k.period >= v_from
       AND (k.metric = 'greenness' OR EXISTS (
             SELECT 1 FROM farm.farm_consent fc
              WHERE fc.farm_id = k.farm_id AND fc.tenant_id = k.tenant_id AND fc.revoked_at IS NULL AND fc.version = p_consent_version))
  ), per_customer AS (
    SELECT c.period, c.crop, c.stage, c.metric, c.tenant_id, count(*)::int AS n, sum(c.acres) AS a
      FROM c GROUP BY c.period, c.crop, c.stage, c.metric, c.tenant_id
  ), top AS (
    SELECT pc.period, pc.crop, pc.stage, pc.metric, max(pc.n) AS top_n, max(pc.a) AS top_a
      FROM per_customer pc GROUP BY pc.period, pc.crop, pc.stage, pc.metric
  ), cell AS (
    SELECT c.period, c.crop, c.stage, c.metric, count(*)::int AS n, count(DISTINCT c.tenant_id)::int AS customers, sum(c.acres) AS acres,
           percentile_cont(ARRAY[0.25, 0.5, 0.75]::float8[]) WITHIN GROUP (ORDER BY c.value) AS q
      FROM c GROUP BY c.period, c.crop, c.stage, c.metric
  ), shown AS (
    SELECT cell.*, CASE cell.metric WHEN 'greenness' THEN 0.02 WHEN 'water_in' THEN 0.1 ELSE 0.05 END::numeric AS step
      FROM cell JOIN top USING (period, crop, stage, metric)
     WHERE cell.n >= v_min_farms
       AND cell.customers >= v_min_customers
       AND top.top_n <= v_max_top_share * cell.n
       AND cell.acres > 0 AND top.top_a <= v_max_top_share * cell.acres
  )
  SELECT s.period, s.crop, s.stage, s.metric,
         CASE WHEN s.n >= 50 THEN '50 or more' WHEN s.n >= 20 THEN '20 to 49' WHEN s.n >= 10 THEN '10 to 19' ELSE '5 to 9' END,
         round(round(s.q[1]::numeric / s.step) * s.step, 2)::float8,
         round(round(s.q[2]::numeric / s.step) * s.step, 2)::float8,
         round(round(s.q[3]::numeric / s.step) * s.step, 2)::float8
    FROM shown s
   ORDER BY s.metric, s.crop, s.stage, s.period DESC;
END $$;
REVOKE ALL ON FUNCTION farm.regional_intel_cells(UUID, TEXT, TEXT, INT) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app') THEN
    GRANT EXECUTE ON FUNCTION farm.regional_intel_cells(UUID, TEXT, TEXT, INT) TO farm_app;
  END IF;
END $$;

UPDATE platform.capability SET built = true,
  summary = 'Trends for a county, irrigation district or cooperative, made only from farms that chose to take part: greenness by crop and growth stage, how many waterings soil probes could check and how many showed the soil getting wetter, and inches of water applied.',
  limits_text = 'Shows groups of farms only, never one farm. A group is hidden unless it has at least 5 farms from at least 3 different customers and no one customer holds more than half of its farms or acres. Numbers are rounded and counts are given as bands, so small changes do not show. Only farms that said yes, only from the day they said yes, and only zones whose crop and growth stage the grower set. Measures from meter and probe records also need the farm''s data agreement and records brought in. The farms in a group can change from month to month. It does not say why a group differs from another. The wording farms agree to is a draft and is not approved.'
 WHERE id = 'regional-intel' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('regional-intel', 'tests', 'Regional intelligence unit and integration tests, including tests that no farm-level row crosses accounts, 2026-12-29.') ON CONFLICT DO NOTHING;
