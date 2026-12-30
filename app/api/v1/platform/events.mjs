// =============================================================================
// platform/events.mjs: hands recorded events to the features that asked for them.
// -----------------------------------------------------------------------------
// The events are written by database triggers (348_events.sql). A feature asks for a
// type with `on: { 'alert.created.v1': handler }` in its feature.mjs.
//
// Each subscriber gets every event of its type at least once, in order, from the
// moment it first appears. A handler may therefore see an event twice and must cope.
// A handler that keeps failing is retried with a growing wait and, after GIVE_UP
// tries, that one event is skipped and logged, so one bad event cannot block the rest.
// Two API processes never work the same subscriber at once.
// =============================================================================

import { pool, q } from '../db/pool.mjs';
import { subscribers } from '../farm/features.mjs';
import { repeat } from '../ops/lifecycle.mjs';

const BATCH = 100;
const GIVE_UP = 8;
// Committed, and older than everything still in flight (see txid in 348_events.sql).
const SETTLED = 'txid < txid_snapshot_xmin(txid_current_snapshot())';

// handler(event): event = { id, type, tenant_id, farm_id, payload, created_at }
async function work({ subscriber, type, handler }) {
  const c = await pool.connect();
  let done = 0;
  try {
    await c.query('BEGIN');
    // A new subscriber starts from now: it does not replay history.
    await c.query(
      `INSERT INTO platform.event_cursor (subscriber, last_id) VALUES ($1, COALESCE((SELECT max(id) FROM platform.event), 0)) ON CONFLICT DO NOTHING`, [subscriber]);
    const { rows: [cur] } = await c.query(
      'SELECT last_id, failures FROM platform.event_cursor WHERE subscriber = $1 AND next_try_at <= now() FOR UPDATE SKIP LOCKED', [subscriber]);
    if (cur) {
      const { rows } = await c.query(
        `SELECT id, type, tenant_id, farm_id, payload, created_at FROM platform.event WHERE type = $1 AND id > $2 AND ${SETTLED} ORDER BY id LIMIT ${BATCH}`, [type, cur.last_id]);
      let last = cur.last_id; let failures = cur.failures; let error = null;
      for (const e of rows) {
        try { await handler({ ...e, id: Number(e.id) }); last = e.id; failures = 0; done++; }
        catch (err) {
          error = String(err?.message ?? err).slice(0, 300);
          if (++failures >= GIVE_UP) { console.error(`[events] ${subscriber} gave up on event ${e.id}: ${error}`); last = e.id; failures = 0; continue; }
          console.warn(`[events] ${subscriber} failed on event ${e.id} (try ${failures}): ${error}`);
          break;
        }
      }
      await c.query(
        `UPDATE platform.event_cursor SET last_id = $2, failures = $3, last_error = $4,
                next_try_at = now() + CASE WHEN $3 = 0 THEN interval '0' ELSE least(interval '1 hour', interval '15 seconds' * power(2, $3)) END
          WHERE subscriber = $1`, [subscriber, last, failures, failures ? error : null]);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { c.release(); }
  return done;
}

// → how many events were handed over. Tests call this directly.
export async function dispatch() {
  let n = 0;
  for (const s of await subscribers()) n += await work(s).catch((e) => { console.error('[events]', s.subscriber, e?.message ?? e); return 0; });
  return n;
}

// Events are kept a month, then dropped.
export const prune = () => q(`DELETE FROM platform.event WHERE created_at < now() - interval '30 days'`);

export function startEvents() {
  if (process.env.EVENT_DISPATCH === '0') return;
  let busy = false;
  const go = async () => {
    if (busy) return;
    busy = true;
    try { await dispatch(); } catch (e) { console.warn('[events] tick failed', e?.message ?? e); } finally { busy = false; }
  };
  repeat('events', go, 5_000, { firstInMs: null });
  repeat('events-prune', () => prune().catch(() => {}), 24 * 3600_000, { firstInMs: null });
}
