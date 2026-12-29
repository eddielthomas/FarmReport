// =============================================================================
// eox-tiles/service.mjs: one tile, from the cache or (once) from EOX.
// -----------------------------------------------------------------------------
//   1. On disk: served. EOX is not asked.
//   2. Known missing (EOX said 404 within the last hour): 404. EOX is not asked.
//   3. Otherwise one request per tile (singleFlight), through the shared gate
//      (limiter.mjs). A good JPEG is stored and served. A 429 or a failure stops
//      every request to EOX for the backoff time; callers get 503 with Retry-After.
// The pieces are passed in, so unit tests use a fake EOX and a temporary folder.
// =============================================================================

import { judgeUpstream, tileKey } from './rules.mjs';
import { Busy, singleFlight } from './limiter.mjs';

const MISSING_MS = 3_600_000;
const MISSING_MAX = 10_000;

export function createTileService({ store, gate, fetchTile, upstream, now = Date.now, log = console }) {
  const flights = singleFlight();
  const missing = new Map();   // key → until (ms). Oldest first, capped.
  const stats = { hits: 0, fetched: 0, missing: 0, refused: 0, failed: 0 };

  const isMissing = (key) => {
    const until = missing.get(key);
    if (until === undefined) return false;
    if (until > now()) return true;
    missing.delete(key);
    return false;
  };
  const remember = (key) => {
    missing.delete(key);
    missing.set(key, now() + MISSING_MS);
    while (missing.size > MISSING_MAX) missing.delete(missing.keys().next().value);
  };

  async function fromEox(tile, key) {
    const again = await store.get(key);            // stored by a flight that just ended
    if (again) return { status: 200, body: again, from: 'cache' };
    const r = await gate.run(() => fetchTile(upstream, tile));
    const verdict = judgeUpstream(r.status, r.body);
    if (verdict === 'tile') {
      gate.succeeded();
      stats.fetched++;
      try { await store.put(key, r.body); } catch (e) { log.warn?.('[eox-tiles] could not store a tile:', e?.message ?? e); }
      return { status: 200, body: r.body, from: 'eox' };
    }
    if (verdict === 'missing') { gate.succeeded(); stats.missing++; remember(key); return { status: 404 }; }
    const ms = gate.backOff(verdict === 'refused' ? r.retryAfter : null);
    stats[verdict]++;
    throw new Busy(verdict === 'refused' ? 'upstream_refused' : 'upstream_failed', ms);
  }

  return {
    /** → { status: 200, body, from: 'cache'|'eox' } | { status: 404 }. Throws Busy (503). */
    async get(tile) {
      const key = tileKey(tile);
      const hit = await store.get(key);
      if (hit) { stats.hits++; return { status: 200, body: hit, from: 'cache' }; }
      if (isMissing(key)) return { status: 404 };
      return flights.do(key, () => fromEox(tile, key));
    },
    stats,
    gate,
    store,
  };
}
