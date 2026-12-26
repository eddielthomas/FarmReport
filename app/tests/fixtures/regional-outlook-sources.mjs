// Stand-ins for what the regional outlook asks of the outside world, on one port:
//   /noaa/static/…/MapServer/2/query          NOAA's county outlines inside a box
//   /usdm/CountyStatistics/…ByAreaPercent     the U.S. Drought Monitor's weekly county numbers
//   /noaa/vector/…/cpc_mthly_*_outlk/…/query  NOAA's one-month outlook under a point
// Shapes copied from the real services on 2026-12-18.
import http from 'node:http';

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
// The Tuesday the newest map is for, and the ones before it: week(0), week(1) …
export const week = (k, now = Date.now()) => {
  const d = new Date(now); d.setUTCHours(0, 0, 0, 0);
  return iso(d.getTime() - (((d.getUTCDay() + 5) % 7) + 7 * k) * DAY);
};
// "Jan 2027": the month `k` months from now, the way the outlook names it.
export const monthName = (k, now = Date.now()) => {
  const d = new Date(now); const m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + k, 1));
  return `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m.getUTCMonth()]} ${m.getUTCFullYear()}`;
};

const rect = ([w, s, e, n]) => ({ type: 'Polygon', coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] });
// Boone and Story are where they really are; their shared edge is at -93.699.
const COUNTIES = [
  { fips: '19015', countyname: 'Boone', state: 'IA', box: [-94.165, 41.863, -93.699, 42.21] },
  { fips: '19169', countyname: 'Story', state: 'IA', box: [-93.699, 41.863, -93.232, 42.21] },
  { fips: '19127', countyname: 'Marshall', state: 'IA', box: [-93.232, 41.863, -92.767, 42.21] },
  { fips: '06019', countyname: 'Fresno', state: 'CA', box: [-120.9, 35.9, -118.4, 37.6] },
];

export async function startFakeSources(port) {
  const base = `http://127.0.0.1:${port}`;
  const s = { usdmBase: `${base}/usdm`, noaaBase: `${base}/noaa`, calls: [], agents: new Set() };
  s.reset = () => Object.assign(s, {
    down: { counties: false, drought: false, outlook: false },
    refuse: () => false,          // (kind, query) → true to fail just that request
    slow: 0,                      // ms every answer is held back, for a source that hangs
    slowKinds: 0, holdKinds: {},  // ms only the kinds named in holdKinds are held back
    mapError: false,              // the map services' own way of failing: an error inside a 200
    counties: COUNTIES, pageSize: 2000,
    weeks: [0, 1, 2, 3, 4, 5, 6],
    // (fips, weeksAgo) → [none, d0, d1, d2, d3, d4] in percent of the county, or null for no row
    drought: () => [100, 0, 0, 0, 0, 0],
    format: 2,
    outside: false,               // the outlook does not reach this point
    temp: [{ cat: 'Above', prob: 40 }], rain: [{ cat: 'EC', prob: 33 }],
    month: monthName(1), issued: Date.parse(`${week(0)}T00:00:00Z`),
  });
  s.reset();
  // Calls by kind, decoded, so tests can read what left us.
  s.sent = (kind) => s.calls.filter((c) => c.kind === kind).map((c) => c.q);

  const server = http.createServer(async (req, res) => {
    if (s.slow) await new Promise((r) => { setTimeout(r, s.slow); });
    const url = new URL(req.url, base); const q = Object.fromEntries(url.searchParams);
    const kind = url.pathname.includes('nws_reference_map') ? 'counties' : url.pathname.startsWith('/usdm/') ? 'drought' : 'outlook';
    if (s.slowKinds && s.holdKinds[kind]) await new Promise((r) => { setTimeout(r, s.slowKinds); });
    s.calls.push({ kind, path: url.pathname, q, raw: req.url, headers: req.headers }); s.agents.add(req.headers['user-agent']);
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (s.down[kind] || s.refuse(kind, q)) return send(503, {});
    if (kind !== 'drought' && s.mapError) return send(200, { error: { code: 500, message: 'Error performing query operation' } });

    if (kind === 'counties') {
      const [w, so, e, n] = q.geometry.split(',').map(Number);
      const hits = s.counties.filter(({ box: b }) => b[0] <= e && b[2] >= w && b[1] <= n && b[3] >= so);
      const from = Number(q.resultOffset ?? 0); const page = hits.slice(from, from + s.pageSize);
      const more = from + page.length < hits.length;
      return send(200, { type: 'FeatureCollection', ...(more ? { exceededTransferLimit: true, properties: { exceededTransferLimit: true } } : {}),
        features: page.map(({ box, geometry, ...properties }) => ({ type: 'Feature', geometry: geometry ?? rect(box), properties })) });
    }
    if (kind === 'drought') {
      if (url.pathname !== '/usdm/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent' || q.statisticsType !== '2') return send(400, 'bad request');
      const rows = [];
      for (const fips of q.aoi.split(',')) for (const k of s.weeks) {
        const p = s.drought(fips, k);
        if (!p) continue;
        const d = week(k);
        rows.push({ mapDate: `${d}T00:00:00`, fips, county: 'A County', state: 'IA', none: p[0], d0: p[1], d1: p[2], d2: p[3], d3: p[4], d4: p[5],
          validStart: `${d}T00:00:00`, validEnd: `${iso(Date.parse(d) + 6 * DAY)}T23:59:59`, statisticFormatID: s.format });
      }
      return send(200, rows);
    }
    const areas = s.outside ? [] : url.pathname.includes('cpc_mthly_temp_outlk') ? s.temp : s.rain;
    send(200, { displayFieldName: 'fcst_date', features: areas.map((a) => ({ attributes: { fcst_date: s.issued, valid_seas: s.month, ...a } })) });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  s.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return s;
}
