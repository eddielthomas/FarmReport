// =============================================================================
// sensor-disagreement: a checked electrical soil-moisture estimate beside a soil probe
// that measures the same soil, and a note to check the sensors when they disagree (RF2).
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/sensor-disagreement                      every zone: comparisons, or why none
//   PUT    /farm/farms/:farmId/sensor-disagreement/zones/:zoneId/pair   {probe_id, estimate_depth_cm, support_note}
//   DELETE /farm/farms/:farmId/sensor-disagreement/zones/:zoneId/pair
//
// Reads farm.science_estimate (662, kind 'moisture_theta', the AGEO experimenter's numbers:
// this app fits no model, decision D1) and farm.instrument_reading (657, the farm's probe
// records), through the pairing a manager stores in farm.sensor_pair (667). Uses the
// farm's own records, so it needs the farm's data agreement. A customer sees observed rows
// only; a demo account also sees labelled public-reference and simulated rows.
// The whole RF2 family answers 404 unless FARM_RF2=1. Rules and words: rules.mjs.
// Notes: docs/features/sensor-disagreement.md.
// =============================================================================

import { q, withTenantConn, readBody, ok, badReq, notFound, send, recordAudit, actor, farmOf, zonesOf, UUID_RE } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { KIND, DIFF, HISTORY, CAVEAT, DETAIL, compare, pairProblem } from './rules.mjs';

const CAP = 'sensor-disagreement';
const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account, so that one question goes through the
// pool, with the tenant id from the signed-in request only (as the other RF2 views do).
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);
const noConsent = (res) => send(res, 409, { success: false, error: 'no_consent', data: unavailable('no_consent') });
const withDetail = (v) => (v.detail && Object.hasOwn(DETAIL, v.detail) ? { ...v, detail_note: DETAIL[v.detail] } : v);

async function pairsOf(c, tenantId, farmId, origins) {
  const { rows } = await c.query(
    `SELECT p.zone_id, p.probe_id, p.estimate_depth_cm, p.support_note, p.origin, p.updated_at,
            i.label AS probe_label, i.depth_cm AS probe_depth_cm
       FROM farm.sensor_pair p
       JOIN farm.instrument i ON i.id = p.probe_id AND i.tenant_id = p.tenant_id
      WHERE p.tenant_id = $1 AND p.farm_id = $2 AND p.origin = ANY($3::text[])`, [tenantId, farmId, origins]);
  return new Map(rows.map((r) => [r.zone_id, r]));
}

// The newest estimate for each day (newest import wins), with the paired probe's good
// reading that day nearest in time to it, preferring a reading of the same origin.
async function comparisonsOf(c, tenantId, farmId, zoneId, pair, origins) {
  const { rows } = await c.query(
    `SELECT DISTINCT ON (e.local_day) e.value, e.uncertainty, e.null_reason, e.maturity, e.origin, e.contract_version,
            e.observed_at, e.local_day::text AS local_day,
            r.value AS r_value, r.observed_at AS r_at, r.origin AS r_origin
       FROM farm.science_estimate e
       LEFT JOIN farm.science_import i ON i.tenant_id = e.tenant_id AND i.farm_id = e.farm_id AND i.source_digest = e.source_digest
       LEFT JOIN LATERAL (
         SELECT x.value, x.observed_at, x.origin FROM farm.instrument_reading x
          WHERE x.tenant_id = e.tenant_id AND x.farm_id = e.farm_id AND x.instrument_id = $5 AND x.kind = 'probe_theta'
            AND e.local_day IS NOT NULL AND e.observed_at IS NOT NULL AND x.local_day = e.local_day
            AND x.quality_ok AND x.value IS NOT NULL AND x.origin = ANY($6::text[])
          ORDER BY (x.origin = e.origin) DESC, abs(extract(epoch FROM x.observed_at - e.observed_at)), x.observed_at
          LIMIT 1) r ON true
      WHERE e.tenant_id = $1 AND e.farm_id = $2 AND e.zone_id = $3 AND e.kind = $4 AND e.origin = ANY($6::text[])
      ORDER BY e.local_day DESC NULLS LAST, i.created_at DESC NULLS LAST, e.observed_at DESC NULLS LAST, e.id
      LIMIT ${HISTORY}`, [tenantId, farmId, zoneId, KIND, pair.probe_id, origins]);
  return rows.map((row) => {
    const reading = row.r_at ? { value: row.r_value, observed_at: row.r_at, origin: row.r_origin } : null;
    const estimate = { ...row, observed_at: row.observed_at ? row.observed_at.toISOString() : null };
    return withDetail(compare(estimate, reading, pair));
  });
}

async function show(req, res, { farmId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
    const zones = await zonesOf(c, farmId, tenantId);
    const head = { caveat: CAVEAT, threshold: { theta: DIFF, points: DIFF * 100, provisional: true } };
    if (!(await consentOf(c, farmId, tenantId))) {
      return { ...head, consent: false, demo: false, probes: [],
        zones: zones.map((z) => ({ zone_id: z.id, zone_name: z.name, pair: null, comparisons: [], ...unavailable('no_consent') })) };
    }
    const origins = await originsFor(tenantId, c);
    const pairs = await pairsOf(c, tenantId, farmId, origins);
    const { rows: probes } = await c.query(
      `SELECT id, label, depth_cm, zone_id, origin FROM farm.instrument
        WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'probe_theta' AND origin = ANY($3::text[])
        ORDER BY label LIMIT 500`, [tenantId, farmId, origins]);
    const view = [];
    for (const z of zones) {
      const p = pairs.get(z.id) ?? null;
      const pair = p ? { probe_id: p.probe_id, probe_label: p.probe_label, probe_depth_cm: p.probe_depth_cm, estimate_depth_cm: p.estimate_depth_cm, support_note: p.support_note, origin: p.origin } : null;
      const problem = pairProblem(pair);
      if (problem) { view.push({ zone_id: z.id, zone_name: z.name, pair, comparisons: [], ...withDetail(problem) }); continue; }
      const comparisons = await comparisonsOf(c, tenantId, farmId, z.id, pair, origins);
      const latest = comparisons[0] ?? withDetail(unavailable('no_data', { detail: 'no_estimate' }));
      view.push({ zone_id: z.id, zone_name: z.name, pair, ...latest, comparisons });
    }
    return { ...head, consent: true, demo: origins.length > 1, probes, zones: view };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : null);

async function setPair(req, res, { farmId, zoneId }) {
  const body = await readBody(req).catch(() => undefined);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
  for (const k of Object.keys(body)) if (!['probe_id', 'estimate_depth_cm', 'support_note'].includes(k)) return badReq(res, 'unknown_field');
  if (typeof body.probe_id !== 'string' || !UUID_RE.test(body.probe_id)) return badReq(res, 'invalid_probe_id');
  const depth = body.estimate_depth_cm;
  if (!Number.isInteger(depth) || depth < 1 || depth > 500) return badReq(res, 'invalid_estimate_depth_cm');
  const note = clean(body.support_note);
  if (!note || note.length < 3 || note.length > 300) return badReq(res, 'invalid_support_note');

  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [z] } = await c.query('SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId, farmId, tenantId]);
    if (!z) return null;
    if (!(await consentOf(c, farmId, tenantId))) return { consent: false };
    const origins = await originsFor(tenantId, c);
    const { rows: [probe] } = await c.query(
      `SELECT id, kind, depth_cm, zone_id, origin FROM farm.instrument
        WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND origin = ANY($4::text[])`, [body.probe_id.toLowerCase(), farmId, tenantId, origins]);
    if (!probe) return { error: 'unknown_probe' };
    if (probe.kind !== 'probe_theta') return { error: 'not_a_probe' };
    if (probe.zone_id && probe.zone_id !== z.id) return { error: 'probe_in_another_zone' };
    if (probe.depth_cm !== depth) return { error: 'depth_not_matched' };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.sensor_pair AS p (tenant_id, farm_id, zone_id, probe_id, estimate_depth_cm, support_note, origin, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (tenant_id, zone_id) DO UPDATE SET probe_id = EXCLUDED.probe_id, estimate_depth_cm = EXCLUDED.estimate_depth_cm,
              support_note = EXCLUDED.support_note, origin = EXCLUDED.origin, created_by = EXCLUDED.created_by, updated_at = now()
        WHERE (p.probe_id, p.estimate_depth_cm, p.support_note, p.origin) IS DISTINCT FROM (EXCLUDED.probe_id, EXCLUDED.estimate_depth_cm, EXCLUDED.support_note, EXCLUDED.origin)
       RETURNING id`, [tenantId, farmId, z.id, probe.id, depth, note, probe.origin, actor(req)]);
    return { fresh: !!row, data: { zone_id: z.id, probe_id: probe.id, estimate_depth_cm: depth, support_note: note, origin: probe.origin } };
  });
  if (!out) return notFound(res);
  if (out.consent === false) return noConsent(res);
  if (out.error) return badReq(res, out.error);
  if (out.fresh) recordAudit({ req, action: 'farm.sensor_disagreement.pair', resource: 'farm.sensor_pair', resourceId: zoneId, payload: { farm_id: farmId, probe_id: out.data.probe_id, depth_cm: out.data.estimate_depth_cm } });
  ok(res, out.data);
}

async function clearPair(req, res, { farmId, zoneId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [z] } = await c.query('SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId, farmId, tenantId]);
    if (!z) return null;
    const { rowCount } = await c.query('DELETE FROM farm.sensor_pair WHERE tenant_id = $1 AND zone_id = $2', [tenantId, z.id]);
    return { fresh: rowCount > 0 };
  });
  if (!out) return notFound(res);
  if (out.fresh) recordAudit({ req, action: 'farm.sensor_disagreement.unpair', resource: 'farm.sensor_pair', resourceId: zoneId, payload: { farm_id: farmId } });
  ok(res, { zone_id: zoneId, cleared: true });
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/sensor-disagreement', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
  { method: 'PUT', path: '/farm/farms/:farmId/sensor-disagreement/zones/:zoneId/pair', capability: CAP, needs: 'setup', handler: guarded(setPair) },
  { method: 'DELETE', path: '/farm/farms/:farmId/sensor-disagreement/zones/:zoneId/pair', capability: CAP, needs: 'setup', handler: guarded(clearPair) },
]);

// With FARM_RF2 off the routes are not there at all. Each handler checks again.
export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
