// =============================================================================
// Orchard and vineyard tools: block vigor, and a frost hint by block.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/orchard
//
// A farm's zones are its blocks. This only reads what is already stored: the checked
// greenness readings and the land profile's heights. It writes nothing, asks no outside
// service, raises no alerts and costs no credits. What it decides is in rules.mjs.
//
// Left out: missing trees. Sentinel-2 cannot see single trees.
// =============================================================================

import { ok, notFound, withTenantConn, access, farmOf, zonesOf, cropHealthByZone, landOf } from '../../kit.mjs';
import { panel, HISTORY_DAYS } from './rules.mjs';

async function show(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const now = new Date();
  // Heights come from the land profile, so only for customers who have it.
  const mayLand = (await access(req, 'land-profile', { farmId, reading: true })) === 'ok';
  const found = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, tenantId);
    const health = await cropHealthByZone(c, { tenantId, farmId, from: new Date(now.getTime() - HISTORY_DAYS * 86_400_000) });
    return { zones, health, land: mayLand ? await landOf(c, farmId, tenantId) : null };
  });
  if (!found) return notFound(res);
  ok(res, panel(found, now.toISOString()));
}

export default {
  name: 'orchard',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/orchard', capability: 'orchard', reading: true, needs: 'view', handler: show },
  ],
};
