// =============================================================================
// farm/weather/weather.mjs: each farm's forecast, and the warnings from it.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:id/weather         the week, spray hours, and the farm's limits
//   PUT  /farm/farms/:id/weather-rules   {frost_f, frost_from, frost_to, heat_f, gust_mph, rain_in}
//
// refreshFarm() gets a new forecast when the old one has expired, then checks it. The
// worker does this about hourly. If the service is down the last forecast stays, marked
// with its age; after STALE_H it is no longer used for spray hours or for warnings.
//
// One warning per farm and kind. It follows the forecast: the words are updated, people
// are told again only if it gets serious or much longer, and it closes when the weather
// has passed or the forecast has clearly changed.
// =============================================================================

import { q, withTenantConn } from '../../db/pool.mjs';
import { readBody, ok, badReq, notFound } from '../../http.mjs';
import { recordAudit } from '../../audit.mjs';
import { access } from '../../platform/catalogue.mjs';
import { farmGate, UUID_RE } from '../gate.mjs';
import { queueAlertEmails } from '../alert-emails.mjs';
import { DEFAULTS, KINDS, covers, daily, describe, findEvent, sprayWindows } from './rules.mjs';
import * as nws from './nws.mjs';
import { repeat } from '../../ops/lifecycle.mjs';

const H = 3_600_000;
const STALE_H = 12;
const RETRY = '10 minutes';
const iso = (t) => new Date(t).toISOString();

const RULE_COLS = 'frost_f::float8 AS frost_f, frost_from, frost_to, heat_f::float8 AS heat_f, gust_mph::float8 AS gust_mph, rain_in::float8 AS rain_in';
const ruleFor = async (c, farmId, tenantId) =>
  (await c.query(`SELECT ${RULE_COLS} FROM farm.weather_rule WHERE farm_id = $1 AND tenant_id = $2`, [farmId, tenantId])).rows[0] ?? DEFAULTS;

// → 'ok' | 'fresh' | 'unsupported' | 'no_location' | 'not_found' | 'failed' | an access reason
export async function refreshFarm(tenantId, farmId, now = Date.now()) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, 'weather-alerts', { farmId });
  if (allowed !== 'ok') return allowed;

  const plan = await withTenantConn(req, async (c) => {
    const { rows: [f] } = await c.query(
      `SELECT ST_Y(p) AS lat, ST_X(p) AS lon FROM (
         SELECT COALESCE(ST_Centroid(f.boundaries::geometry),
                         (SELECT ST_Centroid(ST_Collect(z.geom::geometry)) FROM farm.zone z WHERE z.farm_id = f.id AND z.tenant_id = f.tenant_id)) AS p
           FROM farm.farm_profile f WHERE f.id = $1 AND f.tenant_id = $2 AND f.status = 'active') x`, [farmId, tenantId]);
    if (!f) return 'not_found';
    if (f.lat == null) return 'no_location';
    const lat = Number(f.lat.toFixed(2)); const lon = Number(f.lon.toFixed(2));
    // Claim it: whoever moves next_try_at does the work. A moved boundary is due at once.
    const { rows: [w] } = await c.query(
      `INSERT INTO farm.weather_forecast AS w (farm_id, tenant_id, source, lat, lon, next_try_at) VALUES ($1, $2, $3, $4, $5, now() + interval '${RETRY}')
       ON CONFLICT (farm_id) DO UPDATE SET next_try_at = now() + interval '${RETRY}', lat = EXCLUDED.lat, lon = EXCLUDED.lon,
         grid = CASE WHEN w.lat = EXCLUDED.lat AND w.lon = EXCLUDED.lon AND w.located_at > now() - interval '7 days' THEN w.grid END
       WHERE w.tenant_id = EXCLUDED.tenant_id AND (w.next_try_at <= now() OR w.lat <> EXCLUDED.lat OR w.lon <> EXCLUDED.lon)
       RETURNING grid, tz`, [farmId, tenantId, nws.SOURCE, lat, lon]);
    return w ? { lat, lon, ...w } : 'fresh';
  });
  if (typeof plan === 'string') return plan;

  const save = (sql, params) => withTenantConn(req, (c) => c.query(`UPDATE farm.weather_forecast SET ${sql} WHERE farm_id = $1 AND tenant_id = $2`, [farmId, tenantId, ...params]));
  let { grid, tz } = plan; let f;
  try {
    if (!grid) {
      const where = await nws.locate(plan.lat, plan.lon);
      if (!where.supported) {
        await save(`supported = false, grid = NULL, hours = '[]', error = NULL, located_at = now(), next_try_at = now() + interval '7 days'`, []);
        return 'unsupported';
      }
      ({ grid, tz } = where);
      await save('supported = true, grid = $3, tz = $4, located_at = now()', [grid, tz]);
    }
    f = await nws.forecast(grid);
  } catch (e) {
    console.warn('[weather] refresh failed', farmId, e?.message ?? e);
    await save('error = $3, grid = NULL', [String(e?.message ?? e).slice(0, 300)]);   // look the address up again next time
    return 'failed';
  }
  await withTenantConn(req, async (c) => {
    await c.query(
      `UPDATE farm.weather_forecast SET issued_at = $3, fetched_at = now(), hours = $4::jsonb, error = NULL, next_try_at = $5 WHERE farm_id = $1 AND tenant_id = $2`,
      [farmId, tenantId, f.issued_at, JSON.stringify(f.hours), f.expires_at]);
    await warn(c, { tenantId, farmId, hours: f.hours, tz, now });
  });
  return 'ok';
}

const told = (a) => Date.parse(a.evidence.told_until);

async function warn(c, { tenantId, farmId, hours, tz, now }) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('alerts:' || $1, 0))`, [farmId]);
  const rule = await ruleFor(c, farmId, tenantId);
  const { rows: [farm] } = await c.query('SELECT name FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
  const { rows: past } = await c.query(
    `SELECT DISTINCT ON (category) id, category, status, severity, close_reason, evidence FROM farm.alert
      WHERE farm_id = $1 AND tenant_id = $2 AND category = ANY($3::text[]) ORDER BY category, created_at DESC`, [farmId, tenantId, KINDS]);
  const close = (id, reason) => c.query(
    `UPDATE farm.alert SET status = 'resolved', close_reason = $3, closed_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2`, [id, tenantId, reason]);

  const tell = [];
  for (const kind of KINDS) {
    let last = past.find((a) => a.category === kind);
    let live = last && (last.status === 'open' || last.status === 'ack');
    const e = findEvent(hours, kind, rule, { now, tz });

    if (live && Date.parse(last.evidence.end) < now) { await close(last.id, 'passed'); live = false; last = { ...last, close_reason: 'passed' }; }
    if (live && !e) {
      const gone = !findEvent(hours, kind, rule, { now, tz, loosen: true });
      if (gone && covers(hours, kind, last.evidence.start, last.evidence.end, now)) {
        const started = Date.parse(last.evidence.start) <= now;
        await close(last.id, started ? 'passed' : 'forecast_changed');
      }
      continue;
    }
    if (!e) continue;

    const words = describe(e, tz);
    const same = last && last.close_reason !== 'forecast_changed' && Date.parse(e.start) <= told(last);
    const worse = same && e.severity === 'high' && last.severity !== 'high';
    const longer = same && Date.parse(e.end) > told(last) + 36 * H;
    const news = !same || worse || longer;
    if (live) {
      // Once it has begun, the rest of the forecast no longer holds the worst of it.
      if (Date.parse(last.evidence.start) <= now && !news) continue;
      await c.query(
        `UPDATE farm.alert SET title = $3, summary = $4, severity = $5, evidence = $6::jsonb, status = CASE WHEN $7 THEN 'open' ELSE status END, updated_at = now()
          WHERE id = $1 AND tenant_id = $2`,
        [last.id, tenantId, words.title, words.summary, e.severity, JSON.stringify({ ...e, source: nws.SOURCE, told_until: news ? e.end : last.evidence.told_until }), news]);
    } else if (news) {
      await c.query(
        `INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, summary, evidence, channels) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'{email}')`,
        [tenantId, farmId, e.severity, kind, words.title, words.summary, JSON.stringify({ ...e, source: nws.SOURCE, told_until: e.end })]);
    }
    if (news) tell.push(words);
  }
  if (tell.length) await queueAlertEmails(c, tenantId, { farm: farm.name, farmId, alerts: tell, kind: 'weather' });
}

// --- the page ---------------------------------------------------------------------
export async function get(req, res, farmId) {
  if (!farmGate(req, res, 'farm.observation.read', 'farm:view')) return;
  const read = () => withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    if (!farm.rows.length) return null;
    const { rows: [w] } = await c.query('SELECT * FROM farm.weather_forecast WHERE farm_id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    return { w, rule: await ruleFor(c, farmId, req.tenant.id) };
  });
  let out = await read();
  if (!out) return notFound(res);
  let state = null;
  if (!out.w || out.w.next_try_at <= new Date()) {
    state = await refreshFarm(req.tenant.id, farmId).catch((e) => { console.error('[weather]', e?.message ?? e); return 'failed'; });
    out = await read();
  }
  const { w, rule } = out; const now = Date.now();
  const age = w?.fetched_at ? (now - w.fetched_at) / H : null;
  const status = state === 'no_location' ? 'no_location' : w && !w.supported ? 'unsupported' : age === null ? 'unavailable' : age > STALE_H ? 'stale' : 'ok';
  ok(res, {
    status, rule, source: nws.SOURCE, tz: w?.tz ?? null, issued_at: w?.issued_at ?? null, fetched_at: w?.fetched_at ?? null,
    official_url: w ? `https://forecast.weather.gov/MapClick.php?lat=${w.lat}&lon=${w.lon}` : null,
    days: status === 'ok' || status === 'stale' ? daily(w.hours, { now, tz: w.tz }) : [],
    spray: status === 'ok' ? sprayWindows(w.hours, { now, lat: w.lat, lon: w.lon }) : null,
  });
}

const LIMITS = { frost_f: [10, 45], heat_f: [70, 120], gust_mph: [15, 100], rain_in: [0.25, 10] };
const mmdd = (s) => /^\d\d-\d\d$/.test(s ?? '') && iso(Date.UTC(2024, s.slice(0, 2) - 1, s.slice(3))).slice(5, 10) === s;

export async function setRules(req, res, farmId) {
  if (!farmGate(req, res, 'farm.alert.manage', 'alert:manage')) return;
  const body = (await readBody(req)) || {};
  for (const [k, [lo, hi]] of Object.entries(LIMITS)) {
    if (body[k] !== null && !(typeof body[k] === 'number' && body[k] >= lo && body[k] <= hi)) return badReq(res, `invalid_${k}`);
  }
  const from = body.frost_from ?? DEFAULTS.frost_from; const to = body.frost_to ?? DEFAULTS.frost_to;
  if (!mmdd(from) || !mmdd(to)) return badReq(res, 'invalid_frost_season');
  const rule = await withTenantConn(req, async (c) => {
    const { rows } = await c.query(
      `INSERT INTO farm.weather_rule (farm_id, tenant_id, frost_f, frost_from, frost_to, heat_f, gust_mph, rain_in, updated_by)
       SELECT id, tenant_id, $3, $4, $5, $6, $7, $8, $9 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2
       ON CONFLICT (farm_id) DO UPDATE SET frost_f = EXCLUDED.frost_f, frost_from = EXCLUDED.frost_from, frost_to = EXCLUDED.frost_to, heat_f = EXCLUDED.heat_f,
         gust_mph = EXCLUDED.gust_mph, rain_in = EXCLUDED.rain_in, updated_by = EXCLUDED.updated_by, updated_at = now()
       RETURNING ${RULE_COLS}`,
      [farmId, req.tenant.id, body.frost_f, from, to, body.heat_f, body.gust_mph, body.rain_in, UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null]);
    return rows[0];
  });
  if (!rule) return notFound(res);
  recordAudit({ req, action: 'farm.weather_rule.set', resource: 'farm.weather_rule', resourceId: farmId, payload: rule });
  ok(res, rule);
}

// --- the worker -------------------------------------------------------------------
export async function runDue(limit = 200) {
  const { rows } = await q(
    `SELECT f.id, f.tenant_id FROM farm.farm_profile f
       JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
       LEFT JOIN farm.weather_forecast w ON w.farm_id = f.id
      WHERE f.status = 'active' AND (w.farm_id IS NULL OR w.next_try_at <= now()) AND platform.access('weather-alerts', f.tenant_id, f.id, false, false) = 'ok'
      ORDER BY w.next_try_at NULLS FIRST LIMIT $1`, [limit]);
  const count = {};
  for (const f of rows) {
    const r = await refreshFarm(f.tenant_id, f.id).catch((e) => { console.error('[weather] farm', f.id, e?.message ?? e); return 'failed'; });
    count[r] = (count[r] ?? 0) + 1;
  }
  return count;
}

export function startWeatherWorker() {
  if (process.env.SCAN_WORKER !== '1') return;   // the same switch as the satellite scans
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try { const n = await runDue(); if (n.failed) console.warn(`[weather] ${n.failed} farm(s) could not be refreshed`); }
    catch (e) { console.warn('[weather] tick failed', e?.message ?? e); }
    finally { busy = false; }
  };
  repeat('weather', go, 5 * 60_000);
  console.log('[weather] worker on');
}
