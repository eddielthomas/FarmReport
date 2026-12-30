// =============================================================================
// water-arrival: how long water takes to reach each probe after the meter starts, learned
// per block, depth and probe, and whether each watering was on time, early or late (RF2).
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/water-arrival[?zone_id=…]   the clocks, and the newest waterings judged
//
// Reads farm.irrigation_window and farm.irrigation_window_probe (657) and, for windows
// farm-instruments worked out from the farm's own readings, farm.instrument_reading, to see
// whether each probe was read with no long gap. The farm's own records need its data
// agreement; windows another loader imported (a public reference, or a simulated example)
// are shown only to demonstration accounts, labelled. rules.mjs decides and words it all.
//
// Notices: a worker (SCAN_WORKER=1) raises one farm alert (`water-late`) per watering with a
// probe later than its usual window, only on the farm's own observed records, only with the
// agreement, only for waterings of the last 14 days, and only where the customer may use this
// capability (farmsWith). raiseAlerts is the platform's alert path. The notices always show
// on screen and are emailed while the 'water-late' email switch is on (platform.
// alert_kind_email, 691), on since 694 (owner, 2026-12-29); staff may switch it off. It closes them when the
// records change or a later watering reaches the same probes on time. The whole RF2 family
// answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, ok, badReq, notFound, farmOf, zonesOf, UUID_RE, access, farmsWith, raiseAlerts, closeAlert } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import {
  replay, blocks, headline, notices, toClose, KIND, DEEP_FROM_CM, HORIZON_H, MAX_GAP_H, MIN_ARRIVALS, SPREAD_K,
  ARRIVAL_SHARE, HISTORY, HISTORY_DAYS, NOTICE_DAYS, MIN_HALF_H, RISE,
} from './rules.mjs';

const CAP = 'water-arrival';
const PER_BLOCK = 60;        // newest waterings read per block and origin: the clocks learn from at most 30
const MAX_WINDOWS = 3000;
const LIST = 100;            // waterings shown
const NOTE = 'Usual arrival times are learned from your own past rain-free waterings, with provisional settings.';
export const SETTINGS = Object.freeze({
  rise: RISE, min_arrivals: MIN_ARRIVALS, spread_k: SPREAD_K, min_half_h: MIN_HALF_H, arrival_share: ARRIVAL_SHARE,
  history: HISTORY, history_days: HISTORY_DAYS, max_gap_h: MAX_GAP_H, horizon_h: HORIZON_H, notice_days: NOTICE_DAYS,
});

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);

// The waterings a caller may see, newest PER_BLOCK of each block, with their probes and,
// for derived windows, how continuously each probe was read after the meter started.
export async function load(c, tenantId, farmId, { zoneId = null, origins }) {
  const { rows: windows } = await c.query(
    `SELECT id, zone_id, kind, starts_at, local_day::text AS day, rain_mm, litres, origin, derived_from, overlapped, start_uncertainty_h, source_id
       FROM (SELECT w.*, row_number() OVER (PARTITION BY w.origin, w.zone_id ORDER BY w.starts_at DESC, w.id) AS k
               FROM farm.irrigation_window w
              WHERE w.tenant_id = $1 AND w.farm_id = $2 AND w.kind = 'event' AND w.origin = ANY($3) AND ($4::uuid IS NULL OR w.zone_id = $4)) x
      WHERE x.k <= ${PER_BLOCK}
      ORDER BY starts_at DESC, id LIMIT ${MAX_WINDOWS}`, [tenantId, farmId, origins, zoneId]);
  if (!windows.length) return [];
  const ids = windows.map((w) => w.id);
  const { rows: probes } = await c.query(
    `SELECT window_id, probe_label, depth_cm, rise, onset_h FROM farm.irrigation_window_probe
      WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])`, [tenantId, ids]);
  // Good readings inside each probe's response period: how many, the last, where the first
  // gap longer than MAX_GAP_H starts (counting from the meter start), and the gap just before
  // the onset reading.
  const { rows: cover } = await c.query(
    `SELECT p.window_id, p.probe_label, cov.n, cov.last_h, cov.gap_from_h, cov.onset_gap_h
       FROM farm.irrigation_window_probe p
       JOIN farm.irrigation_window w ON w.id = p.window_id AND w.tenant_id = p.tenant_id
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS n, max(x.t)::float8 AS last_h,
                min(x.t - x.gap) FILTER (WHERE x.gap > $3::float8)::float8 AS gap_from_h,
                max(x.gap) FILTER (WHERE p.onset_h IS NOT NULL AND abs(x.t - p.onset_h) < 0.0005)::float8 AS onset_gap_h
           FROM (SELECT extract(epoch FROM r.observed_at - w.starts_at) / 3600.0 AS t,
                        extract(epoch FROM r.observed_at - lag(r.observed_at, 1, w.starts_at) OVER (ORDER BY r.observed_at)) / 3600.0 AS gap
                   FROM farm.instrument_reading r
                  WHERE r.tenant_id = p.tenant_id AND r.instrument_id = p.instrument_id AND r.quality_ok
                    AND r.observed_at > w.starts_at
                    AND r.observed_at <= w.starts_at + (CASE WHEN p.depth_cm >= $4::int THEN $5::float8 ELSE $6::float8 END) * interval '1 hour') x) cov
      WHERE p.tenant_id = $1 AND p.window_id = ANY($2::uuid[]) AND w.derived_from = 'readings' AND p.instrument_id IS NOT NULL`,
    [tenantId, ids, MAX_GAP_H, DEEP_FROM_CM, HORIZON_H.deep, HORIZON_H.shallow]);
  const covOf = new Map(cover.map((r) => [`${r.window_id}|${r.probe_label}`, { n: r.n, last_h: r.last_h, gap_from_h: r.gap_from_h, onset_gap_h: r.onset_gap_h }]));
  const byWindow = new Map();
  for (const p of probes) {
    if (!byWindow.has(p.window_id)) byWindow.set(p.window_id, []);
    byWindow.get(p.window_id).push({ ...p, coverage: covOf.get(`${p.window_id}|${p.probe_label}`) ?? null });
  }
  return windows.map((w) => ({ ...w, starts_at: w.starts_at.toISOString(), probes: byWindow.get(w.id) ?? [] }));
}

const PROBE_KEYS = ['probe_label', 'depth_cm', 'band', 'status', 'detail', 'why', 'lag_h', 'expected', 'expected_by', 'state', 'observation',
  'inference', 'alternatives', 'observedAt', 'ageDays', 'support', 'nextCheck', 'provisional', 'source'];
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(o, k)).map((k) => [k, o[k]]));

function shapeWatering(w, names) {
  const probes = w.probes.map((p) => pick(p, PROBE_KEYS));
  const depths = [];
  for (const p of probes) {
    let d = depths.find((x) => x.depth_cm === p.depth_cm);
    if (!d) { d = { depth_cm: p.depth_cm, band: p.band, probes: [] }; depths.push(d); }
    d.probes.push(p);
  }
  return {
    id: w.id, zone_id: w.zone_id, zone_name: w.zone_id ? names.get(w.zone_id) ?? null : null, day: w.day, starts_at: w.starts_at,
    litres: w.litres, origin: w.origin, derived_from: w.derived_from, status: headline(probes), depths,
  };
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
    const all = await originsFor(tenantId, c);
    // Without the agreement only rows that are not the farm's own records may be shown.
    const origins = consent ? all : all.filter((o) => o !== 'observed');
    const base = { consent, zones, settings: SETTINGS, provisional: true };
    const windows = origins.length ? await load(c, tenantId, farmId, { zoneId, origins }) : [];
    if (!consent && !windows.length) return { ...base, ...unavailable('no_consent'), blocks: [], waterings: [] };
    if (!windows.length) return { ...base, ...unavailable('no_data'), blocks: [], waterings: [] };
    const names = new Map(zones.map((z) => [z.id, z.name]));
    const { waterings, clocks } = replay(windows, Date.now());
    return {
      ...base, state: 'shown', blocks: blocks(clocks, names),
      waterings: waterings.slice(0, LIST).map((w) => shapeWatering(w, names)), more: waterings.length > LIST,
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// --- notices ----------------------------------------------------------------------

function whenIn(tz) {
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz || 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  catch { fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); tz = 'UTC'; }
  return (iso) => `${fmt.format(new Date(iso))}${tz === 'UTC' || !tz ? ' UTC' : ''}`;
}

// Looks at one farm's own records and raises, keeps or closes its late-water notices.
// → 'raised' | 'ok' | 'rf2_off' | 'no_farm' | 'no_consent' | an access reason. Doing it twice changes nothing.
export async function checkFarm(tenantId, farmId, now = Date.now()) {
  if (!rf2On()) return 'rf2_off';
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, CAP, { farmId });
  if (allowed !== 'ok') return allowed;      // off, paused, or not in the plan: nothing new
  return withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return 'no_farm';
    // Two checks of one farm take turns.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('water-arrival:' || $1, 0))`, [farmId]);
    if (!(await consentOf(c, farmId, tenantId))) return 'no_consent';
    const { rows: [f] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
    const zones = new Map((await zonesOf(c, farmId, tenantId)).map((z) => [z.id, z.name]));
    // Notices come from the farm's own records only, never a reference or a simulation.
    const { waterings } = replay(await load(c, tenantId, farmId, { origins: ['observed'] }), now);
    const { rows: open } = await c.query(
      `SELECT id, evidence FROM farm.alert WHERE tenant_id = $1 AND farm_id = $2 AND category = $3 AND status IN ('open', 'ack')`, [tenantId, farmId, KIND]);
    if (open.length) {
      const srcs = open.map((a) => a.evidence?.window_source_id).filter((s) => typeof s === 'string');
      const { rows: still } = await c.query(
        'SELECT source_id FROM farm.irrigation_window WHERE tenant_id = $1 AND farm_id = $2 AND source_id = ANY($3::text[])', [tenantId, farmId, srcs]);
      for (const x of toClose(open, waterings, new Set(still.map((r) => r.source_id)))) await closeAlert(c, { tenantId, alertId: x.alertId, reason: x.reason });
    }
    const fresh = notices(waterings, { now, zoneNames: zones, when: whenIn(f?.timezone) });
    const raised = fresh.length ? await raiseAlerts(c, { tenantId, farmId, note: NOTE }, fresh) : 0;
    return raised ? 'raised' : 'ok';
  });
}

// Every farm whose customer may use this. One slow or failing farm does not stop the rest.
export async function checkAll(now = Date.now()) {
  const done = {};
  if (!rf2On()) return done;
  for (const f of await farmsWith(CAP)) {
    const r = await checkFarm(f.tenantId, f.farmId, now).catch((e) => { console.warn('[water-arrival] farm', f.farmId, e?.message ?? e); return 'failed'; });
    done[r] = (done[r] ?? 0) + 1;
  }
  return done;
}

export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/water-arrival', capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
]);

export default {
  name: CAP,
  routes: rf2On() ? [...ROUTES] : [],
  alertKinds: { [CAP]: [KIND] },
  workers: !rf2On() ? [] : [{ name: 'notice', everyMs: 15 * 60_000, run: async () => { const n = await checkAll(); if (n.failed) console.warn(`[water-arrival] ${n.failed} farm(s) could not be checked`); } }],
};
