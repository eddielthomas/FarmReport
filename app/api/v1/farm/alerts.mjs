// =============================================================================
// /api/v1/farm/alerts: alerts and what people did about them.
// -----------------------------------------------------------------------------
//   GET  /farm/alerts?farm_id&status   live ones first, then newest
//   POST /farm/alerts/:id/ack          "I've seen it"
//   POST /farm/alerts/:id/resolve      {reason, note}   done with it
//
// Two features make alerts: change-alerts.mjs from measured greenness, and
// weather/weather.mjs from forecasts. People see the ones they have.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { access, requireCapability } from '../platform/catalogue.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { alertKinds } from './features.mjs';

const VALID_STATUS = new Set(['open', 'ack', 'resolved', 'suppressed']);
export const CLOSE_REASONS = new Set(['harvest', 'dealt_with', 'false_alarm', 'other']);

const BUILT_IN = { 'change-alerts': ['greenness-drop', 'below-minimum'], 'weather-alerts': ['frost', 'heat', 'wind', 'rain'] };
// capability → the alert categories it makes, including those of features (features.mjs)
async function sources() {
  const out = { ...BUILT_IN };
  for (const [cap, kinds] of Object.entries(await alertKinds())) out[cap] = [...(out[cap] ?? []), ...kinds];
  return out;
}
const featureOf = async (category) => { const s = await sources(); return Object.keys(s).find((k) => s[k].includes(category)) ?? 'change-alerts'; };

// The kinds this customer may read. When there are none, answers with the reason.
async function readable(req, res) {
  const kinds = [];
  for (const [feature, list] of Object.entries(await sources())) if (await access(req, feature, { reading: true }) === 'ok') kinds.push(...list);
  if (kinds.length) return kinds;
  await requireCapability(req, res, 'change-alerts', { reading: true });
  return null;
}

export async function list(req, res) {
  if (!farmGate(req, res, 'farm.alert.read', 'farm:view')) return;
  const qs = new URL(req.url, 'http://x').searchParams;
  const farmId = qs.get('farm_id');
  const status = qs.get('status');
  if (farmId && !UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  if (status && !VALID_STATUS.has(status)) return badReq(res, 'invalid_status');
  const kinds = await readable(req, res);
  if (!kinds) return;
  const { rows } = await withTenantConn(req, (c) => c.query(
    `SELECT a.id, a.farm_id, f.name AS farm_name, a.zone_id, z.name AS zone_name, a.severity, a.category, a.title, a.summary,
            a.evidence, a.status, a.close_reason, a.close_note, a.closed_at, a.created_at
       FROM farm.alert a JOIN farm.farm_profile f ON f.id = a.farm_id AND f.tenant_id = a.tenant_id
       LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
      WHERE a.tenant_id = $1 AND ($2::uuid IS NULL OR a.farm_id = $2) AND ($3::text IS NULL OR a.status = $3) AND a.category = ANY($4::text[])
      ORDER BY a.status IN ('open', 'ack') DESC, a.created_at DESC LIMIT 200`, [req.tenant.id, farmId, status, kinds]));
  ok(res, rows);
}

// Moves a live alert on. Doing it twice is harmless; a closed alert stays closed.
async function move(req, res, id, to, set, params, payload) {
  if (!farmGate(req, res, 'farm.alert.manage', 'alert:manage')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_alert_id');
  const { rows: [found] } = await withTenantConn(req, (c) => c.query('SELECT category FROM farm.alert WHERE id = $1 AND tenant_id = $2', [id, req.tenant.id]));
  if (!found) return notFound(res);
  if (!(await requireCapability(req, res, await featureOf(found.category), { reading: true }))) return;   // closing old ones is always allowed
  const out = await withTenantConn(req, async (c) => {
    const { rows: [before] } = await c.query('SELECT status FROM farm.alert WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [id, req.tenant.id]);
    if (!before || (before.status !== 'open' && before.status !== 'ack')) return { before };
    const { rows: [after] } = await c.query(
      `UPDATE farm.alert SET ${set}, updated_at = now() WHERE id = $1 AND tenant_id = $2 RETURNING id, status, close_reason, closed_at`, [id, req.tenant.id, ...params]);
    return { before, after };
  });
  if (!out.before) return notFound(res);
  if (!out.after) return send(res, 409, { success: false, error: 'already_closed' });
  recordAudit({ req, action: `farm.alert.${to}`, resource: 'farm.alert', resourceId: id, payload: { from: out.before.status, ...payload } });
  ok(res, out.after);
}

export const ack = (req, res, id) => move(req, res, id, 'ack', `status = 'ack'`, [], {});

export async function resolve(req, res, id) {
  const { reason, note = null } = (await readBody(req)) || {};
  if (!CLOSE_REASONS.has(reason)) return badReq(res, 'invalid_reason');
  if (note !== null && typeof note !== 'string') return badReq(res, 'invalid_note');
  const by = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;
  // baseline_from: the same drop must not raise the same alert again.
  await move(req, res, id, 'resolve',
    `status = 'resolved', close_reason = $3, close_note = $4, closed_by = $5, closed_at = now(), baseline_from = now()`,
    [reason, note?.trim().slice(0, 500) || null, by], { reason });
}
