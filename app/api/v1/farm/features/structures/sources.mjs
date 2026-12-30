// =============================================================================
// structures/sources.mjs: where the buildings and ponds come from.
// -----------------------------------------------------------------------------
//   buildings(c, box, states)  FEMA USA Structures (with ORNL), from our own copy of FEMA's
//                   state files (platform.fema_structure, loaded by
//                   scripts/data/load-fema-structures.mjs): every building in the box, as its
//                   size, kind and middle. No outside call. A state whose file is not loaded
//                   is "not read", never "none on the map".
//   ponds(box)      USGS 3D Hydrography Program, water bodies (layer 60): every one in the box
//   places(box)     NOAA National Weather Service county borders: the US counties in the box,
//                   asked first, so a farm in Canada or Mexico is never told "none on the map"
//
// What leaves us: a box around the farm, rounded outward to about 100 m, to USGS and NOAA.
// Never the outline, a name, an id or anything else about the customer. We identify as
// ReportFarm. Each base address comes from an environment variable, so tests use stand-ins
// and a source can be swapped. Terms are quoted in docs/features/structures.md.
// =============================================================================

const AGENT = 'ReportFarm';
const TIMEOUT_MS = 60_000;   // a cold box can take close to a minute on these map services
const PAGES = 5;             // 2,000 a page; a farm needing more is refused, not cut short
// Buildings read from our table for one farm's box. More is refused, not cut short. Measured
// 2026-12-29: the Ames demo's box holds 21,497 (0.4 s cold); 271,000 in a box over Austin took
// 7 s and 400 MB, which is a city, not a farm. 50,000 is over twice the busiest real farm.
export const MAX_BUILDINGS = 50_000;
const trim = (s) => s.replace(/\/+$/, '');
const usgs = () => trim(process.env.STRUCTURES_WATER_URL ?? 'https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer/60');
const noaa = () => trim(process.env.STRUCTURES_PLACES_URL
  ?? 'https://mapservices.weather.noaa.gov/static/rest/services/nws_reference_maps/nws_reference_map/MapServer/2');
export const MAX_BYTES = 20 * 1024 * 1024;   // one page larger than this is refused, not read

export class TooMany extends Error {}

// The body as JSON, read no further than `max` bytes: a broken or hijacked service cannot fill memory.
export async function readCapped(r, max = MAX_BYTES, what = 'the map') {
  if (Number(r.headers.get('content-length')) > max) { await r.body?.cancel(); throw new Error(`${what} sent too much`); }
  const chunks = []; let size = 0;
  const reader = r.body?.getReader();
  for (;;) {
    const { done, value } = reader ? await reader.read() : { done: true };
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel().catch(() => {}); throw new Error(`${what} sent too much`); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error(`${what} sent something that is not JSON`); }
}

async function mapQuery(url, params, what) {
  const r = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': AGENT, accept: 'application/json' },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!r.ok) { await r.body?.cancel().catch(() => {}); throw new Error(`${what} answered ${r.status}`); }
  const body = await readCapped(r, MAX_BYTES, what);
  if (body?.error) throw new Error(`${what} reported an error`);   // map services fail inside a 200
  if (!Array.isArray(body?.features)) throw new Error(`${what} sent no list`);
  return body;
}

async function inBox(url, box, params, what) {
  const out = [];
  for (let page = 0; page < PAGES; page++) {
    const body = await mapQuery(url, {
      where: '1=1', geometry: box.map((v) => v.toFixed(3)).join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', orderByFields: 'OBJECTID', resultOffset: String(out.length), ...params,
    }, what);
    out.push(...body.features);
    if (!(body.exceededTransferLimit || body.properties?.exceededTransferLimit) || !body.features.length) return out;
  }
  throw new TooMany(`${what} has more than we read for one farm`);
}

// --- buildings: our copy of FEMA's state files ------------------------------------------
// `missing`: the states with no file loaded; `loaded`: the farm's other states. Both empty
// when the farm's states are not known at all (that is a failure, not "not loaded").
export class NotLoaded extends Error {
  constructor(message, missing = [], loaded = []) { super(message); this.missing = missing; this.loaded = loaded; }
}

const EDITIONS_SQL = `SELECT state, to_char(edition, 'YYYY-MM-DD') AS edition FROM platform.fema_structure_edition WHERE state = ANY($1::bpchar[]) ORDER BY state`;
// The same row shape the Esri map sent, so rules.cleanBuildings reads both. IMAGE_DATE in
// milliseconds, as the map gave it.
const BUILDINGS_SQL = `
  WITH b AS (SELECT ST_MakeEnvelope($2, $3, $4, $5, 4326) AS g)
  SELECT s.occ_cls AS "OCC_CLS", s.prim_occ AS "PRIM_OCC", s.sqfeet AS "SQFEET",
         (extract(epoch FROM s.image_date) * 1000)::float8 AS "IMAGE_DATE", s.latitude AS "LATITUDE", s.longitude AS "LONGITUDE"
    FROM platform.fema_structure s, b
   WHERE s.state = ANY($1::bpchar[]) AND s.geom && b.g AND ST_Intersects(s.geom, b.g)
   LIMIT $6`;

// c: a database connection; box: [w, s, e, n]; states: the USPS codes the outline lies in.
// → { rows: [{ OCC_CLS, PRIM_OCC, SQFEET, IMAGE_DATE, LATITUDE, LONGITUDE }], editions: [{ state, edition }] }
// Throws NotLoaded when any of the states has no file loaded: part of a farm read is no answer.
export async function buildings(c, box, states) {
  if (!Array.isArray(states) || !states.length) throw new NotLoaded('the states this farm lies in are not known');
  const { rows: editions } = await c.query(EDITIONS_SQL, [states]);
  const missing = states.filter((st) => !editions.some((e) => e.state === st));
  if (missing.length) throw new NotLoaded(`no FEMA buildings file is loaded for ${missing.join(', ')}`, missing, states.filter((st) => !missing.includes(st)));
  const { rows } = await c.query(BUILDINGS_SQL, [states, ...box, MAX_BUILDINGS + 1]);
  if (rows.length > MAX_BUILDINGS) throw new TooMany('the FEMA building map has more than we read for one farm');
  return { rows, editions };
}

// → GeoJSON features with featuretypelabel, gnisidlabel and featuredate. Outlines thinned to
// about 2 m, which is finer than the map is drawn.
export const ponds = (box) => inBox(`${usgs()}/query`, box,
  { outFields: 'featuretypelabel,gnisidlabel,featuredate', returnGeometry: 'true', outSR: '4326', geometryPrecision: '6', maxAllowableOffset: '0.00002', f: 'geojson' },
  'the USGS water body map');

// → GeoJSON county features (state only), outlines thinned to about 50 m: enough to tell a farm
// on US land from one across a border.
export const places = (box) => inBox(`${noaa()}/query`, box,
  { outFields: 'state', returnGeometry: 'true', outSR: '4326', geometryPrecision: '4', maxAllowableOffset: '0.0005', f: 'geojson' },
  'the NOAA county map');
