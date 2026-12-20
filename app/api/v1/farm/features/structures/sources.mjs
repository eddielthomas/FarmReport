// =============================================================================
// structures/sources.mjs: the two questions asked of the outside world.
// -----------------------------------------------------------------------------
//   buildings(box)  FEMA USA Structures (with ORNL), served by Esri's federal data account:
//                   every building in the box, as its size, kind and middle. No outlines,
//                   no addresses: we do not ask for them.
//   ponds(box)      USGS 3D Hydrography Program, water bodies (layer 60): every one in the box
//   places(box)     NOAA National Weather Service county borders: the US counties in the box,
//                   asked first, so a farm in Canada or Mexico is never told "none on the map"
//
// What leaves us: a box around the farm, rounded outward to about 100 m. Never the outline,
// a name, an id or anything else about the customer. We identify as ReportFarm.
// Each base address comes from an environment variable, so tests use stand-ins and a source
// can be swapped. Terms are quoted in docs/features/structures.md.
// =============================================================================

const AGENT = 'ReportFarm';
const TIMEOUT_MS = 60_000;   // the buildings map took close to a minute for a cold box when tried
const PAGES = 5;             // 2,000 a page; a farm needing more is refused, not cut short
const trim = (s) => s.replace(/\/+$/, '');
const fema = () => trim(process.env.STRUCTURES_BUILDINGS_URL
  ?? 'https://services2.arcgis.com/FiaPA4ga0iQKduv3/arcgis/rest/services/USA_Structures_View/FeatureServer/0');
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

// → the map's rows: [{ attributes: { OCC_CLS, PRIM_OCC, SQFEET, IMAGE_DATE, LATITUDE, LONGITUDE } }]
export const buildings = (box) => inBox(`${fema()}/query`, box,
  { outFields: 'OCC_CLS,PRIM_OCC,SQFEET,IMAGE_DATE,LATITUDE,LONGITUDE', returnGeometry: 'false', f: 'json' }, 'the FEMA building map');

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
