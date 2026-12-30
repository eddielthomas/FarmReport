-- =============================================================================
-- 625_card_gate.sql: a trial's card is checked before anything asks an outside service.
-- -----------------------------------------------------------------------------
-- Owner's decision of 2026-12-21 (docs/core/card-gate.md). A trial whose card is not
-- checked may sign in, look around, add farms and read what it has, but nothing that
-- calls a service outside Report.Farm runs for it. Until now only kind = 'scan' asked for
-- the card (620).
--
-- 1. platform.capability.calls_outside: true for each capability whose code calls an
--    outside service. Set below for exactly those ids, each with the service it calls.
-- 2. platform.access(): on a trial with no checked card, a capability marked
--    calls_outside answers 'card_required' for every request, looking included (the
--    route answers 402 card_check_required). A scan still answers it for new work only.
--    Workers ask the same function, so they fetch nothing for such a trial either.
--    Staff (p_operator), paid plans and read-only accounts are not affected.
--
-- No capability's state, price or plans change. Safe to re-run.
-- =============================================================================

ALTER TABLE platform.capability ADD COLUMN IF NOT EXISTS calls_outside BOOLEAN NOT NULL DEFAULT false;
COMMENT ON COLUMN platform.capability.calls_outside IS
  'Its code calls a service outside Report.Farm: a trial needs a checked card to use it at all (625_card_gate.sql).';

-- Which code calls what (checked 2026-12-21 by reading every fetch, relay and SDK call):
--   scan.optical     Earth Search (Element 84, on AWS) for Sentinel-2 images: services/crop-reader
--   auto-trace       the AlphaGeo gateway relay: parcel, address and outline lookups (farm/gateway.mjs, /farm/gw/*)
--   gateway-scan     the AlphaGeo gateway relay: twins, signals, scans and their jobs (farm/gateway.mjs, /farm/gw/*)
--   assistant        Anthropic's Claude API (features/assistant/claude.mjs)
--   land-profile     USDA Soil Data Access, USDA Cropland Data Layer image server, USGS elevation (farm/land)
--   report.land      the same three, for land the customer does not run (features/report-land)
--   weather-alerts   US National Weather Service forecasts (farm/weather/nws.mjs) and
--                    NASA POWER daily weather for the season view (features/season-weather/power.mjs)
--   water-map        FEMA flood map (NFHL), USGS 3D Hydrography, USDA Soil Data Access (features/water-map)
--   scan.structures  USA Structures (FEMA and ORNL), USGS 3D Hydrography, NOAA county borders (features/structures)
--   scan.regional    U.S. Drought Monitor, NOAA county borders and Climate Prediction Center outlooks (features/regional-outlook)
--   webhooks         the https addresses the customer gives (features/webhooks/deliver.mjs)
-- Not marked: email (Resend) goes only to the account's own people and is how the trial
-- is told things; the map pictures on screens come from the browser, not this server.
UPDATE platform.capability SET calls_outside = true
 WHERE id IN ('scan.optical', 'auto-trace', 'gateway-scan', 'assistant', 'land-profile', 'report.land',
              'weather-alerts', 'water-map', 'scan.structures', 'scan.regional', 'webhooks')
   AND NOT calls_outside;

-- ---- the access check (620's, with the card rule widened) -------------------------------
CREATE OR REPLACE FUNCTION platform.access(
  p_capability TEXT, p_tenant UUID, p_farm UUID, p_operator BOOLEAN, p_reading BOOLEAN, p_looking BOOLEAN
) RETURNS TEXT LANGUAGE plpgsql STABLE AS $$
DECLARE
  c RECORD; v_state TEXT; v_plan UUID;
BEGIN
  FOR c IN
    WITH RECURSIVE need(id) AS (
      SELECT p_capability
      UNION
      SELECT d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d
    )
    SELECT n.id, k.state, (n.id = p_capability) AS is_self,
           EXISTS (SELECT 1 FROM platform.capability_tester t
                    WHERE t.capability_id = n.id AND t.tenant_id = p_tenant
                      AND (t.farm_id IS NULL OR p_farm IS NULL OR t.farm_id = p_farm)) AS tester
      FROM need n LEFT JOIN platform.capability k ON k.id = n.id
     ORDER BY (n.id = p_capability) DESC
  LOOP
    IF c.state = 'on' THEN CONTINUE; END IF;
    IF c.state = 'testing' AND (c.tester OR p_operator) THEN CONTINUE; END IF;
    IF c.state = 'paused' AND p_reading THEN CONTINUE; END IF;
    IF c.state = 'paused' THEN RETURN 'paused'; END IF;
    IF c.state = 'retired' AND c.is_self THEN RETURN 'retired'; END IF;
    RETURN 'not_released';                            -- includes ids that do not exist
  END LOOP;

  v_state := platform.account_state(p_tenant);
  IF v_state = 'closed' AND NOT p_operator THEN RETURN 'account_closed'; END IF;
  IF v_state IN ('trial_ended','lapsed') THEN
    -- Read-only: look at what the last plan showed, nothing new (staff included).
    IF NOT (p_reading OR p_looking) THEN RETURN 'read_only'; END IF;
    IF p_operator THEN RETURN 'ok'; END IF;
    v_plan := platform.history_plan(p_tenant);
  ELSE
    IF p_operator THEN RETURN 'ok'; END IF;
    v_plan := platform.plan_for(p_tenant);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM platform.plan_capability pc
                  WHERE pc.plan_version_id = v_plan AND pc.capability_id = p_capability) THEN
    RETURN 'not_in_plan';
  END IF;
  -- One card, one trial (decision 2): on a trial with no checked card, no scan runs, and
  -- nothing that calls an outside service is used at all, not even to look (625).
  IF v_state = 'trial'
     AND EXISTS (SELECT 1 FROM platform.capability k
                  WHERE k.id = p_capability
                    AND (k.calls_outside OR (k.kind = 'scan' AND NOT (p_reading OR p_looking))))
     AND NOT COALESCE(platform.trial_card_checked(p_tenant), false) THEN
    RETURN 'card_required';
  END IF;
  RETURN 'ok';
END $$;
