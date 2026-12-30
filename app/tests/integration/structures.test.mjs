// Structures: buildings from our copy of FEMA's files and ponds from a public map, looked up
// once, kept, and never invented.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeSources, BUILDINGS, WATER } from '../fixtures/structures-sources.mjs';
import { setBuildings, loaded } from '../fixtures/fema-structures/seed.mjs';

const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
process.env.STRUCTURES_WATER_URL = `http://127.0.0.1:${PORT}/usgs`;
process.env.STRUCTURES_PLACES_URL = `http://127.0.0.1:${PORT}/noaa`;
const harness = await import('./harness.mjs');
const { start, stop, login, raw } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { default: feature, refreshFarm, runDue } = await import('../../api/v1/farm/features/structures/feature.mjs');

const CAP = 'scan.structures';
let src; let owner; let manager; let viewer; let rival; let farm; let theirs;
const state = (s) => db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, CAP]);
const outline = (w, s, e, n, id = farm) => db.query(
  'UPDATE farm.farm_profile SET boundaries = ST_Multi(ST_MakeEnvelope($2, $3, $4, $5, 4326))::geography WHERE id = $1', [id, w, s, e, n]);
const path = (id = farm) => `/farm/farms/${id}/structures`;
const look = async (who = viewer, id = farm) => { const r = await who.get(path(id)); assert.equal(r.status, 200, r.text); return r.data; };
const kept = async (id = farm) => (await all('SELECT * FROM farm.farm_structures WHERE farm_id = $1', [id]))[0];
// Due now, and the five-minute floor between lookups passed.
const due = () => db.query('UPDATE farm.farm_structures SET next_try_at = now(), started_at = NULL');
const unfloor = () => db.query(`UPDATE farm.farm_structures SET started_at = now() - interval '6 minutes'`);
const asked = (k) => src.sent(k).length;
// Lookups that went outside: the ponds map. Buildings are read from our own table.
const maps = () => asked('ponds');

before(async () => {
  src = await startFakeSources(PORT);
  await start();
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [owner.tenant]);
  [{ id: theirs }] = await all(
    `INSERT INTO farm.farm_profile (tenant_id, name, boundaries) VALUES ($1, 'Their farm', ST_Multi(ST_MakeEnvelope(-93.70, 41.99, -93.66, 42.02, 4326))::geography) RETURNING id`, [rival.tenant]);
});
after(async () => { try { await stop(); } finally { await src.close(); } });
beforeEach(async () => {
  src.reset(); src.calls.length = 0; src.agents.clear();
  await state('on');
  await db.query('DELETE FROM farm.farm_structures');
  await setBuildings(db, BUILDINGS);
  await outline(-93.70, 41.99, -93.66, 42.02);   // about 2,700 acres, around the demo zone
});

describe('the first look', () => {
  test('lists the buildings and ponds inside the farm, and the next look asks nobody', async () => {
    const r = await look();
    assert.deepEqual([r.status, r.working, r.us_share, r.buildings.status, r.ponds.status], ['ok', false, null, 'ok', 'ok']);
    const b = r.buildings;
    assert.deepEqual([b.count, b.total_sqft, b.unsized, b.unplaced], [3, 5200 + 2398, 1, 0], 'the one outside the outline is not counted');
    assert.deepEqual(b.largest.map((x) => [x.kind, x.use, x.sqft]),
      [['Agriculture', 'Agriculture', 5200], ['Residential', 'Single Family Dwelling', 2398], [null, 'Unclassified', null]]);
    assert.deepEqual([b.imaged_from, b.imaged_to], ['2025-07-14', '2025-07-14']);
    assert.deepEqual(b.by_kind.map((k) => [k.kind, k.count, k.sqft]), [['Agriculture', 1, 5200], ['Residential', 1, 2398], [null, 1, null]]);
    const p = r.ponds;
    assert.deepEqual([p.count, p.unreadable], [2, 0], 'the river and the far lake are not ponds of this farm');
    assert.equal(p.largest[0].name, null);
    assert.ok(p.largest[0].acres_inside > 8 && p.largest[0].acres_inside < 11, `pond ${p.largest[0].acres_inside}`);
    assert.equal(p.largest[0].crosses_edge, false);
    assert.equal(p.largest[0].mapped, '2023-09-14');
    const edge = p.largest[1];
    assert.equal(edge.name, 'Edge Lake');
    assert.equal(edge.crosses_edge, true);
    assert.ok(Math.abs(edge.acres_inside / edge.acres - 0.25) < 0.02, `a quarter inside: ${edge.acres_inside} of ${edge.acres}`);
    assert.ok(r.acres > 2500 && r.acres < 3000);
    assert.ok(r.missing.some((m) => m.what === 'field_edges') && r.missing.some((m) => m.what === 'tunnels'));
    assert.deepEqual(r.sources.map((x) => x.part), ['buildings', 'ponds', 'place']);
    assert.equal(r.sources[0].licence_url, 'https://creativecommons.org/licenses/by/4.0/');
    assert.deepEqual(b.editions, [{ state: 'IA', edition: '2026-09-13' }]);
    assert.deepEqual([asked('places'), asked('buildings'), asked('ponds')], [1, 0, 1], 'one question to each map, none for buildings');
    assert.deepEqual((await kept()).states, ['IA']);
    const n = src.calls.length;
    assert.deepEqual(await look(owner), r); assert.deepEqual(await look(manager), r);
    assert.equal(src.calls.length, n);
  });
  test('only a rounded box leaves us, and nothing at all for buildings', async () => {
    await look();
    for (const k of ['ponds', 'places']) {
      assert.equal(src.sent(k)[0].geometry, '-93.701,41.989,-93.659,42.021', k);
      assert.equal(src.sent(k)[0].inSR, '4326');
    }
    assert.equal(asked('buildings'), 0);
    assert.equal(src.sent('places')[0].outFields, 'state');
    assert.deepEqual([...src.agents], ['ReportFarm']);
    const everything = JSON.stringify(src.calls).toLowerCase();
    for (const secret of [owner.tenant, farm, viewer.id, 'demo', 'corn', 'authorization', 'cookie', '@']) assert.equal(everything.includes(secret.toLowerCase()), false, secret);
  });
  test('a farm with no boundary uses its zones', async () => {
    await db.query('UPDATE farm.farm_profile SET boundaries = NULL WHERE id = $1', [farm]);
    const r = await look();
    assert.equal(r.status, 'ok');
    assert.equal(src.sent('ponds')[0].geometry, '-93.701,41.989,-93.659,42.021', 'the demo zone is -93.70,41.99 to -93.66,42.02');
    assert.equal(r.buildings.count, 3);
  });
  test('a map that comes in pages is read to the end', async () => {
    src.pageSize = 1;
    const r = await look();
    assert.deepEqual([r.buildings.count, r.ponds.count], [3, 2]);
    assert.deepEqual(src.sent('ponds').map((q) => q.resultOffset), ['0', '1', '2']);
  });
  test('more buildings than we read for one farm: said, not cut short', async () => {
    await db.query(`INSERT INTO platform.fema_structure (state, edition, occ_cls, sqfeet, latitude, longitude, geom)
      SELECT 'IA', '2026-09-13', 'Agriculture', 600, 42.0, -93.69 + i * 0.0000005, ST_Multi(ST_MakeEnvelope(-93.69 + i * 0.0000005, 42.0, -93.69 + i * 0.0000005 + 0.0000002, 42.0000002, 4326))
        FROM generate_series(1, 50000) i`);
    const r = await look();
    assert.deepEqual(r.buildings, { status: 'none', why: 'too_many' });
    assert.equal(r.ponds.status, 'ok');
  });
});

describe('what is missing stays missing', () => {
  test('a building without a size has none, and the total adds only known sizes', async () => {
    const r = await look();
    const unsized = r.buildings.largest.find((x) => x.sqft === null);
    assert.ok(unsized);
    assert.equal(r.buildings.total_sqft, 7598);
  });
  test('a building the map sends without a position is counted as unplaced, not guessed', async () => {
    await setBuildings(db, [...BUILDINGS, { ...BUILDINGS[0], LATITUDE: null }]);
    assert.equal((await look()).buildings.unplaced, 1);
  });
  test('a size or date no building has is not believed', async () => {
    await setBuildings(db, [{ ...BUILDINGS[0], SQFEET: 1e308, IMAGE_DATE: 1 }, { ...BUILDINGS[1], SQFEET: 1e308 }]);
    const b = (await look()).buildings;
    assert.deepEqual([b.count, b.total_sqft, b.unsized, b.imaged_from], [2, null, 2, '2025-07-14']);
    assert.ok(b.by_kind.every((k) => k.sqft === null));
  });
  test('a pond with a broken outline is counted as unreadable and said, not taken as no pond', async () => {
    src.water = [...WATER, { label: 'Lake', name: 'Broken', box: [-93.68, 42.0, -93.679, 42.001], geometry: { type: 'Polygon', coordinates: [[['a', 'b'], [1, 2]]] }, date: null }];
    const r = await look();
    assert.deepEqual([r.ponds.status, r.ponds.count, r.ponds.unreadable], ['ok', 2, 1]);
    assert.equal((await kept()).error, null);
  });
  test('a state whose FEMA file is not loaded: said so by name, never "none" or "failed", and the ponds still show', async () => {
    await loaded(db, 'IA', null);
    const r = await look();
    assert.deepEqual([r.status, r.ponds.status, r.ponds.count], ['ok', 'ok', 2]);
    assert.deepEqual(r.buildings, { status: 'not_loaded', missing: [{ state: 'IA', name: 'Iowa' }], loaded: [] });
    assert.equal((await kept()).error, null, 'not a failure');
    assert.equal(asked('buildings'), 0, 'nobody else is asked instead');
    const [{ days }] = await all('SELECT extract(epoch FROM next_try_at - now()) / 86400 AS days FROM farm.farm_structures WHERE farm_id = $1', [farm]);
    assert.ok(days > 179, 'no retry on a clock: nothing changes until the file is loaded');
    await unfloor();
    assert.deepEqual(await look(), r, 'still not loaded: the next visit asks nobody');
    assert.equal(await refreshFarm(owner.tenant, farm), 'fresh');
    assert.equal(maps(), 1);
  });
  test('"not loaded" clears itself once the state is loaded: on the next visit, or the worker within the hour', async () => {
    await loaded(db, 'IA', null);
    assert.equal((await look()).buildings.status, 'not_loaded');
    await loaded(db, 'IA'); await unfloor();
    const r = await look();
    assert.deepEqual([r.buildings.status, r.buildings.count], ['ok', 3]);
    assert.equal(maps(), 2);
    await db.query('DELETE FROM farm.farm_structures'); await loaded(db, 'IA', null);
    await look(); await loaded(db, 'IA'); await unfloor();
    assert.equal(await refreshFarm(owner.tenant, farm), 'ok', 'the worker\'s claim takes it too');
    assert.equal((await look()).buildings.count, 3);
  });
  test('an error inside a 200 is a failure, not an empty farm', async () => {
    src.mapError = ['ponds'];
    const r = await look();
    assert.deepEqual([r.buildings.status, r.ponds.status], ['ok', 'failed']);
  });
  test('the ponds map down: the buildings still show, and the failed part says so', async () => {
    src.down.ponds = true;
    const r = await look();
    assert.deepEqual([r.buildings.status, r.buildings.count, r.ponds.status], ['ok', 3, 'failed']);
    assert.match((await kept()).error, /^ponds: the USGS water body map answered 503/);
  });
  test('a farm across a state line needs both states\' files: the missing one is named, and no partial count is shown', async () => {
    src.counties = [{ state: 'IA', box: [-94.2, 41.8, -93.68, 42.3] }, { state: 'NE', box: [-93.68, 41.8, -93.4, 42.3] }];
    const r = await look();
    assert.deepEqual(r.buildings, { status: 'not_loaded', missing: [{ state: 'NE', name: 'Nebraska' }], loaded: [{ state: 'IA', name: 'Iowa' }] });
    assert.equal((await kept()).error, null);
    assert.deepEqual((await kept()).states, ['IA', 'NE']);
    await setBuildings(db, [], { state: 'NE' });
    await unfloor();
    const again = await look();
    assert.deepEqual([again.buildings.status, again.buildings.count], ['ok', 3]);
    assert.deepEqual(again.buildings.editions.map((e) => e.state), ['IA', 'NE']);
    assert.equal(asked('places'), 1, 'the states were kept');
  });
  test('a failed look again keeps what we had, with its date', async () => {
    const first = await look();
    await due(); src.down.ponds = true;
    const r = await look();
    assert.deepEqual([r.buildings.status, r.buildings.count, r.buildings.retrying], ['ok', 3, false]);
    assert.deepEqual([r.ponds.status, r.ponds.count, r.ponds.at, r.ponds.retrying], ['ok', 2, first.ponds.at, true]);
    assert.equal(asked('places'), 1, 'where the farm is was known already');
    src.reset(); await due();
    const back = await look();
    assert.deepEqual([back.buildings.retrying, back.ponds.retrying], [false, false]);
  });
  test('a count kept from before, in states not loaded now, is replaced by "not loaded", never shown as current', async () => {
    // As a real row looked: a zero from the Esri map before our copy, then failing hourly.
    src.counties = [{ state: 'KS', box: [-94.2, 41.8, -93.68, 42.3] }, { state: 'NE', box: [-93.68, 41.8, -93.4, 42.3] }];
    await loaded(db, 'NE', null);   // an earlier test loads it
    await look();
    const shape = (await kept()).shape;
    await db.query(`UPDATE farm.farm_structures SET buildings = $2::jsonb, error = 'buildings: no FEMA buildings file is loaded for KS, NE', next_try_at = now()
      WHERE farm_id = $1`, [farm, JSON.stringify({ at: new Date(Date.now() - 3 * 86_400_000).toISOString(), data: { count: 0, by_kind: [], largest: [], unsized: 0, unplaced: 0, imaged_to: null, total_sqft: null, imaged_from: null } })]);
    await unfloor();
    const r = await look();
    assert.deepEqual(r.buildings, { status: 'not_loaded', missing: [{ state: 'KS', name: 'Kansas' }, { state: 'NE', name: 'Nebraska' }], loaded: [] });
    const k = await kept();
    assert.deepEqual([k.shape, k.error, k.states], [shape, null, ['KS', 'NE']]);
  });
  test('an answer kept far longer than we look again is called old', async () => {
    await look();
    await db.query(`UPDATE farm.farm_structures SET buildings = jsonb_set(buildings, '{at}', to_jsonb((now() - interval '300 days')::text)), next_try_at = now() + interval '1 day'`);
    assert.equal((await look()).buildings.status, 'old');
  });
  test('a changed outline is looked up again and never shows the old facts', async () => {
    await look();
    await outline(-93.691, 41.995, -93.679, 42.003);   // only the pond and the barn
    await unfloor();
    const r = await look();
    assert.deepEqual([r.buildings.count, r.ponds.count], [1, 1]);
    assert.deepEqual([asked('places'), maps()], [2, 2]);
  });
  test('changing the outline again and again asks the maps at most once every five minutes', async () => {
    await look();
    assert.equal(maps(), 1);
    for (const [i, w] of [-93.695, -93.694, -93.693].entries()) {
      await outline(w, 41.995, -93.679, 42.003);
      const r = await look(manager);
      assert.deepEqual([r.status, r.buildings.status], ['pending', 'pending'], `change ${i + 1}: the old outline's facts are not shown`);
    }
    assert.equal(maps(), 1, 'nobody was asked inside five minutes');
    await unfloor();
    const r = await look(manager);
    assert.equal(r.status, 'ok');
    assert.equal(maps(), 2);
  });
});

describe('where it does not apply', () => {
  test('far outside the United States: told so, and nobody is asked', async () => {
    await outline(2.30, 48.84, 2.34, 48.86);
    const r = await look();
    assert.equal(r.status, 'outside_us');
    assert.equal(await refreshFarm(owner.tenant, farm), 'outside_us');
    assert.equal(src.calls.length, 0);
  });
  for (const [where, box] of [
    ['southern Ontario', [-80.52, 43.0, -80.50, 43.01]],
    ['near Monterrey, Mexico', [-100.32, 25.70, -100.30, 25.71]],
    ['Baja California', [-115.52, 32.0, -115.50, 32.01]],
    ['southern Manitoba', [-97.52, 49.2, -97.50, 49.21]],
    ['just north of the county map, standing in for Canada', [-93.70, 43.6, -93.66, 43.63]],
  ]) {
    test(`${where}, inside the rough US boxes: the county map says it is not US land, and neither map is asked`, async () => {
      await outline(...box);
      const r = await look();
      assert.equal(r.status, 'outside_us');
      assert.equal(r.buildings, undefined, 'no "none on the map" for land the map does not cover');
      assert.deepEqual([asked('places'), maps()], [1, 0]);
      assert.equal((await kept()).us_share, 0);
      assert.equal((await look()).status, 'outside_us');
      assert.equal(await refreshFarm(owner.tenant, farm), 'fresh', 'kept, not asked again');
      assert.equal(src.calls.length, 1);
    });
  }
  test('mostly across the border: outside; partly across: listed, with how much is not counted', async () => {
    await outline(-93.42, 42.0, -93.37, 42.01);   // two fifths on the county map
    assert.equal((await look()).status, 'outside_us');
    assert.equal(maps(), 0);
    await outline(-93.43, 42.0, -93.39, 42.01);   // three quarters on it
    await unfloor();
    const r = await look();
    assert.equal(r.status, 'ok');
    assert.ok(Math.abs(r.us_share - 0.75) <= 0.02, String(r.us_share));
    assert.equal(maps(), 1);
  });
  test('the county map down: nothing is listed, neither map is asked, and it is tried again in an hour', async () => {
    src.down.places = true;
    const r = await look();
    assert.deepEqual([r.status, r.buildings], ['place_failed', undefined]);
    assert.equal(maps(), 0);
    const k = await kept();
    assert.match(k.error, /^place: the NOAA county map answered 503/);
    assert.equal(k.us_share, null);
    assert.equal((await look()).status, 'place_failed');
    assert.equal(asked('places'), 1, 'not asked again before the hour');
    src.reset(); await due();
    assert.equal((await look()).status, 'ok');
  });
  test('a county map that sends broken outlines is a failure, not foreign land', async () => {
    src.raw.places = JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[['x', 1]]] }, properties: {} }] });
    assert.equal((await look()).status, 'place_failed');
    assert.equal(maps(), 0);
  });
  test('a big farm: its buildings are read, and USGS is not asked about its ponds', async () => {
    await outline(-93.75, 41.95, -93.55, 42.10);   // the demo's whole box, about 68,000 acres
    const r = await look();
    assert.deepEqual([r.status, r.buildings.status, r.buildings.count], ['ok', 'ok', 5], 'the two outside the small outline are inside this one');
    assert.deepEqual(r.ponds, { status: 'none', why: 'too_large', max_acres: 20000 });
    assert.deepEqual([asked('places'), asked('ponds')], [1, 0], 'the county map is asked; the water map is not');
    assert.equal((await kept()).error, null);
  });
  test('a farm too large to look up: told so, and nobody is asked', async () => {
    await outline(-93.90, 41.80, -93.55, 42.15);   // about 280,000 acres, still inside one box
    const r = await look();
    assert.deepEqual([r.status, r.max_acres], ['too_large', 250000]);
    assert.equal(src.calls.length, 0);
  });
  test('the catalogue says the new limits', async () => {
    const [{ limits_text: t }] = await all('SELECT limits_text FROM platform.capability WHERE id = $1', [CAP]);
    assert.match(t, /Farms over 250,000 acres, or spread more than about 20 miles across, are not looked up; on farms over 20,000 acres, ponds are not looked up\./);
    assert.doesNotMatch(t, /Farms over 20,000 acres, or/);
  });
  test('a long thin farm under the acre limit but too wide for one box: told so, never left waiting', async () => {
    await outline(-93.95, 42.0, -93.55, 42.003);   // about 2,700 acres, 0.4° wide
    const r = await look();
    assert.deepEqual([r.status, r.max_miles], ['too_spread_out', 20]);
    assert.equal(await refreshFarm(owner.tenant, farm), 'too_spread_out');
    assert.equal((await look()).status, 'too_spread_out');
    assert.equal(src.calls.length, 0);
  });
  test('zones far apart with no boundary: told so, and nobody is asked', async () => {
    await db.query('UPDATE farm.farm_profile SET boundaries = NULL WHERE id = $1', [farm]);
    const [{ id: z }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
      VALUES ($1, $2, 'Far zone', 'field', ST_MakeEnvelope(-93.10, 42.0, -93.09, 42.01, 4326)::geography) RETURNING id`, [owner.tenant, farm]);
    try {
      assert.equal((await look()).status, 'too_spread_out');
      assert.equal(src.calls.length, 0);
    } finally { await db.query('DELETE FROM farm.zone WHERE id = $1', [z]); }
  });
  test('a farm with no outline and no zones: told so', async () => {
    const [{ id }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Bare farm') RETURNING id`, [owner.tenant]);
    try {
      const r = await look(viewer, id);
      assert.equal(r.status, 'no_outline');
      assert.equal(src.calls.length, 0);
    } finally { await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [id]); }
  });
});

describe('who may see it', () => {
  test('another customer gets 404 for our farm, and we for theirs', async () => {
    assert.equal((await rival.get(path())).status, 404);
    assert.equal((await owner.get(path(theirs))).status, 404);
    assert.equal((await owner.get('/farm/farms/00000000-0000-0000-0000-000000000000/structures')).status, 404);
    assert.equal(src.calls.length, 0);
    assert.equal(await kept(theirs), undefined);
  });
  test('an id that is not one is refused', async () => {
    const r = await owner.get('/farm/farms/not-a-farm/structures');
    assert.ok([400, 404].includes(r.status), String(r.status));
  });
  test('a person limited to one supplier gets 404 for another supplier\'s farm, and nothing is asked or kept', async () => {
    const one = async (sql, p) => (await all(sql, p))[0];
    const limited = await login('viewer-s1', 'demo-buyer');
    const { id: s1 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Structures supplier one') RETURNING id`, [owner.tenant]);
    const { id: s2 } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Structures supplier two') RETURNING id`, [owner.tenant]);
    const { id: other } = await one(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id, boundaries)
      VALUES ($1, 'Other supplier farm', $2, ST_Multi(ST_MakeEnvelope(-93.70, 41.99, -93.66, 42.02, 4326))::geography) RETURNING id`, [owner.tenant, s2]);
    const { supplier_id: was } = await one('SELECT supplier_id FROM farm.farm_profile WHERE id = $1', [farm]);
    await db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [farm, s1]);
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, s1]);
    try {
      assert.equal((await limited.get(path(other))).status, 404);
      assert.equal(src.calls.length, 0);
      assert.equal(await kept(other), undefined);
      await look(owner, other);   // the owner may: now something is kept for it
      const n = src.calls.length;
      assert.equal((await limited.get(path(other))).status, 404, 'still hidden once something is kept');
      assert.equal(src.calls.length, n);
      assert.equal((await look(limited)).status, 'ok', 'their own supplier\'s farm');
    } finally {
      await db.query('UPDATE iam.user_profile SET supplier_id = NULL WHERE id = $1', [limited.id]);
      await db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [farm, was]);
      await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [other]);
      await db.query('DELETE FROM farm.supplier WHERE id = ANY($1)', [[s1, s2]]);
    }
  });
  test('the feature only reads: its one route is a GET, and a viewer\'s visits change only what the maps said', async () => {
    assert.deepEqual(feature.routes.map((r) => [r.method, r.needs, r.reading]), [['GET', 'view', true]]);
    const before = await all('SELECT id, boundaries::text AS b FROM farm.farm_profile WHERE id = $1', [farm]);
    await look(viewer); await look(viewer);
    assert.deepEqual(await all('SELECT id, boundaries::text AS b FROM farm.farm_profile WHERE id = $1', [farm]), before);
    assert.equal(maps(), 1, 'the second visit asked nobody');
  });
  test('signed out: refused', async () => {
    assert.equal((await raw('GET', path())).status, 401);
  });
});

describe('switches', () => {
  test('switched off: refused, and nobody is asked', async () => {
    await state('planned');
    for (const who of [viewer, owner]) assert.equal((await who.get(path())).status, 403);
    assert.equal(await refreshFarm(owner.tenant, farm), 'not_released');
    assert.deepEqual(await runDue(), {});
    assert.equal(src.calls.length, 0);
  });
  test('paused: what was kept stays readable, and nothing new is fetched', async () => {
    const first = await look();
    await state('paused'); await due();
    const r = await look();
    assert.deepEqual(r, first);
    assert.equal(src.calls.length, 2);
    await db.query('DELETE FROM farm.farm_structures');
    assert.equal((await look()).status, 'paused');
    assert.equal(src.calls.length, 2);
  });
  test('running twice changes nothing', async () => {
    assert.equal(await refreshFarm(owner.tenant, farm), 'ok');
    const once = await kept();
    assert.equal(await refreshFarm(owner.tenant, farm), 'fresh');
    assert.deepEqual(await kept(), once);
    assert.equal(src.calls.length, 2);
  });
});

describe('the worker', () => {
  test('looks up every due farm of customers who may use it, once', async () => {
    const out = await runDue();
    assert.ok(out.ok >= 1 && !out.failed, JSON.stringify(out));
    assert.ok(await kept(farm));
    const calls = src.calls.length;
    const again = await runDue();
    assert.equal(again.ok ?? 0, 0, JSON.stringify(again));
    assert.equal(src.calls.length, calls, 'nobody is asked twice');
    await state('paused');
    await due();
    const paused = await runDue();
    assert.equal(paused.ok ?? 0, 0, JSON.stringify(paused));
    assert.equal(src.calls.length, calls);
  });
  test('a slow map does not hold the page; the look finishes behind it', async () => {
    src.slow = 10_000; src.slowOnly = ['ponds'];
    const t = Date.now();
    const r = await look();
    assert.ok(Date.now() - t < 9_500, 'the page answered in time');
    assert.deepEqual([r.status, r.working], ['pending', true]);
    await new Promise((ok) => { setTimeout(ok, 11_000); });
    assert.equal((await look()).status, 'ok');
  });
});
