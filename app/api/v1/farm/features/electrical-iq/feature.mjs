// =============================================================================
// electrical-iq: soil moisture estimated from calibrated electrical readings.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/electrical-iq  every zone: a finding, or why there is none
//
// The numbers are the AGEO experimenter's (science-estimates import, kind
// 'moisture_theta'); this app fits no model (decision D1). It uses the farm's
// own estimates, so it needs the farm's agreement (farm.farm_consent). A customer sees
// observed rows only; a demo account also sees labelled public-reference and simulated
// rows. Off unless FARM_RF2=1. Rules and words: rules.mjs. Notes: docs/features/electrical-iq.md.
// =============================================================================

import { withTenantConn, q, ok, notFound, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { KIND, CAVEAT, zoneView } from './rules.mjs';

const CAP = 'electrical-iq';
// The calibration range each estimate holds over. Contract v1 does not carry it, so there
// is none to show: the screen says it was not supplied. When the experimenter's contract
// carries it, it is read here per zone (docs/features/electrical-iq.md, "Left out").
const CALIBRATION = null;

// The origins this account may see: observed always, the rest only in a demonstration
// account. The tenant role may not read platform.demo_account, so that one question goes
// through the pool, with the tenant id from the signed-in request only (reported to the
// platform: a GRANT would let it run in the tenant connection like everything else).
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

// The newest estimate per zone, from the newest import, among the origins this caller may see.
async function latest(c, tenantId, farmId, origins) {
  const { rows } = await c.query(
    `SELECT DISTINCT ON (e.zone_id) e.zone_id, e.value, e.uncertainty, e.null_reason, e.observed_at,
            e.local_day::text AS local_day, e.maturity, e.contract_version, e.origin
       FROM farm.science_estimate e
       LEFT JOIN farm.science_import i ON i.tenant_id = e.tenant_id AND i.farm_id = e.farm_id AND i.source_digest = e.source_digest
      WHERE e.tenant_id = $1 AND e.farm_id = $2 AND e.kind = $3 AND e.origin = ANY($4::text[])
      ORDER BY e.zone_id, i.created_at DESC NULLS LAST, e.observed_at DESC NULLS LAST, e.local_day DESC NULLS LAST, e.id`,
    [tenantId, farmId, KIND, origins]);
  return new Map(rows.map((r) => [r.zone_id, r]));
}

async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, req.tenant.id);
    const head = { caveat: CAVEAT, review_mark: null };
    // The farm's own estimates are used only with its agreement. Nothing is read without it.
    if (!(await consentOf(c, farmId, req.tenant.id))) {
      return { ...head, consent: false, demo: false, zones: zones.map((z) => ({ zone_id: z.id, zone_name: z.name, origin: null, calibration: null, ...unavailable('no_consent') })) };
    }
    const origins = await originsFor(req.tenant.id, c);
    const rows = await latest(c, req.tenant.id, farmId, origins);
    return { ...head, consent: true, demo: origins.length > 1, zones: zones.map((z) => ({ zone_id: z.id, zone_name: z.name, ...zoneView(rows.get(z.id), CALIBRATION) })) };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

const ROUTES = [
  { method: 'GET', path: '/farm/farms/:farmId/electrical-iq', capability: CAP, reading: true, needs: 'view', handler: show },
];

export default {
  name: CAP,
  // With FARM_RF2 off the route is not there at all. The handler checks again.
  routes: rf2On() ? ROUTES : [],
};
