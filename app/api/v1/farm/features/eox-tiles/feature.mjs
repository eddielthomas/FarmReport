// =============================================================================
// eox-tiles: our own cache of EOX s2cloudless 2016 satellite tiles.
// -----------------------------------------------------------------------------
//   GET /farm/tiles/eox/status        { on, reason, tiles, maxzoom }: should this
//                                     person's maps load EOX tiles through us?
//   GET /farm/tiles/eox/:z/:x/:y.jpg  one tile (z 0-15), from our disk or, once, from EOX
//
// Off by default. The switch is the catalogue row 'eox-tile-cache' (state only; it is
// delivery, not something a plan sells). Off: the status says so, the tile route answers
// 404, and every map keeps asking EOX directly (basemap.ts), exactly as before.
//
// Sign-in: both routes need it (every feature route does), and the caller must be able to
// see farms (capability farm-setup, role view). In production that is the session cookie,
// which the browser sends with MapLibre's tile requests and <img> loads on our own origin,
// so no header is needed. It keeps our server from being an open EOX mirror for anyone.
//
// Not an open proxy: only this layer, only z/x/y numbers checked by rules.parseTile, and
// the EOX address is built here, never taken from the request.
// Notes: docs/core/eox-tile-cache.md, docs/features/eox-tiles.md
// =============================================================================

import { isOperator, notFound, ok, send, withTenantConn } from '../../kit.mjs';
import { MAX_ZOOM, SWITCH, TILE_CACHE_CONTROL, parseTile, switchVerdict } from './rules.mjs';
import { Busy, createGate } from './limiter.mjs';
import { createStore } from './store.mjs';
import { createTileService } from './service.mjs';
import { fetchTile } from './upstream.mjs';
import { folderProblem, readSettings } from './settings.mjs';

export const TILES_TEMPLATE = '/api/v1/farm/tiles/eox/{z}/{x}/{y}.jpg';

let service = null;
let settings = null;
function current() {
  if (!settings) {
    const s = readSettings();
    // A folder this process cannot write to keeps the cache off (reason cache_folder_refused).
    settings = s.refused ? s : { ...s, refused: folderProblem(s.dir) };
  }
  if (settings.refused && !service) console.error(`[eox-tiles] ${settings.refused}`);
  service ??= createTileService({
    store: createStore({ dir: settings.dir, maxBytes: settings.maxBytes }),
    gate: createGate({ concurrency: settings.concurrency, perSecond: settings.perSecond }),
    fetchTile,
    upstream: settings.upstream,
  });
  return { service, settings };
}

// The switch, the account's state and its card, read as this account (row rules apply).
async function verdict(req) {
  const operator = isOperator(req);
  const row = await withTenantConn(req, async (c) => (await c.query(
    `SELECT k.state,
            EXISTS (SELECT 1 FROM platform.capability_tester t WHERE t.capability_id = k.id AND t.tenant_id = $1) AS tester,
            platform.account_state($1) AS account,
            COALESCE(platform.trial_card_checked($1), false) AS card
       FROM platform.capability k WHERE k.id = $2 AND k.built`, [req.tenant.id, SWITCH])).rows[0]);
  return switchVerdict({ state: row?.state ?? null, tester: !!row?.tester, operator, account: row?.account ?? null, card: !!row?.card, folderRefused: !!current().settings.refused });
}

async function status(req, res) {
  const v = await verdict(req);
  ok(res, { on: v.on, reason: v.reason, tiles: v.on ? TILES_TEMPLATE : null, maxzoom: MAX_ZOOM });
}

async function tile(req, res, { z, x, y }) {
  const t = parseTile(z, x, y);
  if (!t) return notFound(res);
  if (!(await verdict(req)).on) return notFound(res, 'not_offered');
  try {
    const r = await current().service.get(t);
    if (r.status !== 200) return notFound(res, 'no_such_tile');
    res.writeHead(200, {
      'content-type': 'image/jpeg',
      'content-length': r.body.length,
      'cache-control': TILE_CACHE_CONTROL,
      'x-tile-cache': r.from === 'cache' ? 'hit' : 'miss',
    });
    res.end(r.body);
  } catch (e) {
    if (!(e instanceof Busy)) throw e;
    res.setHeader('retry-after', String(Math.max(1, Math.ceil(e.retryAfterMs / 1000))));
    send(res, 503, { success: false, error: e.reason });
  }
}

export default {
  name: 'eox-tiles',
  routes: [
    { method: 'GET', path: '/farm/tiles/eox/status', capability: 'farm-setup', reading: true, needs: 'view', handler: status },
    { method: 'GET', path: '/farm/tiles/eox/:z(slug)/:x(slug)/:y(slug)', capability: 'farm-setup', reading: true, needs: 'view', handler: tile },
  ],
};

// For tests in this process (unit tests build their own service; this resets the shared one).
export function _reset() { service = null; settings = null; }
