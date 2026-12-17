// =============================================================================
// /api/v1/farm/farms/:id/crop-health: measured crop health per zone.
// -----------------------------------------------------------------------------
//   GET   …/crop-health           checked readings and a headline for each zone
//   POST  …/crop-health/refresh   start a run in the background (202)
//
// services/crop-reader/crop_reader.py turns outlines into numbers; this module
// stores them in farm.observation and decides which to trust (crop-series.mjs).
// Each run is one farm.scan row, so a run that fails says so.
//
// Numbers are never invented: a cloudy pass is counted, not filled in.
// =============================================================================

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { pool, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { checkSeries, summarize } from './crop-series.mjs';

const READER = process.env.CROP_READER_SCRIPT
  ?? fileURLToPath(new URL('../../../services/crop-reader/crop_reader.py', import.meta.url));
const PYTHON = process.env.PYTHON_BIN ?? 'python';
const RUN_LIMIT_MS = 45 * 60_000;
const FIRST_RUN_DAYS = 120;   // history fetched the first time
const OVERLAP_DAYS = 10;      // re-read: images can be published days late
const MAX_DAYS = 400;
const MAX_ZONES = 200;
const COOL_DOWN = '1 hour';
const SOURCE = 'crop-reader';

const ymd = (d) => new Date(d).toISOString().slice(0, 10);

// --- running the reader -------------------------------------------------------
function runReader(job, onRow) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON, [READER], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let errText = ''; let finished = false; let work = Promise.resolve(); let failure = null;
    const timer = setTimeout(() => { failure = new Error('reader_timed_out'); child.kill(); }, RUN_LIMIT_MS);
    child.on('error', (e) => { failure ??= e; });
    child.stdin.on('error', () => { /* the exit code reports it */ });
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    const lines = createInterface({ input: child.stdout });
    const drained = new Promise((r) => { lines.on('close', r); });
    lines.on('line', (line) => {
      let row; try { row = JSON.parse(line); } catch { return; }
      if (row.type === 'done') { finished = true; return; }
      work = work.then(() => (failure ? null : onRow(row))).catch((e) => { failure ??= e; child.kill(); });
    });
    child.on('close', async (code) => {
      clearTimeout(timer);
      await drained;
      await work;
      if (failure) return reject(failure);
      // Exit 0 without "done" means the output was cut short: not a complete run.
      if (code !== 0 || !finished) return reject(new Error(`reader_failed (${code}): ${errText.trim().split('\n').at(-1) ?? ''}`));
      resolve();
    });
    child.stdin.end(JSON.stringify(job));
  });
}

// One reader at a time per API process: each holds several images in memory.
let queue = Promise.resolve();
const enqueue = (fn) => { const p = queue.then(fn); queue = p.catch(() => {}); return p; };

// --- one run ------------------------------------------------------------------
// Claims the farm, then works in the background. Returns { state, scanId?, done? }.
export async function startRun(req, farmId, { days = null, coolDown = null } = {}) {
  const t = req.tenant.id;
  const claim = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, t]);
    if (!farm.rows.length) return { state: 'not_found' };
    // A run whose process died would hold the farm forever.
    await c.query(
      `UPDATE farm.scan SET status = 'failed', error = 'abandoned', completed_at = now(), updated_at = now()
        WHERE farm_id = $1 AND tenant_id = $2 AND source = $3 AND status = 'running' AND started_at < now() - interval '6 hours'`,
      [farmId, t, SOURCE]);
    if (coolDown) {
      const recent = await c.query(
        `SELECT 1 FROM farm.scan WHERE farm_id = $1 AND tenant_id = $2 AND source = $3
            AND status = 'complete' AND started_at > now() - $4::interval LIMIT 1`, [farmId, t, SOURCE, coolDown]);
      if (recent.rows.length) return { state: 'too_soon' };
    }
    const zones = await c.query(
      `SELECT z.id, ST_AsGeoJSON(z.geom)::json AS geometry,
              (SELECT max(o.acquired_at) FROM farm.observation o WHERE o.zone_id = z.id AND o.measurement = 'ndvi') AS last
         FROM farm.zone z
        WHERE z.farm_id = $1 AND z.tenant_id = $2 ORDER BY z.created_at LIMIT $3`, [farmId, t, MAX_ZONES]);
    if (!zones.rows.length) return { state: 'no_zones' };
    const scan = await c.query(
      `INSERT INTO farm.scan (tenant_id, farm_id, source, status, signals) VALUES ($1, $2, $3, 'running', ARRAY['ndvi'])
       ON CONFLICT (farm_id) WHERE source = 'crop-reader' AND status = 'running' DO NOTHING RETURNING id`,
      [t, farmId, SOURCE]);
    if (!scan.rows.length) return { state: 'running' };
    return { state: 'started', scanId: scan.rows[0].id, zones: zones.rows };
  });
  if (claim.state !== 'started') return claim;

  // A zone added since the last run still needs the full first-run history.
  const now = Date.now();
  const lasts = claim.zones.map((z) => z.last);
  const back = days ?? (lasts.some((l) => !l)
    ? FIRST_RUN_DAYS
    : Math.ceil((now - Math.min(...lasts.map((l) => l.getTime()))) / 86_400_000) + OVERLAP_DAYS);
  const job = {
    start: ymd(now - Math.min(back, MAX_DAYS) * 86_400_000), end: ymd(now),
    zones: claim.zones.map(({ id, geometry }) => ({ id, geometry })),
  };
  const done = enqueue(() => work(req, farmId, claim.scanId, job));
  return { state: 'started', scanId: claim.scanId, from: job.start, to: job.end, zones: job.zones.length, done };
}

async function work(req, farmId, scanId, job) {
  const t = req.tenant.id;
  const count = { readings: 0, withheld: 0, errors: 0 };
  let error = null; let firstError = null;
  try {
    await runReader(job, async (row) => {
      if (row.type === 'withheld') { count.withheld++; return; }
      if (row.type !== 'reading') { count.errors++; firstError ??= row.message; return; }
      await withTenantConn(req, (c) => c.query(
        `INSERT INTO farm.observation
           (tenant_id, scan_id, farm_id, zone_id, external_id, measurement, value, unit, cloud_pct,
            source_type, provider, collection, scene_id, acquired_at, props)
         VALUES ($1,$2,$3,$4,$5,'ndvi',$6,'index',$7,'satellite','Copernicus','sentinel-2-l2a',$8,$9,$10::jsonb)
         ON CONFLICT (farm_id, external_id) DO UPDATE
           SET value = EXCLUDED.value, cloud_pct = EXCLUDED.cloud_pct, scene_id = EXCLUDED.scene_id,
               acquired_at = EXCLUDED.acquired_at, props = EXCLUDED.props, scan_id = EXCLUDED.scan_id, updated_at = now()
         WHERE farm.observation.tenant_id = EXCLUDED.tenant_id`,
        [t, scanId, farmId, row.zone_id, `ndvi:${row.zone_id}:${row.date}`, row.ndvi_mean,
         Number((100 * (1 - row.clear_fraction)).toFixed(1)), row.scene_id, row.acquired_at,
         JSON.stringify({ median: row.ndvi_median, p10: row.ndvi_p10, p90: row.ndvi_p90,
           pixels: row.pixels, clear_fraction: row.clear_fraction, reader: SOURCE })]));
      count.readings++;
    });
    if (count.errors && !count.readings && !count.withheld) error = firstError ?? 'every image failed';
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 500);
    console.warn('[crop-health] run failed', scanId, error);
  }
  const status = error ? 'failed' : 'complete';
  await withTenantConn(req, (c) => c.query(
    `UPDATE farm.scan SET status = $3, error = $4, result_summary = $5::jsonb, completed_at = now(), updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [scanId, t, status, error, JSON.stringify({ ...count, first_error: firstError, from: job.start, to: job.end, zones: job.zones.length })]));
  return { status, ...count };
}

// --- reading back -------------------------------------------------------------
// Shared with the report generator. `client` is already bound to the customer.
export async function cropHealthByZone(client, { tenantId, farmId, from = null, to = null }) {
  const { rows } = await client.query(
    `SELECT z.id AS zone_id, z.name, z.type, o.value::float8 AS value, o.acquired_at AS date,
            o.cloud_pct::float8 AS cloud_pct, o.props
       FROM farm.zone z
       LEFT JOIN farm.observation o
         ON o.zone_id = z.id AND o.tenant_id = z.tenant_id AND o.measurement = 'ndvi'
        AND ($3::timestamptz IS NULL OR o.acquired_at >= $3) AND ($4::timestamptz IS NULL OR o.acquired_at <= $4)
      WHERE z.farm_id = $1 AND z.tenant_id = $2
      ORDER BY z.created_at, z.id, o.acquired_at`, [farmId, tenantId, from, to]);
  const zones = new Map();
  for (const r of rows) {
    if (!zones.has(r.zone_id)) zones.set(r.zone_id, { zone_id: r.zone_id, name: r.name, type: r.type, readings: [] });
    if (r.date) {
      zones.get(r.zone_id).readings.push({
        date: r.date.toISOString(), value: r.value,
        low: r.props?.p10 ?? null, high: r.props?.p90 ?? null, cloud_pct: r.cloud_pct,
      });
    }
  }
  return [...zones.values()].map((z) => {
    const readings = checkSeries(z.readings);
    return { ...z, readings, ...summarize(readings) };
  });
}

export async function get(req, res, farmId) {
  if (!farmGate(req, res, 'farm.observation.read', 'farm:view')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const out = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    if (!farm.rows.length) return null;
    const run = await c.query(
      `SELECT status, started_at, completed_at, result_summary FROM farm.scan
        WHERE farm_id = $1 AND tenant_id = $2 AND source = $3 ORDER BY started_at DESC LIMIT 1`, [farmId, req.tenant.id, SOURCE]);
    return { last_run: run.rows[0] ?? null, zones: await cropHealthByZone(c, { tenantId: req.tenant.id, farmId }) };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// POST {days?}: how far back to look. Left out, it continues from the last reading.
export async function refresh(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.write', 'farm:onboard')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const body = (await readBody(req)) || {};
  const days = body.days ?? null;
  if (days !== null && !(Number.isInteger(days) && days >= 1 && days <= MAX_DAYS)) return badReq(res, 'invalid_days');
  const run = await startRun(req, farmId, { days, coolDown: COOL_DOWN });
  if (run.state === 'not_found') return notFound(res);
  if (run.state === 'no_zones') return send(res, 422, { success: false, error: 'no_zones' });
  if (run.state === 'running') return send(res, 409, { success: false, error: 'already_running' });
  if (run.state === 'too_soon') return send(res, 429, { success: false, error: 'refreshed_recently' });
  run.done.catch((e) => console.warn('[crop-health]', e?.message ?? e));
  recordAudit({ req, action: 'farm.crop_health.refresh', resource: 'farm.scan', resourceId: run.scanId,
    payload: { farm_id: farmId, from: run.from, to: run.to } });
  send(res, 202, { success: true, data: { scan_id: run.scanId, from: run.from, to: run.to, zones: run.zones } });
}

// --- daily worker ---------------------------------------------------------------
// Off unless CROP_HEALTH_WORKER=1. Every farm with zones is refreshed about once a
// day; a failed farm is retried after six hours rather than on every tick.
export async function runDueFarms(limit = 25) {
  const { rows } = await pool.query(
    `SELECT f.id AS farm_id, f.tenant_id FROM farm.farm_profile f
       JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
      WHERE f.status = 'active'
        AND EXISTS (SELECT 1 FROM farm.zone z WHERE z.farm_id = f.id)
        AND NOT EXISTS (SELECT 1 FROM farm.scan s WHERE s.farm_id = f.id AND s.source = $1
              AND s.started_at > now() - CASE s.status WHEN 'failed' THEN interval '6 hours' ELSE interval '22 hours' END)
      ORDER BY f.created_at LIMIT $2`, [SOURCE, limit]);
  let completed = 0;
  for (const f of rows) {
    try {
      const run = await startRun({ tenant: { id: f.tenant_id } }, f.farm_id);
      if (run.done && (await run.done).status === 'complete') completed++;
    } catch (e) { console.warn('[crop-health] farm', f.farm_id, e?.message ?? e); }
  }
  return completed;
}

export function startCropHealthWorker() {
  if (process.env.CROP_HEALTH_WORKER !== '1') { console.log('[crop-health] worker off (set CROP_HEALTH_WORKER=1)'); return; }
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { const n = await runDueFarms(); if (n) console.log(`[crop-health] refreshed ${n} farm(s)`); }
    catch (e) { console.warn('[crop-health] tick failed', e?.message ?? e); }
    finally { busy = false; }
  };
  setInterval(tick, 10 * 60_000).unref();
  tick();
  console.log('[crop-health] worker on');
}
