// =============================================================================
// irrigation-receipt: for each watering, what the meter delivered and what the soil did after (RF2).
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/irrigation-receipt              receipts newest first, and a summary
//   GET /farm/farms/:farmId/irrigation-receipt/:windowId    one receipt
//
// Reads the watering windows of 657 (worked out by farm-instruments, or imported by another
// loader). Heat and soil-electrical numbers are the AGEO experimenter's: they are read from
// farm.science_estimate when that table exists, and shown only when QUALIFIED (decision D1:
// this app fits no model). The farm's own records need its data agreement.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, ok, notFound, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { receipt, summary, WATER_LOSS } from './rules.mjs';

const CAP = 'irrigation-receipt';
const LIST = 100;

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

async function originsShown(c, farmId, tenantId) {
  const consent = !!(await consentOf(c, farmId, tenantId));
  const all = await originsFor(tenantId, c);
  return { consent, origins: consent ? all : all.filter((o) => o !== 'observed') };
}

// Estimates for these windows, by window id. null when package D's table is not there yet.
async function estimatesFor(c, tenantId, farmId, windows, origins) {
  const { rows: [{ t }] } = await c.query(`SELECT to_regclass('farm.science_estimate') IS NOT NULL AS t`);
  if (!t) return null;
  const withZone = windows.filter((w) => w.zone_id);
  if (!withZone.length) return new Map();
  // Another package's table: if reading it fails (its shape or grants changed), the receipt
  // says the estimates are not there rather than failing whole.
  await c.query('SAVEPOINT science_estimate');
  let rows;
  try {
    ({ rows } = await c.query(
      `SELECT e.zone_id, e.local_day::text AS day, e.kind, e.value, e.uncertainty, e.null_reason, e.observed_at, e.maturity, e.contract_version
         FROM farm.science_estimate e
        WHERE e.tenant_id = $1 AND e.farm_id = $2 AND e.origin = ANY($3) AND e.kind IN ('thermal_contrast_k', 'moisture_theta')
          AND (e.zone_id, e.local_day) IN (SELECT * FROM unnest($4::uuid[], $5::date[]))
        LIMIT 5000`, [tenantId, farmId, origins, withZone.map((w) => w.zone_id), withZone.map((w) => w.day)]));
    await c.query('RELEASE SAVEPOINT science_estimate');
  } catch (e) {
    await c.query('ROLLBACK TO SAVEPOINT science_estimate');
    console.warn('[irrigation-receipt] could not read farm.science_estimate:', e?.message ?? e);
    return null;
  }
  const out = new Map();
  for (const r of rows) {
    const k = `${r.zone_id}|${r.day}`;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(r);
  }
  return out;
}

async function build(c, req, farmId, windowId = null) {
  const tenantId = req.tenant.id;
  if (!(await farmOf(c, farmId, tenantId))) return null;
  const zones = (await zonesOf(c, farmId, tenantId)).map(({ id, name }) => ({ id, name }));
  const { consent, origins } = await originsShown(c, farmId, tenantId);
  if (!origins.length) return { consent, zones, empty: unavailable('no_consent') };
  const { rows: windows } = await c.query(
    `SELECT id, zone_id, kind, starts_at, local_day::text AS day, rain_mm, litres, origin, derived_from, overlapped
       FROM farm.irrigation_window
      WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'event' AND origin = ANY($3) AND ($4::uuid IS NULL OR id = $4)
      ORDER BY starts_at DESC, id LIMIT ${LIST + 1}`, [tenantId, farmId, origins, windowId]);
  const shown = windows.slice(0, LIST);
  const { rows: probes } = await c.query(
    `SELECT window_id, probe_label, depth_cm, rise, onset_h, post_minus_pre FROM farm.irrigation_window_probe
      WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])`, [tenantId, shown.map((w) => w.id)]);
  const byWindow = new Map();
  for (const p of probes) { if (!byWindow.has(p.window_id)) byWindow.set(p.window_id, []); byWindow.get(p.window_id).push(p); }
  const est = await estimatesFor(c, tenantId, farmId, shown, origins);
  const names = new Map(zones.map((z) => [z.id, z.name]));
  const receipts = shown.map((w) => ({
    ...receipt(w, byWindow.get(w.id) ?? [], est === null ? null : est.get(`${w.zone_id}|${w.day}`) ?? []),
    zone_name: w.zone_id ? names.get(w.zone_id) ?? null : null,
  }));
  return { consent, zones, receipts, more: windows.length > LIST };
}

async function list(req, res, { farmId }) {
  const out = await withTenantConn(req, (c) => build(c, req, farmId));
  if (!out) return notFound(res);
  if (out.empty || (!out.consent && !out.receipts.length)) {
    return ok(res, { consent: out.consent, zones: out.zones, ...unavailable('no_consent'), receipts: [], summary: null, water_loss: WATER_LOSS });
  }
  ok(res, {
    consent: out.consent, zones: out.zones, state: out.receipts.length ? 'shown' : 'unavailable', ...(out.receipts.length ? {} : unavailable('no_data')),
    receipts: out.receipts, more: out.more, summary: out.receipts.length ? summary(out.receipts) : null, water_loss: WATER_LOSS,
  });
}

async function one(req, res, { farmId, windowId }) {
  const out = await withTenantConn(req, (c) => build(c, req, farmId, windowId));
  // Not this farm's, a control period, or a window this caller may not see: all 404.
  if (!out || out.empty || !out.receipts?.length) return notFound(res);
  ok(res, out.receipts[0]);
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/irrigation-receipt', capability: CAP, reading: true, needs: 'view', handler: guarded(list) },
  { method: 'GET', path: '/farm/farms/:farmId/irrigation-receipt/:windowId', capability: CAP, reading: true, needs: 'view', handler: guarded(one) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
