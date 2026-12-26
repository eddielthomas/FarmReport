// Stand-ins for what the water map asks of the outside world, on one port:
//   POST /fema/28/query   FEMA flood hazard zones in a box (GeoJSON)
//   POST /fema/3/query    FEMA map panels in a box, with their effective dates
//   POST /usgs/50/query   USGS flowlines in a box (GeoJSON)
//   POST /usgs/60/query   USGS water bodies in a box (GeoJSON)
//   POST /soil            USDA Soil Data Access
// Shapes copied from the real services on 2026-12-20. The demo zone is the box
// -93.70 to -93.66, 41.99 to 42.02.
import http from 'node:http';

const rect = ([w, s, e, n]) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
export const PANEL_DATE = Date.UTC(2021, 0, 15);
export const FEATURE_DATE = Date.UTC(2023, 8, 14);

// The west quarter of the zone is in the high-risk zone, the rest minimal.
const ZONES = [
  { properties: { FLD_ZONE: 'AE', ZONE_SUBTY: null, SFHA_TF: 'T' }, geometry: rect([-93.71, 41.98, -93.69, 42.03]) },
  { properties: { FLD_ZONE: 'X', ZONE_SUBTY: 'AREA OF MINIMAL FLOOD HAZARD', SFHA_TF: 'F' }, geometry: rect([-93.69, 41.98, -93.65, 42.03]) },
];
const LINES = [
  // Across the whole zone at 42.005: 0.04 degrees of longitude inside it.
  { properties: { featuretypelabel: 'Channel Line', gnisidlabel: 'Worrell Creek', featuredate: FEATURE_DATE }, geometry: { type: 'LineString', coordinates: [[-93.72, 42.005], [-93.64, 42.005]] } },
  { properties: { featuretypelabel: 'Drainageway', gnisidlabel: null, featuredate: FEATURE_DATE }, geometry: { type: 'LineString', coordinates: [[-93.68, 41.995], [-93.68, 42.0]] } },
  { properties: { featuretypelabel: 'Waterbody Connector', gnisidlabel: null, featuredate: FEATURE_DATE }, geometry: { type: 'LineString', coordinates: [[-93.67, 42.01], [-93.669, 42.011]] } },
];
const BODIES = [
  { properties: { featuretypelabel: 'Lake', gnisidlabel: null, featuredate: FEATURE_DATE }, geometry: rect([-93.675, 42.012, -93.673, 42.014]) },
];
// Two soils: 70% well drained, 30% very poorly drained with ponding.
const SHARES = [['mukey', 'share'], ['411287', '0.7'], ['411293', '0.3']];
const UNITS = [['mukey', 'muname', 'drclassdcd', 'hydgrpdcd', 'pondfreqprs', 'wtdepannmin', 'flodfreqdcd', 'saverest'],
  ['411287', 'Clarion loam, 2 to 6 percent slopes', 'Well drained', 'B', '0', '150', 'None', '9/8/2026 7:01:27 PM'],
  ['411293', 'Okoboji silty clay loam, 0 to 1 percent slopes', 'Very poorly drained', 'C/D', '100', '0', 'None', '9/8/2026 7:01:27 PM']];

export async function startFakeSources(port) {
  const base = `http://127.0.0.1:${port}`;
  const s = { femaBase: `${base}/fema`, usgsBase: `${base}/usgs`, soilUrl: `${base}/soil`, calls: [], agents: new Set() };
  s.reset = () => Object.assign(s, {
    down: { flood: false, panels: false, lines: false, bodies: false, soil: false },
    mapError: false,   // the map services' own way of failing: an error inside a 200
    zones: ZONES, lines: LINES, bodies: BODIES, shares: SHARES, units: UNITS, pageSize: 2000,
  });
  s.reset();
  s.sent = (kind) => s.calls.filter((c) => c.kind === kind);

  const server = http.createServer(async (req, res) => {
    let raw = ''; for await (const chunk of req) raw += chunk;
    const url = new URL(req.url, base);
    const kind = { '/fema/28/query': 'flood', '/fema/3/query': 'panels', '/usgs/50/query': 'lines', '/usgs/60/query': 'bodies', '/soil': 'soil' }[url.pathname] ?? 'unknown';
    const q = kind === 'soil' ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw));
    s.calls.push({ kind, q, raw, headers: req.headers }); s.agents.add(req.headers['user-agent']);
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (kind === 'unknown' || req.method !== 'POST') return send(404, {});
    if (s.down[kind]) return send(503, {});
    if (kind === 'soil') {
      if (s.down.soil) return send(503, {});
      return send(200, { Table: /mupolygon/.test(q.query) ? s.shares : s.units });
    }
    if (s.mapError) return send(200, { error: { code: 500, message: 'Error performing query operation' } });
    if (kind === 'panels') return send(200, { features: [{ attributes: { EFF_DATE: PANEL_DATE } }, { attributes: { EFF_DATE: Date.UTC(2019, 5, 1) } }] });
    const list = { flood: s.zones, lines: s.lines, bodies: s.bodies }[kind];
    const from = Number(q.resultOffset ?? 0); const page = list.slice(from, from + s.pageSize);
    const more = from + page.length < list.length;
    send(200, { type: 'FeatureCollection', ...(more ? { exceededTransferLimit: true, properties: { exceededTransferLimit: true } } : {}),
      features: page.map((f) => ({ type: 'Feature', ...f })) });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  s.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return s;
}
