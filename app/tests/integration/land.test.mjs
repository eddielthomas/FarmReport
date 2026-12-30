// Soil, crop history and slope: looked up once, kept, and never shown for the wrong outline.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = join(tmpdir(), `fake-land-${process.pid}`);
Object.assign(process.env, {
  SOIL_DATA_URL: 'http://127.0.0.1:5195/soil', CROP_MAP_URL: 'http://127.0.0.1:5195/crops', PYTHON_BIN: process.execPath,
  LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)), FAKE_LAND_MODE_FILE: MODE });
const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { refreshFarm, runDue } = await import('../../api/v1/farm/land/land.mjs');
const sources = await import('../../api/v1/farm/land/sources.mjs');

// The two USDA services.
const usda = { soilDown: false, cropsDown: false, empty: false, counts: {}, calls: [], bodies: [] };
const server = http.createServer(async (req, res) => {
  let body = ''; for await (const c of req) body += c;
  usda.calls.push(req.url); usda.bodies.push(decodeURIComponent(body.replace(/\+/g, ' ')));
  const send = (status, j) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
  if (req.url === '/soil') {
    if (usda.soilDown) return send(400, '<ServiceException>maintenance</ServiceException>');
    if (usda.empty) return send(200, {});
    if (body.includes('STIntersection')) return send(200, { Table: [['mukey', 'share'], ['11', '0.5'], ['12', '0.3'], ['13', '0.15'], ['14', '0.0001']] });
    if (body.includes('muaggatt')) return send(200, { Table: [['mukey', 'muname', 'drclassdcd', 'aws0100wta', 'flodfreqdcd', 'niccdcd'],
      ['11', 'Clarion loam', 'Well drained', '18.0', 'None', '2'], ['12', 'Coland clay loam', 'Poorly drained', '20.32', 'Occasional', '2'], ['13', 'Clarion loam', 'Well drained', '18.0', 'None', '2']] });
    return send(200, { Table: [['mukey', 'comppct_r', 'om_r', 'ph1to1h2o_r', 'sandtotal_r', 'claytotal_r'], ['11', '85', '3', '6.2', '45', '21'], ['11', '10', '9', '9', '9', '9'], ['12', '90', '7', '6.7', '22', null]] });
  }
  if (usda.cropsDown) return send(200, { error: { code: 500, message: 'down' } });   // how this service fails
  if (req.url === '/crops/query') return send(200, { features: [2007, 2007, 2022, 2023, 2024].map((Year) => ({ attributes: { Year } })) });
  const year = Number(/Year=(\d+)/.exec(usda.bodies.at(-1))[1]); const counts = Array(256).fill(0);
  if (!usda.empty) for (const [k, n] of Object.entries(usda.counts[year] ?? { [year % 2 ? 5 : 1]: 180, 176: 20, 0: 999 })) counts[k] = n;
  send(200, { histograms: [{ counts }] });
});

let ops; let grower; let rival; let farm; let zone;
const mode = (m) => writeFileSync(MODE, m);
const state = (s) => db.query(`UPDATE platform.capability SET state = $1 WHERE id IN ('scan.land', 'land-profile')`, [s]);
const look = (who = grower, f = farm) => who.get(`/farm/farms/${f}/land`);
const again = () => db.query('UPDATE farm.land_profile SET next_try_at = now()');

before(async () => {
  await new Promise((r) => { server.listen(5195, '127.0.0.1', r); });
  mode('ok'); await start();
  [ops, grower, rival] = await Promise.all([login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('ops', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(async () => { await stop(); server.closeAllConnections(); server.close(); rmSync(MODE, { force: true }); });
beforeEach(async () => {
  Object.assign(usda, { soilDown: false, cropsDown: false, empty: false, counts: {} }); usda.calls.length = 0; usda.bodies.length = 0;
  mode('ok'); await state('on'); await db.query('DELETE FROM farm.land_profile');
});

describe('a field', () => {
  test('the first look starts it, and the answer appears', async () => {
    const first = (await look()).data;
    assert.deepEqual([first.working, first.fields[0].id, first.fields[0].soil], [true, zone, null]);
    let r;
    for (let i = 0; i < 60; i++) { r = (await look()).data; if (!r.working) break; await new Promise((x) => setTimeout(x, 150)); }
    const f = r.fields[0];
    assert.equal(r.working, false);
    assert.deepEqual(f.soil.data.soils.map((s) => [s.name, s.share]), [['Clarion loam', 0.65], ['Coland clay loam', 0.3]], 'the same soil under two survey numbers is one row');
    assert.deepEqual([f.soil.data.soils[0].organic_pct, f.soil.data.soils[1].water_in, f.soil.data.soils[1].flooding, f.soil.data.soils[1].clay_pct], [3, 8, 'Occasional', null]);
    assert.equal(f.soil.data.mapped, 0.95);
    assert.deepEqual(f.crops.data.years.map((y) => [y.year, y.cover[0].name, y.cover[0].share]), [[2024, 'Corn', 0.9], [2023, 'Soybeans', 0.9], [2022, 'Corn', 0.9], [2007, 'Soybeans', 0.9]]);
    assert.deepEqual([f.terrain.data.low_ft, f.terrain.data.high_ft], [984, 1017]);
    const n = usda.calls.length; await look(); assert.equal(await refreshFarm(ops.tenant, farm), 0); assert.equal(usda.calls.length, n, 'kept, not asked again');
  });
  test('two visitors at once ask once', async () => {
    const r = await Promise.all([refreshFarm(ops.tenant, farm), refreshFarm(ops.tenant, farm)]);
    assert.deepEqual(r.sort(), [0, 1]);
  });
  test('one part failing leaves the others, and is tried again', async () => {
    usda.soilDown = true; await refreshFarm(ops.tenant, farm);
    let f = (await look()).data.fields[0];
    assert.deepEqual([f.soil.failed, !!f.crops.data, !!f.terrain.data], [true, true, true]);
    usda.soilDown = false; await again(); await refreshFarm(ops.tenant, farm);
    f = (await look()).data.fields[0]; assert.ok(f.soil.data);
    usda.cropsDown = true; mode('fail'); await again(); await refreshFarm(ops.tenant, farm);
    f = (await look()).data.fields[0]; assert.ok(f.crops.data && f.terrain.data, 'what we knew is not thrown away');
  });
  test('places and fields the maps do not cover say so', async () => {
    usda.empty = true; mode('nomap'); await refreshFarm(ops.tenant, farm);
    const f = (await look()).data.fields[0];
    assert.deepEqual([f.soil.none, f.crops.none, f.terrain.none], ['no_map', 'no_map', 'no_map']);
  });
  test('a field only a few pixels wide gets no crop history', async () => {
    for (const y of [2007, 2022, 2023, 2024]) usda.counts[y] = { 1: 9 };
    await refreshFarm(ops.tenant, farm);
    assert.equal((await look()).data.fields[0].crops.none, 'outline_too_small');
  });
});

describe('outlines', () => {
  test('a changed outline never shows the old one\'s facts', async () => {
    await refreshFarm(ops.tenant, farm);
    const [{ g }] = await all('SELECT ST_AsText(geom) AS g FROM farm.zone WHERE id = $1', [zone]);
    await db.query('UPDATE farm.zone SET geom = ST_GeomFromGeoJSON($2)::geography WHERE id = $1', [zone, JSON.stringify(square(-93.5, 42))]);
    const r = (await look()).data; assert.deepEqual([r.working, r.fields[0].soil], [true, null]);
    for (let i = 0; i < 60 && (await look()).data.working; i++) await new Promise((x) => setTimeout(x, 150));
    await db.query('UPDATE farm.zone SET geom = ST_GeogFromText($2) WHERE id = $1', [zone, g]);
  });
  test('a farm with no zones yet uses its own boundary', async () => {
    const made = await ops.post('/farm/farms', { name: 'No zones', boundaries: { type: 'MultiPolygon', coordinates: [square(-93.4, 42.1).coordinates] } });
    assert.equal(made.status, 201, made.text);
    assert.equal(await refreshFarm(ops.tenant, made.data.id), 1);
    const r = (await look(grower, made.data.id)).data; assert.deepEqual([r.fields.length, r.fields[0].name], [1, 'No zones']); assert.ok(r.fields[0].soil.data);
    await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [made.data.id]);
  });
  test('holes and either drawing direction are sent the way the crop map reads them', async () => {
    const ring = square(-93.5, 42, 0.01).coordinates[0]; const hole = square(-93.497, 42.003, 0.002).coordinates[0];
    const sent = async (coordinates) => { usda.bodies.length = 0; await sources.crops({ type: 'Polygon', coordinates }); return JSON.parse(/geometry=(\{.*?\}\})/.exec(usda.bodies[1])[1]).rings; };
    const a = await sent([ring, hole]); const b = await sent([[...ring].reverse(), [...hole].reverse()]);
    const turn = (r) => Math.sign(r.reduce((s, [x, y], i) => { const [x2, y2] = r[(i + 1) % r.length]; return s + (x2 - x) * (y2 + y); }, 0));
    assert.deepEqual([a.map(turn), b.map(turn)], [[1, -1], [1, -1]]);
  });
  test('only an outline can go into the soil query', async () => {
    for (const bad of ["POLYGON((0 0))'; DROP TABLE x", 'POINT(1 1)', '']) await assert.rejects(sources.soil(bad), /not an outline/);
  });
});

describe('who may see it', () => {
  test('not another customer; not while it is off; and then nothing is asked', async () => {
    assert.equal((await look(rival)).status, 404);
    await state('paused');
    assert.equal((await look()).status, 403); assert.equal(await refreshFarm(ops.tenant, farm), 'paused'); assert.equal(await runDue(), 0);
    assert.equal(usda.calls.length, 0);
  });
  test('the worker fills in farms nobody has opened, once', async () => {
    assert.ok((await runDue()) >= 1); assert.equal(await runDue(), 0);
  });
  test('nothing about the customer is sent', async () => {
    await refreshFarm(ops.tenant, farm);
    const sent = usda.bodies.join('\n'); for (const x of [ops.tenant, farm, zone, 'Demo', 'Center Pivot']) assert.ok(!sent.includes(x), x);
  });
});
