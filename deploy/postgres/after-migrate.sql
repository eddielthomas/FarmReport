-- =============================================================================
-- Run as farm_owner after every migration run (the db-setup step in deploy/compose.yml).
-- Safe to run any number of times.
--
--   1. farm_api may read and write the rows of every table the migrations made, and
--      may switch to farm_app for customer requests. It may not create, change or
--      drop anything. Run after every migrate, so new tables and schemas are covered.
--   2. The demo customers the migrations seed for development (099, 299-301) are
--      suspended and their people made inactive, so nobody can sign in to them and
--      the workers skip their farms. Nothing is deleted.
-- =============================================================================

\set ON_ERROR_STOP on

-- 1. What the API login may do ---------------------------------------------------
DO $$
DECLARE s TEXT;
BEGIN
  FOR s IN SELECT nspname FROM pg_namespace WHERE nspowner = (SELECT oid FROM pg_roles WHERE rolname = current_user) ORDER BY 1
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO farm_api', s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO farm_api', s);
    EXECUTE format('GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA %I TO farm_api', s);
    EXECUTE format('GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA %I TO farm_api', s);
  END LOOP;
END $$;
-- The migration ledger lives in public, which belongs to the database owner role.
GRANT SELECT ON public._migrations TO farm_api;
GRANT farm_app TO farm_api;

-- 2. No demo customers in production ----------------------------------------------
DO $$
DECLARE t RECORD;
BEGIN
  FOR t IN UPDATE iam.tenant SET status = 'suspended'
            WHERE slug IN ('demoville-a', 'acme-water', 'demo-buyer', 'acme-produce') AND status <> 'suspended'
        RETURNING id
  LOOP
    INSERT INTO iam.tenant_suspension (tenant_id, reason, notes)
    VALUES (t.id, 'demo data', 'Seeded for development; suspended on a production server by deploy/postgres/after-migrate.sql.');
  END LOOP;
  UPDATE iam.user_profile SET status = 'inactive'
   WHERE status = 'active'
     AND tenant_id IN (SELECT id FROM iam.tenant WHERE slug IN ('demoville-a', 'acme-water', 'demo-buyer', 'acme-produce'));
END $$;
