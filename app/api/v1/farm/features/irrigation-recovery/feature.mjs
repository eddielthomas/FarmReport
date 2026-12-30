// =============================================================================
// irrigation-recovery ("Repair follow-up"): did a repair bring a block's soil response back? (RF2)
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:farmId/irrigation-recovery                          everyone   repairs, each assessed
//   POST /farm/farms/:farmId/irrigation-recovery/repairs                  managers   { client_id, zone_id, found_at, fixed_at, work_order?, what?, visit_id? }
//   POST /farm/farms/:farmId/irrigation-recovery/repairs/:repairId/withdraw  managers  take back a repair recorded by mistake
//
// A repair is the customer's own work order: which block, when the problem was found and
// when the repair was finished (both required, with their time zone), and optionally its
// number, a few words, and the field visit (action-cards) that found it. Field visits record
// an action but no "repair finished at" time, so repairs live in this feature's own table
// (678). Nothing is deleted: a mistaken one is withdrawn and left out of every assessment.
// The screen takes and shows both times on the farm's clock (farm.farm_profile.timezone,
// `time_zone` in the GET) and sends instants; they are stored in UTC.
//
// The assessment reads the farm's own watering windows (657, as response-iq does) and needs
// the farm's data agreement; without it the repairs are listed and each says so. rules.mjs
// decides and words it. Nothing is changed on the farm and nothing is sent: a follow-up date
// is shown, and a visit is for the customer to plan. Every route answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, readBody, ok, created, badReq, notFound, send, farmOf, zonesOf, access, actor, recordAudit } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import {
  series, assess, readRepair, isId, RISE, N_PRE, N_POST, MIN_PRE, MIN_POST, MIN_CONTROL, MAX_CONTROLS, MIN_PLACEBOS,
  RESPONDING, MIN_GAIN, PRE_DAYS, POST_DAYS, PLACEBO_DAYS, MAX_WORK_ORDER, MAX_WHAT,
} from './rules.mjs';

const CAP = 'irrigation-recovery';
const LIST = 200;
const MAX_REPAIRS = 2000;
const MAX_WINDOWS = 10_000;
const BODY = { limit: 8 * 1024 };
const DAY = 86_400_000;
export const SETTINGS = Object.freeze({
  rise: RISE, before: N_PRE, after: N_POST, min_before: MIN_PRE, min_after: MIN_POST, min_comparison: MIN_CONTROL,
  comparison_blocks: MAX_CONTROLS, min_placebo_dates: MIN_PLACEBOS, responding: Math.round(RESPONDING * 1000) / 1000, min_gain: MIN_GAIN,
  before_days: PRE_DAYS, after_days: POST_DAYS, placebo_days: PLACEBO_DAYS, max_work_order: MAX_WORK_ORDER, max_what: MAX_WHAT,
});

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);
const conflict = (res, error) => send(res, 409, { success: false, error });
const COLS = `r.id, r.farm_id, r.zone_id, r.visit_id, r.work_order, r.what, r.found_at, r.fixed_at, r.origin, r.recorded_by, r.recorded_at, r.withdrawn_at`;

function shape(r, { names, by, assessment }) {
  return {
    id: r.id, zone_id: r.zone_id, zone_name: names.get(r.zone_id) ?? null, visit_id: r.visit_id, work_order: r.work_order, what: r.what,
    found_at: new Date(r.found_at).toISOString(), fixed_at: new Date(r.fixed_at).toISOString(), origin: r.origin,
    recorded_at: new Date(r.recorded_at).toISOString(), by_you: !!(by && r.recorded_by && String(r.recorded_by).toLowerCase() === String(by).toLowerCase()),
    withdrawn: !!r.withdrawn_at, withdrawn_at: r.withdrawn_at ? new Date(r.withdrawn_at).toISOString() : null,
    assessment,
  };
}

// The waterings the assessments need: events of the farm's blocks, from PLACEBO_DAYS before
// the earliest problem to POST_DAYS after the latest repair, with their probes.
async function windowsFor(c, tenantId, farmId, { origins, from, to }) {
  const { rows: windows } = await c.query(
    `SELECT id, zone_id, kind, starts_at, rain_mm, overlapped, origin FROM farm.irrigation_window
      WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'event' AND zone_id IS NOT NULL AND origin = ANY($3)
        AND starts_at >= $4 AND starts_at <= $5
      ORDER BY starts_at DESC, id LIMIT ${MAX_WINDOWS}`, [tenantId, farmId, origins, new Date(from), new Date(to)]);
  if (!windows.length) return [];
  const { rows: probes } = await c.query(
    'SELECT window_id, probe_label, depth_cm, rise FROM farm.irrigation_window_probe WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])',
    [tenantId, windows.map((w) => w.id)]);
  const byWindow = new Map();
  for (const p of probes) { if (!byWindow.has(p.window_id)) byWindow.set(p.window_id, []); byWindow.get(p.window_id).push(p); }
  return windows.map((w) => ({ ...w, probes: byWindow.get(w.id) ?? [] }));
}

// For each repaired block, the farm's other blocks nearest first (by the distance between middles).
async function nearestTo(c, tenantId, farmId, zoneIds) {
  const out = new Map();
  if (!zoneIds.length) return out;
  const { rows } = await c.query(
    `SELECT a.id AS from_id, b.id AS to_id
       FROM farm.zone a JOIN farm.zone b ON b.farm_id = a.farm_id AND b.tenant_id = a.tenant_id AND b.id <> a.id
      WHERE a.tenant_id = $1 AND a.farm_id = $2 AND a.id = ANY($3::uuid[])
      ORDER BY a.id, ST_Distance(ST_Centroid(a.geom::geometry)::geography, ST_Centroid(b.geom::geometry)::geography), b.id
      LIMIT 100000`, [tenantId, farmId, zoneIds]);
  for (const r of rows) { if (!out.has(r.from_id)) out.set(r.from_id, []); out.get(r.from_id).push(r.to_id); }
  return out;
}

async function show(req, res, { farmId }) {
  const query = new URL(req.url, 'http://x').searchParams;
  if ([...query.keys()].length) return badReq(res, 'unknown_parameter');
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    // The form takes and shows times on the farm's clock; they are stored as UTC instants.
    const { rows: [{ timezone }] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
    const zones = (await zonesOf(c, farmId, tenantId)).map(({ id, name }) => ({ id, name }));
    const names = new Map(zones.map((z) => [z.id, z.name]));
    const consent = !!(await consentOf(c, farmId, tenantId));
    const origins = await originsFor(tenantId, c);
    const { rows } = await c.query(
      `SELECT ${COLS} FROM farm.irrigation_repair r WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.origin = ANY($3)
        ORDER BY (r.withdrawn_at IS NOT NULL), r.fixed_at DESC, r.id LIMIT ${MAX_REPAIRS}`, [tenantId, farmId, origins]);
    const live = rows.filter((r) => !r.withdrawn_at);
    const assessed = new Map();
    if (consent && live.length) {
      const now = Date.now();
      const from = Math.min(...live.map((r) => new Date(r.found_at).getTime())) - PLACEBO_DAYS * DAY;
      const to = Math.max(...live.map((r) => new Date(r.fixed_at).getTime())) + POST_DAYS * DAY;
      const repairOrigins = [...new Set(live.map((r) => r.origin))].filter((o) => origins.includes(o));
      const ser = series(await windowsFor(c, tenantId, farmId, { origins: repairOrigins, from, to }));
      const near = await nearestTo(c, tenantId, farmId, [...new Set(live.map((r) => r.zone_id))]);
      for (const r of live) assessed.set(r.id, assess(r, { series: ser, neighbours: near.get(r.zone_id) ?? [], repairs: rows, now }));
    }
    const by = actor(req);
    const repairs = rows.slice(0, LIST).map((r) => shape(r, {
      names, by, assessment: r.withdrawn_at ? null : consent ? assessed.get(r.id) : unavailable('no_consent'),
    }));
    return {
      consent, time_zone: timezone, zones, settings: SETTINGS, provisional: true, repairs, more: rows.length > LIST,
      state: repairs.length ? 'shown' : 'unavailable', ...(repairs.length ? {} : { reason: 'no_repairs', note: 'No repairs recorded yet.' }),
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function byClientId(c, tenantId, clientId) {
  const { rows: [r] } = await c.query(`SELECT ${COLS} FROM farm.irrigation_repair r WHERE r.tenant_id = $1 AND r.client_id = $2`, [tenantId, clientId]);
  return r ?? null;
}

async function create(req, res, { farmId }) {
  const body = await readBody(req, BODY).catch(() => undefined);
  const { input, error } = readRepair(body, Date.now());
  if (error) return badReq(res, error);
  const t = req.tenant.id;
  // A visit can be named only by a customer who may read field visits on this farm.
  if (input.visitId && (await access(req, 'action-cards', { farmId, reading: true })) !== 'ok') return badReq(res, 'visits_not_available');
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    // The same client id twice is the same repair (a retry, or a form sent from an old page).
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('irrigation-repair:' || $1, 0))`, [`${t}:${input.clientId}`]);
    const again = await byClientId(c, t, input.clientId);
    if (again) return again.farm_id === farmId ? { again } : { error: 'client_id_used' };
    const { rows: [zone] } = await c.query('SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [input.zoneId, farmId, t]);
    if (!zone) return null;
    if (input.visitId) {
      const { rows: [{ there }] } = await c.query(`SELECT to_regclass('farm.field_visit') IS NOT NULL AS there`);
      if (!there) return { bad: 'visits_not_available' };
      const { rows: [v] } = await c.query(
        `SELECT zone_id FROM farm.field_visit WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 AND origin = 'observed'`, [input.visitId, farmId, t]);
      if (!v) return null;
      if (v.zone_id && v.zone_id !== zone.id) return { bad: 'visit_is_about_another_zone' };
    }
    const { rows: [n] } = await c.query('SELECT count(*)::int AS n FROM farm.irrigation_repair WHERE tenant_id = $1 AND farm_id = $2', [t, farmId]);
    if (n.n >= MAX_REPAIRS) return { bad: 'too_many_repairs' };
    const { rows: [made] } = await c.query(
      `INSERT INTO farm.irrigation_repair (tenant_id, farm_id, zone_id, client_id, visit_id, work_order, what, found_at, fixed_at, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       RETURNING id, farm_id, zone_id, visit_id, work_order, what, found_at, fixed_at, origin, recorded_by, recorded_at, withdrawn_at`,
      [t, farmId, zone.id, input.clientId, input.visitId, input.workOrder, input.what, input.foundAt, input.fixedAt, actor(req)]);
    return { made };
  });
  if (out === null) return notFound(res);
  if (out.error) return conflict(res, out.error);
  if (out.bad) return badReq(res, out.bad);
  const names = await withTenantConn(req, async (c) => new Map((await zonesOf(c, farmId, t)).map((z) => [z.id, z.name])));
  const row = out.made ?? out.again;
  const repair = shape(row, { names, by: actor(req), assessment: null });
  if (!out.made) return ok(res, repair);
  // The words people typed are not copied into the audit log.
  recordAudit({ req, action: 'farm.irrigation_repair.recorded', resource: 'farm.irrigation_repair', resourceId: repair.id,
    payload: { farm_id: farmId, zone_id: repair.zone_id, found_at: repair.found_at, fixed_at: repair.fixed_at, visit_id: repair.visit_id, had_work_order: !!repair.work_order, had_what: !!repair.what } });
  created(res, repair);
}

const UNREADABLE = Symbol('unreadable');
async function withdraw(req, res, { farmId, repairId }) {
  // Nothing to send: no body, or an empty object.
  const body = await readBody(req, BODY).catch(() => UNREADABLE);
  if (body !== null && (body === UNREADABLE || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body) || Object.keys(body).length)) return badReq(res, 'invalid_body');
  if (!isId(repairId)) return notFound(res);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const { rows: [r] } = await c.query(`SELECT ${COLS} FROM farm.irrigation_repair r WHERE r.id = $1 AND r.farm_id = $2 AND r.tenant_id = $3 AND r.origin = 'observed' FOR UPDATE`, [repairId, farmId, t]);
    if (!r) return null;
    const names = new Map((await zonesOf(c, farmId, t)).map((z) => [z.id, z.name]));
    if (r.withdrawn_at) return { changed: false, row: r, names };
    const { rows: [after] } = await c.query(
      `UPDATE farm.irrigation_repair r SET withdrawn_at = now(), withdrawn_by = $3 WHERE r.id = $1 AND r.tenant_id = $2 RETURNING ${COLS}`, [repairId, t, actor(req)]);
    return { changed: true, row: after, names };
  });
  if (!out) return notFound(res);
  if (out.changed) recordAudit({ req, action: 'farm.irrigation_repair.withdrawn', resource: 'farm.irrigation_repair', resourceId: repairId, payload: { farm_id: farmId, zone_id: out.row.zone_id } });
  ok(res, { changed: out.changed, repair: shape(out.row, { names: out.names, by: actor(req), assessment: null }) });
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/irrigation-recovery', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
  { method: 'POST', path: '/farm/farms/:farmId/irrigation-recovery/repairs', capability: CAP, needs: 'alerts', handler: guarded(create) },
  { method: 'POST', path: '/farm/farms/:farmId/irrigation-recovery/repairs/:repairId/withdraw', capability: CAP, needs: 'alerts', handler: guarded(withdraw) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
