// =============================================================================
// structures/rules.mjs: the decisions, with no database and no network.
// -----------------------------------------------------------------------------
// What the maps sent is checked and cut down here before it is kept, and what is kept is
// turned into the page's answer here. Nothing is filled in: a size the map does not give
// stays null, and a part we could not read says so.
// Tests: tests/unit/structures.test.mjs. Notes: docs/features/structures.md
// =============================================================================

// Starting values, our own choices (docs/features/structures.md):
// Buildings come from our own table, so their limit is ours to set: measured 2026-12-29 in
// farm_demo_test, a 260,000-acre outline in rural Texas read in 0.5 s cold and the 68,000-acre
// Ames demo (21,000 buildings) in 0.4 s (docs/features/structures.md). Larger: refused, not cut short.
export const MAX_ACRES = 250_000;
// Ponds still ask USGS, an outside service: a larger outline is not asked about, and the
// panel says so, while its buildings are still listed.
export const PONDS_MAX_ACRES = 20_000;
export const MAX_SPAN_DEG = 0.37;  // the same ceiling on the box as the water map uses
export const LISTED = 100;         // buildings and ponds listed by name and size, largest first; all are counted
export const OLD_DAYS = 200;       // we look again every 180 days; older than this means looking again failed
export const FEMA_MIN_SQFT = 450;  // the map's own limit: it holds structures larger than 450 sq ft
export const MAX_SQFT = 5_000_000; // a footprint larger than this (about 115 acres) is not believed: kept as no size
export const US_SHARE_MIN = 0.5;   // less of the outline than this in US counties: treated as outside the United States
export const US_SHARE_FULL = 0.9;  // less than this: listed, with a note that part of the farm is outside the US
export const MAX_POSITIONS = 500_000;   // map outlines larger than this in one answer are refused, not read
const FIRST_DAY = Date.parse('1990-01-01T00:00:00Z');   // a map date before this is not believed

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const text = (v, max = 80) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const day = (ms, now = Date.now()) => (isNum(ms) && ms >= FIRST_DAY && ms <= now + 86_400_000 ? new Date(ms).toISOString().slice(0, 10) : null);

// Generous boxes around the United States and the places its surveys cover, as
// [west, south, east, north]. Only a first, free check: the boxes also take in parts of Canada
// and Mexico, so a farm inside one is then checked against NOAA's map of US counties
// (usShare below) before either map is asked, and "none on the map" is said only for US land.
export const US_BOXES = [
  [-125.5, 24, -66.5, 49.5],     // the lower 48 states
  [-180, 51, -129.5, 72],        // Alaska
  [172, 51, 180, 53.5],          // the western Aleutians
  [-161, 18.5, -154, 22.5],      // Hawaii
  [-68, 17.5, -64.5, 18.7],      // Puerto Rico and the US Virgin Islands
  [144.5, 13, 146.3, 20.8],      // Guam and the Northern Mariana Islands
  [-171.2, -14.7, -168, -11],    // American Samoa
];
export const inUS = (lat, lon) => isNum(lat) && isNum(lon) && US_BOXES.some(([w, s, e, n]) => lon >= w && lon <= e && lat >= s && lat <= n);

// The box sent instead of the outline: its bounds rounded outward to 3 decimals (about 100 m),
// so the exact outline cannot be read back from it. → [w, s, e, n] or null when unusable.
export function boxAround({ west, south, east, north } = {}) {
  if (![west, south, east, north].every(isNum) || west > east || south > north) return null;
  if (east - west > MAX_SPAN_DEG || north - south > MAX_SPAN_DEG) return null;
  const down = (v) => Math.floor(v * 1000 - 1e-9) / 1000;
  const up = (v) => Math.ceil(v * 1000 + 1e-9) / 1000;
  const b = [down(west), down(south), up(east), up(north)];
  return b[0] >= -180 && b[2] <= 180 && b[1] >= -90 && b[3] <= 90 ? b : null;
}

// --- buildings (FEMA USA Structures) -------------------------------------------------
// A map row → { kind, use, sqft, imaged, lat, lon }, or null when it cannot be placed.
// `sqft` is FEMA's own footprint area; we never work one out ourselves.
export function cleanBuilding(a) {
  if (!a || typeof a !== 'object') return null;
  const lat = a.LATITUDE; const lon = a.LONGITUDE;
  if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const sqft = isNum(a.SQFEET) && a.SQFEET > 0 && a.SQFEET <= MAX_SQFT ? Math.round(a.SQFEET) : null;
  const kind = text(a.OCC_CLS, 40);
  return {
    kind: kind && !/^unclassified$/i.test(kind) ? kind : null,
    use: text(a.PRIM_OCC, 60),
    sqft,
    imaged: day(a.IMAGE_DATE),
    lat, lon,
  };
}

// → { placed: [cleaned], unplaced: n }, or null when the answer is not a list at all.
export function cleanBuildings(rows) {
  if (!Array.isArray(rows)) return null;
  const placed = []; let unplaced = 0;
  for (const r of rows) {
    const b = cleanBuilding(r?.attributes ?? r);
    if (b) placed.push(b); else unplaced++;
  }
  return { placed, unplaced };
}

const bySize = (a, b) => (b.sqft ?? -1) - (a.sqft ?? -1) || String(a.kind ?? '').localeCompare(String(b.kind ?? ''));

// The buildings whose middle lies inside the outline → what is kept.
// `unplaced` are rows the map sent without a position: counted and said, never guessed.
export function summarizeBuildings(inside, unplaced = 0) {
  const known = inside.filter((b) => b.sqft !== null);
  const kinds = new Map();
  for (const b of inside) {
    const k = b.kind ?? null;
    const e = kinds.get(k) ?? { kind: k, count: 0, sqft: 0, unsized: 0 };
    e.count++; if (b.sqft === null) e.unsized++; else e.sqft += b.sqft;
    kinds.set(k, e);
  }
  const dates = inside.map((b) => b.imaged).filter(Boolean).sort();
  return {
    count: inside.length,
    total_sqft: known.length ? known.reduce((s, b) => s + b.sqft, 0) : null,
    unsized: inside.length - known.length,
    unplaced,
    by_kind: [...kinds.values()].map((e) => ({ kind: e.kind, count: e.count, sqft: e.count > e.unsized ? e.sqft : null, unsized: e.unsized }))
      .sort((a, b) => (a.kind === null) - (b.kind === null) || b.count - a.count || String(a.kind).localeCompare(String(b.kind))),   // unknown kind last
    largest: [...inside].sort(bySize).slice(0, LISTED).map(({ kind, use, sqft, imaged }) => ({ kind, use, sqft, imaged })),
    imaged_from: dates[0] ?? null,
    imaged_to: dates.at(-1) ?? null,
  };
}

// --- ponds (USGS 3D Hydrography Program, water bodies) ------------------------------
// USGS labels reservoirs and farm ponds "Lake". Rivers, canals and the sea are not ponds.
export const isPond = (label) => typeof label === 'string' && /^(lake|pond|lake\/pond|reservoir)$/i.test(label.trim());

// A GeoJSON polygon we can measure → how many positions it has; anything else → null.
// Every position a pair of finite numbers on the globe, every ring closed-sized (4 or more).
const position = (p) => Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const rings = (rs) => (Array.isArray(rs) && rs.length && rs.every((r) => Array.isArray(r) && r.length >= 4 && r.every(position))
  ? rs.reduce((n, r) => n + r.length, 0) : null);
export function polygonSize(g) {
  if (!g || typeof g !== 'object' || !Array.isArray(g.coordinates)) return null;
  if (g.type === 'Polygon') return rings(g.coordinates);
  if (g.type !== 'MultiPolygon' || !g.coordinates.length) return null;
  let n = 0;
  for (const p of g.coordinates) { const k = rings(p); if (k === null) return null; n += k; }
  return n;
}

// GeoJSON features → { ponds: [{ type, name, mapped, geometry }], unreadable: n }, or null when
// the answer is not a list or is too large to measure. A pond whose outline is broken is
// counted as unreadable and said on the page, never dropped without a word.
export function cleanPonds(features, now = Date.now()) {
  if (!Array.isArray(features)) return null;
  const ponds = []; let unreadable = 0; let positions = 0;
  for (const f of features) {
    if (!isPond(f?.properties?.featuretypelabel)) continue;
    const n = polygonSize(f.geometry);
    if (n === null) { unreadable++; continue; }
    positions += n;
    if (positions > MAX_POSITIONS) return null;
    ponds.push({ type: f.properties.featuretypelabel.trim(), name: text(f.properties.gnisidlabel), mapped: day(f.properties.featuredate, now), geometry: f.geometry });
  }
  return { ponds, unreadable };
}

// --- is it in the United States (NOAA's county map) -----------------------------------
// County features → their outlines, or null when any is broken or the answer is too large:
// a share worked out from part of the counties could call US land foreign, or the reverse.
export function cleanPlaces(features) {
  if (!Array.isArray(features)) return null;
  let positions = 0;
  for (const f of features) {
    const n = polygonSize(f?.geometry);
    if (n === null) return null;
    positions += n;
    if (positions > MAX_POSITIONS) return null;
  }
  return features.map((f) => f.geometry);
}
// A county feature's state → its USPS code ('IA'), or null when it has none we can read.
export const placeState = (f) => {
  const s = f?.properties?.state;
  return typeof s === 'string' && /^[A-Z]{2}$/.test(s.trim()) ? s.trim() : null;
};
// The states the outline lies in, as PostGIS listed them → sorted codes, or null when any
// county touching the outline had no state: buildings read from part of the states are no answer.
export function outlineStates(list) {
  if (!Array.isArray(list)) return null;
  if (list.some((s) => typeof s !== 'string' || !/^[A-Z]{2}$/.test(s))) return null;
  return [...new Set(list)].sort();
}
// The share of the outline inside US counties, as PostGIS measured it → a number from 0 to 1, or null.
export const usShare = (v) => (isNum(v) ? Math.min(1, Math.max(0, v)) : null);

const ac = (v) => (isNum(v) ? Math.round(v * 100) / 100 : null);
// Ponds measured against the outline ([{ name, mapped, acres, acres_inside }]) → what is kept.
// `unreadable`: ponds the map sent with an outline we could not measure; counted and said.
export function summarizePonds(measured, unreadable = 0) {
  const inside = measured.filter((p) => isNum(p.acres_inside) && p.acres_inside > 0);
  const list = inside.map((p) => ({ name: p.name ?? null, mapped: p.mapped ?? null, acres: ac(p.acres), acres_inside: ac(p.acres_inside), crosses_edge: isNum(p.acres) && p.acres - p.acres_inside > 0.01 }))
    .sort((a, b) => b.acres_inside - a.acres_inside || (a.name === null) - (b.name === null) || String(a.name).localeCompare(String(b.name)));
  return {
    count: list.length,
    acres_inside: list.length ? ac(list.reduce((s, p) => s + p.acres_inside, 0)) : 0,
    largest: list.slice(0, LISTED),
    unreadable,
  };
}

// USPS code → the state's name, for the page's words. The same list as the loader's
// (scripts/data/fema-structures.mjs STATES; a unit test keeps them equal).
export const STATE_NAMES = Object.freeze({
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  AS: 'American Samoa', GU: 'Guam', MP: 'Northern Mariana Islands', PR: 'Puerto Rico', VI: 'Virgin Islands',
});
const named = (codes) => (Array.isArray(codes) ? codes.filter((s) => typeof s === 'string').map((s) => ({ state: s, name: STATE_NAMES[s] ?? s })) : []);

// --- the page's answer --------------------------------------------------------------
// A stored part is { data, at } | { none: why, at } | { failed: true } | null (not looked up yet).
// For buildings, { none: 'not_loaded', missing, loaded, at }: a state the outline lies in has no
// FEMA file loaded yet, so nothing is counted, not even the loaded states' part.
// `failing` is true when the last look failed and an older answer is still shown.
export function partView(p, failing, now = Date.now()) {
  if (!p) return { status: 'pending' };
  if (p.none === 'not_loaded') return { status: 'not_loaded', missing: named(p.missing), loaded: named(p.loaded) };
  if (p.none === 'too_large') return { status: 'none', why: 'too_large', max_acres: PONDS_MAX_ACRES };
  if (p.none) return { status: 'none', why: p.none };
  if (!p.data) return { status: 'failed' };
  const age = Date.parse(p.at);
  const old = !Number.isFinite(age) || now - age > OLD_DAYS * 86_400_000;
  return { status: old ? 'old' : 'ok', at: p.at ?? null, retrying: !!failing, ...p.data };
}

// What the page always says is not here: we have no honest source for these.
export const MISSING = [
  { what: 'field_edges', why: 'No free public map draws field edges for us to read, and drawing them from images is not something we do here.' },
  { what: 'tunnels', why: 'Hoop houses, high tunnels and greenhouses are not on any free public map. Some greenhouses may appear among the buildings.' },
  { what: 'small_buildings', why: `Buildings of ${FEMA_MIN_SQFT} sq ft or less are not on FEMA's map.` },
  { what: 'wetlands', why: 'Marshes, rivers and canals are not listed as ponds.' },
];

// FEMA's official list of the state downloads (docs/core/data-credits.md, decision 5).
export const FEMA_DOWNLOAD_PAGE = 'https://gis-fema.hub.arcgis.com/pages/usa-structures-data';
export const SOURCES = [
  // The name holds the dataset's Credits field word for word, which its CC BY 4.0 licence points
  // to ("See Credits ... for Attribution"). Read 2026-12-28; docs/core/data-credits.md. We copy
  // FEMA's own state files (no longer Esri's service); the link is FEMA's download page, and the
  // panel's "Filtered to your farm's outline, counted and summarized" line is the change notice.
  { part: 'buildings', name: 'USA Structures, by Oak Ridge National Laboratory (ORNL); Federal Emergency Management Agency (FEMA) Geospatial Response Office', licence: 'CC BY 4.0', licence_url: 'https://creativecommons.org/licenses/by/4.0/', url: FEMA_DOWNLOAD_PAGE },
  { part: 'ponds', name: 'USGS 3D Hydrography Program (3DHP), water bodies', licence: 'Public domain (U.S. Government)', licence_url: null, url: 'https://www.usgs.gov/3d-hydrography-program' },
  { part: 'place', name: 'NOAA National Weather Service county borders', licence: 'Public domain (U.S. Government)', licence_url: null, url: 'https://www.weather.gov/disclaimer' },
];
export const SPAN_MILES = 20;   // MAX_SPAN_DEG in words, roughly: 0.37° is 25 miles north to south, 19 east to west in Iowa


// stored: the farm_structures row or null; farm: { lat, lon, acres, shape, fits } where shape is
// the outline's fingerprint (null when the farm has no outline yet) and fits is false when the
// outline is spread wider than one box we may ask about (boxAround gave null).
export function view(farm, stored, now = Date.now()) {
  const base = { missing: MISSING, sources: SOURCES };
  if (!farm.shape) return { status: 'no_outline', ...base };
  if (!inUS(farm.lat, farm.lon)) return { status: 'outside_us', ...base };
  if (isNum(farm.acres) && farm.acres > MAX_ACRES) return { status: 'too_large', max_acres: MAX_ACRES, ...base };
  if (farm.fits === false) return { status: 'too_spread_out', max_miles: SPAN_MILES, ...base };
  const same = !!stored && stored.shape === farm.shape;   // never one outline's facts under another
  const share = same ? usShare(stored.us_share) : null;
  const err = String(stored?.error ?? '');
  if (share !== null && share < US_SHARE_MIN) return { status: 'outside_us', ...base };
  if (same && share === null && /(^|; )place:/.test(err)) return { status: 'place_failed', ...base };
  // Nothing is shown until we know the outline is US land: an empty answer elsewhere is no fact.
  const known = share !== null;
  const parts = {
    buildings: partView(known ? stored.buildings : null, known && /(^|; )buildings:/.test(err), now),
    ponds: partView(known ? stored.ponds : null, known && /(^|; )ponds:/.test(err), now),
  };
  const pending = Object.values(parts).every((p) => p.status === 'pending');
  return {
    status: pending ? 'pending' : 'ok',
    acres: isNum(farm.acres) ? Math.round(farm.acres) : null,
    us_share: share !== null && share < US_SHARE_FULL ? Math.round(share * 100) / 100 : null,
    ...parts, ...base,
  };
}
