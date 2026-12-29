// =============================================================================
// eox-tiles/upstream.mjs: the one place that asks EOX for a tile.
// -----------------------------------------------------------------------------
// The address is built from a checked tile (rules.parseTile) and the fixed layer, so
// nothing a caller sends becomes part of the URL beyond three numbers. Nothing about
// the customer is sent: no cookie, no referrer, no account. We identify as ReportFarm.
// Guarded by the eox-tile-cache switch (feature.mjs) and listed in
// tests/unit/card-gate-outside.test.mjs.
// =============================================================================

import { upstreamUrl, MAX_TILE_BYTES } from './rules.mjs';

const TIMEOUT_MS = 15_000;

/** → { status, body: Buffer|null, retryAfter: string|null }. Network errors and timeouts are status 0. */
export async function fetchTile(base, tile) {
  try {
    const r = await fetch(upstreamUrl(base, tile), {
      headers: { 'user-agent': 'ReportFarm', accept: 'image/jpeg' },
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const retryAfter = r.headers.get('retry-after');
    if (r.status !== 200) { await r.body?.cancel().catch(() => {}); return { status: r.status, body: null, retryAfter }; }
    const len = Number(r.headers.get('content-length'));
    if (Number.isFinite(len) && len > MAX_TILE_BYTES) { await r.body?.cancel().catch(() => {}); return { status: 200, body: null, retryAfter }; }
    const body = Buffer.from(await r.arrayBuffer());
    return { status: 200, body: body.length > MAX_TILE_BYTES ? null : body, retryAfter };
  } catch {
    return { status: 0, body: null, retryAfter: null };
  }
}
