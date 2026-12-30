// Stand-ins for what the structures feature asks of the outside world, on one port:
//   POST /fema/query   FEMA USA Structures as Esri served it. No longer asked: the tests check
//                      that nothing is sent here (buildings come from platform.fema_structure)
//   POST /usgs/query   USGS 3DHP water bodies in a box (f=geojson)
//   POST /noaa/query   NOAA county borders in a box (f=geojson): US land only, like the real map
// Shapes copied from the real services on 2026-12-20.
import http from 'node:http';

const rect = ([w, s, e, n]) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
const IMAGED = Date.parse('2025-07-14T00:00:00Z');

// The test farm's outline is -93.70,41.99 to -93.66,42.02.
export const BUILDINGS = [
  { OCC_CLS: 'Agriculture', PRIM_OCC: 'Agriculture', SQFEET: 5200.4, IMAGE_DATE: IMAGED, LATITUDE: 42.0, LONGITUDE: -93.68 },
  { OCC_CLS: 'Residential', PRIM_OCC: 'Single Family Dwelling', SQFEET: 2397.6, IMAGE_DATE: IMAGED, LATITUDE: 42.005, LONGITUDE: -93.675 },
  { OCC_CLS: 'Unclassified', PRIM_OCC: 'Unclassified', SQFEET: null, IMAGE_DATE: null, LATITUDE: 42.01, LONGITUDE: -93.67 },
  // In the rounded box, about 40 m outside the outline: not this farm's.
  { OCC_CLS: 'Residential', PRIM_OCC: 'Single Family Dwelling', SQFEET: 1800, IMAGE_DATE: IMAGED, LATITUDE: 42.0, LONGITUDE: -93.7005 },
  // Far away: the stand-in leaves it out by box, like the real map.
  { OCC_CLS: 'Commercial', PRIM_OCC: 'Retail', SQFEET: 90000, IMAGE_DATE: IMAGED, LATITUDE: 42.03, LONGITUDE: -93.62 },
];
export const WATER = [
  { label: 'Lake', name: null, box: [-93.69, 42.0, -93.688, 42.002], date: Date.parse('2023-09-14T00:00:00Z') },       // a farm pond inside
  { label: 'Lake', name: 'Edge Lake', box: [-93.6605, 42.01, -93.6585, 42.012], date: null },                       // a quarter inside
  { label: 'River', name: 'Squaw Creek', box: [-93.69, 41.99, -93.689, 42.02], date: null },                         // not a pond
  { label: 'Lake', name: 'Far Lake', box: [-93.60, 42.05, -93.59, 42.06], date: null },                              // not in the box
];

// US counties, as boxes. Nothing is mapped north of 43.5 or south of 41.5 or east of -93.4 here,
// standing in for Canada and Mexico: the real county map has nothing across a border either.
export const COUNTIES = [
  { state: 'IA', box: [-94.2, 41.8, -93.4, 42.3] },
  { state: 'IA', box: [-94.2, 42.3, -93.4, 43.5] },
];

const readBody = (req) => new Promise((ok) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => ok(b)); });
const touches = ([w, s, e, n], [bw, bs, be, bn]) => bw <= e && be >= w && bs <= n && bn >= s;

export async function startFakeSources(port) {
  const base = `http://127.0.0.1:${port}`;
  const s = { femaBase: `${base}/fema`, usgsBase: `${base}/usgs`, calls: [], agents: new Set() };
  s.reset = () => Object.assign(s, {
    down: { buildings: false, ponds: false, places: false },
    raw: {},           // kind → a body sent as it is, for answers no real map should give
    mapError: false,   // the map services' own way of failing: an error inside a 200 (true, or a list of kinds)
    slow: 0, slowOnly: null,
    buildings: BUILDINGS, water: WATER, counties: COUNTIES, pageSize: 2000,
  });
  s.reset();
  s.sent = (kind) => s.calls.filter((c) => c.kind === kind).map((c) => c.q);

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const q = Object.fromEntries(new URLSearchParams(await readBody(req)));
    const kind = url.pathname.startsWith('/fema/') ? 'buildings' : url.pathname.startsWith('/noaa/') ? 'places' : 'ponds';
    s.calls.push({ kind, method: req.method, path: url.pathname, q, headers: req.headers }); s.agents.add(req.headers['user-agent']);
    if (s.slow && (!s.slowOnly || s.slowOnly.includes(kind))) await new Promise((r) => { setTimeout(r, s.slow); });
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || !url.pathname.endsWith('/query')) return send(404, {});
    if (s.down[kind]) return send(503, {});
    if (Object.hasOwn(s.raw, kind)) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(s.raw[kind]); }
    if (s.mapError === true || (Array.isArray(s.mapError) && s.mapError.includes(kind))) return send(200, { error: { code: 400, message: 'Cannot perform query. Invalid query parameters.' } });
    const box = q.geometry.split(',').map(Number);
    const from = Number(q.resultOffset ?? 0);
    if (kind === 'buildings') {
      const hits = s.buildings.filter((b) => b.LATITUDE == null || b.LONGITUDE == null || touches(box, [b.LONGITUDE, b.LATITUDE, b.LONGITUDE, b.LATITUDE]));
      const page = hits.slice(from, from + s.pageSize);
      return send(200, { objectIdFieldName: 'OBJECTID', geometryType: 'esriGeometryPolygon', ...(from + page.length < hits.length ? { exceededTransferLimit: true } : {}),
        features: page.map((attributes) => ({ attributes })) });
    }
    if (kind === 'places') {
      const hits = s.counties.filter((c) => touches(box, c.box));
      return send(200, { type: 'FeatureCollection', features: hits.map((c, i) => ({ type: 'Feature', id: i + 1, geometry: rect(c.box), properties: { state: c.state } })) });
    }
    const hits = s.water.filter((w) => touches(box, w.box));
    const page = hits.slice(from, from + s.pageSize);
    return send(200, { type: 'FeatureCollection', ...(from + page.length < hits.length ? { exceededTransferLimit: true, properties: { exceededTransferLimit: true } } : {}),
      features: page.map((w, i) => ({ type: 'Feature', id: from + i + 1, geometry: w.geometry ?? rect(w.box), properties: { featuretypelabel: w.label, gnisidlabel: w.name, featuredate: w.date } })) });
  });
  await new Promise((ok) => server.listen(port, '127.0.0.1', ok));
  s.close = () => new Promise((ok) => { server.closeAllConnections?.(); server.close(ok); });
  return s;
}
