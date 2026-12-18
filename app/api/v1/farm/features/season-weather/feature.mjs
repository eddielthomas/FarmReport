// =============================================================================
// features/season-weather: the weather that has already happened this season.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/season-weather   rain, days since rain and degree days so far,
//                                            each beside the same dates in the ten years before
//   PUT /farm/farms/:farmId/season-weather   { season_start: 'MM-DD', crop }
//
// refreshFarm() asks the source (power.mjs) once a day: everything the first time, then
// only the last few months. When the source fails the stored days stay, with their age.
// The sums are in rules.mjs. Nothing here raises alerts or sends email.
// =============================================================================

import { access, actor, badReq, farmOf, farmsWith, notFound, ok, readBody, recordAudit, withTenantConn } from '../../kit.mjs';
import { CROPS, DEFAULTS, RAIN_DAY_IN, askFrom, localDate, merge, statusOf, summarize, trim, validStart } from './rules.mjs';
import * as source from './power.mjs';

const CAPABILITY = 'weather-alerts';
const H = 3_600_000;
// The worker can wait for a slow source. Someone looking at the page should not: a fetch
// made while they wait gives up sooner, and the worker tries again within the hour.
const WORKER_TIMEOUT_MS = 20_000;
export const PAGE_TIMEOUT_MS = 8_000;

async function settingsOf(c, farmId, tenantId) {
  const { rows: [s] } = await c.query('SELECT season_start, crop FROM farm.season_weather_setting WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return s && validStart(s.season_start) && Object.hasOwn(CROPS, s.crop) ? s : DEFAULTS;
}

// → 'ok' | 'fresh' (not due yet) | 'no_location' | 'not_found' | 'failed' | 'throttled' | an access reason
export async function refreshFarm(tenantId, farmId, now = Date.now(), { timeoutMs = WORKER_TIMEOUT_MS } = {}) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, CAPABILITY, { farmId });
  if (allowed !== 'ok') return allowed;

  const plan = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return 'not_found';
    if (farm.lat == null || farm.lon == null) return 'no_location';
    // Claim it: whoever moves next_try_at does the work. Days from another place, or from
    // another source, are dropped here and now, so they are never shown for this one.
    const { rows: [w] } = await c.query(
      `INSERT INTO farm.season_weather AS w (farm_id, tenant_id, source, lat, lon, next_try_at) VALUES ($1, $2, $3, $4, $5, now() + interval '10 minutes')
       ON CONFLICT (farm_id) DO UPDATE SET next_try_at = now() + interval '10 minutes', source = EXCLUDED.source, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
         days = CASE WHEN w.source = EXCLUDED.source AND w.lat = EXCLUDED.lat AND w.lon = EXCLUDED.lon THEN w.days END,
         fetched_at = CASE WHEN w.source = EXCLUDED.source AND w.lat = EXCLUDED.lat AND w.lon = EXCLUDED.lon THEN w.fetched_at END
       WHERE w.tenant_id = EXCLUDED.tenant_id AND (w.next_try_at <= now() OR w.source <> EXCLUDED.source OR w.lat <> EXCLUDED.lat OR w.lon <> EXCLUDED.lon)
       RETURNING days`, [farmId, tenantId, source.SOURCE.name, farm.lat, farm.lon]);
    return w ? { lat: farm.lat, lon: farm.lon, days: w.days } : 'fresh';
  });
  if (typeof plan === 'string') return plan;

  const write = (sql, params) => withTenantConn(req, (c) => c.query(`UPDATE farm.season_weather SET ${sql} WHERE farm_id = $1 AND tenant_id = $2`, [farmId, tenantId, ...params]));
  const today = localDate(now, plan.lon);
  let fresh;
  try { fresh = await source.daily(plan.lat, plan.lon, askFrom(plan.days, today), today, { timeoutMs }); } catch (e) {
    console.warn('[season-weather] refresh failed', farmId, e?.message ?? e);
    await write(`error = $3, next_try_at = now() + interval '1 hour'`, [String(e?.message ?? e).slice(0, 300)]);   // what we had stays
    return e?.throttled ? 'throttled' : 'failed';
  }
  await write(`days = $3::jsonb, fetched_at = now(), error = NULL, next_try_at = now() + interval '24 hours'`, [JSON.stringify(trim(merge(plan.days, fresh), today))]);
  return 'ok';
}

// --- the page ---------------------------------------------------------------------
async function show(req, res, { farmId }) {
  // Not due, paused or not this customer's: refreshFarm does nothing and says which.
  const state = await refreshFarm(req.tenant.id, farmId, Date.now(), { timeoutMs: PAGE_TIMEOUT_MS }).catch((e) => { console.error('[season-weather]', e?.message ?? e); return 'failed'; });
  const out = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, req.tenant.id);
    if (!farm) return null;
    const { rows: [w] } = await c.query('SELECT source, lat, lon, days, fetched_at FROM farm.season_weather WHERE farm_id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    return { farm, w, settings: await settingsOf(c, farmId, req.tenant.id) };
  });
  if (!out) return notFound(res);
  const { farm, w, settings } = out;
  // Days stored for where the farm used to be are not this farm's weather.
  const ours = !!w?.days && w.source === source.SOURCE.name && w.lat === farm.lat && w.lon === farm.lon;
  const updating = ['ok', 'fresh', 'failed', 'throttled'].includes(state);
  const sums = summarize(ours ? w.days : null, { today: localDate(Date.now(), farm.lon ?? 0), ...settings });
  const status = statusOf({ located: farm.lat != null && farm.lon != null, updating, stored: ours,
    fetchedAgoH: ours && w.fetched_at ? (Date.now() - w.fetched_at) / H : null, behindDays: sums.behind_days });
  ok(res, {
    status, settings, source: source.SOURCE, fetched_at: ours ? w.fetched_at : null, rain_day_in: RAIN_DAY_IN,
    crops: Object.entries(CROPS).map(([key, c]) => ({ key, label: c.label, base_f: c.base_f, cap_f: c.cap_f, early_cap_f: c.early?.cap_f ?? null })),
    ...sums,
  });
}

async function save(req, res, { farmId }) {
  const body = await readBody(req, { limit: 2048 }).catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
  if (Object.keys(body).some((k) => k !== 'season_start' && k !== 'crop')) return badReq(res, 'unknown_field');
  if (!validStart(body.season_start)) return badReq(res, 'invalid_season_start');
  if (typeof body.crop !== 'string' || !Object.hasOwn(CROPS, body.crop)) return badReq(res, 'invalid_crop');
  const saved = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rows } = await c.query(
      `INSERT INTO farm.season_weather_setting AS s (farm_id, tenant_id, season_start, crop, updated_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (farm_id) DO UPDATE SET season_start = EXCLUDED.season_start, crop = EXCLUDED.crop, updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE s.tenant_id = EXCLUDED.tenant_id
       RETURNING season_start, crop`, [farmId, req.tenant.id, body.season_start, body.crop, actor(req)]);
    return rows[0] ?? null;
  });
  if (!saved) return notFound(res);
  recordAudit({ req, action: 'farm.season_weather.set', resource: 'farm.season_weather_setting', resourceId: farmId, payload: saved });
  ok(res, saved);
}

// --- the worker -------------------------------------------------------------------
// Every farm that is due, one at a time: the source is free and asks not to be hammered.
// → how many ended each way, leaving out those not due.
export async function runDue() {
  const count = {}; let failing = 0;
  for (const f of await farmsWith(CAPABILITY, 10_000)) {
    const r = await refreshFarm(f.tenantId, f.farmId).catch((e) => { console.error('[season-weather] farm', f.farmId, e?.message ?? e); return 'failed'; });
    if (r !== 'fresh') count[r] = (count[r] ?? 0) + 1;
    failing = r === 'failed' ? failing + 1 : 0;
    // Told to slow down, or three in a row failed: the source is in trouble. The rest wait for the next round.
    if (r === 'throttled' || failing >= 3) break;
  }
  return count;
}

export default {
  name: 'season-weather',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/season-weather', capability: CAPABILITY, reading: true, needs: 'view', handler: show },
    { method: 'PUT', path: '/farm/farms/:farmId/season-weather', capability: CAPABILITY, needs: 'setup', handler: save },
  ],
  workers: [{ name: 'refresh', everyMs: 30 * 60_000, run: runDue }],
};
