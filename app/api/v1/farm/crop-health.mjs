// =============================================================================
// /api/v1/farm/farms/:id/crop-health: measured crop health per zone.
// -----------------------------------------------------------------------------
//   GET   …/crop-health           checked readings and a headline for each zone, and how
//                                   far back they go (history.mjs)
//   POST  …/crop-health/refresh   start a run in the background (202)
//
// The readings come from the 'scan.optical' scan (scans/engine.mjs). This module
// shapes them for the page; crop-series.mjs decides which to trust.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { cropHealthByZone } from './crop-readings.mjs';
import { startScan, MAX_DAYS } from './scans/engine.mjs';
import { progressOf } from './history.mjs';

const SCAN = 'scan.optical';
const COOL_DOWN = '1 hour';

export async function get(req, res, farmId) {
  if (!farmGate(req, res, 'farm.observation.read', 'farm:view')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const out = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    if (!farm.rows.length) return null;
    const run = await c.query(
      `SELECT status, error, started_at, completed_at, result_summary FROM farm.scan
        WHERE farm_id = $1 AND tenant_id = $2 AND source = $3 ORDER BY started_at DESC LIMIT 1`, [farmId, req.tenant.id, SCAN]);
    return { last_run: run.rows[0] ?? null, zones: await cropHealthByZone(c, { tenantId: req.tenant.id, farmId }),
      history: await progressOf(c, req.tenant.id, farmId) };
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
