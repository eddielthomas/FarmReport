// =============================================================================
// /api/v1/farm/farms/:id/crop-health: measured crop health per zone.
// -----------------------------------------------------------------------------
//   GET   …/crop-health           checked readings and a headline for each zone
//   POST  …/crop-health/refresh   start a run in the background (202)
//
// The readings come from the 'scan.optical' scan (scans/engine.mjs). This module
// decides which to trust (crop-series.mjs) and shapes them for the page and reports.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { checkSeries, summarize } from './crop-series.mjs';
import { startScan, MAX_DAYS } from './scans/engine.mjs';

const SCAN = 'scan.optical';
const COOL_DOWN = '1 hour';

// Shared with the report generator. `client` is already bound to the customer.
export async function cropHealthByZone(client, { tenantId, farmId, from = null, to = null }) {
  const { rows } = await client.query(
    `SELECT z.id AS zone_id, z.name, z.type, o.value::float8 AS value, o.acquired_at AS date,
            o.cloud_pct::float8 AS cloud_pct, o.props
       FROM farm.zone z
       LEFT JOIN farm.observation o
         ON o.zone_id = z.id AND o.tenant_id = z.tenant_id AND o.measurement = 'ndvi'
        AND ($3::timestamptz IS NULL OR o.acquired_at >= $3) AND ($4::timestamptz IS NULL OR o.acquired_at <= $4)
      WHERE z.farm_id = $1 AND z.tenant_id = $2
      ORDER BY z.created_at, z.id, o.acquired_at`, [farmId, tenantId, from, to]);
  const zones = new Map();
  for (const r of rows) {
    if (!zones.has(r.zone_id)) zones.set(r.zone_id, { zone_id: r.zone_id, name: r.name, type: r.type, readings: [] });
    if (r.date) {
      zones.get(r.zone_id).readings.push({
        date: r.date.toISOString(), value: r.value,
        low: r.props?.p10 ?? null, high: r.props?.p90 ?? null, cloud_pct: r.cloud_pct,
      });
    }
  }
  return [...zones.values()].map((z) => {
    const readings = checkSeries(z.readings);
    return { ...z, readings, ...summarize(readings) };
  });
}

export async function get(req, res, farmId) {
  if (!farmGate(req, res, 'farm.observation.read', 'farm:view')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const out = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    if (!farm.rows.length) return null;
    const run = await c.query(
      `SELECT status, error, started_at, completed_at, result_summary FROM farm.scan
        WHERE farm_id = $1 AND tenant_id = $2 AND source = $3 ORDER BY started_at DESC LIMIT 1`, [farmId, req.tenant.id, SCAN]);
    return { last_run: run.rows[0] ?? null, zones: await cropHealthByZone(c, { tenantId: req.tenant.id, farmId }) };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// POST {days?}: how far back to look. Left out, it continues from the last reading.
export async function refresh(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.write', 'farm:onboard')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const body = (await readBody(req)) || {};
  const days = body.days ?? null;
  if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= MAX_DAYS)) return badReq(res, 'invalid_days');
  const run = await startScan(req, SCAN, farmId, { days, coolDown: COOL_DOWN });
  switch (run.state) {
    case 'started': break;
    case 'not_found': return notFound(res);
    case 'no_zones': return send(res, 422, { success: false, error: 'no_zones' });
    case 'running': return send(res, 409, { success: false, error: 'already_running' });
    case 'too_soon': return send(res, 429, { success: false, error: 'refreshed_recently' });
    case 'not_enough_credits': return send(res, 402, { success: false, error: 'not_enough_credits', needed: run.needed, available: run.available });
    default: return send(res, 403, { success: false, error: 'feature_not_available', feature: SCAN, reason: run.reason });
  }
  run.done.catch((e) => console.warn('[crop-health]', e?.message ?? e));
  recordAudit({ req, action: 'farm.crop_health.refresh', resource: 'farm.scan', resourceId: run.runId,
    payload: { farm_id: farmId, from: run.from, to: run.to } });
  send(res, 202, { success: true, data: { scan_id: run.runId, from: run.from, to: run.to, zones: run.zones } });
}
