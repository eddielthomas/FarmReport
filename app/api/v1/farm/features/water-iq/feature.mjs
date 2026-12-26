// =============================================================================
// water-iq: metered irrigation water per zone and period, with rain and probe context (RF2).
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/water-iq?from=YYYY-MM-DD&to=YYYY-MM-DD   each zone's delivery, rain, probes
//   PUT    /farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area       {area_acres | area_m2, method}
//   DELETE /farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area
//
// Reads what farm-instruments stores. The period is in the farm's own days; it defaults to
// the last 30. Litres are kept as measured; the page shows gallons and inches. Applied depth
// only where someone has checked the wetted area. Needs the farm's data agreement.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, readBody, ok, badReq, notFound, recordAudit, actor, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { delivered, rain, probes, applied, period, M2_PER_ACRE } from './rules.mjs';

const CAP = 'water-iq';
const MARGIN_DAYS = 31;   // readings before the period, so a register meter's first interval has its start

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

function todayIn(tz) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

const wettedOf = async (c, farmId, tenantId) => new Map((await c.query(
  `SELECT zone_id, area_m2, method, verified_at FROM farm.water_wetted_area WHERE farm_id = $1 AND tenant_id = $2`, [farmId, tenantId])).rows
  .map((w) => [w.zone_id, w]));

async function show(req, res, { farmId }) {
  const query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  for (const k of Object.keys(query)) if (!['from', 'to'].includes(k)) return badReq(res, 'unknown_parameter');
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [{ timezone: tz }] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
    // Consent first: without it nothing from the farm's own records is read, not even a date.
    const consent = await consentOf(c, farmId, tenantId);
    // With no end day asked for, the period ends at the newest reading (or today, if sooner),
    // so a farm whose records stop in the past still opens on them.
    const { rows: [{ newest }] } = !consent ? { rows: [{ newest: null }] } : await c.query(
      `SELECT max(local_day)::text AS newest FROM farm.instrument_reading WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3)`,
      [tenantId, farmId, await originsFor(tenantId, c)]);
    const today0 = todayIn(tz);
    const endDay = newest && newest < today0 ? newest : today0;
    const p = period(query, endDay);
    if (p.error) return { error: p.error };
    const zones = await zonesOf(c, farmId, tenantId);
    const wetted = await wettedOf(c, farmId, tenantId);
    const wettedShown = (z) => (wetted.has(z) ? { acres: Math.round((wetted.get(z).area_m2 / M2_PER_ACRE) * 100) / 100, area_m2: wetted.get(z).area_m2, method: wetted.get(z).method, verified_at: wetted.get(z).verified_at } : null);
    const base = { period: p, timezone: tz };
    if (!consent) {
      const none = unavailable('no_consent');
      return { ...base, consent: false, ...none, rain: none,
        zones: zones.map((z) => ({ zone_id: z.id, name: z.name, delivered: none, rain: none, applied: none, probes: [], wetted_area: wettedShown(z.id) })) };
    }
    const origins = await originsFor(tenantId, c);
    const { rows: instruments } = await c.query(
      `SELECT id, label, kind, meter_mode AS mode, zone_id AS "zoneId", depth_cm AS "depthCm", origin
         FROM farm.instrument WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3) ORDER BY label LIMIT 500`, [tenantId, farmId, origins]);
    const { rows } = await c.query(
      `SELECT instrument_id AS id, (extract(epoch FROM observed_at) * 1000)::float8 AS t, value AS v, quality_ok AS ok, local_day::text AS day
         FROM farm.instrument_reading
        WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3) AND instrument_id = ANY($4::uuid[])
          AND local_day BETWEEN $5::date - ${MARGIN_DAYS} AND $6::date
        ORDER BY instrument_id, observed_at LIMIT 400001`, [tenantId, farmId, origins, instruments.map((i) => i.id), p.from, p.to]);
    // More than 400,000 readings in the period: refuse rather than add up part of them.
    if (rows.length > 400000) return { ...base, consent: true, state: 'unavailable', reason: 'too_many_readings', note: 'This period holds too many readings to add up at once. Choose a shorter period.' };
    const byId = new Map(instruments.map((i) => [i.id, { ...i, readings: [] }]));
    for (const r of rows) byId.get(r.id)?.readings.push(r);
    const list = [...byId.values()];
    const gauges = list.filter((i) => i.kind === 'rain_mm');
    const farmRain = rain(gauges.filter((g) => g.zoneId === null), p.from, p.to);
    return {
      ...base, consent: true, state: list.length ? 'shown' : 'unavailable', ...(list.length ? {} : unavailable('no_instrument')),
      rain: farmRain,
      zones: zones.map((z) => {
        const d = delivered(list.filter((i) => i.kind === 'meter_litres' && i.zoneId === z.id), p.from, p.to);
        return {
          zone_id: z.id, name: z.name, delivered: d,
          rain: rain(gauges.filter((g) => g.zoneId === null || g.zoneId === z.id), p.from, p.to),
          probes: probes(list.filter((i) => i.kind === 'probe_theta' && i.zoneId === z.id), p.from, p.to),
          applied: applied(d, wetted.get(z.id)), wetted_area: wettedShown(z.id),
          origins: [...new Set(list.filter((i) => i.zoneId === z.id).map((i) => i.origin))],
        };
      }),
    };
  });
  if (!out) return notFound(res);
  if (out.error) return badReq(res, out.error);
  ok(res, out);
}

const cleanMethod = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : null);

async function setWetted(req, res, { farmId, zoneId }) {
  const body = await readBody(req).catch(() => undefined);
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
  const hasAcres = body.area_acres !== undefined; const hasM2 = body.area_m2 !== undefined;
  if (hasAcres === hasM2) return badReq(res, 'give_area_acres_or_area_m2');
  const raw = hasAcres ? body.area_acres : body.area_m2;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return badReq(res, 'invalid_area');
  const m2 = hasAcres ? raw * M2_PER_ACRE : raw;
  if (m2 < 1 || m2 > 1e9) return badReq(res, 'invalid_area');
  const method = cleanMethod(body.method);
  if (!method || method.length < 3 || method.length > 200) return badReq(res, 'invalid_method');

  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [z] } = await c.query(
      'SELECT id, (ST_Area(geom))::float8 AS m2 FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId, farmId, tenantId]);
    if (!z) return null;
    // A wetted area larger than the zone itself is a mistake (10% allowed for the drawing).
    if (z.m2 > 0 && m2 > z.m2 * 1.1) return { error: 'larger_than_zone' };
    const area = Math.round(m2 * 100) / 100;
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.water_wetted_area AS w (zone_id, tenant_id, farm_id, area_m2, method, verified_by)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (zone_id) DO UPDATE SET area_m2 = EXCLUDED.area_m2, method = EXCLUDED.method,
              verified_by = EXCLUDED.verified_by, verified_at = now()
        WHERE w.tenant_id = EXCLUDED.tenant_id AND (w.area_m2, w.method) IS DISTINCT FROM (EXCLUDED.area_m2, EXCLUDED.method)
       RETURNING area_m2, method, verified_at`, [z.id, tenantId, farmId, area, method, actor(req)]);
    const saved = row ?? (await c.query('SELECT area_m2, method, verified_at FROM farm.water_wetted_area WHERE zone_id = $1 AND tenant_id = $2', [z.id, tenantId])).rows[0];
    return { fresh: !!row, data: { zone_id: z.id, area_m2: saved.area_m2, acres: Math.round((saved.area_m2 / M2_PER_ACRE) * 100) / 100, method: saved.method, verified_at: saved.verified_at } };
  });
  if (!out) return notFound(res);
  if (out.error) return badReq(res, out.error);
  if (out.fresh) recordAudit({ req, action: 'farm.water_iq.wetted_area', resource: 'farm.water_wetted_area', resourceId: zoneId, payload: { farm_id: farmId, area_m2: out.data.area_m2 } });
  ok(res, out.data);
}

async function clearWetted(req, res, { farmId, zoneId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [z] } = await c.query('SELECT id FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [zoneId, farmId, tenantId]);
    if (!z) return null;
    const { rowCount } = await c.query('DELETE FROM farm.water_wetted_area WHERE zone_id = $1 AND tenant_id = $2', [z.id, tenantId]);
    return { fresh: rowCount > 0 };
  });
  if (!out) return notFound(res);
  if (out.fresh) recordAudit({ req, action: 'farm.water_iq.wetted_area_clear', resource: 'farm.water_wetted_area', resourceId: zoneId, payload: { farm_id: farmId } });
  ok(res, { zone_id: zoneId, cleared: true });
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/water-iq', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
  { method: 'PUT', path: '/farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area', capability: CAP, needs: 'setup', handler: guarded(setWetted) },
  { method: 'DELETE', path: '/farm/farms/:farmId/water-iq/zones/:zoneId/wetted-area', capability: CAP, needs: 'setup', handler: guarded(clearWetted) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
