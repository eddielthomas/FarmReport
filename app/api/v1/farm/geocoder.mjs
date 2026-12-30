// =============================================================================
// /api/v1/farm/geo/* — Find my farm's address lookup, through our own Nominatim.
// -----------------------------------------------------------------------------
// The owner's decision (2026-12-28): the browser no longer asks the public OpenStreetMap
// Nominatim server. It asks this route, and this route asks the Nominatim server we run
// (NOMINATIM_URL; deploy/compose.yml, profile "geocoder"). Nothing about the visitor (IP
// address, cookies, sign-in) is passed on: the geocoder sees only the query and our server.
//
//   GET /farm/geo/search?q=<address>          first match: outline, box or point
//   GET /farm/geo/reverse?lat=<lat>&lon=<lon>  the place at a dropped pin
//
// Signed-in only, and behind the 'auto-trace' capability like the rest of Find my farm
// (platform/catalogue.mjs ROUTES). Only people who may set up a farm (farm.profile.write or
// farm:onboard: owners and managers) may look up: Find my farm is part of setting one up.
// Each account may make NOMINATIM_PER_MINUTE lookups a minute (30); repeated lookups are
// answered from a short cache (10 minutes, per account).
//
// The address rule (owner, 2026-12-29: address data only inside the area the account is
// set up for; farm/account-area.mjs says what that area is):
//   reverse  a pin outside the account's area is not sent to the geocoder at all; an answer
//            naming a place outside it is dropped. Either way: place null and
//            withheld 'outside_account_area', and the screen makes a square at the pin.
//   search   finds where a farm being set up is, so it still answers with the place's point,
//            box or outline; its address text (display_name) only when the place is inside
//            the area, otherwise removed (withheld 'address_outside_account_area').
// The rule is applied after the cache too, so an answer kept from before the area changed
// follows today's area.
//
// Where the lookups go (geocoderMode):
//   own     NOMINATIM_URL is set: always, in every environment.
//   public  development only (NODE_ENV=development), NOMINATIM_URL unset and
//           NOMINATIM_PUBLIC_FALLBACK=1: the public server, inside its usage policy
//           (https://operations.osmfoundation.org/policies/nominatim/): one request a
//           second for the whole app, an identifying User-Agent (NOMINATIM_CONTACT), and
//           the cache above. NOMINATIM_PUBLIC_FALLBACK stops any other server from
//           starting (lib/hardening.mjs DEV_ONLY), so production never uses it.
//   off     anything else: 503 geocoder_unconfigured with a sentence for people. Find my
//           farm then still takes a dropped pin and a drawn or imported boundary.
//
// Tests: tests/unit/geocoder.test.mjs (rules), tests/integration/geocoder.test.mjs (route).
// =============================================================================

import { send } from '../http.mjs';
import { isDevelopment } from '../lib/hardening.mjs';
import { placePoint, withoutAddresses } from './account-area.mjs';

export const PUBLIC_NOMINATIM = 'https://nominatim.openstreetmap.org';
const PUBLIC_HOST = 'nominatim.openstreetmap.org';

export const LIMITS = Object.freeze({
  qMin: 2,
  qMax: 200,
  perMinute: 30,          // lookups an account may make in a minute (NOMINATIM_PER_MINUTE)
  cacheMs: 10 * 60_000,   // how long an answer is kept
  cacheMax: 1000,         // answers kept in all; the oldest goes first
  publicGapMs: 1000,      // the public server's ceiling: one request a second, app-wide
  publicQueueMs: 5000,    // longer than this in the queue: answer "busy" instead of waiting
  timeoutMs: 8000,        // one call to the geocoder
  bodyMax: 2 * 1024 * 1024,
});

export const UNCONFIGURED_MESSAGE = "Address lookup isn't set up on this server yet. Drop a pin on the map, or draw or import your boundary.";
export const UNAVAILABLE_MESSAGE = "Address lookup isn't answering right now. Try again in a minute, or drop a pin on the map.";
export const BUSY_MESSAGE = 'Too many address lookups at once. Wait a moment and try again.';

const isSet = (v) => v != null && String(v).trim() !== '';

/** NOMINATIM_URL as a clean base (no trailing slash), or null when it is not a usable address. */
export function geocoderBase(v) {
  if (!isSet(v)) return null;
  try {
    const u = new URL(String(v).trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.search || u.hash || u.username || u.password) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch { return null; }
}

/** → { mode: 'own' | 'public' | 'off', base, userAgent } */
export function geocoderMode(env = process.env) {
  const base = geocoderBase(env.NOMINATIM_URL);
  if (base) return { mode: 'own', base, userAgent: 'Report.Farm' };
  if (isDevelopment(env) && String(env.NOMINATIM_PUBLIC_FALLBACK ?? '').trim() === '1') {
    return { mode: 'public', base: PUBLIC_NOMINATIM, userAgent: publicUserAgent(env) };
  }
  return { mode: 'off', base: null, userAgent: null };
}

// The policy asks for "a valid HTTP Referer or User-Agent" that identifies the app. The
// contact is a setting, empty in the repository: no person's name or address in code.
export function publicUserAgent(env = process.env) {
  const contact = String(env.NOMINATIM_CONTACT ?? '').trim().replace(/[^\x20-\x7e]/g, '').slice(0, 120);
  return contact ? `Report.Farm development (${contact})` : 'Report.Farm development';
}

/** Said once at start: { errors, warnings }. Names settings, never values. */
export function geocoderStartupProblems(env = process.env) {
  const errors = []; const warnings = [];
  if (isSet(env.NOMINATIM_URL)) {
    const base = geocoderBase(env.NOMINATIM_URL);
    if (!base) errors.push('NOMINATIM_URL must be an http:// or https:// address with no query, such as http://nominatim:8080');
    else if (new URL(base).hostname === PUBLIC_HOST && !isDevelopment(env)) {
      errors.push("NOMINATIM_URL points at OpenStreetMap's public server: outside development use our own (docs/15_DEPLOYMENT.md, \"Address lookup\")");
    }
  } else if (!isDevelopment(env) && env.NODE_ENV !== 'test') {
    warnings.push("NOMINATIM_URL is not set: Find my farm's address search is off (a dropped pin and a drawn boundary still work)");
  }
  if (isDevelopment(env) && geocoderMode(env).mode === 'public' && !isSet(env.NOMINATIM_CONTACT)) {
    warnings.push("NOMINATIM_PUBLIC_FALLBACK=1 sends Find my farm lookups to OpenStreetMap's public server, whose policy asks for a way to reach us: set NOMINATIM_CONTACT (a website or email)");
  }
  return { errors, warnings };
}

// --- input -----------------------------------------------------------------------------
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
const COORD = /^-?\d{1,3}(?:\.\d{1,12})?$/;

/** → { ok: true, q } | { ok: false, error } */
export function checkQuery(raw) {
  if (raw == null) return { ok: false, error: 'geo_missing_q' };
  const q = String(raw).replace(/\s+/g, ' ').trim();
  if (q.length < LIMITS.qMin) return { ok: false, error: 'geo_missing_q' };
  if (q.length > LIMITS.qMax) return { ok: false, error: 'geo_q_too_long' };
  if (CONTROL.test(String(raw).replace(/[\t\n\r]/g, ' '))) return { ok: false, error: 'geo_bad_q' };
  return { ok: true, q };
}

/** → { ok: true, lat, lon } (rounded to 6 places, about 10 cm) | { ok: false, error } */
export function checkPoint(rawLat, rawLon) {
  const a = String(rawLat ?? '').trim(); const b = String(rawLon ?? '').trim();
  if (!COORD.test(a) || !COORD.test(b)) return { ok: false, error: 'geo_bad_latlon' };
  const lat = Number(a); const lon = Number(b);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return { ok: false, error: 'geo_bad_latlon' };
  const r = (n) => Math.round(n * 1e6) / 1e6;
  return { ok: true, lat: r(lat), lon: r(lon) };
}

/** The geocoder address for a lookup. Only fixed parameters and the checked input go out. */
export function upstreamUrl(base, lookup) {
  const qs = lookup.kind === 'search'
    ? new URLSearchParams({ q: lookup.q, format: 'jsonv2', polygon_geojson: '1', limit: '1', addressdetails: '0' })
    : new URLSearchParams({ lat: String(lookup.lat), lon: String(lookup.lon), format: 'jsonv2', polygon_geojson: '1' });
  return `${base}/${lookup.kind}?${qs.toString()}`;
}

/** Keeps only what Find my farm uses from a Nominatim answer; null when there is no place. */
export function trimPlace(body, kind) {
  const row = kind === 'search' ? (Array.isArray(body) ? body[0] : null) : body;
  if (!row || typeof row !== 'object' || Array.isArray(row) || row.error) return null;
  const out = {};
  if (typeof row.display_name === 'string') out.display_name = row.display_name.slice(0, 500);
  for (const k of ['lat', 'lon']) if (row[k] != null && Number.isFinite(Number(row[k]))) out[k] = String(row[k]);
  if (Array.isArray(row.boundingbox) && row.boundingbox.length === 4 && row.boundingbox.every((v) => Number.isFinite(Number(v)))) {
    out.boundingbox = row.boundingbox.map(String);
  }
  const g = row.geojson;
  if (g && typeof g === 'object' && typeof g.type === 'string' && Array.isArray(g.coordinates)) out.geojson = { type: g.type, coordinates: g.coordinates };
  return out.lat || out.geojson ? out : null;
}

// --- cache and limits -----------------------------------------------------------------
/** A small time-limited cache; the oldest entry goes first when it is full. */
export function makeCache({ ttlMs = LIMITS.cacheMs, max = LIMITS.cacheMax, now = () => Date.now() } = {}) {
  const m = new Map();
  return {
    get(k) {
      const e = m.get(k);
      if (!e) return undefined;
      if (e.at + ttlMs <= now()) { m.delete(k); return undefined; }
      return e.v;
    },
    set(k, v) {
      m.delete(k); m.set(k, { v, at: now() });
      while (m.size > max) m.delete(m.keys().next().value);
    },
    get size() { return m.size; },
  };
}

/** Per account: at most `perMinute` lookups in any 60 seconds. → { ok } | { ok: false, retryAfter } */
export function makeLimiter({ perMinute = LIMITS.perMinute, now = () => Date.now(), maxKeys = 10_000 } = {}) {
  const seen = new Map();
  return (key) => {
    const t = now();
    const list = (seen.get(key) ?? []).filter((at) => at > t - 60_000);
    if (list.length >= perMinute) {
      seen.set(key, list);
      return { ok: false, retryAfter: Math.max(1, Math.ceil((list[0] + 60_000 - t) / 1000)) };
    }
    list.push(t);
    seen.delete(key); seen.set(key, list);
    while (seen.size > maxKeys) seen.delete(seen.keys().next().value);
    return { ok: true };
  };
}

/** App-wide spacing for the public server: one call every gapMs. Refuses rather than queue for long. */
export function makeSpacer({ gapMs = LIMITS.publicGapMs, maxWaitMs = LIMITS.publicQueueMs, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let next = -Infinity;
  return async () => {
    const t = now();
    const at = Math.max(t, next);
    if (at - t > maxWaitMs) return false;
    next = at + gapMs;
    if (at > t) await sleep(at - t);
    return true;
  };
}

const perMinuteFrom = (env) => {
  const n = Number(env.NOMINATIM_PER_MINUTE);
  return Number.isInteger(n) && n > 0 && n <= 10_000 ? n : LIMITS.perMinute;
};

// --- the lookup itself ---------------------------------------------------------------------
async function readCapped(res, max) {
  const reader = res.body?.getReader?.();
  if (!reader) return res.text();
  const chunks = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * The geocoder, with its cache, limits and clock passed in (tests) or taken from the process.
 * lookup(tenantId, { kind, q } | { kind, lat, lon }) → { status, body }
 */
export function makeGeocoder({ env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), sleep } = {}) {
  const cache = makeCache({ now });
  const limiter = makeLimiter({ perMinute: perMinuteFrom(env), now });
  const spacer = makeSpacer({ now, ...(sleep ? { sleep } : {}) });

  // area(lat, lon) → Promise<boolean>: inside the asking account's area. Without one, nothing is inside.
  async function lookup(tenantId, q, { area = async () => false } = {}) {
    const cfg = geocoderMode(env);
    if (cfg.mode === 'off') return { status: 503, body: { success: false, error: 'geocoder_unconfigured', message: UNCONFIGURED_MESSAGE } };
    const inside = async (pt) => { try { return pt != null && (await area(pt.lat, pt.lon)) === true; } catch (err) {
      console.warn('[geo] account area check failed:', err?.message ?? err); return false; } };
    if (q.kind === 'reverse' && !(await inside({ lat: q.lat, lon: q.lon }))) {
      return { status: 200, body: { success: true, data: { place: null, withheld: 'outside_account_area' } } };
    }
    const key = `${tenantId}\n${q.kind}\n${q.kind === 'search' ? q.q.toLowerCase() : `${q.lat},${q.lon}`}`;
    const hit = cache.get(key);
    if (hit !== undefined) return { status: 200, body: { success: true, data: { ...(await addressRule(q.kind, hit, inside)), cached: true } } };
    const lim = limiter(String(tenantId));
    if (!lim.ok) return { status: 429, body: { success: false, error: 'geo_rate_limited', retry_after: lim.retryAfter, message: BUSY_MESSAGE } };
    if (cfg.mode === 'public' && !(await spacer())) {
      return { status: 429, body: { success: false, error: 'geo_busy', retry_after: 2, message: BUSY_MESSAGE } };
    }
    let place;
    try {
      const res = await fetchImpl(upstreamUrl(cfg.base, q), {
        headers: { accept: 'application/json', 'user-agent': cfg.userAgent },
        redirect: 'error',
        signal: AbortSignal.timeout(LIMITS.timeoutMs),
      });
      const text = await readCapped(res, LIMITS.bodyMax);
      if (!res.ok || text == null) throw new Error(`geocoder answered ${res.status}${text == null ? ' (too large)' : ''}`);
      place = trimPlace(JSON.parse(text), q.kind);
    } catch (err) {
      console.warn('[geo] lookup failed:', cfg.mode, err?.name === 'TimeoutError' ? 'timeout' : (err?.message ?? err));
      return { status: 502, body: { success: false, error: 'geocoder_unavailable', message: UNAVAILABLE_MESSAGE } };
    }
    cache.set(key, place);
    return { status: 200, body: { success: true, data: await addressRule(q.kind, place, inside) } };
  }
  return { lookup, cache };
}

/**
 * The address rule on one answer. → { place } or { place, withheld }.
 * inside(point) → Promise<boolean>. See the header and farm/account-area.mjs.
 */
export async function addressRule(kind, place, inside) {
  if (!place) return { place: null };
  const at = placePoint(place);
  if (await inside(at)) return { place };
  if (kind === 'reverse') return { place: null, withheld: 'outside_account_area' };
  const kept = withoutAddresses(place);
  return kept.lat || kept.geojson ? { place: kept, withheld: 'address_outside_account_area' } : { place: null, withheld: 'address_outside_account_area' };
}

let shared;
const geocoder = () => (shared ??= makeGeocoder());

// --- handlers (dispatched from api/v1/index.mjs) ---------------------------------------------
// The rules above are pure (unit tested without a database); the permission check is not.
async function answer(req, res, q) {
  const { farmGate } = await import('./gate.mjs');
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  const { pointInAccountArea } = await import('./account-area.mjs');
  const area = async (lat, lon) => (await pointInAccountArea(req, lat, lon)).inside;
  const r = await geocoder().lookup(req.tenant?.id ?? 'none', q, { area });
  if (r.status === 429) res.setHeader?.('retry-after', String(r.body.retry_after));
  send(res, r.status, r.body);
}

export async function search(req, res, url) {
  const c = checkQuery(url?.searchParams?.get('q'));
  if (!c.ok) return send(res, 400, { success: false, error: c.error });
  return answer(req, res, { kind: 'search', q: c.q });
}

export async function reverse(req, res, url) {
  const c = checkPoint(url?.searchParams?.get('lat'), url?.searchParams?.get('lon'));
  if (!c.ok) return send(res, 400, { success: false, error: c.error });
  return answer(req, res, { kind: 'reverse', lat: c.lat, lon: c.lon });
}
