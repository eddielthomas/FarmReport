// =============================================================================
// farm/account-area.mjs — the area an account is set up for, and the address rule.
// -----------------------------------------------------------------------------
// The owner's rule (2026-12-29): "For farming, address data only inside the area the
// user sets up the account for; none outside it."
//
// The account's area, in code: the land the account has put into Report.Farm, read
// as the signed-in person (withTenantConn, so row-level security applies and someone
// limited to one supplier gets only that supplier's land):
//   - each farm's outline (farm.farm_profile.boundaries), or its scan box (aoi_*) when
//     it has no outline yet;
//   - each parcel and each zone (farm.parcel.geom, farm.zone.geom);
//   - each sourcing region the account has drawn (farm.sourcing_region.geom).
// No margin: a point on the edge counts, a point a metre outside does not. Signing up
// records no area (no country, state or plan region), so a new account has none until
// its first farm is saved: `known` is then false and every point is outside.
//
// How the lookups use it (farm/geocoder.mjs, farm/gateway.mjs):
//   - an address lookup at a point (reverse) is not even sent unless the point is inside;
//     its answer is dropped unless the place it names is inside too;
//   - an address search (forward), which sets up a farm, still answers with where the
//     place is (point, box or outline); its address text only when that place is inside;
//   - a parcel lookup keeps the parcel's outline; every address field in the answer is
//     removed unless the point (or the parcel, for a search) is inside.
// Notes: docs/core/privacy-draft.md ("Addresses: only inside the account's area").
// =============================================================================

// The database is loaded on first use, so the pure rules below load without one (unit tests).
// Keys that carry an address, at any depth of a lookup's answer. Lower-cased before the
// test. "addr" covers address, addressAtPoint, site_addr, ADDR_LINE; prop_ is FEMA's
// PROP_ADDR, PROP_CITY, PROP_ZIP, PROP_ST; display_name is Nominatim's full address.
export const ADDRESS_KEY = /addr|street|situs|postcode|postal|zipcode|^zip$|^zip_|housenumber|house_number|house_no|display_name|^prop_/;

/** A copy of `v` with every address-carrying key removed, at any depth. */
export function withoutAddresses(v, depth = 0) {
  if (depth > 40) return null;
  if (Array.isArray(v)) return v.map((x) => withoutAddresses(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    if (ADDRESS_KEY.test(k.toLowerCase())) continue;
    out[k] = withoutAddresses(x, depth + 1);
  }
  return out;
}

/** True when `v` holds an address-carrying key anywhere (tests and checks). */
export function hasAddress(v, depth = 0) {
  if (depth > 40 || !v || typeof v !== 'object') return false;
  if (Array.isArray(v)) return v.some((x) => hasAddress(x, depth + 1));
  return Object.entries(v).some(([k, x]) => ADDRESS_KEY.test(k.toLowerCase()) || hasAddress(x, depth + 1));
}

const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** The middle of a GeoJSON geometry's box → { lat, lon }, or null when it has no usable corners. */
export function middleOf(geom) {
  let w = Infinity; let s = Infinity; let e = -Infinity; let n = -Infinity; let seen = 0;
  const walk = (c, depth) => {
    if (depth > 8 || !Array.isArray(c)) return;
    if (c.length >= 2 && finite(c[0]) && finite(c[1])) {
      if (Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) return;
      w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]); seen++;
      return;
    }
    for (const x of c) walk(x, depth + 1);
  };
  if (geom && typeof geom === 'object') walk(geom.coordinates, 0);
  return seen ? { lat: (s + n) / 2, lon: (w + e) / 2 } : null;
}

/** A Nominatim place's own point ({ lat, lon } strings) → { lat, lon } numbers, or null. */
export function placePoint(place) {
  const lat = Number(place?.lat); const lon = Number(place?.lon);
  if (place?.lat == null || place?.lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return middleOf(place?.geojson);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

const AREA_SQL = `
  WITH p AS (SELECT ST_SetSRID(ST_MakePoint($2::float8, $1::float8), 4326)::geography AS g)
  SELECT
    (EXISTS (SELECT 1 FROM farm.farm_profile f, p WHERE f.tenant_id = $3 AND f.boundaries IS NOT NULL AND ST_Covers(f.boundaries, p.g))
     OR EXISTS (SELECT 1 FROM farm.farm_profile f, p WHERE f.tenant_id = $3 AND f.boundaries IS NULL
                  AND f.aoi_west IS NOT NULL AND f.aoi_south IS NOT NULL AND f.aoi_east IS NOT NULL AND f.aoi_north IS NOT NULL
                  AND ST_Covers(ST_MakeEnvelope(f.aoi_west, f.aoi_south, f.aoi_east, f.aoi_north, 4326)::geography, p.g))
     OR EXISTS (SELECT 1 FROM farm.parcel x, p WHERE x.tenant_id = $3 AND ST_Covers(x.geom, p.g))
     OR EXISTS (SELECT 1 FROM farm.zone z, p WHERE z.tenant_id = $3 AND ST_Covers(z.geom, p.g))
     OR EXISTS (SELECT 1 FROM farm.sourcing_region r, p WHERE r.tenant_id = $3 AND r.geom IS NOT NULL AND ST_Covers(r.geom, p.g))) AS inside,
    (EXISTS (SELECT 1 FROM farm.farm_profile f WHERE f.tenant_id = $3 AND (f.boundaries IS NOT NULL OR f.aoi_west IS NOT NULL))
     OR EXISTS (SELECT 1 FROM farm.parcel x WHERE x.tenant_id = $3)
     OR EXISTS (SELECT 1 FROM farm.zone z WHERE z.tenant_id = $3)
     OR EXISTS (SELECT 1 FROM farm.sourcing_region r WHERE r.tenant_id = $3 AND r.geom IS NOT NULL)) AS known`;

/**
 * Is (lat, lon) inside the signed-in person's account area?
 * → { inside, known }. known: false when the account has no land yet. Without a customer,
 * or when the point is not a point, the answer is outside. A database failure throws.
 */
export async function pointInAccountArea(req, lat, lon) {
  if (!finite(lat) || !finite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return { inside: false, known: false };
  if (!req?.tenant?.id) return { inside: false, known: false };
  const { withTenantConn } = await import('../db/pool.mjs');
  const row = await withTenantConn(req, async (client) => (await client.query(AREA_SQL, [lat, lon, req.tenant.id])).rows[0]);
  return { inside: row?.inside === true, known: row?.known === true };
}
