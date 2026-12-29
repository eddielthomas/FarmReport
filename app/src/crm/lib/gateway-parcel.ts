// =============================================================================
// gateway-parcel.ts — FIND-MY-FARM parcel lookup client for the gateway relay.
// -----------------------------------------------------------------------------
// Wraps the app's /api/v1/farm/gw/parcel* byte-forwarding relay (which fronts the
// live gateway /api/farm/parcel* surface). Given a dropped pin (lat/lon) or a
// typed address, it resolves a clean, editable parcel boundary that BECOMES the
// farm twin geometry — the keystone onboarding step.
//
// Like gateway-signals.ts, the relay returns a graceful 503
// { error:'gateway_unconfigured' } whenever the gateway env
// (ALPHAGEO_GATEWAY_ORIGIN / ALPHAGEO_HARVEST_TOKEN) is unset — the current stub
// state. This module catches that and surfaces an honest `{ configured:false }`
// so the onboarding UI falls back to the manual import/paste path instead of
// throwing. All other errors propagate as ApiError.
// =============================================================================

import { apiGet, ApiError } from './api';
import { extractPolygonal } from '@crm/components/farm/BoundaryImport';
// Reuse the exact graceful-503 semantics + result union from gateway-signals so
// both gateway clients behave identically.
import { isUnconfigured, type GatewayResult } from './gateway-signals';
import { politeFetcher } from './nominatim-polite';

export type { GatewayResult } from './gateway-signals';

type Polygonal = GeoJSON.Polygon | GeoJSON.MultiPolygon;

// --- FIND-MY-FARM relay subpaths — the gateway HTTP surface is NOT yet finalized
// by the gateway agent. These are the FIXED app-side relay paths (mounted in
// api/v1/index.mjs under /farm/gw/*, which map through gateway.mjs to the gateway
// GET /api/farm/parcel and /api/farm/parcel-by-address). Change ONLY these two
// consts if the app relay is ever renamed.
const PARCEL_PATH = '/farm/gw/parcel';                       // ?lat=&lon=
const PARCEL_BY_ADDRESS_PATH = '/farm/gw/parcel-by-address'; // ?q=

/** A normalized parcel: an editable Polygon/MultiPolygon boundary plus optional
 *  address + area, ready to seed the farm twin geometry. */
export interface Parcel {
  /** GeoJSON Polygon or MultiPolygon — guaranteed valid (extractPolygonal). */
  boundary: Polygonal;
  /** Resolved postal/place address, if the gateway returned one. */
  address?: string;
  /** Parcel area in hectares, if the gateway returned one. */
  areaHa?: number;
  /** True when the boundary is a geocoder approximation (OSM fallback), not a
   *  cadastral parcel — the UI should prompt the operator to fine-tune it. */
  approximate?: boolean;
  /** Where the boundary came from: the AlphaGeo gateway, the OSM fallback, or a plain
   *  square around a dropped pin (no address lookup set up). */
  source?: 'gateway' | 'osm' | 'pin';
  /** True when the gateway's outline is its OpenStreetMap land-use suggestion, so the
   *  screen credits OpenStreetMap (source 'osm' always is). */
  osm?: boolean;
}

/** The gateway's gis_parcel envelope (GATEWAY_TO_REPORTFARM_RESPONSE.md §B1).
 *  A parcel Feature + a twinSeed when found; honest nulls under `nocoverage`.
 *  We also accept a couple of legacy aliases so an older gateway still parses. */
interface RawParcel {
  ok?: boolean;
  source?: string | null;            // 'cadastral' (T2) | 'osm_landuse' (T3) | 'nocoverage'
  tier?: string | null;
  area_ha?: number | string | null;
  parcel?: { geometry?: unknown; properties?: { area_ha?: number | string | null } } | null;
  twinSeed?: { geom?: unknown; config?: { address?: string | null; area_ha?: number | string | null } } | null;
  addressAtPoint?: { address?: string | null } | null;
  // legacy aliases (pre-gis_parcel gateway)
  boundary?: unknown;
  geometry?: unknown;
  address?: string | null;
  areaHa?: number | string | null;
  [k: string]: unknown;
}

function num(v: unknown): number | undefined {
  if (v == null || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** Reduce a raw gis/parcel response to a normalized Parcel, or null when it
 *  carries no usable polygon (source=nocoverage) so the caller falls back to OSM.
 *  Per the gateway's tier discipline: only a `cadastral` boundary is authoritative;
 *  `osm_landuse` is a T3 suggestion → flagged approximate for the user to refine. */
function normalizeParcel(raw: RawParcel | null | undefined): Parcel | null {
  if (!raw || typeof raw !== 'object') return null;
  const boundary = extractPolygonal(
    raw.parcel?.geometry ?? raw.twinSeed?.geom ?? raw.boundary ?? raw.geometry,
  );
  if (!boundary) return null; // nocoverage / no polygon → caller uses OSM fallback
  const gwSource = str(raw.source);
  const address = str(raw.addressAtPoint?.address) ?? str(raw.twinSeed?.config?.address) ?? str(raw.address);
  const areaHa = num(raw.area_ha ?? raw.parcel?.properties?.area_ha ?? raw.twinSeed?.config?.area_ha ?? raw.areaHa);
  const approximate = gwSource !== 'cadastral'; // cadastral T2 = exact; else T3 suggestion
  return { boundary, address, areaHa, approximate, source: 'gateway', osm: gwSource === 'osm_landuse' };
}

// ---------------------------------------------------------------------------
// OSM (Nominatim) fallback — used when the AlphaGeo gateway has no outline, so
// find-my-farm still locates the farm and drops an EDITABLE approximate
// boundary the operator then refines. Cadastral parcels come from the gateway;
// this is a best-effort geolocation, always flagged `approximate`.
// The browser never calls a Nominatim server itself: it asks our API
// (/farm/geo/search, /farm/geo/reverse; api/v1/farm/geocoder.mjs), which asks the
// Nominatim server we run. The visitor's address and IP stay with us.
// ---------------------------------------------------------------------------

const GEO_SEARCH_PATH = '/farm/geo/search';   // ?q=
const GEO_REVERSE_PATH = '/farm/geo/reverse'; // ?lat=&lon=
// A rectangle bigger than this (deg) is a place/city bbox, not a parcel — we
// substitute a sensible starting field square instead of a huge box.
const MAX_BBOX_DEG = 0.05;
const DEFAULT_FIELD_DEG = 0.0035; // ~380 m half-extent → a plausible field to edit.

function rectBoundary(w: number, s: number, e: number, n: number): GeoJSON.Polygon {
  return { type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] };
}

/** A field square around a dropped pin, to refine by hand (no geocoder data in it). */
function pinSquare(lat: number, lon: number): Parcel {
  const d = DEFAULT_FIELD_DEG;
  return { boundary: rectBoundary(lon - d, lat - d, lon + d, lat + d), approximate: true, source: 'pin' };
}

/** Turn a Nominatim result into an approximate, editable Parcel. */
function osmToParcel(r: {
  geojson?: unknown; boundingbox?: string[]; lat?: string; lon?: string; display_name?: string;
} | null): Parcel | null {
  if (!r) return null;
  const address = typeof r.display_name === 'string' ? r.display_name : undefined;
  // 1) Real polygon geometry (named features) — best case.
  const poly = extractPolygonal(r.geojson);
  if (poly) return { boundary: poly, address, approximate: true, source: 'osm' };
  // 2) A reasonably-sized bounding box → use it as the starting rectangle.
  const lat = Number(r.lat), lon = Number(r.lon);
  const bb = r.boundingbox?.map(Number);
  if (bb && bb.length === 4 && bb.every(Number.isFinite)) {
    const [s, n, w, e] = bb; // Nominatim order: [south, north, west, east]
    if (Math.abs(n - s) <= MAX_BBOX_DEG && Math.abs(e - w) <= MAX_BBOX_DEG) {
      return { boundary: rectBoundary(w, s, e, n), address, approximate: true, source: 'osm' };
    }
  }
  // 3) Point only (or oversized bbox) → a default field square to refine.
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    const d = DEFAULT_FIELD_DEG;
    return { boundary: rectBoundary(lon - d, lat - d, lon + d, lat + d), address, approximate: true, source: 'osm' };
  }
  return null;
}

type OsmRow = Parameters<typeof osmToParcel>[0];
/** One answer from our address lookup. `off`: the server has no geocoder set up. */
interface GeoAnswer { ok: boolean; off: boolean; place: OsmRow }

/** True when our API says address lookup is not set up on this server (503 geocoder_unconfigured). */
export function isGeocoderOff(err: unknown): boolean {
  return err instanceof ApiError && err.status === 503 && /geocoder_unconfigured/.test(err.message);
}

// The server keeps the limits (per account, and one a second app-wide when it uses the
// public server); here the same lookup is answered from a cache and clicks are spaced.
const geoGet = politeFetcher(async (path: string): Promise<GeoAnswer> => {
  try {
    const r = await apiGet<{ place?: OsmRow }>(path);
    return { ok: true, off: false, place: r?.place ?? null };
  } catch (err) {
    if (isGeocoderOff(err)) return { ok: false, off: true, place: null };
    throw err;
  }
}, { keep: (r) => r.ok, minGapMs: 500 });

async function osmSearch(q: string): Promise<{ off: boolean; parcel: Parcel | null }> {
  const res = await geoGet(`${GEO_SEARCH_PATH}?${new URLSearchParams({ q }).toString()}`);
  return { off: res.off, parcel: res.ok ? osmToParcel(res.place) : null };
}

async function osmReverse(lat: number, lon: number): Promise<Parcel> {
  const res = await geoGet(`${GEO_REVERSE_PATH}?${new URLSearchParams({ lat: String(lat), lon: String(lon) }).toString()}`);
  // Reverse geocode returns the enclosing feature's polygon; if it's oversized,
  // osmToParcel falls back to a field square centered on the requested pin. With no
  // geocoder set up the pin still works: a plain square to trace from. A pin outside the
  // account's area is not looked up at all (the address rule, api/v1/farm/account-area.mjs),
  // and nothing found is nothing from OpenStreetMap: both are the same plain square.
  if (!res.ok || !res.place) return pinSquare(lat, lon);
  return osmToParcel(res.place) ?? pinSquare(lat, lon);
}

/**
 * GET /farm/gw/parcel?lat&lon — resolve an editable parcel boundary from a
 * dropped pin. Returns { configured:false } when the gateway env is unset, and
 * { configured:true, parcel:null } when the gateway ran but found no parcel.
 */
export async function findParcelByPoint(
  lat: number,
  lon: number,
): Promise<GatewayResult<{ parcel: Parcel | null }>> {
  const qs = new URLSearchParams({ lat: String(lat), lon: String(lon) });
  // 1) Try the cadastral gateway. A usable parcel wins outright.
  try {
    const parcel = normalizeParcel(await apiGet<RawParcel>(`${PARCEL_PATH}?${qs.toString()}`));
    if (parcel) return { configured: true, parcel };
  } catch (err) {
    // Any gateway miss (unconfigured 503, not_found 404, error) falls through to
    // the OSM fallback below — find-my-farm never hard-fails on the gateway.
    if (!isUnconfigured(err)) console.warn('[find-my-farm] gateway parcel lookup failed, using OSM', err);
  }
  // 2) Our address lookup → approximate, editable boundary. If it is not set up, or
  //    fails, the pin still gives a square to trace from.
  try { return { configured: true, parcel: await osmReverse(lat, lon) }; }
  catch (err) {
    console.warn('[find-my-farm] address lookup at the pin failed, using a square', err);
    return { configured: true, parcel: pinSquare(lat, lon) };
  }
}

/**
 * GET /farm/gw/parcel-by-address?q — resolve an editable parcel boundary from a
 * typed address. Same result contract as findParcelByPoint.
 */
export async function findParcelByAddress(
  q: string,
): Promise<GatewayResult<{ parcel: Parcel | null; addressLookupOff?: boolean }>> {
  const qs = new URLSearchParams({ q });
  // 1) Try the cadastral gateway. A usable parcel wins outright.
  try {
    const parcel = normalizeParcel(await apiGet<RawParcel>(`${PARCEL_BY_ADDRESS_PATH}?${qs.toString()}`));
    if (parcel) return { configured: true, parcel };
  } catch (err) {
    if (!isUnconfigured(err)) console.warn('[find-my-farm] gateway address lookup failed, using OSM', err);
  }
  // 2) Our address lookup → approximate, editable boundary. Not set up on this server:
  //    say so (addressLookupOff); the pin and drawing still work. Other failures throw,
  //    and the screen says "didn't work this time".
  const found = await osmSearch(q);
  return found.off ? { configured: true, parcel: null, addressLookupOff: true } : { configured: true, parcel: found.parcel };
}

/** Re-export ApiError so callers can narrow on it without a second import. */
export { ApiError };
