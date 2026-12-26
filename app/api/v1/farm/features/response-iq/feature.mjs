// =============================================================================
// response-iq: whether soil probes rose after irrigation, depth by depth (RF2).
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/response-iq[?zone_id=…]   windows newest first, with tallies per zone and depth
//
// Reads farm.irrigation_window and farm.irrigation_window_probe (657): the windows
// farm-instruments works out from the farm's own readings, and windows another loader
// imported (a public reference, shown in demonstration accounts only). The farm's own
// windows need its data agreement. rules.mjs judges and words every depth.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, ok, badReq, notFound, farmOf, zonesOf, UUID_RE } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { depths, tallies, nearestControl, rainState, RISE } from './rules.mjs';

const CAP = 'response-iq';
const LIST = 200;

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

// The windows a caller may see, judged. Shared shape with nothing else: irrigation-receipt has its own.
export async function load(c, tenantId, farmId, { zoneId = null, consent }) {
  const all = await originsFor(tenantId, c);
  // Without the agreement only rows that are not the farm's own records may be shown.
  const origins = consent ? all : all.filter((o) => o !== 'observed');
  if (!origins.length) return null;
  const { rows: windows } = await c.query(
    `SELECT id, zone_id, kind, starts_at, local_day::text AS day, rain_mm, litres, origin, derived_from, overlapped, start_uncertainty_h
       FROM farm.irrigation_window
      WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3) AND ($4::uuid IS NULL OR zone_id = $4)
      ORDER BY starts_at DESC, id LIMIT ${LIST + 1}`, [tenantId, farmId, origins, zoneId]);
  const shown = windows.slice(0, LIST);
  const { rows: probes } = await c.query(
    `SELECT window_id, probe_label, depth_cm, rise, onset_h, post_minus_pre FROM farm.irrigation_window_probe
      WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])`, [tenantId, shown.map((w) => w.id)]);
  const byWindow = new Map();
  for (const p of probes) { if (!byWindow.has(p.window_id)) byWindow.set(p.window_id, []); byWindow.get(p.window_id).push(p); }
  const judged = shown.map((w) => ({
    ...w, starts_at: w.starts_at.toISOString(), rain_state: rainState(w.rain_mm), depths: depths(w, byWindow.get(w.id) ?? []),
  }));
  const controls = judged.filter((w) => w.kind === 'control');
  for (const w of judged) w.nearest_control = w.kind === 'event' ? nearestControl(w, controls) : null;
  return { windows: judged, more: windows.length > LIST, origins };
}

async function show(req, res, { farmId }) {
  const query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  for (const k of Object.keys(query)) if (k !== 'zone_id') return badReq(res, 'unknown_parameter');
  if (query.zone_id !== undefined && !UUID_RE.test(query.zone_id)) return badReq(res, 'invalid_zone_id');
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const zones = (await zonesOf(c, farmId, tenantId)).map(({ id, name }) => ({ id, name }));
    const zoneId = query.zone_id?.toLowerCase() ?? null;
    if (zoneId && !zones.some((z) => z.id === zoneId)) return null;
    const consent = !!(await consentOf(c, farmId, tenantId));
    const got = await load(c, tenantId, farmId, { zoneId, consent });
    const base = { consent, zones, threshold: RISE, provisional: true };
    if (!got || (!consent && !got.windows.length)) return { ...base, ...unavailable('no_consent'), windows: [], tallies: [] };
    const names = new Map(zones.map((z) => [z.id, z.name]));
    const windows = got.windows.map((w) => ({ ...w, zone_name: w.zone_id ? names.get(w.zone_id) ?? null : null }));
    return {
      ...base, state: windows.length ? 'shown' : 'unavailable', ...(windows.length ? {} : unavailable('no_data')),
      windows, more: got.more, tallies: tallies(windows),
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/response-iq', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
