// =============================================================================
// scans/engine.mjs: runs any scan for any farm.
// -----------------------------------------------------------------------------
// One run: check access → claim the farm → set credits aside → read → store →
// settle the credits. Each run is one farm.scan row whose `source` is the scan's
// catalogue id, so a run that failed or was skipped says so.
//
// What a run costs: each NEW pass that gave a reading, for the land it covered.
// Filling in history, cloudy passes and failed runs are free, and so is a scan the
// customer's plan includes in its price.
//
// Numbers are never invented: a cloudy pass is counted, not filled in.
// =============================================================================

import { q, withTenantConn } from '../../db/pool.mjs';
import { access } from '../../platform/catalogue.mjs';
import { hold, settle, returnAbandoned } from '../../billing/credits.mjs';
import { adapterFor, adapterIds, stopReaders } from './adapters.mjs';
import { checkFarm } from '../change-alerts.mjs';
import { isStopping, onStop, repeat } from '../../ops/lifecycle.mjs';

export const MAX_DAYS = 400;
const MAX_ZONES = 200;
const ACRES_PER_M2 = 1 / 4046.8564;

const ymd = (d) => new Date(d).toISOString().slice(0, 10);

// Credits for one pass over `acres`. Units that are not per pass are sold on their
// own (an image, a month of daily imagery), not metered here.
export const creditsForPass = (cap, acres) =>
  (cap.unit === 'per_50_acres_pass' && cap.credits ? cap.credits * Math.ceil(Math.max(acres, 0.01) / 50) : 0);

// One scan at a time per API process: each can hold several images in memory.
// Reading past seasons (history.mjs) uses the same line, but only starts when it is
// empty (scanIdle), so a customer's scan waits behind at most one small history job.
let queue = Promise.resolve();
let inLine = 0;   // runs waiting or running
export const enqueue = (fn) => {
  inLine++;
  const p = queue.then(fn).finally(() => { inLine--; });
  queue = p.catch(() => {});
  return p;
};
export const scanIdle = () => inLine === 0;

// Runs this process has claimed and not finished, waiting in line or reading:
// runId → { tenantId, holdId }. If the process stops, interruptOpen() closes them.
const open = new Map();

// → { state, … }. 'started' carries `done`, a promise for how the run ended.
//   not_available | not_found | no_zones | running | too_soon | not_enough_credits | started
// (not_available carries a reason: not_built, not_available_yet, stopping, or why access said no)
// While the process is stopping nothing new starts: not_available, reason 'stopping'.
export async function startScan(req, scanId, farmId, { days = null, coolDown = null } = {}) {
  if (isStopping()) return { state: 'not_available', reason: 'stopping' };
  const adapter = adapterFor(scanId);
  if (!adapter) return { state: 'not_available', reason: 'not_built' };
  // A source that cannot answer yet (a gateway-fed scan before the gateway serves it): no run, no credits.
  // available() may answer true, a reason string (gateway-radar.mjs) or { ok, reason } (gateway-adapters.mjs).
  if (adapter.available) {
    const ready = await adapter.available();
    if (!(ready === true || ready?.ok === true)) {
      if (typeof ready === 'string') return { state: 'not_available', reason: ready };
      return { state: 'not_available', reason: 'not_available_yet', detail: ready?.reason ?? null };
    }
  }
  const allowed = await access(req, scanId, { farmId });
  if (allowed !== 'ok') return { state: 'not_available', reason: allowed };

  const t = req.tenant.id;
  const claim = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, t]);
    if (!farm.rows.length) return { state: 'not_found' };
    // A run whose process died would hold the farm forever.
    await c.query(
      `UPDATE farm.scan SET status = 'failed', error = 'abandoned', completed_at = now(), updated_at = now()
        WHERE farm_id = $1 AND tenant_id = $2 AND source = $3 AND status = 'running' AND started_at < now() - interval '6 hours'`,
      [farmId, t, scanId]);
    if (coolDown) {
      const recent = await c.query(
        `SELECT 1 FROM farm.scan WHERE farm_id = $1 AND tenant_id = $2 AND source = $3
            AND status = 'complete' AND started_at > now() - $4::interval LIMIT 1`, [farmId, t, scanId, coolDown]);
      if (recent.rows.length) return { state: 'too_soon' };
    }
    const zones = await c.query(
      `SELECT z.id, ST_AsGeoJSON(z.geom)::json AS geometry, (ST_Area(z.geom) * $4::float8)::float8 AS acres,
              (SELECT max(o.acquired_at) FROM farm.observation o JOIN farm.scan s ON s.id = o.scan_id
                WHERE o.zone_id = z.id AND s.source = $5) AS last
         FROM farm.zone z
        WHERE z.farm_id = $1 AND z.tenant_id = $2 ORDER BY z.created_at LIMIT $3`, [farmId, t, MAX_ZONES, ACRES_PER_M2, scanId]);
    if (!zones.rows.length) return { state: 'no_zones' };
    const cap = await c.query('SELECT platform.credits_for(id, $2) AS credits, unit FROM platform.capability WHERE id = $1', [scanId, t]);
    const scan = await c.query(
      `INSERT INTO farm.scan (tenant_id, farm_id, source, status) VALUES ($1, $2, $3, 'running')
       ON CONFLICT (farm_id, source) WHERE status = 'running' DO NOTHING RETURNING id`, [t, farmId, scanId]);
    if (!scan.rows.length) return { state: 'running' };
    return { state: 'started', runId: scan.rows[0].id, zones: zones.rows, cap: cap.rows[0] };
  });
  if (claim.state !== 'started') return claim;
  const { runId, zones, cap } = claim;

  // A zone added since the last run still needs its first-run history.
  const now = Date.now();
  const known = zones.filter((z) => z.last);
  const sinceLast = known.length ? Math.ceil((now - Math.min(...known.map((z) => z.last.getTime()))) / 86_400_000) : 0;
  const back = days ?? Math.max(known.length < zones.length ? adapter.firstRunDays : 0, sinceLast + adapter.overlapDays);
  const job = {
    start: ymd(now - Math.min(back, MAX_DAYS) * 86_400_000), end: ymd(now),
    zones: zones.map(({ id, geometry }) => ({ id, geometry })),
  };

  // Set aside the most it could cost: every known zone read on every day since.
  const perPass = known.length ? creditsForPass(cap, known.reduce((a, z) => a + z.acres, 0)) : 0;
  let pay;
  try {
    pay = await hold(req, { capability: scanId, farmId, ref: `scan:${runId}`, min: perPass, max: perPass * Math.max(1, sinceLast) });
  } catch (e) {
    await finish(req, runId, 'failed', 'credit check failed', {});
    throw e;
  }
  if (pay.refused) {
    await finish(req, runId, 'skipped', 'not_enough_credits', { needed: perPass, available: pay.available });
    return { state: 'not_enough_credits', needed: perPass, available: pay.available };
  }

  // Stopping began while the farm was being claimed: close the run here, since
  // interruptOpen() has already looked. Nothing between this check and open.set awaits.
  if (isStopping()) {
    await closeInterrupted(req, runId, pay.id);
    return { state: 'not_available', reason: 'stopping' };
  }
  const entry = { tenantId: t, holdId: pay.id, done: null };
  open.set(runId, entry);
  const done = enqueue(() => run(req, adapter, farmId, runId, job, { zones, cap, holdId: pay.id })).finally(() => open.delete(runId));
  entry.done = done;
  return { state: 'started', runId, from: job.start, to: job.end, zones: zones.length, done };
}

// Only a run still open is finished: one interrupted by a shutdown stays interrupted.
const finish = (req, runId, status, error, summary) => withTenantConn(req, (c) => c.query(
  `UPDATE farm.scan SET status = $3, error = $4, result_summary = $5::jsonb, completed_at = now(), updated_at = now()
    WHERE id = $1 AND tenant_id = $2 AND status = 'running'`, [runId, req.tenant.id, status, error, JSON.stringify(summary)]));

// Closes a run as interrupted, only if its credits were still set aside: they are
// given back whole first, and only then is the run marked failed, 'interrupted'. So
// 'interrupted' always means nothing was charged (readings it stored are kept, free).
// If the run had already settled its own charge, it is left to record its real end.
// → true when it was closed here.
async function closeInterrupted(req, runId, holdId) {
  const returned = await settle(req, holdId, 0);
  if (!returned) return false;
  await withTenantConn(req, (c) => c.query(
    `UPDATE farm.scan SET status = 'failed', error = 'interrupted', completed_at = now(), updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND status = 'running'`, [runId, req.tenant.id]));
  return true;
}

// When the process stops: every run it still has open is closed as interrupted (above),
// so a customer can ask for a check again straight away instead of after six hours
// (the daily schedule still waits its usual six hours after a failed run). A run that
// was settling its own charge is waited for, so its row never stays 'running'. Then the
// reader programs are stopped. → how many runs were closed as interrupted.
export async function interruptOpen() {
  let closed = 0;
  const settling = [];
  for (const [runId, { tenantId, holdId, done }] of [...open]) {
    const req = { tenant: { id: tenantId } };
    try {
      if (await closeInterrupted(req, runId, holdId)) closed++;
      else if (done) settling.push(done.catch(() => {}));
    } catch (e) { console.error('[scans] could not close interrupted run', runId, e?.message ?? e); }
  }
  stopReaders();
  await Promise.all(settling);
  return closed;
}
onStop('scans', interruptOpen);

// What a measurement can be. A value outside it is a reader fault, never a reading: it
// is not stored, from any adapter (docs/core/reader-fix.md; 630_reader_invalid_ndvi.sql
// set aside the ones stored before this check).
const POSSIBLE = { ndvi: [-1, 1] };
export const impossible = (v) => {
  const range = POSSIBLE[v.measurement];
  return !!range && !(v.value >= range[0] && v.value <= range[1]);
};

// Stores one reading row for a zone of the farm, in the customer's own transaction.
// runId is the farm.scan row, or null when past seasons are read (history.mjs), which
// keeps the scan a reading first came from. → true when any value was new.
export async function storeReading(req, { adapterId, runId, farmId, row }) {
  const t = req.tenant.id;
  let isNew = false;
  await withTenantConn(req, async (c) => {
    for (const v of row.values) {
      if (!Number.isFinite(v.value)) throw new Error(`${v.measurement} is not a number`);
      if (impossible(v)) {
        // Not stored, and said so: history.mjs calls this without checking first.
        console.warn('[scans] impossible value not stored', adapterId, v.measurement, v.value, row.zone_id, row.date, row.scene_id ?? '');
        continue;
      }
      const saved = await c.query(
        `INSERT INTO farm.observation
           (tenant_id, scan_id, farm_id, zone_id, external_id, measurement, value, unit, cloud_pct,
            source_type, provider, collection, scene_id, acquired_at, props)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'satellite',$10,$11,$12,$13,$14::jsonb)
         ON CONFLICT (farm_id, external_id) DO UPDATE
           SET value = EXCLUDED.value, cloud_pct = EXCLUDED.cloud_pct, scene_id = EXCLUDED.scene_id,
               acquired_at = EXCLUDED.acquired_at, props = EXCLUDED.props, scan_id = COALESCE(EXCLUDED.scan_id, farm.observation.scan_id), updated_at = now()
         WHERE farm.observation.tenant_id = EXCLUDED.tenant_id
         RETURNING (xmax = 0) AS inserted`,
        [t, runId, farmId, row.zone_id, `${v.measurement}:${row.zone_id}:${row.date}`, v.measurement, v.value, v.unit,
         row.clear_fraction == null ? null : Number((100 * (1 - row.clear_fraction)).toFixed(1)),
         row.provider ?? null, row.collection ?? null, row.scene_id ?? null, row.acquired_at,
         JSON.stringify({ ...v.detail, clear_fraction: row.clear_fraction ?? null, scan: adapterId })]);
      if (saved.rows[0]?.inserted) isNew = true;
    }
  });
  return isNew;
}

async function run(req, adapter, farmId, runId, job, { zones, cap, holdId }) {
  // Waiting in line when the process began to stop: interruptOpen() closes it, and so
  // does this, in case it got here first. Neither can leave the row or the hold open.
  if (isStopping()) {
    await closeInterrupted(req, runId, holdId).catch((e) => console.error('[scans] could not close interrupted run', runId, e?.message ?? e));
    return { status: 'failed', readings: 0, withheld: 0, errors: 0, credits: 0 };
  }
  const t = req.tenant.id;
  const byId = new Map(zones.map((z) => [z.id, z]));
  const count = { readings: 0, withheld: 0, errors: 0 };
  const newAcres = new Map();   // date → acres read for the first time that day
  const signals = new Set();
  const started = Date.now();
  let error = null; let firstError = null;
  try {
    await adapter.read(job, async (row) => {
      const zone = byId.get(row.zone_id);
      if (!zone) throw new Error('reading for a zone that was not asked for');
      if (row.type === 'withheld') { count.withheld++; return; }
      if (row.type !== 'reading') { count.errors++; firstError ??= row.message; return; }
      if (row.values.some(impossible)) { count.withheld++; return; }
      for (const v of row.values) signals.add(v.measurement);
      const isNew = await storeReading(req, { adapterId: adapter.id, runId, farmId, row });   // a pass seen before is updated, never charged again
      count.readings++;
      if (isNew && zone.last && Date.parse(row.acquired_at) > zone.last.getTime()) {
        newAcres.set(row.date, (newAcres.get(row.date) ?? 0) + zone.acres);
      }
    }, { tenantId: t, farmId });
    if (count.errors && !count.readings && !count.withheld) error = firstError ?? 'every image failed';
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 500);
    console.warn('[scans] run failed', adapter.id, runId, error);
  }

  // Alerts come from stored readings, so a run that stopped halfway still counts, and a
  // failure here costs nothing but time: the next run checks again.
  if (count.readings) await checkFarm(t, farmId).catch((e) => console.error('[alerts] check failed', farmId, e?.message ?? e));

  const status = error ? 'failed' : 'complete';
  const cost = error ? 0 : [...newAcres.values()].reduce((a, acres) => a + creditsForPass(cap, acres), 0);
  // If this fails the hold stays open, and returnAbandoned() gives it back later.
  const paid = await settle(req, holdId, cost).catch((e) => { console.error('[scans] settle failed', runId, e?.message ?? e); return null; });
  await finish(req, runId, status, error, {
    ...count, first_error: firstError, from: job.start, to: job.end, zones: job.zones.length,
    seconds: Math.round((Date.now() - started) / 1000), signals: [...signals],
    credits: paid?.used ?? 0, charged: paid?.charged ?? false,
  });
  return { status, ...count, credits: paid?.used ?? 0 };
}

// --- the schedule -----------------------------------------------------------------
// Switching a scan on needs nothing else: the next tick finds every farm that may now
// use it and fills in its history. Pausing it stops the runs and leaves the history.
// Each farm is refreshed about once a day; after a failure or a skip, six hours later.
export async function runDue(scanId, limit = 25) {
  const { rows } = await q(
    `SELECT f.id AS farm_id, f.tenant_id FROM farm.farm_profile f
       JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
      WHERE f.status = 'active'
        AND EXISTS (SELECT 1 FROM farm.zone z WHERE z.farm_id = f.id)
        AND NOT EXISTS (SELECT 1 FROM farm.scan s WHERE s.farm_id = f.id AND s.source = $1
              AND s.started_at > now() - CASE WHEN s.status IN ('failed','skipped') THEN interval '6 hours' ELSE interval '22 hours' END)
        AND platform.access($1, f.tenant_id, f.id, false, false) = 'ok'
      ORDER BY f.created_at LIMIT $2`, [scanId, limit]);
  let completed = 0;
  for (const f of rows) {
    if (isStopping()) break;   // the rest wait for the next process
    try {
      const r = await startScan({ tenant: { id: f.tenant_id } }, scanId, f.farm_id);
      if (r.done && (await r.done).status === 'complete') completed++;
    } catch (e) { console.warn('[scans] farm', f.farm_id, scanId, e?.message ?? e); }
  }
  return completed;
}

export async function tick() {
  await returnAbandoned();
  let n = 0;
  for (const id of adapterIds()) { if (isStopping()) break; n += await runDue(id); }
  return n;
}

export function startScanWorker() {
  if (process.env.SCAN_WORKER !== '1') { console.log('[scans] worker off (set SCAN_WORKER=1)'); return; }
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try { const n = await tick(); if (n) console.log(`[scans] ${n} run(s) completed`); }
    catch (e) { console.warn('[scans] tick failed', e?.message ?? e); }
    finally { busy = false; }
  };
  repeat('scan-worker', go, 10 * 60_000);
  console.log('[scans] worker on:', adapterIds().join(', '));
}
