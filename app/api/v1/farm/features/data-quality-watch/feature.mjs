// =============================================================================
// data-quality-watch: stuck probes, meter resets, missing readings and clock trouble (RF2).
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/data-quality?from=YYYY-MM-DD&to=YYYY-MM-DD   each instrument and its issues
//
// A list for whoever looks after the instruments. It raises no alerts and sends nothing
// (RF2 board: "Route telemetry faults to technicians instead of farmer alarm queues").
// Reads what farm-instruments stores; needs the farm's data agreement. The period is in the
// farm's own days and defaults to the last 30. rules.mjs decides; its settings are provisional.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, ok, badReq, notFound, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { check, WORDS, SETTINGS, DAY } from './rules.mjs';

const CAP = 'data-quality-watch';
const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
function todayIn(tz) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}

export function periodOf(query, today) {
  const to = query.to ?? today;
  if (!isDay(to)) return { error: 'invalid_to' };
  const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (!isDay(from)) return { error: 'invalid_from' };
  if (from > to) return { error: 'from_after_to' };
  if (addDays(from, MAX_DAYS - 1) < to) return { error: 'period_too_long' };
  return { from, to };
}

async function show(req, res, { farmId }) {
  const query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  for (const k of Object.keys(query)) if (!['from', 'to'].includes(k)) return badReq(res, 'unknown_parameter');
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [{ timezone: tz }] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
    // Consent first: without it nothing from the farm's own records is read, not even a date.
    const consent = await consentOf(c, farmId, tenantId);
    // With no end day asked for, the period ends at the newest reading (or today, if sooner).
    const { rows: [{ newest }] } = !consent ? { rows: [{ newest: null }] } : await c.query(
      `SELECT max(local_day)::text AS newest FROM farm.instrument_reading WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3)`,
      [tenantId, farmId, await originsFor(tenantId, c)]);
    const today0 = todayIn(tz);
    const p = periodOf(query, newest && newest < today0 ? newest : today0);
    if (p.error) return { error: p.error };
    const base = { period: p, audience: 'For whoever looks after the instruments. These are not alerts and nothing is sent.', settings: SETTINGS, provisional: true };
    if (!consent) return { ...base, consent: false, ...unavailable('no_consent'), instruments: [] };
    const zones = new Map((await zonesOf(c, farmId, tenantId)).map((z) => [z.id, z.name]));
    const origins = await originsFor(tenantId, c);
    const { rows: instruments } = await c.query(
      `SELECT id, label, kind, meter_mode AS mode, zone_id, depth_cm, origin FROM farm.instrument
        WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3) ORDER BY kind, label LIMIT 500`, [tenantId, farmId, origins]);
    const { rows } = await c.query(
      `SELECT r.instrument_id AS id, (extract(epoch FROM r.observed_at) * 1000)::float8 AS t, r.value AS v, r.quality_ok AS ok,
              (extract(epoch FROM i.created_at) * 1000)::float8 AS "importedAt"
         FROM farm.instrument_reading r LEFT JOIN farm.instrument_import i ON i.id = r.import_id AND i.tenant_id = r.tenant_id
        WHERE r.tenant_id = $1 AND r.farm_id = $2 AND r.origin = ANY($3) AND r.local_day BETWEEN $4::date AND $5::date
        ORDER BY r.instrument_id, r.observed_at LIMIT 400000`, [tenantId, farmId, origins, p.from, p.to]);
    const by = new Map(instruments.map((i) => [i.id, []]));
    for (const r of rows) by.get(r.id)?.push(r);
    // The end of the period, as near as a day: "stopped" needs at least a day of silence.
    const end = Math.min(Date.now(), Date.parse(`${p.to}T00:00:00Z`) + DAY);
    const list = instruments.map((i) => {
      const res = check({ kind: i.kind, mode: i.mode }, by.get(i.id), end);
      return {
        id: i.id, label: i.label, kind: i.kind, meter_mode: i.mode, depth_cm: i.depth_cm, origin: i.origin,
        zone_id: i.zone_id, zone_name: i.zone_id ? zones.get(i.zone_id) ?? null : null,
        readings: by.get(i.id).length, cadence_min: res.cadence_min,
        issues: res.issues.map((x) => ({ ...x, ...WORDS[x.code] })),
      };
    });
    const counts = {};
    for (const i of list) for (const x of i.issues) counts[x.code] = (counts[x.code] ?? 0) + 1;
    return {
      ...base, consent: true, state: list.length ? 'shown' : 'unavailable', ...(list.length ? {} : unavailable('no_instrument')),
      instruments: list, counts, with_issues: list.filter((i) => i.issues.length).length,
    };
  });
  if (!out) return notFound(res);
  if (out.error) return badReq(res, out.error);
  ok(res, out);
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/data-quality', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
