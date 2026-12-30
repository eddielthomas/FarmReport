// Road directions (OSRM) and road lines (Overpass) through our API: where they go in each
// environment, what production refuses, the input checks, and what is kept from an answer.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  SERVICES, LIMITS, serviceBase, serviceMode, osmServicesStartupProblems, checkLatLon, checkBbox,
  osrmUrl, overpassQuery, trimRoute, trimRoads, makeDailyCeiling, makeService, routeBetween, roadsIn,
} from '../../api/v1/lib/osm-services.mjs';
import { SETTINGS } from '../../api/v1/lib/settings-catalogue.mjs';

const DEV = { NODE_ENV: 'development' };
const PROD = { NODE_ENV: 'production' };

describe('where the lookups go', () => {
  test('our own server whenever its setting is set, in every environment', () => {
    for (const NODE_ENV of ['development', 'production', 'test', undefined]) {
      assert.deepEqual(serviceMode('osrm', { NODE_ENV, OSRM_URL: 'http://osrm:5000/' }), { mode: 'own', base: 'http://osrm:5000' });
      assert.deepEqual(serviceMode('overpass', { NODE_ENV, OVERPASS_URL: 'http://overpass/api' }), { mode: 'own', base: 'http://overpass/api' });
    }
  });
  test('development with nothing set: the public servers', () => {
    assert.equal(serviceMode('osrm', DEV).base, 'https://router.project-osrm.org');
    assert.equal(serviceMode('overpass', DEV).base, 'https://overpass-api.de/api');
  });
  test('anywhere else with nothing set: off, never the public servers', () => {
    for (const NODE_ENV of ['production', 'test', 'staging', '', undefined]) {
      for (const name of ['osrm', 'overpass']) assert.equal(serviceMode(name, { NODE_ENV }).mode, 'off', `${name} ${NODE_ENV}`);
    }
  });
  test('a bad address is off, and does not fall back to the public server in development', () => {
    assert.equal(serviceMode('osrm', { ...DEV, OSRM_URL: 'osrm:5000' }).mode, 'off');
    assert.equal(serviceMode('overpass', { ...DEV, OVERPASS_URL: 'http://x/api?key=1' }).mode, 'off');
    assert.equal(serviceBase('ftp://x'), null);
    assert.equal(serviceBase('https://u:p@x'), null);
  });
});

describe('refusing to start', () => {
  test('the public servers as our address, outside development', () => {
    for (const [k, v] of [['OSRM_URL', 'https://router.project-osrm.org'], ['OSRM_URL', 'https://routing.openstreetmap.de/routed-car'], ['OVERPASS_URL', 'https://overpass-api.de/api']]) {
      const p = osmServicesStartupProblems({ ...PROD, [k]: v });
      assert.equal(p.errors.length, 1, k);
      assert.match(p.errors[0], new RegExp(`^${k} points at a public`));
      assert.doesNotMatch(p.errors[0], /project-osrm|overpass-api|openstreetmap\.de/, 'names the setting, not the value');
      assert.deepEqual(osmServicesStartupProblems({ ...DEV, [k]: v }).errors, [], 'allowed on a laptop');
    }
  });
  test('a setting that is not an address', () => {
    assert.match(osmServicesStartupProblems({ ...PROD, OSRM_URL: 'osrm' }).errors.join(), /OSRM_URL must be an http/);
  });
  test('nothing set, or our own servers: no problem (the features are optional)', () => {
    assert.deepEqual(osmServicesStartupProblems(PROD), { errors: [], warnings: [] });
    assert.deepEqual(osmServicesStartupProblems({ ...PROD, OSRM_URL: 'http://osrm:5000', OVERPASS_URL: 'http://overpass/api' }), { errors: [], warnings: [] });
  });
  test('both settings are catalogued', () => {
    for (const s of Object.values(SERVICES)) assert.ok(Object.hasOwn(SETTINGS, s.setting), s.setting);
  });
});

describe('input', () => {
  test('points: lat,lon within range, rounded to about a metre', () => {
    assert.deepEqual(checkLatLon('41.123456789,-93.987654321'), { ok: true, lat: 41.12346, lon: -93.98765 });
    for (const bad of ['', '41', '41,-93,1', '91,0', '0,181', 'a,b', '41;-93', '1e2,3']) assert.equal(checkLatLon(bad).ok, false, bad);
  });
  test('boxes: west,south,east,north, in order, and no bigger than a street-zoom view', () => {
    assert.deepEqual(checkBbox('-93.7,41.5,-93.5,41.7'), { ok: true, bbox: [-93.7, 41.5, -93.5, 41.7] });
    assert.equal(checkBbox('-93.5,41.5,-93.7,41.7').error, 'bad_bbox');
    assert.equal(checkBbox('-94,41,-93,42').error, 'bbox_too_large');
    assert.equal(checkBbox('1,2,3').error, 'bad_bbox');
  });
  test('only fixed parameters and the checked points go out', () => {
    assert.equal(osrmUrl('http://osrm:5000', { lat: 1, lon: 2 }, { lat: 3, lon: 4 }), 'http://osrm:5000/route/v1/driving/2,1;4,3?overview=full&geometries=geojson&steps=true');
    assert.match(overpassQuery([-93.7, 41.5, -93.5, 41.7]), /\(41\.5,-93\.7,41\.7,-93\.5\)/, 'Overpass order is south,west,north,east');
  });
});

describe('what is kept from an answer', () => {
  test('a route: line, distance, time and steps; nothing else', () => {
    const body = { code: 'Ok', routes: [{ distance: 1200, duration: 90, geometry: { coordinates: [[2, 1], [2.1, 1.1], ['x', 1]] }, legs: [{ steps: [{ maneuver: { type: 'turn', modifier: 'left' }, name: 'Main St', distance: 300, extra: 1 }] }], weight: 9 }], waypoints: [] };
    assert.deepEqual(trimRoute(body), { coords: [[2, 1], [2.1, 1.1]], distance_m: 1200, duration_s: 90, steps: [{ type: 'turn', modifier: 'left', name: 'Main St', distance_m: 300 }] });
    assert.equal(trimRoute({ code: 'NoRoute' }), null);
    assert.equal(trimRoute({ code: 'Ok', routes: [{ geometry: { coordinates: [[1, 2]] } }] }), null);
  });
  test('roads: ways with a line only', () => {
    const body = { elements: [{ type: 'way', id: 7, tags: { highway: 'primary', name: 'A' }, geometry: [{ lat: 1, lon: 2 }, { lat: 1.1, lon: 2.1 }] }, { type: 'node', id: 8 }, { type: 'way', id: 9, geometry: [{ lat: 1, lon: 2 }] }] };
    assert.deepEqual(trimRoads(body), [{ id: 7, highway: 'primary', coords: [[2, 1], [2.1, 1.1]] }]);
    assert.deepEqual(trimRoads(null), []);
  });
});

describe('the service', () => {
  const okFetch = (body, status = 200) => {
    const calls = [];
    const f = async (url, init) => { calls.push({ url, init }); return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) }; };
    f.calls = calls;
    return f;
  };
  const ROUTE = { code: 'Ok', routes: [{ distance: 10, duration: 2, geometry: { coordinates: [[2, 1], [4, 3]] }, legs: [{ steps: [] }] }] };

  test('off: 503 with a sentence for people, and nothing is fetched', async () => {
    const f = okFetch(ROUTE);
    const svc = makeService('osrm', { env: PROD, fetchImpl: f });
    const r = await routeBetween(svc, 't1', { lat: 1, lon: 2 }, { lat: 3, lon: 4 });
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'osrm_unconfigured');
    assert.match(r.body.message, /straight line/);
    assert.equal(f.calls.length, 0);
  });
  test('our own router: the route, then the same answer from the cache', async () => {
    const f = okFetch(ROUTE);
    const svc = makeService('osrm', { env: { ...PROD, OSRM_URL: 'http://osrm:5000' }, fetchImpl: f });
    const a = await routeBetween(svc, 't1', { lat: 1, lon: 2 }, { lat: 3, lon: 4 });
    assert.equal(a.status, 200);
    assert.deepEqual(a.body.data.route.coords, [[2, 1], [4, 3]]);
    assert.equal(f.calls[0].url, 'http://osrm:5000/route/v1/driving/2,1;4,3?overview=full&geometries=geojson&steps=true');
    assert.equal(f.calls[0].init.headers['user-agent'], 'Report.Farm');
    assert.equal(f.calls[0].init.redirect, 'error');
    const b = await routeBetween(svc, 't1', { lat: 1, lon: 2 }, { lat: 3, lon: 4 });
    assert.equal(b.body.data.cached, true);
    assert.equal(f.calls.length, 1);
  });
  test('no road between the points is an answer (route null), not a failure', async () => {
    const svc = makeService('osrm', { env: { ...PROD, OSRM_URL: 'http://osrm:5000' }, fetchImpl: okFetch({ code: 'NoRoute', message: 'x' }, 400) });
    const r = await routeBetween(svc, 't1', { lat: 1, lon: 2 }, { lat: 3, lon: 4 });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.route, null);
  });
  test('a failing server: 502 with a sentence, nothing internal', async () => {
    const svc = makeService('overpass', { env: { ...PROD, OVERPASS_URL: 'http://overpass/api' }, fetchImpl: okFetch({}, 500) });
    const r = await roadsIn(svc, 't1', [-93.7, 41.5, -93.5, 41.7]);
    assert.equal(r.status, 502);
    assert.equal(r.body.error, 'overpass_unavailable');
    assert.doesNotMatch(JSON.stringify(r.body), /500|overpass\//);
  });
  test('Overpass: the query is posted, never put in the address', async () => {
    const f = okFetch({ elements: [] });
    const svc = makeService('overpass', { env: { ...PROD, OVERPASS_URL: 'http://overpass/api' }, fetchImpl: f });
    const r = await roadsIn(svc, 't1', [-93.7, 41.5, -93.5, 41.7]);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.roads, []);
    assert.equal(f.calls[0].url, 'http://overpass/api/interpreter');
    assert.equal(f.calls[0].init.method, 'POST');
    assert.match(decodeURIComponent(f.calls[0].init.body), /highway/);
  });
  test('the public servers (development): one request a second for the whole app', async () => {
    let t = 0; const slept = [];
    const f = okFetch(ROUTE);
    const svc = makeService('osrm', { env: DEV, fetchImpl: f, now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } });
    await routeBetween(svc, 'a', { lat: 1, lon: 2 }, { lat: 3, lon: 4 });
    await routeBetween(svc, 'b', { lat: 1, lon: 2 }, { lat: 5, lon: 6 });
    assert.deepEqual(slept, [LIMITS.publicGapMs]);
    assert.equal(f.calls[0].init.headers['user-agent'], 'Report.Farm development');
    assert.match(f.calls[0].url, /^https:\/\/router\.project-osrm\.org\//);
  });
  test('each account: at most perMinute lookups a minute', async () => {
    const svc = makeService('osrm', { env: { ...PROD, OSRM_URL: 'http://osrm:5000' }, fetchImpl: okFetch(ROUTE), now: () => 0 });
    let last;
    for (let i = 0; i <= LIMITS.perMinute; i += 1) last = await routeBetween(svc, 't1', { lat: 1, lon: 2 }, { lat: 3, lon: i / 1000 });
    assert.equal(last.status, 429);
    assert.equal(last.body.error, 'osrm_rate_limited');
    const other = await routeBetween(svc, 't2', { lat: 1, lon: 2 }, { lat: 9, lon: 9 });
    assert.equal(other.status, 200, 'another account is not held up');
  });
  test('the daily ceiling for the public servers resets each day', () => {
    let t = Date.UTC(2026, 11, 29, 23, 59);
    const c = makeDailyCeiling({ max: 2, now: () => t });
    assert.deepEqual([c(), c(), c()], [true, true, false]);
    t += 2 * 60_000;
    assert.equal(c(), true);
    assert.ok(LIMITS.publicPerDay <= 10_000, "under Overpass's guideline");
  });
});
