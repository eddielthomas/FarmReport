-- =============================================================================
-- deploy/demo-cleanup.sql: makes a restored copy of the demo database fit for a public
-- server (docs/core/hosted-demo-plan.md, Option A, step 4; docs/15_DEPLOYMENT.md,
-- "The hosted demo"). Run it as farm_owner right after pg_restore, before the proxy starts:
--
--   docker compose -f deploy/compose.yml exec -T postgres \
--     psql -U farm_owner -d farm -v target=farm -f - < deploy/demo-cleanup.sql
--
-- -v target=<database> must name the database you mean: the script refuses any other, and
-- it always refuses farm_demo_test (the development machine's demo copy, its source).
-- Optional: -v trial_days=N (default: platform.trial_days(), 14) and -v trial_min_days=N (7).
--
-- One transaction: everything below happens, or nothing does. Safe to run again: each step
-- changes only what is not yet in its safe state, and the table printed at the end lists
-- exactly what this run changed (empty on a second run, apart from the trial clock once it
-- runs low). Nothing here deletes anything a real customer, staff member or prospect made:
-- every step is limited to the development seeds and the demo accounts' own addresses.
--
--   1. People at @*.demo and @*.local (the migrations' development seeds): made inactive,
--      platform:admin taken away, unlinked from any sign-in, their sessions ended.
--   2. Email that can never be delivered: alert emails off for addresses under .invalid,
--      .demo and .local, and anything still queued to them deleted.
--   3. The development rows in sales.lead: 26 of the 40 deleted; the 14 that the append-only
--      revenue ledger points at stay, in suspended development customers.
--   4. Capabilities that call outside services: listed; the reviewed safe ones kept on, the
--      ones that must not run on a public server set to paused, unreviewed ones paused.
--   5. The trial demo account's clock: moved to N days from now when it has run low.
-- =============================================================================

\set ON_ERROR_STOP on
\set QUIET on
\if :{?target}
\else
  \echo 'refusing: name the database with -v target=<database> (it must be the one you are connected to)'
  \quit
\endif
\if :{?trial_days}
\else
  \set trial_days ''
\endif
\if :{?trial_min_days}
\else
  \set trial_min_days 7
\endif

SELECT current_database() = :'target' AND current_database() <> 'farm_demo_test' AS target_ok \gset
\if :target_ok
\else
  \echo 'refusing: -v target does not match this database, or this is farm_demo_test (the development source)'
  \quit
\endif

BEGIN;

CREATE TEMP TABLE cleanup_log (step int NOT NULL, item text NOT NULL, change text NOT NULL) ON COMMIT DROP;

-- The development customers db-setup suspends (deploy/postgres/after-migrate.sql). Step 3 is
-- limited to them so a later run can never touch a real customer's leads.
CREATE TEMP TABLE dev_tenant ON COMMIT DROP AS
  SELECT id, slug FROM iam.tenant WHERE slug IN ('demoville-a', 'acme-water', 'demo-buyer', 'acme-produce');

-- 1. Seeded people ------------------------------------------------------------------------
-- 26 rows in the demo copy, 14 with platform:admin. db-setup makes inactive only the people
-- of the four development customers, so the seven admin@demo-plan-*.demo rows (platform:admin,
-- one in each demo account) and ops@demo-plan-pro-160.demo would stay active. Nobody can sign
-- in as them today (no Keycloak account; .demo and .local cannot receive mail, so no address
-- can be confirmed). But a staff member who one day made a Keycloak user with such an address
-- and ticked "email verified" would hand out platform-wide access. So: inactive, no
-- platform:admin (a later "make active" cannot bring it back), no sign-in link, no session.
-- The demo accounts' own people (owner@...demo-portfolio.invalid) are not touched: the demo
-- shows them, and they have no sign-in either.
CREATE TEMP TABLE seeded ON COMMIT DROP AS
  SELECT id, email FROM iam.user_profile WHERE email ~* '@[^@]+\.(demo|local)$';

WITH s AS (
  UPDATE iam.session x SET revoked_at = now(), revoked_reason = 'demo-cleanup'
   WHERE x.user_id IN (SELECT id FROM seeded) AND x.revoked_at IS NULL
  RETURNING x.user_id)
INSERT INTO cleanup_log SELECT 1, p.email, count(*) || ' session(s) ended'
  FROM s JOIN seeded p ON p.id = s.user_id GROUP BY p.email;

WITH u AS (
  SELECT p.id, p.email,
         p.status <> 'inactive' AS was_active,
         'platform:admin' = ANY (p.roles) AS was_admin,
         p.keycloak_user_id IS NOT NULL AS was_linked
    FROM iam.user_profile p JOIN seeded s ON s.id = p.id
   WHERE p.status <> 'inactive' OR 'platform:admin' = ANY (p.roles) OR p.keycloak_user_id IS NOT NULL
), done AS (
  UPDATE iam.user_profile p
     SET status = 'inactive', roles = array_remove(p.roles, 'platform:admin'), keycloak_user_id = NULL
    FROM u WHERE p.id = u.id
  RETURNING u.*)
INSERT INTO cleanup_log
  SELECT 1, email, concat_ws(', ',
           CASE WHEN was_active THEN 'made inactive' END,
           CASE WHEN was_admin THEN 'platform:admin removed' END,
           CASE WHEN was_linked THEN 'sign-in link removed' END)
    FROM done;

-- 2. Email that can never arrive --------------------------------------------------------------
-- On this machine EMAIL_RESEND_DISABLED pretends to send; on the server every alert about a
-- demo farm would go to Resend for owner@...demo-portfolio.invalid and bounce, which hurts the
-- sender's reputation (the dump already holds 15 such "sent" alerts). Alert emails are turned
-- off per person (iam.user_email_pref, the same switch the person's own settings page uses),
-- so the alerts themselves still appear on screen. Queued mail to these addresses is deleted.
-- NOT covered here: the account notices (trial ending, trial ended) to the trial account's
-- owner, which have no per-person switch; step 5 keeps the trial from running out instead.
WITH p AS (
  INSERT INTO iam.user_email_pref (tenant_id, user_id, kind, enabled)
  SELECT u.tenant_id, u.id, 'farm_alert', false
    FROM iam.user_profile u
   WHERE u.email ~* '@[^@]+\.(invalid|demo|local)$'
  ON CONFLICT (tenant_id, user_id, kind) DO UPDATE SET enabled = false, updated_at = now()
   WHERE iam.user_email_pref.enabled
  RETURNING user_id)
INSERT INTO cleanup_log SELECT 2, u.email, 'alert emails off' FROM p JOIN iam.user_profile u ON u.id = p.user_id;

WITH d AS (
  DELETE FROM email.outbox
   WHERE status IN ('queued', 'sending') AND recipient_email ~* '@[^@]+\.(invalid|demo|local)$'
  RETURNING kind)
INSERT INTO cleanup_log SELECT 2, 'email.outbox ' || kind, count(*) || ' undeliverable queued email(s) deleted' FROM d GROUP BY kind;

-- 3. Development sales leads -----------------------------------------------------------------
-- 40 leads seeded for the inherited sales screens (20 each in acme-water and demoville-a),
-- nothing a farm customer sees. Notes, messages and history go with them (CASCADE); other
-- links are set to null by their own foreign keys. 14 of them cannot go: development rows in
-- sales.revenue_record point at them (ON DELETE RESTRICT), and that table is append-only by
-- design (trigger revenue_no_delete, 122_sales_lifecycle.sql). The ledger's protection is not
-- switched off for this: those 14 leads stay, in customers db-setup has suspended, so nobody
-- can open them. They are counted in the checks below as dev_leads_kept_by_ledger.
WITH l AS (
  DELETE FROM sales.lead x
   WHERE x.tenant_id IN (SELECT id FROM dev_tenant)
     AND NOT EXISTS (SELECT 1 FROM sales.revenue_record r WHERE r.client_lead_id = x.id)
  RETURNING x.tenant_id)
INSERT INTO cleanup_log SELECT 3, 'sales.lead in ' || t.slug, count(*) || ' development lead(s) deleted'
  FROM l JOIN dev_tenant t ON t.id = l.tenant_id GROUP BY t.slug;

-- 4. Capabilities that call outside services -----------------------------------------------------
-- Reviewed 2026-12-29 against the demo copy (49 on, 7 of them calling outside; 625_card_gate.sql
-- names what each one calls). The rule: keep on what the demo shows and what only reads free
-- public data at a pace the code already limits; pause what costs money, sends data to
-- addresses others choose, or depends on a service the demo server is not given.
--   keep  scan.optical     Sentinel-2 from Earth Search (Element 84, free). New readings on the
--                          demo farms are the point of hosting it.
--   keep  land-profile     USDA soils and crop history, USGS elevation (free, public).
--   keep  report.land      the same sources for drawn land. Viewers cannot start one; a trial
--                          needs a checked card for anything outside (625).
--   keep  weather-alerts   National Weather Service and NASA POWER (free). Needs NWS_CONTACT.
--   keep  water-map        FEMA flood map, USGS hydrography, USDA soils (free, public).
--   keep  scan.structures  FEMA/ORNL USA Structures, USGS, NOAA (free, public).
--   keep  scan.regional    U.S. Drought Monitor and NOAA outlooks (free, public).
--   keep  auto-trace       testing, for the four suspended development customers only; on the
--                          server its lookups go to our own Nominatim or the AlphaGeo relay,
--                          both of which answer "not set up" when their settings are empty.
--   pause assistant        Anthropic's API: costs money per question; not part of the demo.
--   pause webhooks         sends to https addresses that customers type in.
--   pause gateway-scan     the AlphaGeo gateway relay: a demo server is not given its token.
--   keep  eox-tile-cache   planned (off) as shipped. If the owner switched it on, it is the
--                          polite way to use EOX (each tile asked for once, rate-capped), and
--                          on the server its folder is the eox_tiles volume.
--                          (docs/core/eox-tile-cache.md)
-- Anything else that is on or testing and calls outside was added after this review: it is
-- paused (fail closed) and printed, so the owner can switch it back on from the control page.
CREATE TEMP TABLE reviewed (id text PRIMARY KEY, verdict text NOT NULL, why text NOT NULL) ON COMMIT DROP;
INSERT INTO reviewed VALUES
  ('scan.optical',    'keep',  'free Sentinel-2 images; the demo''s readings'),
  ('land-profile',    'keep',  'free USDA and USGS data'),
  ('report.land',     'keep',  'free USDA and USGS data; card gate for trials'),
  ('weather-alerts',  'keep',  'free NWS and NASA POWER'),
  ('water-map',       'keep',  'free FEMA, USGS and USDA maps'),
  ('scan.structures', 'keep',  'free FEMA, ORNL, USGS and NOAA data'),
  ('scan.regional',   'keep',  'free Drought Monitor and NOAA outlooks'),
  ('auto-trace',      'keep',  'testing for suspended development customers only'),
  ('eox-tile-cache',  'keep',  'our own rate-capped copy of the free EOX tiles'),
  ('assistant',       'pause', 'paid API'),
  ('webhooks',        'pause', 'sends to addresses customers choose'),
  ('gateway-scan',    'pause', 'AlphaGeo relay, no token on a demo server');

-- Kept ones are not changes: the report at the end lists them with their reason.
WITH p AS (
  SELECT k.id, k.state AS from_state,
         COALESCE(r.why, 'calls outside and was not reviewed for a public server') AS why
    FROM platform.capability k LEFT JOIN reviewed r ON r.id = k.id
   WHERE k.calls_outside AND k.state IN ('on', 'testing') AND COALESCE(r.verdict, 'pause') = 'pause'
), upd AS (
  UPDATE platform.capability k SET state = 'paused', updated_at = now() FROM p WHERE k.id = p.id
  RETURNING p.*)
, ev AS (
  INSERT INTO platform.capability_event (capability_id, from_state, to_state, reason)
  SELECT id, from_state, 'paused', 'deploy/demo-cleanup.sql: ' || why FROM upd)
INSERT INTO cleanup_log SELECT 4, id, from_state || ' -> paused (' || why || ')' FROM upd;

-- 5. The trial demo account's clock --------------------------------------------------------------
-- demo-plan-trial was loaded on 2026-12-21 with a 14-day trial ending 2027-01-04. After that
-- the app shows the trial as ended and the account read-only, which is not what the demo is
-- for. When fewer than trial_min_days (7) are left, the end moves to trial_days from now
-- (default platform.trial_days(), the app's own trial length: 14). Running this again within
-- the week changes nothing; run it again (or after each restore) to keep the trial open.
WITH t AS (
  SELECT id, trial_ends_at AS was FROM iam.tenant
   WHERE slug = 'demo-plan-trial' AND lower(plan) = 'trial'
     AND (trial_ends_at IS NULL OR trial_ends_at < now() + make_interval(days => :'trial_min_days'::int))
), upd AS (
  UPDATE iam.tenant x
     SET trial_ends_at = now() + make_interval(days => COALESCE(NULLIF(:'trial_days', '')::int, platform.trial_days()))
    FROM t WHERE x.id = t.id
  RETURNING t.was, x.trial_ends_at AS now_ends)
INSERT INTO cleanup_log SELECT 5, 'demo-plan-trial',
  'trial end ' || COALESCE(to_char(was AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'), 'unset') || ' UTC -> '
  || to_char(now_ends AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' UTC' FROM upd;

-- What this run changed --------------------------------------------------------------------------
\echo
\echo '== Changed by this run (empty: nothing was left to do) =='
SELECT step, item, change FROM cleanup_log ORDER BY step, item;

\echo '== Capabilities switched on or testing that call outside services, after this run =='
SELECT k.id, k.state, COALESCE(r.verdict, 'not reviewed') AS verdict, COALESCE(r.why, '') AS why
  FROM platform.capability k LEFT JOIN reviewed r ON r.id = k.id
 WHERE k.calls_outside AND k.state IN ('on', 'testing') ORDER BY k.id;

\echo '== Checks (every count should be 0) =='
SELECT
  (SELECT count(*) FROM iam.user_profile WHERE email ~* '@[^@]+\.(demo|local)$' AND (status <> 'inactive' OR 'platform:admin' = ANY (roles))) AS seeded_active_or_admin,
  (SELECT count(*) FROM sales.lead x WHERE x.tenant_id IN (SELECT id FROM dev_tenant)
    AND NOT EXISTS (SELECT 1 FROM sales.revenue_record r WHERE r.client_lead_id = x.id)) AS dev_leads,
  (SELECT count(*) FROM email.outbox WHERE status IN ('queued', 'sending') AND recipient_email ~* '@[^@]+\.(invalid|demo|local)$') AS undeliverable_queued,
  (SELECT count(*) FROM platform.capability k LEFT JOIN reviewed r ON r.id = k.id
    WHERE k.calls_outside AND k.state IN ('on', 'testing') AND COALESCE(r.verdict, 'pause') = 'pause') AS unsafe_on,
  (SELECT count(*) FROM iam.tenant WHERE slug = 'demo-plan-trial' AND lower(plan) = 'trial'
    AND (trial_ends_at IS NULL OR trial_ends_at < now() + make_interval(days => :'trial_min_days'::int))) AS trial_running_low;
\echo '== For information: development leads the append-only revenue ledger keeps (14 in the demo copy) =='
SELECT t.slug, count(*) AS dev_leads_kept_by_ledger
  FROM sales.lead x JOIN dev_tenant t ON t.id = x.tenant_id GROUP BY t.slug ORDER BY 1;

COMMIT;
