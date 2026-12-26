// =============================================================================
// farm/history.mjs: reading past seasons in the background.
// -----------------------------------------------------------------------------
// When a zone has its first reading, the seasons before it are read too, back to the
// plan's history_years and never before the imagery exists (history-rules.mjs). One
// zone and one calendar year is one farm.history_chunk row (370), so:
//   - a season is never read twice: (zone, season) is unique, and a done row is final;
//   - a restart resumes: a row left 'running' by a dead process goes back in the line;
//   - work is bounded: HISTORY_BACKFILL_PER_HOUR zone-seasons may start in any hour,
//     for all customers together. 0 stops it.
// Free to the customer (decision for the owner, see docs/core/history.md): no credits
// are held or charged. Readings go through the same reader and the same store step as
// the daily scan (scans/engine.mjs), one run at a time in the same line. History is the
// lowest priority there: a job starts only when no scan is waiting or running, and takes
// at most MAX_ZONES zones, so a customer's scan waits behind at most one small job.
// Runs only where SCAN_WORKER=1, like the daily scan.
// =============================================================================

import { q, withTx, withTenantConn } from '../db/pool.mjs';
import { adapterFor } from './scans/adapters.mjs';
import { enqueue, scanIdle, storeReading, impossible } from './scans/engine.mjs';
import { repeat } from '../ops/lifecycle.mjs';
import { EARLIEST_YEAR, firstReadYear, seasonsToRead, budgetLeft, progress } from './history-rules.mjs';

const SCAN = 'scan.optical';
const DEFAULT_PER_HOUR = 20;
const ABANDONED = '2 hours';     // counted from when the run starts; the reader is killed after 45 minutes
const RETRY_AFTER = '6 hours';
const MAX_ATTEMPTS = 3;
const MAX_ZONES = 5;             // per job: keeps one job short, so a customer's scan never waits long

export const perHour = () => {
  const n = Number(process.env.HISTORY_BACKFILL_PER_HOUR ?? DEFAULT_PER_HOUR);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_PER_HOUR;
};

// Farms whose customer may use the scan now, from an active account. Worked out by the
// database for every customer at once; the rows say whose they are.
const ELIGIBLE = `f.status = 'active'
  AND EXISTS (SELECT 1 FROM iam.tenant t WHERE t.id = f.tenant_id AND t.status IN ('active', 'trial'))
  AND platform.access('${SCAN}', f.tenant_id, f.id, false, false) = 'ok'`;

// 1. Puts the seasons still to read for every measured zone in the line. Safe to repeat:
// a season already in the line is left as it is. A larger plan adds older seasons.
export async function plan() {
  const { rows } = await q(
    `SELECT z.id AS zone_id, z.farm_id, z.tenant_id, min(o.acquired_at) AS first, p.limits
       FROM farm.zone z
       JOIN farm.farm_profile f ON f.id = z.farm_id AND f.tenant_id = z.tenant_id
       JOIN farm.observation o ON o.zone_id = z.id AND o.tenant_id = z.tenant_id AND o.measurement = 'ndvi'
       LEFT JOIN platform.plan_version p ON p.id = platform.plan_for(z.tenant_id)
      CROSS JOIN LATERAL (SELECT GREATEST(${EARLIEST_YEAR},
             EXTRACT(YEAR FROM platform.history_from(z.tenant_id) AT TIME ZONE 'UTC'))::int AS oldest) w
      WHERE ${ELIGIBLE}
        -- Seasons go in the line together, oldest wanted included: once that one is there,
        -- the zone is planned until the plan changes.
        AND NOT EXISTS (SELECT 1 FROM farm.history_chunk h WHERE h.zone_id = z.id AND h.season = w.oldest)
      GROUP BY z.id, z.farm_id, z.tenant_id, z.created_at, p.limits, w.oldest
      -- Nothing to read when the first reading is on or before Jan 1 of the oldest wanted
      -- year (seasonsToRead() gives []): such zones are left out, so they never fill the batch.
     HAVING min(o.acquired_at) >= make_timestamptz(w.oldest, 1, 2, 0, 0, 0, 'UTC')
      ORDER BY z.created_at, z.id
      LIMIT 5000`);
  let added = 0;
  for (const z of rows) {
    const seasons = seasonsToRead({ firstReading: z.first, fromYear: firstReadYear(z.limits ?? {}) });
    if (!seasons.length) continue;
    const r = await withTenantConn({ tenant: { id: z.tenant_id } }, (c) => c.query(
      `INSERT INTO farm.history_chunk (tenant_id, farm_id, zone_id, season, starts, ends)
       SELECT $1, $2, $3, s.season, s.starts, s.ends
         FROM jsonb_to_recordset($4::jsonb) AS s(season int, starts date, ends date)
        WHERE EXISTS (SELECT 1 FROM farm.zone z WHERE z.id = $3 AND z.farm_id = $2 AND z.tenant_id = $1)
       ON CONFLICT (zone_id, season) DO NOTHING`,
      [z.tenant_id, z.farm_id, z.zone_id, JSON.stringify(seasons.map((s) => ({ season: s.season, starts: s.start, ends: s.end })))]));
    added += r.rowCount;
  }
  return added;
}

// 2. Takes the next piece of work: one farm, one season, the zones of it that share the
// same dates, at most MAX_ZONES and what is left of the hour's budget. The customer
// served longest ago goes first, then its farm served longest ago, so one large account
// does not hold up the rest. → null when there is nothing to do or no budget left.
// Each chunk carries its attempts count as a claim token: a run only finishes rows it
// still owns, so a stale process cannot overwrite a newer claim.
export async function claim(budget = perHour()) {
  return withTx(async (c) => {
    // Two processes claiming at once would each see the same budget.
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('history:claim', 0))`);
    await c.query(
      `UPDATE farm.history_chunk
          SET status = CASE WHEN attempts + 1 >= $1 THEN 'failed' ELSE 'pending' END, attempts = attempts + 1,
              error = 'abandoned', next_try_at = now()
        WHERE status = 'running' AND started_at < now() - $2::interval`, [MAX_ATTEMPTS, ABANDONED]);
    const { rows: [u] } = await c.query(
      `SELECT count(*)::int AS n FROM farm.history_chunk WHERE started_at > now() - interval '1 hour'`);
    const left = Math.min(budgetLeft(budget, u.n), MAX_ZONES);
    if (!left) return null;
    const { rows: [next] } = await c.query(
      `SELECT h.tenant_id, h.farm_id, h.season, h.starts::text AS starts, h.ends::text AS ends
         FROM farm.history_chunk h
         JOIN farm.farm_profile f ON f.id = h.farm_id AND f.tenant_id = h.tenant_id
        WHERE h.status = 'pending' AND (h.next_try_at IS NULL OR h.next_try_at <= now())
          AND h.season >= EXTRACT(YEAR FROM platform.history_from(h.tenant_id) AT TIME ZONE 'UTC')
          AND ${ELIGIBLE}
        ORDER BY (SELECT max(x.started_at) FROM farm.history_chunk x WHERE x.tenant_id = h.tenant_id) ASC NULLS FIRST,
                 (SELECT max(x.started_at) FROM farm.history_chunk x WHERE x.farm_id = h.farm_id) ASC NULLS FIRST,
                 h.season DESC, h.created_at
        LIMIT 1`);
    if (!next) return null;
    const { rows } = await c.query(
      `UPDATE farm.history_chunk SET status = 'running', started_at = now(), finished_at = NULL, error = NULL
        WHERE id IN (SELECT id FROM farm.history_chunk
                      WHERE farm_id = $1 AND tenant_id = $2 AND season = $3 AND starts = $4::date AND ends = $5::date AND status = 'pending'
                        AND (next_try_at IS NULL OR next_try_at <= now())
                      ORDER BY created_at, id LIMIT $6 FOR UPDATE SKIP LOCKED)
        RETURNING id, zone_id, attempts`, [next.farm_id, next.tenant_id, next.season, next.starts, next.ends, left]);
    if (!rows.length) return null;
    return { tenantId: next.tenant_id, farmId: next.farm_id, season: next.season, start: next.starts, end: next.ends, chunks: rows };
  });
}

// 3. Reads one claimed piece through the scan's reader and stores what it gives. Only the
// zones asked for, of the farm they belong to, in that customer's own transactions.
// What the reader says went wrong is never taken as "read":
//   - the run failed, or a zone's search failed  → that season waits and is tried again
//     (failed after MAX_ATTEMPTS);
//   - some passes could not be read             → tried again; on the last try it is kept
//     as read with `errors` set, and the page says so;
//   - a reading outside the season asked for    → not stored.
//   - a value no reading can have (impossible)  → not stored, not counted as read.
// → { error, readings, done, refused }: done is how many zone-seasons are finished as read.
export async function read(work) {
  const req = { tenant: { id: work.tenantId } };
  const adapter = adapterFor(SCAN);
  const ids = work.chunks.map((x) => x.id);
  const tokens = work.chunks.map((x) => x.attempts ?? 0);
  const zones = await withTenantConn(req, (c) => c.query(
    `SELECT z.id, ST_AsGeoJSON(z.geom)::json AS geometry FROM farm.zone z
      WHERE z.id = ANY($1::uuid[]) AND z.farm_id = $2 AND z.tenant_id = $3`,
    [work.chunks.map((x) => x.zone_id), work.farmId, work.tenantId]));
  const asked = new Set(zones.rows.map((z) => z.id));
  const count = new Map();
  const dayErrors = new Map();
  const zoneError = new Map();
  let outside = 0;
  let refused = 0;
  let error = null;
  try {
    if (!adapter) throw new Error('not_built');
    if (!asked.size) throw new Error('zones_gone');
    await enqueue(async () => {
      // The run starts now: the abandon window counts from here, not from the claim.
      await withTenantConn(req, (c) => c.query(
        `UPDATE farm.history_chunk h SET started_at = now()
           FROM unnest($1::uuid[], $2::int[]) AS x(id, attempts)
          WHERE h.id = x.id AND h.attempts = x.attempts AND h.tenant_id = $3 AND h.status = 'running'`,
        [ids, tokens, work.tenantId]));
      return adapter.read({ start: work.start, end: work.end, zones: zones.rows }, async (row) => {
        if (!asked.has(row.zone_id)) throw new Error('reading for a zone that was not asked for');
        if (row.type === 'error') {
          // A row with a date is one pass; without, the zone's whole search failed.
          if (row.date) dayErrors.set(row.zone_id, (dayErrors.get(row.zone_id) ?? 0) + 1);
          else zoneError.set(row.zone_id, String(row.message ?? 'search failed').slice(0, 500));
          return;
        }
        if (row.type !== 'reading') return;   // withheld: cloudy, nothing to report
        if (!(typeof row.date === 'string' && row.date >= work.start && row.date <= work.end)) { outside++; return; }
        // A value no reading can have (NDVI outside -1..1) is refused by storeReading; it
        // is not read either, so it is not counted (docs/core/reader-fix.md).
        if (row.values.some(impossible)) {
          refused++;
          console.warn('[history] impossible value not stored', work.farmId, row.zone_id, row.date, row.scene_id ?? '');
          return;
        }
        await storeReading(req, { adapterId: adapter.id, runId: null, farmId: work.farmId, row });
        count.set(row.zone_id, (count.get(row.zone_id) ?? 0) + 1);
      });
    });
  } catch (e) {
    error = String(e?.message ?? e).slice(0, 500);
    console.warn('[history] season failed', work.farmId, work.season, error);
  }
  if (outside) console.warn('[history] readings outside the season were dropped', work.farmId, work.season, outside);
  let done = 0;
  await withTenantConn(req, async (c) => {
    const owned = 'id = $1 AND tenant_id = $2 AND status = \'running\' AND attempts = $3';
    const retry = (ch, why) => c.query(
      `UPDATE farm.history_chunk SET status = CASE WHEN attempts + 1 >= $4 THEN 'failed' ELSE 'pending' END,
              attempts = attempts + 1, error = $5, readings = $6, next_try_at = now() + $7::interval, finished_at = now()
        WHERE ${owned}`, [ch.id, work.tenantId, ch.attempts ?? 0, MAX_ATTEMPTS, why, count.get(ch.zone_id) ?? 0, RETRY_AFTER]);
    for (const ch of work.chunks) {
      const why = error ?? zoneError.get(ch.zone_id);
      const bad = dayErrors.get(ch.zone_id) ?? 0;
      if (why) { await retry(ch, why); continue; }
      if (bad && (ch.attempts ?? 0) + 1 < MAX_ATTEMPTS) { await retry(ch, `${bad} pass(es) could not be read`); continue; }
      const r = await c.query(
        `UPDATE farm.history_chunk SET status = 'done', readings = $4, errors = $5::int, finished_at = now(),
                error = CASE WHEN $5::int > 0 THEN $6 ELSE NULL END
          WHERE ${owned}`,
        [ch.id, work.tenantId, ch.attempts ?? 0, count.get(ch.zone_id) ?? 0, bad, `${bad} pass(es) could not be read`]);
      done += r.rowCount;
    }
  });
  return { error, readings: [...count.values()].reduce((a, n) => a + n, 0), done, refused };
}

// One pass of the worker: plan, then read until the line is empty or the hour's budget
// is spent. → how many zone-seasons were read.
export async function tick({ budget = perHour() } = {}) {
  if (!budget) return 0;
  await plan();
  let n = 0;
  // A customer's scan waiting or running comes first: stop, and go on at the next tick.
  while (scanIdle()) {
    const work = await claim(budget);
    if (!work) break;
    n += (await read(work)).done;
  }
  return n;
}

// For the crop-health panel: this farm's progress, only seasons the plan shows. The first
// year comes from platform.history_from(), the same rule every read uses.
export async function progressOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    'SELECT season, status, readings, errors FROM farm.history_chunk WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  const { rows: [f] } = await c.query(
    `SELECT CASE WHEN h = '-infinity' THEN NULL ELSE EXTRACT(YEAR FROM h AT TIME ZONE 'UTC')::int END AS first
       FROM platform.history_from($1) h`, [tenantId]);
  return progress(rows, { first: f?.first ?? null });
}

export function startHistoryWorker() {
  if (process.env.SCAN_WORKER !== '1') return;
  if (!perHour()) { console.log('[history] off (HISTORY_BACKFILL_PER_HOUR=0)'); return; }
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try { const n = await tick(); if (n) console.log(`[history] ${n} past season(s) read`); }
    catch (e) { console.warn('[history] tick failed', e?.message ?? e); }
    finally { busy = false; }
  };
  repeat('history', go, 5 * 60_000, { firstInMs: 60_000 });   // after the daily scan has had its first turn
  console.log(`[history] worker on: ${perHour()} zone-season(s) an hour`);
}
