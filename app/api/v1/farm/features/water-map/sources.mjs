// =============================================================================
// water-map/sources.mjs: the questions asked of the outside world.
// -----------------------------------------------------------------------------
//   flood(box)     FEMA National Flood Hazard Layer: flood zones and map panel dates in a box
//   water(box)     USGS 3D Hydrography Program: streams, drainageways and water bodies in a box
//   soil(wkt)      USDA soil survey (SSURGO) through Soil Data Access: wet-soil ratings per
//                  map unit under the outline, and how much of it each covers
//
// What leaves us: to FEMA and USGS a box around the field, rounded outward to about 100 m;
// to USDA the outline itself, because the survey shares it out (the land profile does the
// same). Never a name, an id or anything else about the customer. We identify as ReportFarm.
// Each base address comes from an environment variable so tests use stand-ins, and so a
// source can be swapped. Terms are quoted in docs/features/water-map.md.
// =============================================================================

const AGENT = 'ReportFarm';
const TIMEOUT_MS = 30_000;
const PAGES = 5;   // FEMA gives 2,000 areas a page; a field needing more is refused, not cut short
const trim = (s) => s.replace(/\/+$/, '');
const fema = () => trim(process.env.FEMA_NFHL_URL ?? 'https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer');
const usgs = () => trim(process.env.USGS_HYDRO_URL ?? 'https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer');
const sda = () => process.env.SOIL_DATA_URL ?? 'https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest';

async function mapQuery(url, params, what) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': AGENT, accept: 'application/json' },
    body: new URLSearchParams(params), signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error(`${what} answered ${r.status}`);
  const body = await r.json();
  if (body?.error) throw new Error(`${what} reported an error`);   // map services fail inside a 200
  if (!Array.isArray(body?.features)) throw new Error(`${what} sent no list`);
  return body;
}

// Every feature in the box, page by page. → GeoJSON features
async function inBox(url, box, outFields, what, extra = {}) {
  const out = [];
  for (let page = 0; page < PAGES; page++) {
    const body = await mapQuery(url, {
      geometry: box.map((v) => v.toFixed(3)).join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
      outFields, returnGeometry: 'true', outSR: '4326', geometryPrecision: '6', orderByFields: 'OBJECTID', resultOffset: String(out.length), f: 'geojson', ...extra,
    }, what);
    out.push(...body.features);
    if (!(body.exceededTransferLimit || body.properties?.exceededTransferLimit) || !body.features.length) return out;
  }
  // Asking again would give the same answer, so the caller stores this as an answer, not a failure.
  throw Object.assign(new Error(`${what} has more than we read for one field`), { tooMuch: true });
}

// → { zones: [{ zone, subtype, sfha, geometry }], panels: [effective date, ms] }
export async function flood(box) {
  // Thinned to about 5 m: the zones are drawn far coarser than that.
  const zones = await inBox(`${fema()}/28/query`, box, 'FLD_ZONE,ZONE_SUBTY,SFHA_TF', 'the FEMA flood map', { maxAllowableOffset: '0.00005' });
  const panels = await mapQuery(`${fema()}/3/query`, {
    geometry: box.map((v) => v.toFixed(3)).join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    outFields: 'EFF_DATE', returnGeometry: 'false', f: 'json',
  }, 'the FEMA panel index');
  return {
    zones: zones.filter((f) => f?.geometry).map((f) => ({ zone: f.properties?.FLD_ZONE ?? null, subtype: f.properties?.ZONE_SUBTY ?? null, sfha: f.properties?.SFHA_TF === 'T', geometry: f.geometry })),
    panels: panels.features.map((f) => f?.attributes?.EFF_DATE).filter((v) => Number.isFinite(v)),
  };
}

// → { lines: [{ label, name, date, geometry }], bodies: [same] }
export async function water(box) {
  const pick = (f) => ({ label: f.properties?.featuretypelabel ?? null, name: f.properties?.gnisidlabel ?? null, date: f.properties?.featuredate ?? null, geometry: f.geometry });
  const [lines, bodies] = await Promise.all([
    inBox(`${usgs()}/50/query`, box, 'featuretypelabel,gnisidlabel,featuredate', 'the USGS stream map'),
    inBox(`${usgs()}/60/query`, box, 'featuretypelabel,gnisidlabel,featuredate', 'the USGS water body map'),
  ]);
  return { lines: lines.filter((f) => f?.geometry).map(pick), bodies: bodies.filter((f) => f?.geometry).map(pick) };
}

// --- USDA soil survey ---------------------------------------------------------------
async function soilQuery(query) {
  const r = await fetch(sda(), { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': AGENT },
    body: JSON.stringify({ query, format: 'JSON+COLUMNNAME' }), signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`soil survey answered ${r.status}`);
  const [cols, ...rows] = JSON.parse(text).Table ?? [];   // no table at all means no rows
  return rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}

// → { units: [{ name, share, drainage, hydgroup, ponding_pct, water_table_cm, flooding }], version }
export async function soil(wkt) {
  if (!/^(MULTI)?POLYGON\s*\([-0-9., ()]+\)$/.test(wkt)) throw new Error('not an outline');   // it goes into a query
  const g = `geometry::STGeomFromText('${wkt}', 4326)`;
  const shares = (await soilQuery(
    `SELECT mp.mukey, SUM(mp.mupolygongeo.STIntersection(${g}).STArea()) / ${g}.STArea() AS share
       FROM mupolygon mp WHERE mp.mupolygongeo.STIntersects(${g}) = 1 GROUP BY mp.mukey`))
    .map((r) => ({ key: String(r.mukey), share: Number(r.share) })).filter((r) => /^\d+$/.test(r.key) && r.share > 0.0005);
  if (!shares.length) return { units: [], version: null };
  const keys = shares.map((s) => `'${s.key}'`).join(',');
  const rows = await soilQuery(
    `SELECT mu.mukey, mu.muname, ma.drclassdcd, ma.hydgrpdcd, ma.pondfreqprs, ma.wtdepannmin, ma.flodfreqdcd, sc.saverest
       FROM mapunit mu LEFT JOIN muaggatt ma ON ma.mukey = mu.mukey
       LEFT JOIN legend l ON l.lkey = mu.lkey LEFT JOIN sacatalog sc ON sc.areasymbol = l.areasymbol
      WHERE mu.mukey IN (${keys})`);
  const saved = rows.map((r) => Date.parse(r.saverest)).filter(Number.isFinite);
  return {
    units: shares.map((s) => {
      const u = rows.find((x) => String(x.mukey) === s.key);
      return u && { name: u.muname, share: s.share, drainage: u.drclassdcd ?? null, hydgroup: u.hydgrpdcd ?? null,
        ponding_pct: u.pondfreqprs ?? null, water_table_cm: u.wtdepannmin ?? null, flooding: u.flodfreqdcd ?? null };
    }).filter(Boolean),
    // The newest edition among the survey areas under the field.
    version: saved.length ? new Date(Math.max(...saved)).toISOString().slice(0, 10) : null,
  };
}
