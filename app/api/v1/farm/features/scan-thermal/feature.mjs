// =============================================================================
// scan-thermal: "Water-use and heat scan": how much water the crop used and where it runs hot.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/scan-thermal   every zone: its newest readings, or why there are none
//
// The readings are stored by the scan engine from the gateway-fed adapter
// (scans/gateway-adapters.mjs). The gateway does not serve them yet, so today every farm
// answers "not available yet". Rules and words: rules.mjs; contract and honesty rules:
// ../_sat/contract.mjs; notes: docs/features/scan-thermal.md.
// =============================================================================

import { withTenantConn, ok, notFound, farmOf, zonesOf } from '../../kit.mjs';
import { gatewayStatus, NOT_AVAILABLE_NOTE } from '../_sat/contract.mjs';
import { originsFor, newestReadings } from '../_sat/read.mjs';
import { SCAN, CAVEAT, zoneView } from './rules.mjs';

async function show(req, res, { farmId }) {
  const origins = await originsFor(req.tenant.id);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, req.tenant.id);
    const byZone = await newestReadings(c, { tenantId: req.tenant.id, farmId, scan: SCAN, origins });
    return { zones, byZone };
  });
  if (!out) return notFound(res);
  const status = gatewayStatus(SCAN);
  const now = Date.now();
  ok(res, {
    caveat: CAVEAT,
    source: { available: status.available, note: status.available ? null : NOT_AVAILABLE_NOTE },
    demo: origins.length > 1,
    automatic_watering: false,   // this scan never starts, stops or changes watering
    zones: out.zones.map((z) => zoneView(z, out.byZone.get(z.id), now)),
  });
}

export default {
  name: 'scan-thermal',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/scan-thermal', capability: SCAN, reading: true, needs: 'view', handler: show },
  ],
};
