// =============================================================================
// features/report-stress: "Heat and crop stress: zones under stress".
// -----------------------------------------------------------------------------
//   report kind 'stress', about one farm, capability report.stress (needs scan.thermal)
//
// Built only from the water-use and heat scan's stored readings (scan.thermal, gateway-fed).
// The gateway does not serve them yet, so today every farm's report is empty and nobody is
// charged. rules.mjs decides; nothing is fetched and nothing else is written.
// =============================================================================

import { withTenantConn, farmOf, zonesOf } from '../../kit.mjs';
import { originsFor, newestReadings } from '../_sat/read.mjs';
import { compose } from './rules.mjs';

const CAP = 'report.stress';

async function build(req, { farmId, periodStart, periodEnd }) {
  const origins = await originsFor(req.tenant.id);
  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, req.tenant.id);
    if (!farm) return null;
    return {
      farm, zones: await zonesOf(c, farmId, req.tenant.id),
      byZone: await newestReadings(c, { tenantId: req.tenant.id, farmId, scan: 'scan.thermal', origins, until: periodEnd }),
    };
  });
  return g && compose(g, { start: periodStart, end: periodEnd });
}

export default {
  name: 'report-stress',
  routes: [],
  reports: { stress: { capability: CAP, scope: 'farm', build } },
};
