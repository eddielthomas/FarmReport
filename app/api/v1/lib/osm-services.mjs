// =============================================================================
// lib/osm-services.mjs: road directions (OSRM) and road lines (Overpass), through our API.
// -----------------------------------------------------------------------------
// Both public servers forbid what a paid product does with them (docs/core/map-tile-terms.md,
// "Overpass and OSRM", read 2026-12-29):
//   router.project-osrm.org  "restricted to reasonable, non-commercial use-cases. Do not exceed
//                            1 request per second."
//   overpass-api.de          "Usage in commercial apps and websites is against the usage policy
//                            in pretty much all cases"; about 10,000 requests and 1 GB a day.
// So the browser never asks them. It asks these routes, and they ask:
//
//   own     OSRM_URL / OVERPASS_URL is set: always, in every environment.
//   public  development only (NODE_ENV=development) with the setting unset: the public server,
//           one request a second for the whole app, answers cached, a daily ceiling well under
//           the Overpass guideline. A setting pointing at a public server outside development
//           stops the server from starting (startup problems below).
//   off     anything else: 503 with a sentence for people. The directions map then draws a
//           straight line and says why; the staff map's road-line fallback stays empty.
//
//   GET /field/route?from=<lat>,<lon>&to=<lat>,<lon>   driving route (field directions map)
//   GET /gis/osm-roads?bbox=<w>,<s>,<e>,<n>             road centre lines (staff 2D map)
//
// Nothing about the visitor (address, cookies, sign-in) is passed on: only the checked points.
// Tests: tests/unit/osm-services.test.mjs.
// =============================================================================

import { send } from '../http.mjs';
import { isDevelopment } from './hardening.mjs';
import { makeCache, makeLimiter, makeSpacer } from '../farm/geocoder.mjs';

export const SERVICES = Object.freeze({
  osrm: Object.freeze({
    setting: 'OSRM_URL',
    publicBase: 'https://router.project-osrm.org',
    publicHosts: ['router.project-osrm.org', 'routing.openstreetmap.de'],
    what: 'road directions',
    unconfigured: "Road directions aren't set up on this server, so the map shows a straight line to the field.",
    unavailable: "Road directions aren't answering right now, so the map shows a straight line to the field.",
  }),
  overpass: Object.freeze({
    setting: 'OVERPASS_URL',
    publicBase: 'https://overpass-api.de/api',
    publicHosts: ['overpass-api.de', 'overpass.kumi.systems', 'overpass.private.coffee', 'overpass.openstreetmap.fr', 'maps.mail.ru', 'overpass.osm.ch'],
    what: 'road lines',
    unconfigured: "Road lines aren't set up on this server, so the pipe layer shows recorded pipes only.",
    unavailable: "Road lines aren't answering right now. Try again in a minute.",
  }),
});

export const LIMITS = Object.freeze({
  perMinute: 30,            // lookups an account may make in a minute
  cacheMs: 30 * 60_000,
  cacheMax: 500,
  publicGapMs: 1000,        // both public servers: at most one request a second, app-wide
  publicQueueMs: 5000,
  publicPerDay: 2000,       // well under Overpass's "about 10000 requests per day"
  timeoutMs: 10_000,
  bodyMax: 8 * 1024 * 1024,
  bboxMaxDeg2: 0.2,         // a padded street-zoom view (zoom 13 on a wide screen), not a scrape
});

const isSet = (v) => v != null && String(v).trim() !== '';

/** A setting as a clean base (no trailing slash), or null when it is not a usable address. */
export function serviceBase(v) {
  if (!isSet(v)) return null;
  try {
    const u = new URL(String(v).trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.search || u.hash || u.username || u.password) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch { return null; }
}

/** → { mode: 'own' | 'public' | 'off', base } */
export function serviceMode(name, env = process.env) {
  const s = SERVICES[name];
  const base = serviceBase(env[s.setting]);
  if (base) return { mode: 'own', base };
  if (!isSet(env[s.setting]) && isDevelopment(env)) return { mode: 'public', base: s.publicBase };
  return { mode: 'off', base: null };
}

/** Said once at start: { errors, warnings }. Names settings, never values. */
export function osmServicesStartupProblems(env = process.env) {
  const errors = []; const warnings = [];
  for (const s of Object.values(SERVICES)) {
    if (!isSet(env[s.setting])) continue;
    const base = serviceBase(env[s.setting]);
    if (!base) errors.push(`${s.setting} must be an http:// or https:// address with no query`);
    else if (s.publicHosts.includes(new URL(base).hostname) && !isDevelopment(env)) {
      errors.push(`${s.setting} points at a public ${s.what} server whose policy forbids commercial use: outside development use our own (docs/core/map-tile-terms.md)`);
    }
  }
  return { errors, warnings };
}

// --- input -----------------------------------------------------------------------------
const NUM = /^-?\d{1,3}(?:\.\d{1,12})?$/;
const r5 = (n) => Math.round(n * 1e5) / 1e5;   // about a metre

/** "lat,lon" → { ok, lat, lon } */
export function checkLatLon(raw) {
  const parts = String(raw ?? '').split(',').map((s) => s.trim());
  if (parts.length !== 2 || !parts.every((p) => NUM.test(p))) return { ok: false };
  const [lat, lon] = parts.map(Number);
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return { ok: false };
  return { ok: true, lat: r5(lat), lon: r5(lon) };
}

/** "w,s,e,n" → { ok, bbox } | { ok: false, error } */
export function checkBbox(raw) {
  const parts = String(raw ?? '').split(',').map((s) => s.trim());
  if (parts.length !== 4 || !parts.every((p) => NUM.test(p))) return { ok: false, error: 'bad_bbox' };
  const [w, s, e, n] = parts.map(Number);
  if (!(w < e && s < n) || Math.abs(w) > 180 || Math.abs(e) > 180 || Math.abs(s) > 90 || Math.abs(n) > 90) return { ok: false, error: 'bad_bbox' };
  if ((e - w) * (n - s) > LIMITS.bboxMaxDeg2) return { ok: false, error: 'bbox_too_large' };
  return { ok: true, bbox: [w, s, e, n].map(r5) };
}

// --- the upstream calls -----------------------------------------------------------------
export function osrmUrl(base, from, to) {
  return `${base}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=true`;
}

const ROAD_KINDS = 'motorway|trunk|primary|secondary|tertiary|residential|unclassified|service|living_street';
export function overpassQuery([w, s, e, n]) {
  // Overpass bbox order: south,west,north,east
  return `[out:json][timeout:25];(way["highway"~"^(${ROAD_KINDS})$"](${s},${w},${n},${e}););out geom;`;
}

/** Only what the directions map draws. null when there is no route. */
export function trimRoute(body) {
  const route = body?.code === 'Ok' ? body.routes?.[0] : null;
  const coords = route?.geometry?.coordinates;
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const num = (v) => (Number.isFinite(v) ? v : null);
  return {
    coords: coords.filter((c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])).map((c) => [c[0], c[1]]),
    distance_m: num(route.distance),
    duration_s: num(route.duration),
    steps: (route.legs?.[0]?.steps ?? []).slice(0, 500).map((st) => ({
      type: typeof st?.maneuver?.type === 'string' ? st.maneuver.type.slice(0, 40) : 'continue',
      modifier: typeof st?.maneuver?.modifier === 'string' ? st.maneuver.modifier.slice(0, 40) : null,
      name: typeof st?.name === 'string' ? st.name.slice(0, 200) : '',
      distance_m: num(st?.distance) ?? 0,
    })),
  };
}

/** Only what the pipe layer draws. */
export function trimRoads(body) {
  return (Array.isArray(body?.elements) ? body.elements : [])
    .filter((el) => el?.type === 'way' && Array.isArray(el.geometry) && el.geometry.length >= 2)
    .map((el) => ({
      id: el.id,
      highway: typeof el.tags?.highway === 'string' ? el.tags.highway : 'residential',
      coords: el.geometry.filter((p) => Number.isFinite(p?.lon) && Number.isFinite(p?.lat)).map((p) => [p.lon, p.lat]),
    }));
}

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

/** One counter a day for the public servers. → () => boolean (false: today's ceiling reached) */
export function makeDailyCeiling({ max = LIMITS.publicPerDay, now = () => Date.now() } = {}) {
  let day = ''; let count = 0;
  return () => {
    const d = new Date(now()).toISOString().slice(0, 10);
    if (d !== day) { day = d; count = 0; }
    if (count >= max) return false;
    count += 1;
    return true;
  };
}

/**
 * One service with its cache, limits and clock passed in (tests) or taken from the process.
 * ask(tenantId, key, build) → { status, body }   build(base) → { url, init, trim }
 */
export function makeService(name, { env = process.env, fetchImpl = (...a) => fetch(...a), now = () => Date.now(), sleep } = {}) {
  const s = SERVICES[name];
  const cache = makeCache({ ttlMs: LIMITS.cacheMs, max: LIMITS.cacheMax, now });
  const limiter = makeLimiter({ perMinute: LIMITS.perMinute, now });
  const spacer = makeSpacer({ gapMs: LIMITS.publicGapMs, maxWaitMs: LIMITS.publicQueueMs, now, ...(sleep ? { sleep } : {}) });
  const ceiling = makeDailyCeiling({ now });

  async function ask(tenantId, key, build) {
    const cfg = serviceMode(name, env);
    if (cfg.mode === 'off') return { status: 503, body: { success: false, error: `${name}_unconfigured`, message: s.unconfigured } };
    const hit = cache.get(key);
    if (hit !== undefined) return { status: 200, body: { success: true, data: { ...hit, cached: true } } };
    const lim = limiter(String(tenantId));
    if (!lim.ok) return { status: 429, body: { success: false, error: `${name}_rate_limited`, retry_after: lim.retryAfter, message: 'Too many requests at once. Wait a moment and try again.' } };
    if (cfg.mode === 'public' && (!ceiling() || !(await spacer()))) {
      return { status: 429, body: { success: false, error: `${name}_busy`, retry_after: 2, message: 'Too many requests at once. Wait a moment and try again.' } };
    }
    const { url, init = {}, trim } = build(cfg.base);
    let data;
    try {
      const res = await fetchImpl(url, {
        ...init,
        headers: { accept: 'application/json', 'user-agent': cfg.mode === 'public' ? 'Report.Farm development' : 'Report.Farm', ...(init.headers ?? {}) },
        redirect: 'error',
        signal: AbortSignal.timeout(LIMITS.timeoutMs),
      });
      const text = await readCapped(res, LIMITS.bodyMax);
      // OSRM answers 400 with code NoRoute for points it cannot join: that is an answer.
      if (text == null || (!res.ok && !(name === 'osrm' && res.status === 400))) throw new Error(`answered ${res.status}${text == null ? ' (too large)' : ''}`);
      data = trim(JSON.parse(text));
    } catch (err) {
      console.warn(`[${name}] lookup failed:`, cfg.mode, err?.name === 'TimeoutError' ? 'timeout' : (err?.message ?? err));
      return { status: 502, body: { success: false, error: `${name}_unavailable`, message: s.unavailable } };
    }
    cache.set(key, data);
    return { status: 200, body: { success: true, data } };
  }
  return { ask, cache };
}

/** Driving route between two checked points. → { status, body } with data { route } (null: none) */
export function routeBetween(svc, tenantId, from, to) {
  return svc.ask(tenantId, `${from.lat},${from.lon};${to.lat},${to.lon}`, (base) => ({
    url: osrmUrl(base, from, to),
    trim: (j) => ({ route: trimRoute(j) }),
  }));
}

/** Road centre lines inside a checked box. → { status, body } with data { roads } */
export function roadsIn(svc, tenantId, bbox) {
  return svc.ask(tenantId, bbox.join(','), (base) => ({
    url: `${base}/interpreter`,
    init: { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ data: overpassQuery(bbox) }).toString() },
    trim: (j) => ({ roads: trimRoads(j) }),
  }));
}

let osrm; let overpass;

// --- handlers (dispatched from api/v1/index.mjs) ---------------------------------------------
export async function route(req, res, url) {
  const { requirePermission } = await import('../middleware/policy.mjs');
  if (!requirePermission(req, res, 'field.job.read')) return;
  const from = checkLatLon(url?.searchParams?.get('from'));
  const to = checkLatLon(url?.searchParams?.get('to'));
  if (!from.ok || !to.ok) return send(res, 400, { success: false, error: 'bad_point' });
  const r = await routeBetween((osrm ??= makeService('osrm')), req.tenant?.id ?? 'none', from, to);
  if (r.status === 429) res.setHeader?.('retry-after', String(r.body.retry_after));
  send(res, r.status, r.body);
}

export async function roads(req, res, url) {
  const { requireAnyRole } = await import('../middleware/auth.mjs');
  if (!requireAnyRole(req, res, 'ops:manage', 'ops.coordinator', 'dashboard:view', 'sales:manage')) return;
  const c = checkBbox(url?.searchParams?.get('bbox'));
  if (!c.ok) return send(res, 400, { success: false, error: c.error });
  const r = await roadsIn((overpass ??= makeService('overpass')), req.tenant?.id ?? 'none', c.bbox);
  if (r.status === 429) res.setHeader?.('retry-after', String(r.body.retry_after));
  send(res, r.status, r.body);
}
