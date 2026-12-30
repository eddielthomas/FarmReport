// =============================================================================
// certainty-labels: how sure each number is, and how old.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/certainty-labels/:kind     kind: greenness | forecast | land
//
// Reads only what the platform already stores and decides with rules.mjs. It fetches
// nothing from outside, starts no lookup and writes nothing, so asking twice changes
// nothing. A kind is answered only if the customer can use what it is built on.
// =============================================================================

import { ok, badReq, notFound, send, withTenantConn, access, farmOf, zonesOf, cropHealthByZone, checkSeries, landOf } from '../../kit.mjs';
import * as rules from './rules.mjs';

// Each zone's greenness: { zones: [{ id, name, level, reasons, newest, age_days, passes, drop }] }
async function greenness(c, farm, tenantId, now) {
  const zones = await cropHealthByZone(c, { tenantId, farmId: farm.id });
  return { zones: zones.map((z) => ({ id: z.zone_id, name: z.name, ...rules.greenness(z.readings, { now, recheck: checkSeries }) })) };
}

// The farm's forecast: { level, reasons, source, issued_at, fetched_at }
async function forecast(c, farm, tenantId, now) {
  // Not kit.forecastOf: it gives nothing once a forecast is old, and here its age is the point.
  const { rows: [w] } = await c.query(
    'SELECT source, supported, tz, issued_at, fetched_at FROM farm.weather_forecast WHERE farm_id = $1 AND tenant_id = $2', [farm.id, tenantId]);
  return rules.forecast(w ?? null, { now, located: farm.lat != null });
}

// Each outline's land facts: { pending, fields: [{ id, name, soil, crops, slope }] }, each
// part { level, reasons, source, looked_up }. pending: some part has not been looked up yet.
async function land(c, farm, tenantId, now) {
  const names = new Map([[farm.id, farm.name], ...(await zonesOf(c, farm.id, tenantId)).map((z) => [z.id, z.name])]);
  const outlines = await landOf(c, farm.id, tenantId);
  return {
    pending: outlines.some((o) => !o.soil || !o.crops || !o.terrain),
    fields: outlines.map((o) => ({ id: o.id, name: names.get(o.id) ?? null,
      soil: rules.soil(o.soil, { now }), crops: rules.crops(o.crops, { now }), slope: rules.slope(o.terrain, { now }) })),
  };
}

// What each kind is built on. The customer must be able to use that too, exactly as the
// platform's own route for those numbers allows (`reading` copies ROUTES in
// platform/catalogue.mjs): crop health stays readable while paused, so its labels do;
// the weather and land routes stop while paused, so their labels stop with them.
// Labelling a number the customer cannot see would describe nothing they have.
const KINDS = {
  greenness: { needs: 'crop-health', reading: true, read: greenness },
  forecast: { needs: 'weather-alerts', reading: false, read: forecast },
  land: { needs: 'land-profile', reading: false, read: land },
};

async function show(req, res, { farmId, kind }) {
  if (!Object.hasOwn(KINDS, kind)) return badReq(res, 'unknown_kind');
  const { needs, reading, read } = KINDS[kind];
  const tenantId = req.tenant.id;
  // As the customer: staff looking at a farm must not be shown what its owner did not buy.
  const why = await access({ tenant: req.tenant }, needs, { farmId, reading });
  // The check itself could not be asked (a database hiccup): an error to retry, not "not in your plan".
  if (why === 'check_failed') return send(res, 503, { success: false, error: 'check_failed' });
  const usable = why === 'ok';
  const now = Date.now();
  const out = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;                       // not this customer's farm
    if (!usable) return { kind, available: false };
    return { kind, available: true, checked_at: new Date(now).toISOString(), ...(await read(c, farm, tenantId, now)) };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

export default {
  name: 'certainty-labels',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/certainty-labels/:kind(slug)', capability: 'certainty-labels', reading: true, needs: 'view', handler: show },
  ],
};
