// =============================================================================
// drainage-watch: zones whose soil stays wet longer than similar soil after rain or
// watering, ranked for a visit (RF2 board, combination 8).
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/drainage-watch   the ranked "check in person" list, and every
//                                            zone and depth judged or plainly not judged
//
// Reads the farm's own probe and rain gauge records (farm.instrument_reading) and its
// waterings (farm.irrigation_window, from farm-instruments), the soil survey units and
// heights already stored by the soil and land profile (landOf), and checked greenness
// (cropHealthByZone). It depends on land-profile in the catalogue (691), so it is off while
// that is off. Soil, heights and greenness are still used only when the customer can use
// land-profile and crop-health themselves. Nothing is stored, alerted, sent or switched:
// it is worked out on every request. The farm's own records need its data agreement.
// rules.mjs decides and words everything. The whole RF2 family answers 404 unless FARM_RF2=1.
//
// report.drainage (water-map) says where water is likely to collect, from public maps.
// This is the measured half it cannot give: how long the soil stayed wet, from the probes.
// =============================================================================

import { q, withTenantConn, ok, badReq, notFound, access, farmOf, zonesOf, landOf, cropHealthByZone } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import * as rules from './rules.mjs';

const CAP = 'drainage-watch';
const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// As response-iq: the demo-account question may go through the pool with the signed-in tenant.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

// The records this view uses, for the origins the caller may see, from `since` on.
export async function records(c, tenantId, farmId, origins, since) {
  const { rows: [farm] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
  const { rows: instruments } = await c.query(
    `SELECT id, zone_id, kind, depth_cm, origin FROM farm.instrument
      WHERE tenant_id = $1 AND farm_id = $2 AND kind IN ('probe_theta', 'rain_mm') AND origin = ANY($3)`, [tenantId, farmId, origins]);
  // Probes: the mean of each hour's good readings, at the mean time they were taken. A failed
  // reading is left out, so the hour is missing, never zero.
  const { rows: hours } = await c.query(
    `SELECT instrument_id, (avg(extract(epoch FROM observed_at)) * 1000)::float8 AS t, avg(value)::float8 AS v
       FROM farm.instrument_reading
      WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'probe_theta' AND origin = ANY($3) AND observed_at >= $4
        AND quality_ok AND value IS NOT NULL
      GROUP BY instrument_id, floor(extract(epoch FROM observed_at) / 3600)
      ORDER BY instrument_id, 2`, [tenantId, farmId, origins, since]);
  // Rain: every reading, failed ones too (a failed one inside a rain makes its total "at least").
  const { rows: rain } = await c.query(
    `SELECT instrument_id, (extract(epoch FROM observed_at) * 1000)::float8 AS t, value::float8 AS v, quality_ok AS ok
       FROM farm.instrument_reading
      WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'rain_mm' AND origin = ANY($3) AND observed_at >= $4
      ORDER BY instrument_id, observed_at`, [tenantId, farmId, origins, since]);
  const { rows: waterings } = await c.query(
    `SELECT zone_id, (extract(epoch FROM starts_at) * 1000)::float8 AS start,
            (extract(epoch FROM COALESCE(ends_at, starts_at)) * 1000)::float8 AS "end", origin
       FROM farm.irrigation_window
      WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'event' AND origin = ANY($3) AND starts_at >= $4 AND zone_id IS NOT NULL`,
    [tenantId, farmId, origins, since]);
  const series = new Map(); const gaugeReadings = new Map();
  for (const h of hours) { if (!series.has(h.instrument_id)) series.set(h.instrument_id, []); series.get(h.instrument_id).push({ t: h.t, v: h.v }); }
  for (const r of rain) { if (!gaugeReadings.has(r.instrument_id)) gaugeReadings.set(r.instrument_id, []); gaugeReadings.get(r.instrument_id).push({ t: r.t, v: r.v, ok: r.ok }); }
  return {
    tz: farm?.timezone ?? 'UTC',
    probes: instruments.filter((i) => i.kind === 'probe_theta' && Number.isInteger(i.depth_cm))
      .map((i) => ({ id: i.id, zone_id: i.zone_id, depth_cm: i.depth_cm, origin: i.origin, series: series.get(i.id) ?? [] })),
    gauges: instruments.filter((i) => i.kind === 'rain_mm').map((i) => ({ id: i.id, zone_id: i.zone_id, origin: i.origin, readings: gaugeReadings.get(i.id) ?? [] })),
    waterings,
  };
}

async function show(req, res, { farmId }) {
  const query = new URL(req.url, 'http://x').searchParams;
  if ([...query.keys()].length) return badReq(res, 'unknown_parameter');
  const out = await measured(req, farmId);
  if (!out) return notFound(res);
  ok(res, out);
}

// The drainage report's "Measured on your farm" section (water-map), or null when this
// customer cannot use drainage watch on this farm (RF2 off, not released, not in the plan,
// paused for new work...) or the farm is not theirs. Asked as the customer, like the route.
export async function measuredSection(req, farmId) {
  if (!rf2On()) return null;
  if ((await access({ tenant: req.tenant }, CAP, { farmId, reading: true, looking: true })) !== 'ok') return null;
  return rules.reportSection(await measured(req, farmId));
}

// What the route shows, or null when the farm is not the caller's.
export async function measured(req, farmId) {
  const tenantId = req.tenant.id;
  // What the customer may use, as the customer: staff looking must not see what they did not buy.
  const me = { tenant: req.tenant };
  const can = async (cap) => (await access(me, cap, { farmId, reading: true, looking: true })) === 'ok';
  const has = { soil: await can('land-profile'), greenness: await can('crop-health') };
  const out = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const zones = (await zonesOf(c, farmId, tenantId)).map(({ id, name }) => ({ id, name }));
    const consent = !!(await consentOf(c, farmId, tenantId));
    const all = await originsFor(tenantId, c);
    const origins = consent ? all : all.filter((o) => o !== 'observed');
    const base = { consent, provisional: true, settings: rules.SETTINGS, zones };
    if (!origins.length) return { ...base, ...unavailable('no_consent'), check: [], units: [] };
    const since = new Date(Date.now() - rules.LOOKBACK_DAYS * 86_400_000).toISOString();
    const got = await records(c, tenantId, farmId, origins, since);
    if (!got.probes.length) {
      return { ...base, ...(consent ? unavailable('no_instrument') : unavailable('no_consent')), check: [], units: [] };
    }
    const land = has.soil ? await landOf(c, farmId, tenantId) : [];
    const byId = new Map(land.map((l) => [l.id, l]));
    const soil = new Map(zones.map((z) => [z.id, rules.soilOf(byId.get(z.id)?.soil ?? null, { access: has.soil })]));
    const height = rules.heights(zones.map((z) => z.id), new Map(land.map((l) => [l.id, l.terrain?.data ?? null])), { access: has.soil });
    const green = has.greenness
      ? new Map((await cropHealthByZone(c, { tenantId, farmId, from: since })).map((z) => [z.zone_id, rules.greenByDay(z.readings)]))
      : null;
    const result = rules.analyse({ tz: got.tz, zones, probes: got.probes, gauges: got.gauges, waterings: got.waterings, soil, height, green });
    const shown = result.units.length > 0;
    return {
      ...base, has, state: shown ? 'shown' : 'unavailable', ...(shown ? {} : unavailable('no_data', { detail: 'no_zoned_probes' })),
      origins: [...new Set(got.probes.map((p) => p.origin))].sort(),
      check: result.check, units: result.units,
      zones_without_probes: result.zones_without_probes, unzoned_probes: result.unzoned_probes,
      gauges: got.gauges.length,
    };
  });
  return out;
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/drainage-watch', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
