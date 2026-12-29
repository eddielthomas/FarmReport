// The address rule (owner, 2026-12-29): "For farming, address data only inside the area the
// user sets up the account for; none outside it." Through the real /api/v1 router, real
// sign-in and the test database, with a stand-in Nominatim and a stand-in gateway on this
// machine. Nothing here reaches the internet.
//
// The account's area is its farms, parcels, zones and sourcing regions
// (api/v1/farm/account-area.mjs). demo-buyer's is central Iowa (the demo farm, its parcel,
// zone and the "Central Iowa" region: -93.75..-93.55, 41.95..42.10); Lincoln, Nebraska is
// outside it.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, square } = harness;
const GEO_PORT = fakePort(13); const GW_PORT = fakePort(14); const APP_PORT = fakePort(15);
// After the harness (which sets its own gateway env), before the API modules are loaded.
process.env.NOMINATIM_URL = `http://127.0.0.1:${GEO_PORT}`;
process.env.NOMINATIM_PER_MINUTE = '500';
delete process.env.NOMINATIM_PUBLIC_FALLBACK;
process.env.ALPHAGEO_GATEWAY_ORIGIN = `http://127.0.0.1:${GW_PORT}`;
process.env.ALPHAGEO_HARVEST_TOKEN = 'address-rule-token';
delete process.env.ALPHAGEO_GATEWAY_BASIC;
process.env.EMAIL_DRAIN_DISABLED = '1';
let handleV1;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, args) => (await db.query(sql, args)).rows[0];
const CAPS = ['auto-trace', 'farm-setup'];

const IN = { lat: 42.0, lon: -93.65 };          // inside the demo farm
const OUT = { lat: 40.81, lon: -96.7 };         // Lincoln, Nebraska
const AMES = { display_name: '1 Farm Lane, Ames, Story County, Iowa', lat: '42.03', lon: '-93.62',
  geojson: { type: 'Polygon', coordinates: [[[-93.625, 42.025], [-93.615, 42.025], [-93.615, 42.035], [-93.625, 42.025]]] } };
const LINCOLN = { display_name: '9 Other Road, Lincoln, Lancaster County, Nebraska', lat: '40.81', lon: '-96.70',
  geojson: { type: 'Polygon', coordinates: [[[-96.705, 40.805], [-96.695, 40.805], [-96.695, 40.815], [-96.705, 40.805]]] } };
const ADDRESS_TEXT = /Farm Lane|Other Road|Lincoln|Lancaster|Elm Street|68508|50010/;

// --- the stand-in Nominatim --------------------------------------------------------------
const geo = { calls: [], place: AMES };
const geoServer = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  geo.calls.push({ path: u.pathname, query: u.searchParams });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(u.pathname === '/search' ? [geo.place] : geo.place));
});

// --- the stand-in gateway: a cadastral parcel with every kind of address on it --------------
const parcelAt = ({ lat, lon }, street) => ({
  ok: true, source: 'cadastral', tier: 'T2', area_ha: 32,
  parcel: { type: 'Feature', geometry: square(lon - 0.001, lat - 0.001), properties: { area_ha: 32, SITUS_ADDR: street, PROP_ZIP: '68508' } },
  twinSeed: { geom: square(lon - 0.001, lat - 0.001), config: { address: street, area_ha: 32 } },
  addressAtPoint: { address: street },
});
const gw = { calls: [], answer: null };
const gwServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const b = body ? JSON.parse(body) : {};
    gw.calls.push({ path: new URL(req.url, 'http://x').pathname, body: b });
    const out = gw.answer ? gw.answer(b) : parcelAt(b.point ?? IN, '12 Elm Street, Ames');
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(typeof out === 'string' ? out : JSON.stringify(out));
  });
});

// --- the app, in this process --------------------------------------------------------------
const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } }
  catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, path) {
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, {
    headers: { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass }, signal: AbortSignal.timeout(15_000) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, text };
}
const pin = (p) => `lat=${p.lat}&lon=${p.lon}`;
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });

let owner; let manager; let viewer; let limited; let fresh; let nebraskaFarm;
before(async () => {
  await Promise.all([listen(geoServer, GEO_PORT), listen(gwServer, GW_PORT)]);
  await start();
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  await listen(appServer, APP_PORT);
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', ['on', CAPS]);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  await db.query(`INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ('address-new', 'New account', 'pro', 'active')`);
  [owner, manager, viewer, limited, fresh] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('manager-prairie', 'demo-buyer'), login('owner', 'address-new')]);
  // A second supplier with a farm near Lincoln. The person limited to the demo farm's
  // supplier does not have it in their area; the owner does.
  const prairie = await one(`SELECT supplier_id AS id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [owner.tenant]);
  assert.ok(prairie?.id, 'the demo farm has a supplier');
  const other = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Plains supplier') RETURNING id`, [owner.tenant]);
  nebraskaFarm = await one(`INSERT INTO farm.farm_profile (tenant_id, supplier_id, name, boundaries)
    VALUES ($1, $2, 'Plains farm', ST_Multi(ST_GeomFromGeoJSON($3))::geography) RETURNING id`,
  [owner.tenant, other.id, JSON.stringify(square(-96.72, 40.79, 0.04))]);
  await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, prairie.id]);
  // Until a test needs it, Lincoln is outside the owner's area too.
  await db.query('UPDATE farm.farm_profile SET boundaries = NULL WHERE id = $1', [nebraskaFarm.id]);
});
after(async () => { await close(appServer); await stop(); await Promise.all([close(geoServer), close(gwServer)]); });
beforeEach(() => { geo.calls.length = 0; geo.place = AMES; gw.calls.length = 0; gw.answer = null; });

describe('what the account\'s area is', () => {
  test('the demo farm is inside, Lincoln is not; a new account has no area yet', async () => {
    const { pointInAccountArea } = await import('../../api/v1/farm/account-area.mjs');
    const req = (who) => ({ tenant: { id: who.tenant }, user: { sub: who.id } });
    assert.deepEqual(await pointInAccountArea(req(owner), IN.lat, IN.lon), { inside: true, known: true });
    assert.deepEqual(await pointInAccountArea(req(owner), OUT.lat, OUT.lon), { inside: false, known: true });
    assert.deepEqual(await pointInAccountArea(req(fresh), IN.lat, IN.lon), { inside: false, known: false });
    assert.deepEqual(await pointInAccountArea(req(owner), 95, 0), { inside: false, known: false }, 'not a point');
  });
});

describe('address lookup at a pin (reverse)', () => {
  test('inside the area: looked up, and the address is shown', async () => {
    const r = await call(owner, `/farm/geo/reverse?${pin(IN)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.place.display_name, AMES.display_name);
    assert.equal(geo.calls.length, 1);
  });
  test('outside the area: never sent to the geocoder, and no address comes back', async () => {
    geo.place = LINCOLN;
    const r = await call(owner, `/farm/geo/reverse?${pin(OUT)}`);
    assert.deepEqual([r.status, r.json.data.place, r.json.data.withheld], [200, null, 'outside_account_area']);
    assert.equal(geo.calls.length, 0);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a pin inside whose nearest address is outside: dropped', async () => {
    geo.place = LINCOLN;
    const r = await call(owner, '/farm/geo/reverse?lat=41.99&lon=-93.7');
    assert.equal(geo.calls.length, 1);
    assert.deepEqual([r.json.data.place, r.json.data.withheld], [null, 'outside_account_area']);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a new account, which has no area yet: no pin is looked up, onboarding still gets an answer', async () => {
    const r = await call(fresh, `/farm/geo/reverse?${pin(IN)}`);
    assert.deepEqual([r.status, r.json.data.place], [200, null]);
    assert.equal(geo.calls.length, 0);
  });
});

describe('address search (forward), which sets up a farm', () => {
  test('a place inside the area: its address is shown', async () => {
    const r = await call(owner, '/farm/geo/search?q=1%20Farm%20Lane%20Ames');
    assert.equal(r.json.data.place.display_name, AMES.display_name);
  });
  test('a place outside the area: where it is, so the farm can be set up, but never its address', async () => {
    geo.place = LINCOLN;
    const r = await call(owner, '/farm/geo/search?q=9%20Other%20Road%20Lincoln');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.withheld, 'address_outside_account_area');
    assert.deepEqual(r.json.data.place.geojson, LINCOLN.geojson);
    assert.deepEqual([r.json.data.place.lat, r.json.data.place.lon], [LINCOLN.lat, LINCOLN.lon]);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a new account finds its first farm: the outline, without the address', async () => {
    const r = await call(fresh, '/farm/geo/search?q=1%20Farm%20Lane%20Ames');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data.place.geojson, AMES.geojson);
    assert.equal(r.json.data.place.display_name, undefined);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('once the farm is saved, the same search shows its address (the area grew to include it)', async () => {
    const made = await fresh.post('/farm/farms', { name: 'First farm', boundaries: square(-93.63, 42.02, 0.02) });
    assert.equal(made.status, 201, made.text);
    const r = await call(fresh, '/farm/geo/search?q=1%20Farm%20Lane%20Ames');
    assert.equal(r.json.data.place.display_name, AMES.display_name);
    const p = await call(fresh, `/farm/geo/reverse?${pin(OUT)}`);
    assert.equal(p.json.data.place, null, 'and still nothing outside it');
  });
});

describe('parcel lookup through the gateway', () => {
  test('a pin inside: the parcel with its address', async () => {
    const r = await call(owner, `/farm/gw/parcel?${pin(IN)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.addressAtPoint.address, '12 Elm Street, Ames');
    assert.equal(r.json.address_withheld, undefined);
  });
  test('a pin outside: the outline is kept, every address field is gone', async () => {
    gw.answer = (b) => parcelAt(b.point, '9 Other Road, Lincoln');
    const r = await call(owner, `/farm/gw/parcel?${pin(OUT)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(gw.calls.length, 1);
    assert.equal(r.json.address_withheld, true);
    assert.equal(r.json.addressAtPoint, undefined);
    assert.deepEqual(r.json.twinSeed.config, { area_ha: 32 });
    assert.deepEqual(r.json.parcel.geometry, parcelAt(OUT, '').parcel.geometry);
    assert.equal(r.json.source, 'cadastral');
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a typed address whose parcel is outside: the outline, no address', async () => {
    gw.answer = () => parcelAt(OUT, '9 Other Road, Lincoln');
    const r = await call(owner, '/farm/gw/parcel-by-address?q=9%20Other%20Road%20Lincoln');
    assert.equal(r.json.address_withheld, true);
    assert.ok(r.json.parcel.geometry);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a typed address whose parcel is inside: shown', async () => {
    const r = await call(owner, '/farm/gw/parcel-by-address?q=12%20Elm%20Street%20Ames');
    assert.equal(r.json.addressAtPoint.address, '12 Elm Street, Ames');
  });
  test('an answer that cannot be read, so cannot be cleaned, is not passed on', async () => {
    gw.answer = () => '{"addressAtPoint": {"address": "9 Other Road, Lincoln"}';
    const r = await call(owner, `/farm/gw/parcel?${pin(OUT)}`);
    assert.equal(r.status, 502, r.text);
    assert.doesNotMatch(r.text, ADDRESS_TEXT);
  });
  test('a new account: its first parcel, without the address', async () => {
    const r = await call(fresh, `/farm/gw/parcel?${pin(OUT)}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.address_withheld, true);
    assert.ok(r.json.parcel.geometry);
  });
});

describe('whose area', () => {
  test('someone limited to one supplier: only that supplier\'s land is their area', async () => {
    await db.query('UPDATE farm.farm_profile SET boundaries = ST_Multi(ST_GeomFromGeoJSON($2))::geography WHERE id = $1',
      [nebraskaFarm.id, JSON.stringify(square(-96.72, 40.79, 0.04))]);
    try {
      geo.place = LINCOLN;
      const o = await call(owner, `/farm/geo/reverse?${pin(OUT)}`);
      assert.equal(o.json.data.place.display_name, LINCOLN.display_name, 'the owner has the Plains farm in the area');
      const l = await call(limited, `/farm/geo/reverse?${pin(OUT)}`);
      assert.deepEqual([l.status, l.json.data.place], [200, null], l.text);
      assert.doesNotMatch(l.text, ADDRESS_TEXT);
      const p = await call(limited, `/farm/gw/parcel?${pin(OUT)}`);
      assert.equal(p.json.address_withheld, true);
      geo.place = AMES;
      const mine = await call(limited, `/farm/geo/reverse?${pin(IN)}`);
      assert.equal(mine.json.data.place.display_name, AMES.display_name, 'their own supplier\'s farm is still looked up');
    } finally {
      await db.query('UPDATE farm.farm_profile SET boundaries = NULL WHERE id = $1', [nebraskaFarm.id]);
    }
  });
  test('another account\'s farm is not this account\'s area', async () => {
    const rival = await login('owner', 'acme-produce');
    const r = await call(rival, `/farm/geo/reverse?${pin(IN)}`);
    assert.deepEqual([r.status, r.json.data.place], [200, null], r.text);
    assert.equal(geo.calls.length, 0);
  });
  test('only people who may set up a farm look up: a viewer is refused, a manager is not', async () => {
    for (const path of [`/farm/geo/reverse?${pin(IN)}`, '/farm/geo/search?q=Ames', `/farm/gw/parcel?${pin(IN)}`, '/farm/gw/parcel-by-address?q=Ames']) {
      assert.equal((await call(viewer, path)).status, 403, path);
      assert.equal((await call(manager, path)).status, 200, path);
    }
  });
});

describe('the inherited sales screens', () => {
  test('organisation and lead addresses are not open to farm roles', async () => {
    for (const who of [owner, manager, viewer]) {
      for (const path of ['/sales/leads', '/crm/organizations']) assert.equal((await call(who, path)).status, 403, path);
    }
  });
});
