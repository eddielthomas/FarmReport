-- =============================================================================
-- 650_rf2_catalogue.sql: catalogue rows for the RF2 agricultural views (2026-12-23).
-- -----------------------------------------------------------------------------
-- Owner's decisions of 2026-12-23: each of the eight views is its own catalogue item
-- with its own switch; heat, soil-electrical and ground-movement numbers are worked out
-- by the AGEO experimenter and only shown here (decision D1 stands); field visits grow
-- the existing action cards (no new row); one consent per farm covers everything.
-- Every row starts 'planned' and not built. Each feature's own migration sets built.
-- Plans are draft, like every other price (docs/12_CATALOGUE_AND_SWITCHES.md).
-- The whole family is also behind FARM_RF2=1 (farm/features/_rf2/flag.mjs).
-- Safe to re-run.
-- =============================================================================

INSERT INTO platform.capability (sort, id, kind, name, summary, state, built, depends_on, credits, unit, limits_text) VALUES
(301,'field-watch','feature','FieldWatch','The latest good greenness reading for every zone, and its history.','planned',false,'{crop-health}',NULL,NULL,''),
(302,'persistence-iq','feature','PersistenceIQ','Zones that keep falling behind, reading after reading.','planned',false,'{crop-health}',NULL,NULL,''),
(303,'thermal-iq','feature','ThermalIQ','Zones running warmer than matched neighbours on the same satellite pass.','planned',false,'{}',NULL,NULL,''),
(304,'electrical-iq','feature','ElectricalIQ','Soil moisture estimated from calibrated electrical readings.','planned',false,'{}',NULL,NULL,''),
(305,'water-iq','feature','WaterIQ','Metered irrigation water, with rain and soil-probe context.','planned',false,'{farm-instruments}',NULL,NULL,''),
(306,'response-iq','feature','ResponseIQ','Whether soil probes rose after irrigation, depth by depth.','planned',false,'{farm-instruments}',NULL,NULL,''),
(307,'ground-iq','feature','GroundIQ','Relative ground movement screening for land and structures.','planned',false,'{}',NULL,NULL,''),
(308,'farm-instruments','feature','Farm instruments','Bring in your water meter and soil probe records.','planned',false,'{farm-consent}',NULL,NULL,''),
(309,'farm-consent','feature','Data agreement','Your agreement for Report.Farm to use this farm''s own records.','planned',false,'{}',NULL,NULL,''),
(310,'irrigation-receipt','feature','Irrigation receipt','For each watering: what the meter delivered and what the soil did after.','planned',false,'{water-iq,response-iq}',NULL,NULL,''),
(311,'sensor-disagreement','feature','Sensor disagreement','When two sensors that should agree do not.','planned',false,'{electrical-iq,farm-instruments}',NULL,NULL,''),
(312,'data-quality-watch','feature','Data quality watch','Stuck probes, meter resets, missing readings, sent to whoever fixes them.','planned',false,'{farm-instruments}',NULL,NULL,''),
(313,'review-drafts','feature','Notification drafts','Messages Report.Farm would send, held for review. Nothing is sent.','planned',false,'{}',NULL,NULL,''),
-- Innovations 4 to 12 of the RF2 directive: listed as coming soon, nothing built yet.
(320,'pivot-coverage','feature','Pivot coverage','Repeating weak arcs under a centre pivot, for nozzle checks.','planned',false,'{thermal-iq}',NULL,NULL,''),
(321,'water-arrival','feature','Water arrival clock','How long water takes to reach each probe depth, learned per block.','planned',false,'{response-iq}',NULL,NULL,''),
(322,'pump-efficiency','feature','Pump efficiency','Electricity used per cubic metre pumped, and when it rises.','planned',false,'{water-iq}',NULL,NULL,''),
(323,'irrigation-recovery','feature','Repair follow-up','Whether a repair brought the soil response back.','planned',false,'{response-iq}',NULL,NULL,''),
(324,'drainage-watch','feature','Drainage watch','Areas that stay wet longer than similar soil.','planned',false,'{response-iq}',NULL,NULL,''),
(325,'early-stress','feature','Early stress','Heat that comes before greenness falls.','planned',false,'{thermal-iq,field-watch}',NULL,NULL,''),
(326,'canal-watch','feature','Canal and grade watch','Canal and ditch sections to survey first.','planned',false,'{ground-iq}',NULL,NULL,''),
(327,'regional-intel','feature','Regional intelligence','Opt-in regional trends for districts and co-ops.','planned',false,'{}',NULL,NULL,'')
ON CONFLICT (id) DO NOTHING;

-- Draft plan letters: t trial, s Basic, g Pro, e Business, b Buyer (341 seed).
INSERT INTO platform.plan_capability (plan_version_id, capability_id)
SELECT p.id, m.cap
  FROM (VALUES
    ('field-watch','tsgeb'),('persistence-iq','tsgeb'),('farm-consent','tsgeb'),('farm-instruments','tsge'),
    ('water-iq','sge'),('response-iq','sge'),('irrigation-receipt','ge'),('data-quality-watch','sge'),
    ('thermal-iq','ge'),('electrical-iq','ge'),('ground-iq','ge'),('sensor-disagreement','ge'),('review-drafts','tsgeb'),
    ('pivot-coverage','ge'),('water-arrival','ge'),('pump-efficiency','ge'),('irrigation-recovery','ge'),
    ('drainage-watch','ge'),('early-stress','ge'),('canal-watch','eb'),('regional-intel','eb')
  ) AS m(cap, plans)
  JOIN (VALUES ('trial','t'),('starter','s'),('growth','g'),('enterprise','e'),('buyer','b')) AS l(plan_key, letter)
    ON position(l.letter IN m.plans) > 0
  JOIN platform.plan_version p ON p.plan_key = l.plan_key AND p.version = 1
ON CONFLICT DO NOTHING;

-- One agreement per farm covers everything (owner, 2026-12-23). A new row each time it
-- is given; revoking stamps revoked_at. The live agreement is the newest unrevoked row.
CREATE TABLE IF NOT EXISTS farm.farm_consent (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE,
  farm_id    UUID NOT NULL REFERENCES farm.farm_profile(id) ON DELETE CASCADE,
  version    TEXT NOT NULL CHECK (version ~ '^[a-z0-9][a-z0-9.-]{0,31}$'),
  given_by   UUID NULL,                         -- NULL: Report.Farm staff
  given_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_by UUID NULL,
  revoked_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS farm_consent_farm_idx ON farm.farm_consent (tenant_id, farm_id, given_at DESC);

ALTER TABLE farm.farm_consent ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.farm_consent;
CREATE POLICY tenant_iso ON farm.farm_consent
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);

-- RF2 views ask "is this a demo account?" inside the customer's own connection
-- (_rf2/shared.mjs visibleOrigins), where the tenant role runs. Reading it only.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'farm_app')
     AND to_regclass('platform.demo_account') IS NOT NULL THEN
    GRANT SELECT ON platform.demo_account TO farm_app;
  END IF;
END $$;
