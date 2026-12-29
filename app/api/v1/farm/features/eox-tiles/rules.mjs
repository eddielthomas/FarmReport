// =============================================================================
// eox-tiles/rules.mjs: the decisions of the EOX tile cache, as pure functions.
// -----------------------------------------------------------------------------
// Which tile addresses are accepted, where a tile lives on disk, which EOX address it
// comes from, how long to wait after EOX says "slow down", and which files go first
// when the cache is full. Nothing here reads the disk, the network or the clock.
// Notes: docs/core/eox-tile-cache.md
// =============================================================================

/** The only layer served: EOX s2cloudless 2016, Web Mercator. The same as basemap.ts. */
export const LAYER = 's2cloudless_3857';
export const EOX_HOST = 'https://tiles.maps.eox.at';
/** 10 m pixels are sharp to about z14; the maps stop at 15 (basemap.ts IMAGERY_MAXZOOM). */
export const MAX_ZOOM = 15;
/** A real EOX tile is 5 to 40 KB. Anything over this is not a tile. */
export const MAX_TILE_BYTES = 512 * 1024;

const Z_RE = /^(0|[1-9][0-9]?)$/;
const XY_RE = /^(0|[1-9][0-9]{0,4})$/;

/**
 * A tile address from the three path parts, or null. Strict: plain decimal integers with no
 * sign, no leading zeros and no spaces; z 0-15; x and y inside the 2^z grid; y ends in ".jpg".
 * → { z, x, y } (numbers)
 */
export function parseTile(zPart, xPart, yPart) {
  if (typeof zPart !== 'string' || typeof xPart !== 'string' || typeof yPart !== 'string') return null;
  if (!yPart.endsWith('.jpg')) return null;
  const yNum = yPart.slice(0, -4);
  if (!Z_RE.test(zPart) || !XY_RE.test(xPart) || !XY_RE.test(yNum)) return null;
  const z = Number(zPart); const x = Number(xPart); const y = Number(yNum);
  if (z > MAX_ZOOM) return null;
  const n = 2 ** z;
  if (x >= n || y >= n) return null;
  return { z, x, y };
}

/** Where the tile is kept, relative to the cache folder: z/x/y.jpg (forward slashes). */
export const tileKey = ({ z, x, y }) => `${z}/${x}/${y}.jpg`;

/**
 * The EOX address of a tile. WMTS REST order is TileMatrix/TileRow/TileCol = z/y/x.
 * `base` is EOX's host, or a test stand-in in development only (settings.mjs).
 */
export function upstreamUrl(base, { z, x, y }) {
  return `${String(base).replace(/\/+$/, '')}/wmts/1.0.0/${LAYER}/default/GoogleMapsCompatible/${z}/${y}/${x}.jpg`;
}

/** A JPEG starts FF D8 FF. An HTML error page or an empty answer is never stored. */
export function isJpeg(buf) {
  return !!buf && buf.length >= 4 && buf.length <= MAX_TILE_BYTES && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}

/**
 * How long to stop asking EOX after a refusal or failure, in ms.
 * `failures`: refusals in a row, counting this one (1, 2, 3…). `retryAfter`: EOX's
 * Retry-After header (seconds, or an HTTP date), honoured when given, never above `cap`.
 * Doubling from `first`: 2 s, 4 s, 8 s… up to `cap` (5 minutes).
 */
export function backoffMs(failures, retryAfter = null, { first = 2_000, cap = 300_000, now = 0 } = {}) {
  const told = retryAfterMs(retryAfter, now);
  if (told !== null) return Math.min(Math.max(told, first), cap);
  const n = Math.max(1, Math.floor(failures));
  return Math.min(first * 2 ** Math.min(n - 1, 20), cap);
}

/** Retry-After in ms, or null when missing or not understood. */
export function retryAfterMs(v, now = 0) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  if (/^[0-9]{1,7}$/.test(s)) return Number(s) * 1000;
  const t = Date.parse(s);
  if (Number.isFinite(t) && now > 0) return Math.max(0, t - now);
  return null;
}

/**
 * What EOX's answer means for us.
 * → 'tile' (store and serve) | 'missing' (no such tile: 404, remembered a while)
 *   | 'refused' (429: back off) | 'failed' (5xx, bad body, timeout: back off)
 */
export function judgeUpstream(status, body) {
  if (status === 200) return isJpeg(body) ? 'tile' : 'failed';
  if (status === 404) return 'missing';
  if (status === 429) return 'refused';
  return 'failed';
}

/**
 * Which files to delete so the cache is at most `target` bytes: oldest stored first
 * (smallest mtimeMs), ties by key so the choice is the same every time.
 * files: [{ key, size, mtimeMs }]. → { remove: [key…], freed, left }
 */
export function evictionPlan(files, target) {
  const total = files.reduce((s, f) => s + f.size, 0);
  const remove = [];
  let left = total;
  if (left <= target) return { remove, freed: 0, left };
  const order = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  for (const f of order) {
    if (left <= target) break;
    remove.push(f.key);
    left -= f.size;
  }
  return { remove, freed: total - left, left };
}

/** The cache is cut back to this share of its cap, so eviction does not run on every tile. */
export const EVICT_TO = 0.9;

/** Cache-Control for a tile we serve. The 2016 layer is frozen: a tile never changes.
 *  private: the address needs a sign-in, so shared caches must not answer for us. */
export const TILE_CACHE_CONTROL = 'private, max-age=2592000, immutable';

// --- offline packs (design only: docs/core/eox-tile-cache.md) -------------------------------

/** Tile x, y for a point at zoom z (Web Mercator, the same grid as EOX's GoogleMapsCompatible). */
export function tileOf(lng, lat, z) {
  const n = 2 ** z;
  const clampedLat = Math.max(-85.05112878, Math.min(85.05112878, lat));
  const x = Math.floor(((lng + 180) / 360) * n);
  const r = (clampedLat * Math.PI) / 180;
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
  return { x: Math.min(n - 1, Math.max(0, x)), y: Math.min(n - 1, Math.max(0, y)) };
}

/**
 * How many tiles a pack covering bbox [w, s, e, n] would need at zooms z0..z1. For the
 * offline-pack design: a pack is refused when this is over its cap. Pure arithmetic.
 */
export function packTileCount([w, s, e, n], z0 = 12, z1 = 15) {
  let total = 0;
  for (let z = z0; z <= z1; z++) {
    const a = tileOf(w, n, z); const b = tileOf(e, s, z);
    total += (b.x - a.x + 1) * (b.y - a.y + 1);
  }
  return total;
}

// --- the switch -------------------------------------------------------------------------------

/** The catalogue row that switches the cache on (676_feat_eox-tiles.sql). Not sold, not in plans. */
export const SWITCH = 'eox-tile-cache';

/**
 * Whether this caller's maps should load EOX tiles through us. Plain facts in, a verdict out:
 * { state, tester, operator, account, card, folderRefused } → { on, reason }.
 * - The switch is for the whole service, not a plan: 'on' for everyone, 'testing' for the
 *   chosen accounts and staff, anything else off.
 * - A trial without a checked card, and an ended or lapsed account, do no new outside work
 *   (docs/core/card-gate.md, pay-lifecycle.md): their maps keep asking EOX directly, as
 *   before the cache existed. Staff are not held back by their account.
 */
export function switchVerdict({ state, tester = false, operator = false, account = null, card = false, folderRefused = false }) {
  if (folderRefused) return { on: false, reason: 'cache_folder_refused' };
  const released = state === 'on' || (state === 'testing' && (tester || operator));
  if (!released) return { on: false, reason: state === 'testing' ? 'testing' : 'switched_off' };
  if (operator) return { on: true, reason: 'on' };
  if (account === 'trial' && !card) return { on: false, reason: 'card_check_required' };
  if (account !== 'active' && account !== 'past_due' && account !== 'trial') return { on: false, reason: 'account_not_active' };
  return { on: true, reason: 'on' };
}
