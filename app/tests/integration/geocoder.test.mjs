// Find my farm's address lookup (GET /api/v1/farm/geo/search, /farm/geo/reverse) through the
// real /api/v1 router, real sign-in and the test database, with NOMINATIM_URL pointed at a
// tiny stand-in Nominatim on this machine. Nothing here reaches the internet.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort } = harness;
const GEO_PORT = fakePort(11); const APP_PORT = fakePort(12);
// demo-buyer's farm is in central Iowa (-93.75..-93.55, 41.95..42.10): pins below are inside it,
// since a pin outside the account's area is never looked up (tests/integration/address-rule.test.mjs).
// Before the geocoder is first used (it reads these when it starts).
process.env.NOMINATIM_URL = `http://127.0.0.1:${GEO_PORT}`;
process.env.NOMINATIM_PER_MINUTE = '20';
delete process.env.NOMINATIM_PUBLIC_FALLBACK;
process.env.EMAIL_DRAIN_DISABLED = '1'; // the API process drains; this one must not
let handleV1;
const db = { query: (...a) => harness.db.query(...a) };
const CAPS = ['auto-trace'];

// --- the stand-in Nominatim ----------------------------------------------------------------
const AMES = { display_name: 'Farm Lane, Ames, Story County, Iowa', lat: '42.03', lon: '-93.62', boundingbox: ['42.025', '42.035', '-93.625', '-93.615'],
  geojson: { type: 'Polygon', coordinates: [[[-93.625, 42.025], [-93.615, 42.025], [-93.615, 42.035], [-93.625, 42.025]]] }, place_id: 7, licence: 'Data © OpenStreetMap contributors' };
const geo = { calls: [], answer: null };
const geoServer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  geo.calls.push({ path: u.pathname, query: u.searchParams, headers: req.headers });
  const [status, body] = geo.answer ? geo.answer(u) : u.pathname === '/search' ? [200, [AMES]] : [200, AMES];
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
});

// --- the app, in this process --------------------------------------------------------------
const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } }
  catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, path, extra = {}) {
  const headers = who ? { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass, ...extra } : extra;
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, { headers, signal: AbortSignal.timeout(15_000) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text, headers: r.headers };
}

let owner; let rival;
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });

before(async () => {
  await listen(geoServer, GEO_PORT);
  await start();
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  await listen(appServer, APP_PORT);
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  [owner, rival] = await Promise.all([login('owner', 'demo-buyer'), login('owner', 'acme-produce')]);
});
after(async () => { await close(appServer); await stop(); await close(geoServer); });
beforeEach(() => { geo.calls.length = 0; geo.answer = null; process.env.NOMINATIM_URL = `http://127.0.0.1:${GEO_PORT}`; });

describe('address lookup through our own geocoder', () => {
  test('signed-in only', async () => {
    const r = await call(null, '/farm/geo/search?q=Ames');
    assert.equal(r.status, 401);
    assert.equal(geo.calls.length, 0);
  });

  test('an address: forwarded with fixed parameters, the answer trimmed to what Find my farm uses', async () => {
    const r = await call(owner, '/farm/geo/search?q=' + encodeURIComponent('  Farm Lane,   Ames '));
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.place.display_name, AMES.display_name);
    assert.deepEqual(r.json.data.place.geojson, AMES.geojson);
    assert.equal(r.json.data.place.place_id, undefined);
    assert.equal(geo.calls.length, 1);
    const c = geo.calls[0];
    assert.equal(c.path, '/search');
    assert.equal(c.query.get('q'), 'Farm Lane, Ames');
    assert.equal(c.query.get('format'), 'jsonv2');
    assert.equal(c.query.get('polygon_geojson'), '1');
    assert.equal(c.query.get('limit'), '1');
  });

  test('nothing about the visitor reaches the geocoder', async () => {
    await call(owner, '/farm/geo/reverse?lat=42.0&lon=-93.65', { cookie: 'session=abc', 'x-forwarded-for': '203.0.113.9' });
    const h = geo.calls[0].headers;
    assert.equal(h.authorization, undefined);
    assert.equal(h.cookie, undefined);
    assert.equal(h['x-forwarded-for'], undefined);
    assert.equal(h['x-tenant-id'], undefined);
    assert.equal(h['user-agent'], 'Report.Farm');
  });

  test('a pin: rounded to six places, and a repeat is answered from the cache', async () => {
    const a = await call(owner, '/farm/geo/reverse?lat=42.00000049&lon=-93.6');
    assert.equal(a.status, 200, a.text);
    assert.equal(geo.calls[0].path, '/reverse');
    assert.deepEqual([geo.calls[0].query.get('lat'), geo.calls[0].query.get('lon')], ['42', '-93.6']);
    const b = await call(owner, '/farm/geo/reverse?lat=42.0&lon=-93.6');
    assert.equal(b.json.data.cached, true);
    assert.equal(geo.calls.length, 1);
  });

  test('bad input is refused before anything is sent', async () => {
    for (const [path, error] of [['/farm/geo/search', 'geo_missing_q'], ['/farm/geo/search?q=a', 'geo_missing_q'], [`/farm/geo/search?q=${'x'.repeat(201)}`, 'geo_q_too_long'],
      ['/farm/geo/search?q=Ames%00x', 'geo_bad_q'], ['/farm/geo/reverse?lat=91&lon=0', 'geo_bad_latlon'], ['/farm/geo/reverse?lat=1e1&lon=0', 'geo_bad_latlon'],
      ['/farm/geo/reverse?lat=41', 'geo_bad_latlon']]) {
      const r = await call(owner, path);
      assert.equal(r.status, 400, path);
      assert.equal(r.json.error, error, path);
    }
    assert.equal((await call(owner, '/farm/geo/search?q=Ames', {})).status, 200);
    assert.equal(geo.calls.length, 1);
  });

  test('nothing found is an empty answer, not an error', async () => {
    geo.answer = (u) => (u.pathname === '/search' ? [200, []] : [200, { error: 'Unable to geocode' }]);
    const s = await call(owner, '/farm/geo/search?q=Nowhere%20at%20all');
    assert.deepEqual([s.status, s.json.data.place], [200, null]);
    const r = await call(owner, '/farm/geo/reverse?lat=42.05&lon=-93.7');
    assert.deepEqual([r.status, r.json.data.place], [200, null]);
  });

  test('the geocoder failing: 502 with plain words and no internal text; not kept', async () => {
    geo.answer = () => [500, 'psycopg error at /var/lib/postgresql'];
    const r = await call(owner, '/farm/geo/search?q=Broken%20Road');
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'geocoder_unavailable');
    assert.match(r.json.message, /isn't answering/);
    assert.doesNotMatch(r.text, /psycopg|var\/lib|127\.0\.0\.1/);
    geo.answer = null;
    assert.equal((await call(owner, '/farm/geo/search?q=Broken%20Road')).status, 200, 'a failure is not cached');
  });

  test('no geocoder set up: 503 the screen can show, and nothing is sent', async () => {
    delete process.env.NOMINATIM_URL;
    const r = await call(owner, '/farm/geo/search?q=Ames%20Iowa%20again');
    assert.equal(r.status, 503);
    assert.equal(r.json.error, 'geocoder_unconfigured');
    assert.match(r.json.message, /isn't set up.*Drop a pin/);
    assert.equal(geo.calls.length, 0);
  });

  test('each account has its own lookups a minute; over it, 429 with Retry-After', async () => {
    let last;
    for (let i = 0; i < 21; i++) last = await call(rival, `/farm/geo/search?q=Field%20${i}`);
    assert.equal(last.status, 429, last.text);
    assert.equal(last.json.error, 'geo_rate_limited');
    assert.ok(Number(last.headers.get('retry-after')) >= 1);
    assert.equal(geo.calls.length, 20);
    // Another account is not held up by it.
    assert.equal((await call(owner, '/farm/geo/search?q=Other%20account')).status, 200);
  });

  test('the switch: with auto-trace paused, the lookup is refused', async () => {
    await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['paused', CAPS]);
    try {
      const r = await call(owner, '/farm/geo/search?q=Switched%20off');
      assert.ok([402, 403].includes(r.status), r.text);
      assert.equal(geo.calls.length, 0);
    } finally {
      await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
    }
  });
});
