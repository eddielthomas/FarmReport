// =============================================================================
// scan-hyperspectral: "Leaf and soil chemistry screen": hints of soil minerals and leaf
// nitrogen, as a prompt to test.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/scan-hyperspectral   every zone: its hints, or why there are none
//
// Readings are stored by the scan engine from the gateway-fed adapter
// (scans/gateway-adapters.mjs); the gateway does not serve them yet. No chemistry number
// is ever sent to the browser: only a hint and the lab test that would confirm it.
// Rules: rules.mjs; contract: ../_sat/contract.mjs; notes: docs/features/scan-hyperspectral.md.
// =============================================================================

import { withTenantConn, ok, notFound, farmOf, zonesOf } from '../../kit.mjs';
import { gatewayStatus, NOT_AVAILABLE_NOTE } from '../_sat/contract.mjs';
import { originsFor, newestReadings } from '../_sat/read.mjs';
import { SCAN, CAVEAT, TESTS, zoneView } from './rules.mjs';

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
    kind: 'prompt_to_test',
    tests: [TESTS.soil, TESTS.leaf],
    source: { available: status.available, note: status.available ? null : NOT_AVAILABLE_NOTE },
    demo: origins.length > 1,
    zones: out.zones.map((z) => zoneView(z, out.byZone.get(z.id), now)),
  });
}

export default {
  name: 'scan-hyperspectral',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/scan-hyperspectral', capability: SCAN, reading: true, needs: 'view', handler: show },
  ],
};
