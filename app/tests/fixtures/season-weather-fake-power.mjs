// A stand-in for NASA POWER's daily API (power.larc.nasa.gov/api/temporal/daily/point).
// Every day is 30 °C, 10 °C and 2.54 mm (86 °F, 50 °F, a tenth of an inch) unless
// day(date, ago) says otherwise, where `ago` counts back from the last day asked for.
// Return null for a day it does not have. The last `lag` days asked for are never there,
// as with the real service. With `hang` set it never answers.
import http from 'node:http';

const DAY = 86_400_000;
const UNITS = { T2M_MAX: 'C', T2M_MIN: 'C', PRECTOTCORR: 'mm/day' };
const num = (s) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8))) / DAY;

export async function startFakePower(port) {
  const base = `http://127.0.0.1:${port}`;
  const power = {
    base, calls: [], headers: [], hung: [],
    reset() {
      Object.assign(power, { down: false, busy: false, hang: false, failAt: null, units: {}, lag: 2, day: () => ({}) });
      power.calls.length = 0; power.headers.length = 0;
      for (const res of power.hung.splice(0)) res.destroy();
    },
    set(f) { power.day = f ?? (() => ({})); },
  };
  power.reset();
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, base); const ask = url.searchParams;
    power.calls.push(url); power.headers.push(req.headers);
    if (power.hang) { power.hung.push(res); return; }
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (power.down || power.failAt === `${ask.get('latitude')},${ask.get('longitude')}`) return send(503, {});
    if (power.busy) return send(429, { detail: 'Too Many Requests' });
    if (url.pathname !== '/api/temporal/daily/point') return send(404, {});
    const first = num(ask.get('start')); const last = num(ask.get('end'));
    const parameter = { T2M_MAX: {}, T2M_MIN: {}, PRECTOTCORR: {} };
    for (let n = first; n <= last; n++) {
      const date = new Date(n * DAY).toISOString().slice(0, 10);
      const d = last - n < power.lag ? null : power.day(date, last - n);
      const v = d === null ? {} : { high_c: 30, low_c: 10, rain_mm: 2.54, ...d };
      const key = date.replaceAll('-', '');
      parameter.T2M_MAX[key] = v.high_c ?? -999; parameter.T2M_MIN[key] = v.low_c ?? -999; parameter.PRECTOTCORR[key] = v.rain_mm ?? -999;
    }
    send(200, {
      type: 'Feature', geometry: { type: 'Point', coordinates: [Number(ask.get('longitude')), Number(ask.get('latitude')), 280] },
      properties: { parameter },
      header: { title: 'NASA/POWER Source Native Resolution Daily Data', fill_value: -999, time_standard: ask.get('time-standard') ?? 'LST', start: ask.get('start'), end: ask.get('end') },
      messages: [],
      parameters: Object.fromEntries(Object.entries(UNITS).map(([name, units]) => [name, { units: power.units[name] ?? units }])),
    });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  power.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return power;
}
