// Soil, crop history and lay of the land for one outline, from free US government maps.
// Each function returns { data } or { none: reason }, and throws if it could not ask.
//   none: 'no_map' (not covered) | 'outline_too_small' | 'outline_too_large'
//
// The outline goes to USDA (soil, crops). The elevation map is read without telling
// anyone which field. No customer details are sent anywhere.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runReader } from '../scans/adapters.mjs';

const SOIL_URL = () => process.env.SOIL_DATA_URL ?? 'https://sdmdataaccess.sc.egov.usda.gov/Tabular/post.rest';
const CROP_URL = () => process.env.CROP_MAP_URL ?? 'https://pdi.scinet.usda.gov/image/rest/services/CDL_WM/ImageServer';
const CROP_NAMES = JSON.parse(readFileSync(new URL('./crop-names.json', import.meta.url), 'utf8'));   // the map's own legend
const agent = { 'user-agent': 'ReportFarm' };

// --- soil: USDA soil survey (SSURGO) through Soil Data Access ---------------------------
async function soilQuery(query) {
  const r = await fetch(SOIL_URL(), { method: 'POST', headers: { 'content-type': 'application/json', ...agent },
    body: JSON.stringify({ query, format: 'JSON+COLUMNNAME' }), signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  if (!r.ok) throw new Error(`soil survey answered ${r.status}: ${text.replace(/<[^>]*>|\s+/g, ' ').trim().slice(0, 160)}`);
  const [cols, ...rows] = JSON.parse(text).Table ?? [];   // no table at all means no rows
  return rows.map((row) => Object.fromEntries(cols.map((c, i) => [c, row[i]])));
}
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const SHOWN = 8;

export async function soil(wkt) {
  if (!/^(MULTI)?POLYGON\s*\([-0-9., ()]+\)$/.test(wkt)) throw new Error('not an outline');   // it goes into a query
  const g = `geometry::STGeomFromText('${wkt}', 4326)`;
  const shares = (await soilQuery(
    `SELECT mp.mukey, SUM(mp.mupolygongeo.STIntersection(${g}).STArea()) / ${g}.STArea() AS share
       FROM mupolygon mp WHERE mp.mupolygongeo.STIntersects(${g}) = 1 GROUP BY mp.mukey`))
    .map((r) => ({ key: String(r.mukey), share: num(r.share) })).filter((r) => /^\d+$/.test(r.key) && r.share > 0.0005);
  if (!shares.length) return { none: 'no_map' };
  const keys = shares.map((s) => `'${s.key}'`).join(',');
  const units = await soilQuery(
    `SELECT mu.mukey, mu.muname, ma.drclassdcd, ma.aws0100wta, ma.flodfreqdcd, ma.niccdcd
       FROM mapunit mu LEFT JOIN muaggatt ma ON ma.mukey = mu.mukey WHERE mu.mukey IN (${keys})`);
  const tops = await soilQuery(
    `SELECT c.mukey, c.comppct_r, ch.om_r, ch.ph1to1h2o_r, ch.sandtotal_r, ch.claytotal_r
       FROM component c JOIN chorizon ch ON ch.cokey = c.cokey AND ch.hzdept_r = 0
      WHERE c.majcompflag = 'Yes' AND c.mukey IN (${keys}) ORDER BY c.comppct_r DESC`);
  // The survey draws one soil as several units when counties were mapped apart; same name, same soil.
  const byName = new Map();
  for (const s of shares) {
    const u = units.find((x) => String(x.mukey) === s.key); if (!u) continue;
    const t = tops.find((x) => String(x.mukey) === s.key);   // the main soil's top layer
    const row = byName.get(u.muname);
    if (row) row.share += s.share;
    else byName.set(u.muname, { name: u.muname, share: s.share, drainage: u.drclassdcd ?? null, water_in: num(u.aws0100wta) === null ? null : Number((num(u.aws0100wta) / 2.54).toFixed(1)),
      flooding: u.flodfreqdcd && u.flodfreqdcd !== 'None' ? u.flodfreqdcd : null, organic_pct: num(t?.om_r), ph: num(t?.ph1to1h2o_r), sand_pct: num(t?.sandtotal_r), clay_pct: num(t?.claytotal_r) });
  }
  const all = [...byName.values()].sort((a, b) => b.share - a.share);
  const drainage = {};
  for (const s of all) drainage[s.drainage ?? 'Not rated'] = (drainage[s.drainage ?? 'Not rated'] ?? 0) + s.share;
  const r3 = (x) => Math.min(1, Number(x.toFixed(3)));
  return { data: {
    soils: all.slice(0, SHOWN).map((s) => ({ ...s, share: r3(s.share) })), others: Math.max(0, all.length - SHOWN),
    drainage: Object.entries(drainage).map(([name, share]) => ({ name, share: r3(share) })).sort((a, b) => b.share - a.share),
    mapped: r3(all.reduce((a, s) => a + s.share, 0)),
  } };
}

// --- crops: USDA Cropland Data Layer --------------------------------------------------
const YEARS = 10;
const MIN_PIXELS = 25;

async function cropCall(path, params) {
  const r = await fetch(CROP_URL() + path, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...agent },
    body: new URLSearchParams({ f: 'json', ...params }), signal: AbortSignal.timeout(60_000) });
  if (!r.ok) throw new Error(`crop map answered ${r.status}`);
  const j = await r.json();
  if (j.error) throw new Error(`crop map: ${String(j.error.message ?? 'error').slice(0, 160)}`);   // errors arrive with status 200
  return j;
}

export async function crops(geojson) {
  const list = await cropCall('/query', { where: '1=1', outFields: 'Year', returnGeometry: 'false' });
  const years = [...new Set((list.features ?? []).map((f) => f.attributes?.Year).filter(Number.isInteger))].sort((a, b) => b - a).slice(0, YEARS);
  if (!years.length) throw new Error('crop map lists no years');
  // Rings clockwise for this service: an outer ring the other way round counts as a hole.
  const area = (ring) => ring.reduce((a, [x, y], i) => { const [x2, y2] = ring[(i + 1) % ring.length]; return a + (x2 - x) * (y2 + y); }, 0);
  const polys = geojson.type === 'MultiPolygon' ? geojson.coordinates : [geojson.coordinates];
  const rings = polys.flatMap((p) => p.map((ring, i) => ((area(ring) > 0) === (i === 0) ? ring : [...ring].reverse())));
  const geometry = JSON.stringify({ rings, spatialReference: { wkid: 4326 } });
  const out = []; let small = false;
  for (const year of years) {
    const j = await cropCall('/computeHistograms', { geometry, geometryType: 'esriGeometryPolygon',
      mosaicRule: JSON.stringify({ mosaicMethod: 'esriMosaicAttribute', where: `Year=${year}`, sortField: 'Year', sortValue: String(year) }),
      pixelSize: JSON.stringify({ x: 30, y: 30, spatialReference: { wkid: 3857 } }) });
    const counts = (j.histograms?.[0]?.counts ?? []).map((n, code) => ({ code, n })).filter((c) => c.n > 0 && c.code !== 0);
    const total = counts.reduce((a, c) => a + c.n, 0);
    if (!total) continue;
    if (total < MIN_PIXELS) { small = true; continue; }
    out.push({ year, cover: counts.sort((a, b) => b.n - a.n).slice(0, 3).map((c) => ({ name: CROP_NAMES[c.code] ?? 'Other', share: Number((c.n / total).toFixed(3)) })).filter((c, i) => i === 0 || c.share >= 0.1) });
  }
  return out.length ? { data: { years: out } } : { none: small ? 'outline_too_small' : 'no_map' };
}

// --- lay of the land: USGS 3DEP ---------------------------------------------------------
// One at a time: each holds a piece of the map in memory.
let queue = Promise.resolve();
export function terrain(geojson) {
  const script = process.env.LAND_READER_SCRIPT ?? fileURLToPath(new URL('../../../../services/land-reader/land_reader.py', import.meta.url));
  const p = queue.then(async () => {
    let row = null;
    await runReader(process.env.PYTHON_BIN ?? 'python', [script], { zones: [{ id: 'x', geometry: geojson }] }, (r) => { row = r; });
    if (!row || row.type === 'error') throw new Error(row?.message ?? 'no answer from the land reader');
    if (row.type === 'withheld') return { none: row.reason };
    return { data: { low_ft: Math.round(row.low_m * 3.28084), high_ft: Math.round(row.high_m * 3.28084), slope_mean_pct: row.slope_mean_pct, slope_shares: row.slope_shares } };
  });
  queue = p.catch(() => {});
  return p;
}
