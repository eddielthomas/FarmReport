-- 350: self-serve sign-up, and one free trial per piece of land.
--
-- A trial account that measures land (draws zones) claims it. Another trial account cannot use land that
-- overlaps a claim by more than a fifth of what it drew, for twelve months. Claims are not
-- tied to the account, so closing an account and signing up again does not free the land.
-- Paid plans are never checked and never claim.

CREATE TABLE IF NOT EXISTS platform.trial_land (
  id          BIGSERIAL PRIMARY KEY,
  tenant_id   UUID NOT NULL,              -- no foreign key on purpose: outlives the account
  geom        geometry(MultiPolygon, 4326) NOT NULL,
  claimed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trial_land_geom ON platform.trial_land USING gist (geom);
CREATE INDEX IF NOT EXISTS trial_land_tenant ON platform.trial_land (tenant_id, claimed_at);
REVOKE ALL ON platform.trial_land FROM PUBLIC;

-- How far a share may overlap before it counts as the same land, and how long a claim lasts.
-- Kept here so they can be changed in one place.
CREATE OR REPLACE FUNCTION platform.trial_land_rules(OUT share NUMERIC, OUT months INT)
LANGUAGE sql IMMUTABLE AS $$ SELECT 0.20::numeric, 12 $$;

-- The caller's measured land: its zones. A trial is limited by zone acres, and zones are
-- what get greenness readings; farm and parcel outlines can be drawn large at no cost, so
-- they are neither checked nor claimed.
CREATE OR REPLACE FUNCTION platform.trial_land_pieces(p_tenant UUID)
RETURNS TABLE (kind TEXT, id UUID, name TEXT, geom geometry)
LANGUAGE sql STABLE AS $$
  SELECT 'zone', z.id, z.name, ST_Multi(z.geom::geometry) FROM farm.zone z
   WHERE z.tenant_id = p_tenant AND z.geom IS NOT NULL
$$;

-- Checks the caller's land against other accounts' trial claims, and claims it when clear.
-- → NULL when clear; otherwise the first piece that overlaps (kind, id, name, share).
-- Runs inside the write's own transaction: a refusal rolls the write back.
CREATE OR REPLACE FUNCTION platform.trial_land_check(p_tenant UUID)
RETURNS TABLE (kind TEXT, id UUID, name TEXT, share NUMERIC)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  r RECORD;
  v_rules RECORD;
BEGIN
  -- Only for the account whose transaction this is.
  IF p_tenant IS DISTINCT FROM NULLIF(current_setting('rwr.tenant_id', true), '')::uuid THEN
    RAISE EXCEPTION 'trial_land_check: not this account' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_rules FROM platform.trial_land_rules();
  -- Two trial accounts drawing the same land at the same moment would each see it free.
  PERFORM pg_advisory_xact_lock(hashtextextended('trial-land', 0));

  FOR r IN
    SELECT p.kind, p.id, p.name,
           (ST_Area(ST_Intersection(p.geom, o.geom)::geography) / NULLIF(ST_Area(p.geom::geography), 0))::numeric AS share
      FROM platform.trial_land_pieces(p_tenant) p
      CROSS JOIN LATERAL (
        SELECT ST_Union(t.geom) AS geom FROM platform.trial_land t
         WHERE t.tenant_id <> p_tenant
           AND t.claimed_at > now() - make_interval(months => v_rules.months)
           AND ST_Intersects(t.geom, p.geom)) o
     WHERE o.geom IS NOT NULL
  LOOP
    IF r.share > v_rules.share THEN
      kind := r.kind; id := r.id; name := r.name; share := round(r.share, 2);
      RETURN NEXT; RETURN;
    END IF;
  END LOOP;

  -- Clear: claim whatever of it is not claimed by this account already.
  INSERT INTO platform.trial_land (tenant_id, geom)
  SELECT p_tenant, ST_Multi(ST_CollectionExtract(ST_MakeValid(p.geom), 3))
    FROM platform.trial_land_pieces(p_tenant) p
   WHERE NOT EXISTS (SELECT 1 FROM platform.trial_land t
                      WHERE t.tenant_id = p_tenant AND ST_Covers(t.geom, p.geom));
  RETURN;
END $$;
REVOKE ALL ON FUNCTION platform.trial_land_check(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform.trial_land_check(UUID) TO farm_app;

-- Sign-ups, kept to slow down anyone creating accounts in bulk. The address is stored
-- hashed; the email is kept so staff can see who signed up and when.
CREATE TABLE IF NOT EXISTS platform.signup (
  id          BIGSERIAL PRIMARY KEY,
  ip_hash     TEXT NOT NULL,
  email       TEXT NOT NULL,
  tenant_id   UUID,
  outcome     TEXT NOT NULL CHECK (outcome IN ('created', 'exists', 'refused')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_ip ON platform.signup (ip_hash, created_at);
CREATE INDEX IF NOT EXISTS signup_at ON platform.signup (created_at);
REVOKE ALL ON platform.signup FROM PUBLIC;
