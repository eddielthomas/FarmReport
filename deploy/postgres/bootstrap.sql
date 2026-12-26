-- =============================================================================
-- Report.Farm database bootstrap. Run ONCE, by a Postgres superuser, on an empty server.
-- -----------------------------------------------------------------------------
-- In the stack (deploy/compose.yml) the postgres container runs it on its first start
-- through initdb/10-report-farm.sh. On a managed Postgres, run it yourself:
--
--   psql -v ON_ERROR_STOP=1 -h <host> -U <admin> -d postgres \
--        -v farm_owner_password='...' -v farm_api_password='...' -v keycloak_password='...' \
--        -f deploy/postgres/bootstrap.sql
--
-- No password is written here: psql fills :'...' from the -v values.
--
--   farm_owner  owns the farm database and every table in it. Only the one-shot
--               migrate step and deploy/postgres/after-migrate.sql log in as it.
--               CREATEROLE because migration 330 creates the farm_app role.
--   farm_api    what the web and worker processes log in as. Reads and writes rows;
--               cannot create, change or drop tables. BYPASSRLS because the workers and
--               staff pages work across customers; every customer request switches to
--               farm_app (no bypass) for its transaction (api/v1/db/pool.mjs).
--   keycloak    owns the separate keycloak database and nothing else.
-- =============================================================================

CREATE ROLE farm_owner LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOBYPASSRLS PASSWORD :'farm_owner_password';
CREATE ROLE farm_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD :'farm_api_password';
CREATE ROLE keycloak LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD :'keycloak_password';

CREATE DATABASE farm OWNER farm_owner TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C';
CREATE DATABASE keycloak OWNER keycloak;

REVOKE ALL ON DATABASE farm FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE farm TO farm_api;
REVOKE ALL ON DATABASE keycloak FROM PUBLIC;

\connect farm

-- Extensions need a superuser; the migrations only check that they are there.
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- farm_app is normally created by migration 330 (as farm_owner, which then may hand it
-- on). If this server already has one, farm_owner needs the same right to hand it on.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app') THEN
    GRANT farm_app TO farm_owner WITH ADMIN OPTION;
  END IF;
END $$;
