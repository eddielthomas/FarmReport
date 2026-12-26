// =============================================================================
// twin-store/rules.mjs: what a twin or a scan job sent to the server must look like.
// Pure: no imports, so the unit tests load it directly.
// =============================================================================

// The same as a feature route's `:name(slug)` part (farm/features.mjs), which the router
// lowercases: an id that did not match it could be saved but never changed or deleted.
export const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const MAX_TWINS = 2000;          // kept for one account
export const MAX_IMPORT = 500;          // sent in one upload from a browser
export const MAX_DATA_BYTES = 200_000;  // one twin's details (readings, logs, calendar…)
export const MAX_JOBS = 200;            // scan jobs kept for one person
export const MAX_JOB_BYTES = 64_000;
const MAX_POINTS = 5000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const lng = (v) => num(v) && v >= -180 && v <= 180;
const lat = (v) => num(v) && v >= -90 && v <= 90;
const pair = (p) => Array.isArray(p) && p.length === 2 && lng(p[0]) && lat(p[1]);
const pairs = (a, min) => Array.isArray(a) && a.length >= min && a.length <= MAX_POINTS && a.every(pair);
// Loose on purpose: the studio's number boxes pass through 0 and odd values while someone
// types, and refusing those would drop the change. Only nonsense is refused.
const size = (v) => num(v) && v >= 0 && v <= 100_000;   // metres
const angle = (v) => num(v) && Math.abs(v) <= 1_000_000;

// The five shapes the studio draws (twins-store.ts TwinGeom). → the shape, or null.
export function cleanGeometry(g) {
  if (!isObj(g)) return null;
  switch (g.type) {
    case 'point':
      return lng(g.lng) && lat(g.lat) && angle(g.rotation ?? 0) && num(g.scale ?? 1) && (g.scale ?? 1) >= 0 && (g.scale ?? 1) <= 1000
        ? { type: 'point', lng: g.lng, lat: g.lat, rotation: g.rotation ?? 0, scale: g.scale ?? 1 } : null;
    case 'rect':
      return pair(g.center) && size(g.widthM) && size(g.heightM) && angle(g.rotation ?? 0)
        ? { type: 'rect', center: g.center, widthM: g.widthM, heightM: g.heightM, rotation: g.rotation ?? 0 } : null;
    case 'circle':
      return pair(g.center) && size(g.radiusM) ? { type: 'circle', center: g.center, radiusM: g.radiusM } : null;
    case 'polyline':
      return pairs(g.points, 2) ? { type: 'polyline', points: g.points } : null;
    case 'polygon':
      return pairs(g.ring, 3) ? { type: 'polygon', ring: g.ring } : null;
    default:
      return null;
  }
}

const bytes = (v) => Buffer.byteLength(JSON.stringify(v), 'utf8');

// Postgres cannot keep the character \u0000 in text or jsonb, nor half of a surrogate pair
// (JSON.parse lets both through): a string (or a key) holding one would fail the whole
// save, so it is refused here with a reason instead.
const badString = (v) => v.includes('\u0000') || !v.isWellFormed();
export function hasBadText(v, depth = 0) {
  if (typeof v === 'string') return badString(v);
  if (v === null || typeof v !== 'object') return false;
  if (depth > 64) return true;   // nested deeper than the studio ever writes: refused too
  if (Array.isArray(v)) return v.some((x) => hasBadText(x, depth + 1));
  for (const [k, x] of Object.entries(v)) if (badString(k) || hasBadText(x, depth + 1)) return true;
  return false;
}

// One twin as the studio sends it: { id, farmId, kind, name, geometry, data }.
// The id comes from the address on a change (`idFromPath`), from the body otherwise.
// → { twin } or { error: 'reason_in_snake_case' }
export function cleanTwin(body, idFromPath = null) {
  if (!isObj(body)) return { error: 'twin_must_be_an_object' };
  if (hasBadText(body)) return { error: 'bad_character' };
  // `updatedAt` (the version the caller last saw, cleanSeen) is not part of the twin.
  const id = idFromPath ?? body.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) return { error: 'bad_id' };
  if (idFromPath && body.id !== undefined && body.id !== idFromPath) return { error: 'id_does_not_match' };
  let farmId = body.farmId ?? null;
  if (farmId !== null && (typeof farmId !== 'string' || !UUID_RE.test(farmId))) return { error: 'bad_farm' };
  if (farmId) farmId = farmId.toLowerCase();
  if (typeof body.kind !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(body.kind)) return { error: 'bad_kind' };
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 200) return { error: 'name_must_be_1_to_200_characters' };
  const geometry = cleanGeometry(body.geometry);
  if (!geometry) return { error: 'bad_geometry' };
  const data = body.data ?? {};
  if (!isObj(data)) return { error: 'data_must_be_an_object' };
  if (bytes(data) > MAX_DATA_BYTES) return { error: 'twin_too_large' };
  return { twin: { id, farmId, kind: body.kind, name, geometry, data } };
}

// One scan job: { id, farmId, data }. → { job } or { error }
export function cleanJob(body, idFromPath = null) {
  if (!isObj(body)) return { error: 'job_must_be_an_object' };
  if (hasBadText(body)) return { error: 'bad_character' };
  const id = idFromPath ?? body.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) return { error: 'bad_id' };
  if (idFromPath && body.id !== undefined && body.id !== idFromPath) return { error: 'id_does_not_match' };
  let farmId = body.farmId ?? null;
  if (farmId !== null && (typeof farmId !== 'string' || !UUID_RE.test(farmId))) return { error: 'bad_farm' };
  if (farmId) farmId = farmId.toLowerCase();
  const data = body.data ?? {};
  if (!isObj(data)) return { error: 'data_must_be_an_object' };
  if (bytes(data) > MAX_JOB_BYTES) return { error: 'job_too_large' };
  return { job: { id, farmId, data } };
}

// The version of a twin the studio last saw: its updated_at exactly as the server sent it
// (UTC, to the microsecond; feature.mjs VERSION). It is only ever compared as text, never
// read as a date, so nothing odd in it can reach the database.
//   undefined (not sent): no check, the change is saved whatever is there (older callers).
//   null: the caller has never seen a saved copy (it thinks the twin is new).
// → { seen } or { error: 'bad_version' }
const SEEN_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
export function cleanSeen(v) {
  if (v === undefined) return { seen: undefined };
  if (v === null) return { seen: null };
  return typeof v === 'string' && SEEN_RE.test(v) ? { seen: v } : { error: 'bad_version' };
}

// A list sent in one upload. → { items } or { error }
export function cleanList(body, key, max = MAX_IMPORT) {
  const list = isObj(body) ? body[key] : null;
  if (!Array.isArray(list)) return { error: `${key}_must_be_a_list` };
  if (list.length > max) return { error: `at_most_${max}_at_once` };
  return { items: list };
}
