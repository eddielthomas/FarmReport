// A stand-in for api.weather.gov. set(f) decides each hour from now: f(i) overrides a mild day.
import http from 'node:http';

const H = 3_600_000;
export async function startFakeNws(port) {
  const base = `http://127.0.0.1:${port}`;
  const nws = { base, down: false, outside: false, calls: [], agents: new Set(), shape: () => ({}), set(f) { nws.shape = f ?? (() => ({})); } };
  const C = (f) => (f - 32) * 5 / 9; const K = (m) => m * 1.609344;
  const server = http.createServer((req, res) => {
    nws.calls.push(req.url); nws.agents.add(req.headers['user-agent']);
    const send = (status, body, headers = {}) => { res.writeHead(status, { 'content-type': 'application/geo+json', ...headers }); res.end(JSON.stringify(body)); };
    if (nws.down) return send(503, {});
    if (req.url.startsWith('/points/')) return nws.outside ? send(404, { title: 'Data Unavailable For Requested Point' })
      : send(200, { properties: { forecastGridData: `${base}/gridpoints/DMX/73,69`, timeZone: 'America/Chicago' } });
    const t0 = Math.floor(Date.now() / H) * H;
    const hours = Array.from({ length: 168 }, (_, i) => ({ temp_f: 68, rh: 55, wind: 7, gust: 10, pop: 0, rain: 0, ...nws.shape(i) }));
    const field = (uom, f) => ({ uom, values: hours.flatMap((h, i) => (f(h) == null ? [] : [{ validTime: `${new Date(t0 + i * H).toISOString().replace('.000Z', '+00:00')}/PT1H`, value: f(h) }])) });
    send(200, { properties: {
      updateTime: new Date(t0).toISOString(), temperature: field(nws.unit ?? 'wmoUnit:degC', (h) => (h.temp_f == null ? null : C(h.temp_f))),
      relativeHumidity: field('wmoUnit:percent', (h) => h.rh), windSpeed: field('wmoUnit:km_h-1', (h) => K(h.wind)), windGust: field('wmoUnit:km_h-1', (h) => K(h.gust)),
      probabilityOfPrecipitation: field('wmoUnit:percent', (h) => h.pop), quantitativePrecipitation: field('wmoUnit:mm', (h) => h.rain * 25.4),
    } }, { expires: new Date(Date.now() + H).toUTCString() });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  nws.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return nws;
}
