-- =============================================================================
-- 330_farm_app_role.sql: make the tenant policies apply to customer requests.
-- -----------------------------------------------------------------------------
-- Every tenant table already has a row-level policy, but the API connects as a
-- role that bypasses them, so none was ever evaluated. withTenantConn (pool.mjs)
-- now switches to `farm_app` for the length of each tenant transaction. That role
-- is not a superuser, owns nothing and has no BYPASSRLS, so the policies bind.
--
-- The role has no login and no password: it can only be assumed by the connection
-- role, and only inside a transaction. Additive and safe to re-run.
-- =============================================================================

DO $$ BEGIN
  CREATE ROLE farm_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
EXCEPTION WHEN duplicate_object THEN NULL;   -- roles are shared by the whole cluster
END $$;

DO $$ BEGIN EXECUTE format('GRANT farm_app TO %I', current_user); END $$;

DO $$
DECLARE s TEXT;
BEGIN
  FOREACH s IN ARRAY ARRAY['iam','sales','ops','ai','gis','billing','analytics','chat','email','vendor_pool','field','crm','reports','farm']
  LOOP
    EXECUTE format('GRANT USAGE ON SCHEMA %I TO farm_app', s);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA %I TO farm_app', s);
    EXECUTE format('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA %I TO farm_app', s);
    -- Tables added by later migrations get the same access.
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO farm_app', s);
    EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I GRANT USAGE, SELECT ON SEQUENCES TO farm_app', s);
  END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO farm_app;

-- Platform-wide tables with no tenant policy: no customer transaction writes them.
REVOKE INSERT, UPDATE, DELETE ON iam.tenant, iam.permission, iam.role_permission,
  iam.audit_event, iam.token_revocation, iam.org_scope_grant FROM farm_app;

-- Tenant tables that were missed when policies were first added.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['ai.agent_run','gis.feature','gis.raster','ops.case_assignment','sales.product','sales.status_history']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_iso ON %s', t);
    EXECUTE format(
      'CREATE POLICY tenant_iso ON %s USING (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid) '
      'WITH CHECK (tenant_id = current_setting(''rwr.tenant_id'', true)::uuid)', t);
  END LOOP;
END $$;

-- A view reads its tables with its OWNER's rights unless told otherwise, which
-- would step around every policy above.
ALTER VIEW farm.v_farm_latest_risk SET (security_invoker = true);
ALTER VIEW farm.v_supplier_rollup  SET (security_invoker = true);
ALTER VIEW farm.v_region_rollup    SET (security_invoker = true);
ALTER VIEW farm.v_buyer_rollup     SET (security_invoker = true);
ALTER VIEW sales.v_lead_revenue    SET (security_invoker = true);
ALTER VIEW iam.user_profile_roles_v SET (security_invoker = true);
