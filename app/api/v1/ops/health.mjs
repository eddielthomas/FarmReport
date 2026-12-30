// =============================================================================
// ops/health.mjs: the answer to /readyz and /api/v1/readyz.
// -----------------------------------------------------------------------------
// Asks the database for its migration ledger and compares it with the files this
// build ships (health-rules.mjs decides). The answer is kept two seconds, and probes
// that arrive while a check is under way share it, so a flood of probes is one query. A database that does not answer within three seconds is
// down. The database's own error text is never sent; the code is logged.
//
// With MINIO_ENDPOINT set the file store must answer too (same three-second limit);
// without it the store is not used and not checked.
//
// HEALTH_TOKEN (16 characters or more), sent as the X-Health-Token header, adds the
// detail: database, migrations, file store, features left out, request counts, uptime.
// =============================================================================

import { q } from '../db/pool.mjs';
import { shippedMigrations } from '../db/migrate.mjs';
import { migrationGap, readyReply, tokenMatches } from './health-rules.mjs';
import { isStopping } from './lifecycle.mjs';
import { requestCounts } from '../lib/log.mjs';

const CACHE_MS = 2_000;
const DB_WAIT_MS = 3_000;

let shipped = null;
let last = null;   // { at, db, migrations, s3 }
let inflight = null;

function probe() {
  if (last && Date.now() - last.at < CACHE_MS) return Promise.resolve(last);
  inflight ??= check().finally(() => { inflight = null; });
  return inflight;
}

async function check() {
  shipped ??= await shippedMigrations();
  let db = 'down'; let migrations = null;
  let timer;
  try {
    const wait = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), DB_WAIT_MS); });
    const { rows } = await Promise.race([q('SELECT filename FROM public._migrations'), wait]);
    db = 'up'; migrations = migrationGap(shipped, rows.map((r) => r.filename));
  } catch (e) {
    if (e?.code === '42P01') { db = 'up'; migrations = migrationGap(shipped, []); }   // no ledger yet: nothing applied
    else console.warn('[readyz] database check failed:', e?.code ?? 'error');
  } finally { clearTimeout(timer); }
  const s3 = await checkStore();
  last = { at: Date.now(), db, migrations, s3 };
  return last;
}

async function checkStore() {
  if (!String(process.env.MINIO_ENDPOINT ?? '').trim()) return 'not_used';
  let timer;
  try {
    const wait = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'timeout' })), DB_WAIT_MS); });
    const { storeAnswers } = await import('../lib/minio.mjs');
    await Promise.race([storeAnswers(), wait]);
    return 'up';
  } catch (e) {
    console.warn('[readyz] file store check failed:', e?.code ?? 'error');
    return 'down';
  } finally { clearTimeout(timer); }
}

// → { status, body } for either readyz path.
export async function readiness(req) {
  const state = { ...(await probe()), stopping: isStopping() };
  const detail = tokenMatches(req.headers['x-health-token'], process.env.HEALTH_TOKEN);
  if (!detail) return readyReply(state);
  const { load, leftOut } = await import('../farm/features.mjs');
  await load();
  return readyReply(state, {
    detail: true,
    extra: { features_left_out: [...leftOut], requests: requestCounts(), uptime_s: Math.round(process.uptime()) },
  });
}
