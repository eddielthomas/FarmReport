// Orchard and vineyard tools through the API: which blocks lag, which sit lowest, who
// may see it, and that it only ever reads.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// The land profile (which the frost hint reads) asks USDA and runs a reader. Here both
// are stand-ins, set before anything is imported. Nothing in this file uses the network.
const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;   // fakePort(1)
Object.assign(process.env, {
  SOIL_DATA_URL: `http://127.0.0.1:${PORT}/soil`, CROP_MAP_URL: `http://127.0.0.1:${PORT}/crops`, PYTHON_BIN: process.execPath,
  LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)),
});
const harness = await import('./harness.mjs');
const { start, stop, login, square, fakePort } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { refreshFarm } = await import('../../api/v1/farm/land/land.mjs');

const usda = { calls: 0 };
// Both USDA services answer "this place is not on the map": only heights matter here.
const server = http.createServer((req, res) => {
  usda.calls++; req.resume();
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(req.url === '/crops/query' ? '{"features":[{"attributes":{"Year":2024}}]}' : '{}');
});

const CAPS = ['orchard', 'scan.optical', 'land-profile', 'scan.land'];
let owner; let manager; let viewer; let rival; let farm; let small;
const zone = {};   // name → id, on the main farm
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const inPlan = (id) => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
const look = (who = viewer, f = farm) => who.get(`/farm/farms/${f}/orchard`);
const addZone = async (f, name, lon, type = 'field') => (await all(
  `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, $4, ST_GeomFromGeoJSON($5)::geography) RETURNING id`,
  [owner.tenant, f, name, type, JSON.stringify(square(lon, 42.03))]))[0].id;
// One clear pass over a zone, `ago` days back.
const reading = (zoneId, ago, value, f = farm) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', date_trunc('hour', now()) - make_interval(days => $6::int))`,
  [owner.tenant, f, zoneId, `orchard-test:${zoneId}:${ago}`, value, ago]);
const height = (zoneId, terrain) => db.query('UPDATE farm.land_profile SET terrain = $2::jsonb WHERE outline_id = $1', [zoneId, JSON.stringify(terrain)]);
const ft = (low_ft, high_ft) => ({ data: { low_ft, high_ft, slope_mean_pct: 2, slope_shares: [1, 0, 0, 0, 0] }, at: new Date().toISOString() });
const block = (r, name) => r.data.vigor.blocks.find((b) => b.name === name);
const counts = async () => (await all(
  `SELECT (SELECT count(*) FROM farm.observation) AS readings, (SELECT count(*) FROM farm.alert) AS alerts, (SELECT count(*) FROM farm.zone) AS zones,
          (SELECT count(*) FROM farm.land_profile) AS land, (SELECT count(*) FROM email.outbox) AS emails, (SELECT count(*) FROM farm.report) AS reports,
          (SELECT count(*) FROM billing.credit_hold) AS holds, (SELECT count(*) FROM platform.event) AS events`))[0];

before(async () => {
  assert.equal(PORT, fakePort(1));
  await new Promise((r) => { server.listen(PORT, '127.0.0.1', r); });
  await start();
  // A new database has everything off, and the demo customer's plan does not include this.
  await state('on'); for (const id of CAPS) await inPlan(id);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]);
  const [first] = await all('SELECT id, name FROM farm.zone WHERE farm_id = $1', [farm]);   // the demo farm's one zone
  zone.Pivot = first.id;
  zone.North = await addZone(farm, 'North', -93.61);
  zone.Creek = await addZone(farm, 'Creek', -93.62);
  zone.Hill = await addZone(farm, 'Hill', -93.63);
  zone.Shed = await addZone(farm, 'Machine shed', -93.64, 'barn');
  // A second farm with two blocks only.
  const made = await owner.post('/farm/farms', { name: 'Two blocks', boundaries: { type: 'MultiPolygon', coordinates: [square(-93.4, 42.1, 0.01).coordinates] } });
  assert.equal(made.status, 201, made.text);
  small = made.data.id;
  zone.A = await addZone(small, 'A', -93.4); zone.B = await addZone(small, 'B', -93.39);
  // The land profile the way the platform fills it in. The stand-in reader gives every outline the same height.
  assert.equal(await refreshFarm(owner.tenant, farm), 5);
});
// The stand-in is closed whatever happens, or a failed start would leave this run holding its place.
after(async () => { try { await stop(); } finally { server.closeAllConnections(); server.close(); } });
beforeEach(async () => {
  await state('on');
  for (const id of CAPS) await inPlan(id);
  await db.query('DELETE FROM farm.observation WHERE farm_id = ANY($1)', [[farm, small]]);
  for (const id of [zone.Pivot, zone.North, zone.Creek, zone.Hill, zone.Shed]) await height(id, ft(984, 1017));
  usda.calls = 0;
});

// Four blocks read two days ago; Creek is well behind the others.
const season = async () => {
  await reading(zone.Pivot, 2, 0.7); await reading(zone.North, 2, 0.68); await reading(zone.Hill, 2, 0.66);
  await reading(zone.Creek, 62, 0.58); await reading(zone.Creek, 2, 0.5);
};

describe('block vigor', () => {
  test('names the block that lags well behind the others, for anyone in the account', async () => {
    await season();
    const r = await look(viewer);
    assert.equal(r.status, 200, r.text);
    const v = r.data.vigor;
    assert.deepEqual([v.status, v.middle, v.compared, v.age_days, v.stale], ['ok', 0.67, 4, 2, false]);
    assert.deepEqual(v.blocks.map((b) => [b.name, b.reading.value, b.gap, b.lagging]),
      [['Creek', 0.5, -0.17, true], ['Hill', 0.66, -0.01, false], ['North', 0.68, 0.01, false], ['Center Pivot A', 0.7, 0.03, false]]);
    assert.deepEqual([block(r, 'Creek').earlier.value, block(r, 'Creek').change, block(r, 'North').earlier, block(r, 'North').change], [0.58, -0.08, null, null]);
    assert.ok(v.blocks.every((b) => b.acres > 0 && b.fresh && !b.unconfirmed));
    assert.deepEqual([r.data.left_out, r.data.settings.lag_gap, r.data.settings.min_blocks], [1, 0.15, 3], 'the shed is a zone, not a block');
    assert.ok(!r.text.includes('Machine shed'));
    for (const who of [owner, manager]) assert.deepEqual((await look(who)).data, r.data);
  });
  test('no clear readings: nothing to compare, and nothing is filled in', async () => {
    let r = await look();
    assert.deepEqual([r.data.vigor.status, r.data.vigor.middle, r.data.vigor.newest, r.data.vigor.age_days], ['no_readings', null, null, null]);
    for (const b of r.data.vigor.blocks) assert.deepEqual([b.reading, b.earlier, b.change, b.gap, b.lagging], [null, null, null, null, false], b.name);
    await reading(zone.North, 200, 0.7); await reading(zone.Creek, 200, 0.2); await reading(zone.Hill, 200, 0.7);
    r = await look();
    assert.equal(r.data.vigor.status, 'no_readings', 'readings from more than six months ago are not used');
  });
  test('three blocks are needed with a recent clear reading; two are not compared', async () => {
    await reading(zone.North, 2, 0.8); await reading(zone.Creek, 2, 0.3); await reading(zone.Hill, 40, 0.8);
    const r = await look();
    assert.deepEqual([r.data.vigor.status, r.data.vigor.compared, r.data.vigor.middle], ['too_few_readings', 2, null]);
    assert.deepEqual(r.data.vigor.blocks.map((b) => [b.name, b.reading?.value ?? null, b.fresh, b.gap, b.lagging]).sort(),
      [['Center Pivot A', null, false, null, false], ['Creek', 0.3, true, null, false], ['Hill', 0.8, false, null, false], ['North', 0.8, true, null, false]]);
  });
  test('a farm with fewer than three blocks has nothing to compare', async () => {
    await reading(zone.A, 2, 0.9, small); await reading(zone.B, 2, 0.2, small);
    const r = await look(viewer, small);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.vigor.status, r.data.vigor.middle, r.data.vigor.blocks.map((b) => [b.name, b.reading.value, b.gap, b.lagging])],
      ['too_few_blocks', null, [['A', 0.9, null, false], ['B', 0.2, null, false]]]);
    assert.deepEqual([r.data.frost.status, r.data.left_out], ['no_heights', 0]);
  });
  test('a sharp drop on the newest pass is held back until a second pass agrees', async () => {
    await reading(zone.Pivot, 2, 0.7); await reading(zone.North, 2, 0.68); await reading(zone.Hill, 2, 0.66);
    await reading(zone.Creek, 7, 0.69); await reading(zone.Creek, 2, 0.3);
    let r = await look();
    assert.deepEqual([block(r, 'Creek').reading.value, block(r, 'Creek').unconfirmed, block(r, 'Creek').lagging], [0.69, true, false]);
    await reading(zone.Creek, 1, 0.31);   // the next clear pass agrees
    r = await look();
    assert.deepEqual([block(r, 'Creek').reading.value, block(r, 'Creek').unconfirmed, block(r, 'Creek').lagging], [0.31, false, true]);
  });
  test('an old comparison says how old it is', async () => {
    await reading(zone.North, 30, 0.7); await reading(zone.Creek, 30, 0.5); await reading(zone.Hill, 30, 0.7);
    const v = (await look()).data.vigor;
    assert.deepEqual([v.status, v.age_days, v.stale, v.blocks[0].name, v.blocks[0].lagging], ['ok', 30, true, 'Creek', true]);
  });
});

describe('the frost hint', () => {
  test('lists the blocks lowest first, by the middle of each height range; a height we do not have stays unknown', async () => {
    await height(zone.North, ft(1010, 1040)); await height(zone.Creek, ft(984, 990)); await height(zone.Hill, ft(1031, 1100));
    await height(zone.Pivot, { none: 'no_map' }); await height(zone.Shed, ft(900, 905));
    const f = (await look()).data.frost;
    assert.deepEqual([f.status, f.spread_ft], ['ok', 79]);
    assert.deepEqual(f.blocks.map((b) => [b.name, b.low_ft, b.high_ft, b.mid_ft, b.above_lowest_ft, b.near_lowest]),
      [['Creek', 984, 990, 987, 0, true], ['North', 1010, 1040, 1025, 38, false], ['Hill', 1031, 1100, 1066, 79, false], ['Center Pivot A', null, null, null, null, null]]);
  });
  test('blocks at the same height give no hint', async () => {
    const f = (await look()).data.frost;
    assert.deepEqual([f.status, f.spread_ft], ['level', 0]);
  });
  test('a failed or missing look-up is not a height', async () => {
    for (const id of [zone.Pivot, zone.North, zone.Creek]) await height(id, { failed: true });
    assert.equal((await look()).data.frost.status, 'too_few');
    await height(zone.Hill, null);
    const f = (await look()).data.frost;
    assert.deepEqual([f.status, f.spread_ft, f.blocks.map((b) => b.low_ft)], ['no_heights', null, [null, null, null, null]]);
  });
  test('a customer without the land profile gets no heights, and the rest still works', async () => {
    await season();
    await state('planned', ['land-profile']);
    let r = await look();
    assert.deepEqual([r.status, r.data.frost, r.data.vigor.status], [200, { status: 'unavailable', spread_ft: null, blocks: [] }, 'ok']);
    assert.ok(!r.text.includes('low_ft'));
    await state('on', ['land-profile']);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'land-profile'`);
    r = await look();
    assert.equal(r.data.frost.status, 'unavailable', 'not in the plan either');
    await inPlan('land-profile'); await state('paused', ['land-profile']);
    assert.equal((await look()).data.frost.status, 'level', 'paused: what is stored stays readable');
  });
  test('asking never starts a land look-up', async () => {
    const r = await look(viewer, small);   // this farm's land has never been looked up
    assert.deepEqual([r.data.frost.status, r.data.frost.blocks.map((b) => [b.name, b.low_ft, b.above_lowest_ft])], ['no_heights', [['A', null, null], ['B', null, null]]]);
    await new Promise((x) => { setTimeout(x, 300); });
    assert.deepEqual([(await all('SELECT count(*)::int AS n FROM farm.land_profile WHERE farm_id = $1', [small]))[0].n, usda.calls], [0, 0]);
  });
});

describe('who may use it', () => {
  test('another customer gets 404, and so does a farm that does not exist', async () => {
    await season();
    assert.equal((await look(rival)).status, 404);
    assert.equal((await look(rival, small)).status, 404);
    assert.equal((await look(viewer, randomUUID())).status, 404);
    for (const bad of ['not-an-id', '1', `${farm}x`, "'%20OR%201=1"]) assert.equal((await viewer.get(`/farm/farms/${bad}/orchard`)).status, 404, bad);
    assert.equal((await harness.raw('GET', `/farm/farms/${farm}/orchard`, { pass: viewer.pass })).status, 401, 'not without signing in');
  });
  test('it only reads: there is nothing a viewer, or anyone, can change', async () => {
    await season();
    const had = await counts();
    for (const who of [viewer, manager, owner]) {
      for (const method of ['post', 'put', 'del']) assert.equal((await who[method](`/farm/farms/${farm}/orchard`, { lag_gap: 0 })).status, 404, method);
    }
    assert.deepEqual(await counts(), had);
    assert.equal((await look()).data.settings.lag_gap, 0.15);
  });
  test('off means refused, and nothing is asked of anyone', async () => {
    await season();
    await state('planned', ['orchard']);
    let r = await look(owner);
    assert.deepEqual([r.status, r.json.error, r.json.reason, r.data], [403, 'feature_not_available', 'not_released', undefined]);
    await state('on', ['orchard']); await state('planned', ['scan.optical']);
    assert.equal((await look(owner)).status, 403, 'what it depends on is off');
    await state('on', ['scan.optical']);
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'orchard'`);
    r = await look(owner);
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
    assert.equal(usda.calls, 0);
  });
  test('paused keeps it readable', async () => {
    await season();
    const on = await look();
    await state('paused', ['orchard']);
    const paused = await look();
    assert.equal(paused.status, 200, paused.text);
    assert.deepEqual(paused.data, on.data);
  });
  test('asking twice gives the same answer and changes nothing', async () => {
    await season();
    const had = await counts();
    const [a, b] = [await look(), await look()];
    assert.deepEqual(a.data, b.data);
    assert.deepEqual(await counts(), had);
    assert.equal(usda.calls, 0);
  });
  test('nothing in the address but the farm is read', async () => {
    await season();
    const plain = await look();
    const odd = await viewer.get(`/farm/farms/${farm}/orchard?lag_gap=0&tenant_id=${rival.tenant}&farm_id=${small}`);
    assert.deepEqual([odd.status, odd.data], [200, plain.data]);
  });
});
