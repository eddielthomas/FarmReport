// Irrigation planning through the API: an estimate from the stored forecast, the crop
// and stage chosen for a zone, and who may see or change them.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startFakeSoil } from '../fixtures/irrigation-planning-soil.mjs';
import { hourly, storeForecast } from '../fixtures/irrigation-planning-forecast.mjs';

// The land module's three sources, all stand-ins: nothing here uses the network.
const SOIL_PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
Object.assign(process.env, {
  SOIL_DATA_URL: `http://127.0.0.1:${SOIL_PORT}/soil`, CROP_MAP_URL: `http://127.0.0.1:${SOIL_PORT}/crops`, PYTHON_BIN: process.execPath,
  LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)) });
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const rules = await import('../../api/v1/farm/features/irrigation-planning/rules.mjs');
const { kcFor } = await import('../../api/v1/farm/features/irrigation-planning/crops.mjs');
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');

const NAME = 'irrigation-planning';
const MIGRATION = fileURLToPath(new URL('../../api/v1/db/sql/415_feat_irrigation-planning.sql', import.meta.url));
const H = 3_600_000; const TZ = 'America/Chicago'; const LAT = 42.03;
const day = rules.localDay(TZ);

let soil; let owner; let manager; let viewer; let rival; let farm; let zone; let rivalFarm; let rivalZone; let asShipped;
const state = (s, ids = [NAME, 'scan.weather']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const page = (who = viewer, f = farm) => who.get(`/farm/farms/${f}/${NAME}`);
const choose = (body, who = manager, f = farm, z = zone) => who.put(`/farm/farms/${f}/${NAME}/zones/${z}`, body);
const chosen = () => all('SELECT zone_id, crop, stage, updated_at, updated_by FROM farm.irrigation_zone ORDER BY zone_id');
const tomorrow = (n = 1) => rules.addDays(day(Date.now()), n);
// Stores a forecast and returns what the rules make of it, for comparing with the API.
async function give(shape, { count = 200, age } = {}) {
  const hours = hourly(Date.now(), count, shape);
  await storeForecast(db, { tenantId: owner.tenant, farmId: farm, hours, lat: LAT, tz: TZ, age });
  return rules.week({ tz: TZ, lat: LAT, hours }, Date.now());
}
const on = (date, values) => (_i, t) => (day(t) === date ? values : {});

before(async () => {
  soil = await startFakeSoil(SOIL_PORT);
  await start();
  [asShipped] = await all('SELECT built, state, depends_on, summary, limits_text FROM platform.capability WHERE id = $1', [NAME]);
  // In the test only: switch it on and put it in every plan. The demo customer's plan does not include it.
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [NAME]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: rivalFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, timezone) VALUES ($1, 'Rival Farm', 'America/Chicago') RETURNING id`, [rival.tenant]);
  [{ id: rivalZone }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival zone', 'irrigation-zone',
       ST_GeogFromText('POLYGON((-93.60 42.00, -93.59 42.00, -93.59 42.01, -93.60 42.01, -93.60 42.00))')) RETURNING id`, [rival.tenant, rivalFarm]);
});
after(async () => { await stop(); await soil.close(); });
beforeEach(async () => {
  await state('on'); await state('planned', ['scan.land', 'land-profile']);
  for (const t of ['farm.irrigation_zone', 'farm.weather_forecast', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
  soil.calls.length = 0;
});

describe('the estimate', () => {
  test('no forecast: no numbers, only the choices to make', async () => {
    const r = await page();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.status, r.data.days, r.data.issued_at, r.data.tz], ['no_forecast', [], null, null]);
    const [z, ...more] = r.data.zones;
    assert.equal(more.length, 0);
    assert.deepEqual([z.id, z.crop, z.stage, z.chosen_at, z.coefficient, z.soil_water, z.days, z.total], [zone, null, null, null, null, null, [], null]);
    assert.ok(z.acres > 0 && z.name.length > 0);
    assert.ok(r.data.crops.some((c) => c.id === 'corn-grain' && c.name === 'Corn for grain'));
    assert.deepEqual(r.data.stages.map((s) => s.id), ['initial', 'development', 'mid', 'late']);
    assert.deepEqual(r.data.rain_rule, { share: 0.5, min_chance: 50, min_share_of_reference: 0.2 });
  });

  test('a forecast but no crop chosen: the days are there, the zone has no numbers', async () => {
    const want = await give();
    const r = (await page()).data;
    assert.equal(r.status, 'ok'); assert.equal(r.tz, TZ); assert.ok(Date.parse(r.issued_at) <= Date.now());
    assert.deepEqual(r.days, want.map(rules.publicDay));
    assert.deepEqual(r.days.map((d) => d.date), [1, 2, 3, 4, 5, 6, 7].map(tomorrow), 'the seven days after today');
    assert.ok(r.days.every((d) => d.complete && d.low_f === 54 && d.high_f === 82 && d.reference_in > 0 && d.rain === 'none'));
    const [z] = r.zones;
    assert.equal(z.total, null);
    assert.ok(z.days.length === 7 && z.days.every((d) => d.use_in === null && d.need_in === null && d.rain_off_in === null));
  });

  test('a crop and stage chosen: inches a day and for the week, as the rules make them', async () => {
    const want = await give();
    const put = await choose({ crop: 'corn-grain', stage: 'mid' });
    assert.equal(put.status, 200, put.text);
    assert.deepEqual([put.data.zone_id, put.data.crop, put.data.stage, put.data.coefficient], [zone, 'corn-grain', 'mid', { value: 1.2, low: 1.2, high: 1.2 }]);
    const [z] = (await page()).data.zones;
    assert.deepEqual([z.crop, z.stage, z.coefficient], ['corn-grain', 'mid', { value: 1.2, low: 1.2, high: 1.2 }]);
    assert.ok(Date.now() - Date.parse(z.chosen_at) < 60_000);
    const expected = rules.zoneWeek(want, 1.2);
    assert.deepEqual(z.days, expected.days); assert.deepEqual(z.total, expected.total);
    assert.deepEqual([z.total.days, z.total.of, z.total.rain_off_in], [7, 7, 0]);
    assert.ok(z.total.use_in > 0.3 && z.total.use_in < 4 && z.total.need_in === z.total.use_in, `a plausible week for corn: ${z.total.use_in} in`);
    // Another stage of the same crop uses the table's other figures.
    await choose({ crop: 'corn-grain', stage: 'development' });
    const [young] = (await page()).data.zones;
    assert.deepEqual(young.coefficient, kcFor('corn-grain', 'development')); assert.ok(young.total.use_in < z.total.use_in);
  });

  test('missing forecast hours: no number for that day, and the total covers six of seven', async () => {
    const gap = hourly(Date.now(), 200).find((h) => day(h.t) === tomorrow(3)).t;
    const want = await give((_i, t) => (t === Date.parse(gap) ? { temp_c: null } : {}));
    await choose({ crop: 'soybeans', stage: 'mid' });
    const r = (await page()).data; const [z] = r.zones;
    assert.deepEqual(r.days.map((d) => d.complete), [true, true, false, true, true, true, true]);
    assert.deepEqual([r.days[2].reference_in, r.days[2].low_f, r.days[2].high_f, r.days[2].rain_counted_in, r.days[2].rain], [null, null, null, null, null]);
    assert.deepEqual(z.days[2], { date: tomorrow(3), use_in: null, rain_off_in: null, need_in: null });
    assert.deepEqual([z.total.days, z.total.of], [6, 7]);
    assert.deepEqual(z.total, rules.zoneWeek(want, 1.15).total);
    assert.equal(z.total.use_in, Math.round(z.days.reduce((a, d) => a + (d.use_in ?? 0), 0) * 100) / 100, 'the missing day adds nothing');
  });

  test('a forecast that ends during the seventh day gives that day no number', async () => {
    await give(undefined, { count: 168 });
    assert.deepEqual((await page()).data.days.map((d) => d.complete).slice(-2), [true, false]);
  });

  test('rain is counted when it is likely, and not when it is unlikely, slight or without an amount', async () => {
    const [likely, unlikely, slight, unknown] = [1, 2, 3, 4].map(tomorrow);
    const want = await give((_i, t) => ({
      [likely]: { rain_mm: 0.25, pop: 80 },       // about 6 mm in the day
      [unlikely]: { rain_mm: 0.25, pop: 30 },
      [slight]: { rain_mm: 0.01, pop: 90 },       // a quarter of a millimetre: it evaporates
      [unknown]: { rain_mm: null, pop: 90 },
    }[day(t)] ?? {}));
    await choose({ crop: 'alfalfa-hay', stage: 'mid' });
    const r = (await page()).data; const [z] = r.zones;
    assert.deepEqual(r.days, want.map(rules.publicDay));
    assert.deepEqual(r.days.slice(0, 5).map((d) => d.rain), ['counted', 'unlikely', 'small', 'no_amount', 'none']);
    const inches = (mm, date) => Math.round(mm * rules.hoursOfDay(date, day).length / 25.4 * 100) / 100;   // a day may have 23 or 25 hours
    assert.deepEqual(r.days.slice(0, 5).map((d) => [d.rain_in, d.rain_chance, d.rain_counted_in]),
      [[inches(0.25, likely), 80, inches(0.125, likely)], [inches(0.25, unlikely), 30, 0], [inches(0.01, slight), 90, 0], [null, 90, null], [0, 0, 0]]);
    // Half the likely rain comes off, but never more than the crop uses that day.
    const [wet, dry, , blank] = z.days;
    assert.equal(wet.rain_off_in, Math.min(wet.use_in, r.days[0].rain_counted_in)); assert.ok(wet.rain_off_in > 0);
    assert.equal(wet.need_in, Math.round((wet.use_in - wet.rain_off_in) * 100) / 100); assert.ok(wet.need_in >= 0);
    assert.deepEqual([dry.rain_off_in, dry.need_in], [0, dry.use_in]);
    assert.deepEqual([blank.rain_off_in, blank.need_in], [null, blank.use_in], 'no amount: nothing taken off, and not written as zero');
    assert.deepEqual([z.days, z.total], Object.values(rules.zoneWeek(want, 0.95)));
    assert.equal(z.total.rain_off_in, wet.rain_off_in, 'only the likely rain was taken off');
  });

  test('a forecast more than twelve hours old is not used', async () => {
    await give(undefined, { age: '13 hours' });
    await choose({ crop: 'corn-grain', stage: 'mid' });
    const r = (await page()).data;
    assert.deepEqual([r.status, r.days, r.zones[0].total, r.zones[0].days], ['no_forecast', [], null, []]);
    assert.equal(r.zones[0].crop, 'corn-grain', 'the choice is still shown');
  });

  test('the soil\'s water-holding figure is context: shown with the land profile, never part of the number', async () => {
    await give(); await choose({ crop: 'corn-grain', stage: 'mid' });
    const before = (await page()).data.zones[0];
    assert.equal(before.soil_water, null, 'no land profile, no figure');
    await state('on', ['scan.land', 'land-profile']);
    assert.equal((await page()).data.zones[0].soil_water, null, 'not looked up yet: still nothing');
    const { refreshFarm } = await import('../../api/v1/farm/land/land.mjs');
    assert.equal(await refreshFarm(owner.tenant, farm), 1);
    const calls = soil.calls.length;
    const z = (await page()).data.zones[0];
    assert.deepEqual(z.soil_water, { inches: 7.4, share: 0.95 });   // (0.65 x 7.1 + 0.30 x 8.0) / 0.95
    assert.deepEqual([z.days, z.total], [before.days, before.total], 'the estimate does not move');
    assert.equal(soil.calls.length, calls, 'looking at the page asks no outside service');
    await state('planned', ['land-profile']);
    assert.equal((await page()).data.zones[0].soil_water, null, 'not shown to a customer without the land profile');
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route and cannot reach the rows', async () => {
    await give(); await choose({ crop: 'corn-grain', stage: 'mid' });
    assert.equal((await page(rival)).status, 404);
    assert.equal((await choose({ crop: 'soybeans', stage: 'late' }, rival)).status, 404);
    assert.equal((await choose({ crop: 'soybeans', stage: 'late' }, rival, rivalFarm, zone)).status, 404, 'our zone under their farm');
    assert.equal((await choose({ crop: 'soybeans', stage: 'late' }, owner, farm, rivalZone)).status, 404, 'their zone under our farm');
    assert.equal((await choose({ crop: 'soybeans', stage: 'late' }, owner, farm, '00000000-0000-4000-8000-000000000000')).status, 404);
    assert.deepEqual((await chosen()).map((r) => [r.zone_id, r.crop, r.stage]), [[zone, 'corn-grain', 'mid']]);
    // Their own page is theirs alone.
    const theirs = (await page(rival, rivalFarm)).data;
    assert.deepEqual([theirs.status, theirs.zones.map((z) => [z.id, z.crop])], ['no_forecast', [[rivalZone, null]]]);
    // And under the row-level rules they cannot read or write our rows at all.
    const them = { tenant: { id: rival.tenant } };
    assert.equal((await withTenantConn(them, (c) => c.query('SELECT 1 FROM farm.irrigation_zone'))).rowCount, 0);
    assert.equal((await withTenantConn(them, (c) => c.query(`UPDATE farm.irrigation_zone SET crop = 'rice'`))).rowCount, 0);
    await assert.rejects(withTenantConn(them, (c) => c.query(
      `INSERT INTO farm.irrigation_zone (zone_id, tenant_id, farm_id, crop, stage) VALUES ($1, $2, $3, 'rice', 'mid')`, [rivalZone, owner.tenant, farm])), /row-level security/);
  });

  test('a viewer can look and cannot choose; managers and owners can', async () => {
    await give();
    assert.equal((await page(viewer)).status, 200);
    assert.equal((await choose({ crop: 'corn-grain', stage: 'mid' }, viewer)).status, 403);
    assert.deepEqual(await chosen(), []);
    assert.equal((await choose({ crop: 'corn-grain', stage: 'mid' }, manager)).status, 200);
    assert.equal((await choose({ crop: 'soybeans', stage: 'late' }, owner)).status, 200);
    assert.deepEqual((await chosen()).map((r) => [r.crop, r.stage, r.updated_by]), [['soybeans', 'late', owner.id]]);
  });

  test('off: refused and nothing stored. Paused: reading works, choosing does not. No forecast scan: refused', async () => {
    await give();
    await state('planned', [NAME]);
    assert.deepEqual([(await page()).status, (await choose({ crop: 'corn-grain', stage: 'mid' })).status], [403, 403]);
    assert.deepEqual(await chosen(), []);
    await state('on', [NAME]); await choose({ crop: 'corn-grain', stage: 'mid' });
    await state('paused', [NAME]);
    const r = await page();
    assert.deepEqual([r.status, r.data.status, r.data.zones[0].crop, r.data.zones[0].total.days], [200, 'ok', 'corn-grain', 7]);
    assert.equal((await choose({ crop: 'soybeans', stage: 'mid' })).status, 403);
    assert.deepEqual((await chosen()).map((x) => x.crop), ['corn-grain']);
    await state('on', [NAME]); await state('planned', ['scan.weather']);
    assert.deepEqual([(await page()).status, (await choose({ crop: 'soybeans', stage: 'mid' })).status], [403, 403], 'it depends on the forecast');
    await state('on'); await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [NAME]);
    try { assert.equal((await page()).status, 402, 'not in the plan'); }
    finally { await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [NAME]); }
    assert.equal(soil.calls.length, 0, 'nothing was fetched at any point');
  });

  test('bad input is refused and changes nothing', async () => {
    const bad = [
      {}, [], 'corn-grain', 7, null, { crop: 'corn-grain' }, { stage: 'mid' }, { crop: 'hemp', stage: 'mid' }, { crop: 'corn-grain', stage: 'flowering' },
      { crop: 'corn-grain', stage: null }, { crop: null, stage: 'mid' }, { crop: 7, stage: 'mid' }, { crop: ['corn-grain'], stage: 'mid' }, { crop: 'corn-grain', stage: ['mid'] },
      { crop: '__proto__', stage: 'mid' }, { crop: 'constructor', stage: 'mid' }, { crop: 'corn-grain', stage: 'toString' }, { crop: 'CORN-GRAIN', stage: 'mid' },
      { crop: 'corn-grain', stage: 'mid', kc: 2 }, { crop: 'corn-grain', stage: 'mid', tenant_id: rival.tenant }, { crop: 'x'.repeat(5000), stage: 'mid' },
    ];
    for (const b of bad) assert.equal((await choose(b)).status, 400, JSON.stringify(b)?.slice(0, 80));
    const broken = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/farm/farms/${farm}/${NAME}/zones/${zone}`, {
      method: 'PUT', body: '{"crop":', headers: { authorization: `Bearer ${manager.token}`, 'x-tenant-id': manager.tenant, 'x-access-pass': manager.pass, 'content-type': 'application/json' } });
    assert.equal(broken.status, 400);
    assert.equal((await manager.get(`/farm/farms/not-an-id/${NAME}`)).status, 404);
    assert.equal((await manager.put(`/farm/farms/${farm}/${NAME}/zones/not-an-id`, { crop: 'corn-grain', stage: 'mid' })).status, 404);
    assert.deepEqual(await chosen(), []);
  });

  test('the same choice twice changes nothing; clearing it takes the numbers away again', async () => {
    await give();
    await choose({ crop: 'potatoes', stage: 'initial' });
    const [first] = await chosen(); const pageOnce = (await page()).data;
    const again = await choose({ crop: 'potatoes', stage: 'initial' }, owner);
    assert.equal(again.status, 200); assert.equal(again.data.chosen_at, first.updated_at.toISOString());
    assert.deepEqual(await chosen(), [first], 'not even the date or who chose it');
    assert.deepEqual((await page()).data, pageOnce, 'and looking twice gives the same answer');
    const cleared = await choose({ crop: null, stage: null });
    assert.deepEqual([cleared.status, cleared.data.crop, cleared.data.stage, cleared.data.coefficient], [200, null, null, null]);
    assert.deepEqual(await chosen(), []);
    assert.equal((await choose({ crop: null, stage: null })).status, 200, 'clearing twice is fine');
    const [z] = (await page()).data.zones;
    assert.deepEqual([z.crop, z.coefficient, z.total], [null, null, null]);
  });

  test('a crop we no longer list counts as not chosen', async () => {
    await give();
    await db.query(`INSERT INTO farm.irrigation_zone (zone_id, tenant_id, farm_id, crop, stage) VALUES ($1, $2, $3, 'hemp', 'mid')`, [zone, owner.tenant, farm]);
    const [z] = (await page()).data.zones;
    assert.deepEqual([z.crop, z.stage, z.coefficient, z.total], [null, null, null, null]);
  });
});

describe('the catalogue', () => {
  test('ships built but not switched on, depending on the forecast only, and says what it leaves out', () => {
    assert.deepEqual([asShipped.built, asShipped.state, asShipped.depends_on], [true, 'planned', ['scan.weather']]);
    assert.match(asShipped.limits_text, /measured water use is not included/);
    assert.match(asShipped.summary, /estimate/i);
  });
  test('the migration can run twice, and never switches anything on or rewrites edited wording', async () => {
    await choose({ crop: 'corn-grain', stage: 'mid' }, owner);
    await state('testing', [NAME]);
    await db.query(`UPDATE platform.capability SET limits_text = 'Edited by the owner.' WHERE id = $1`, [NAME]);
    await db.query(readFileSync(MIGRATION, 'utf8'));
    const [c] = await all('SELECT built, state, depends_on, limits_text FROM platform.capability WHERE id = $1', [NAME]);
    assert.deepEqual(c, { built: true, state: 'testing', depends_on: ['scan.weather'], limits_text: 'Edited by the owner.' });
    assert.equal((await chosen()).length, 1, 'and keeps what customers chose');
    assert.equal((await all(`SELECT 1 FROM platform.capability_check WHERE capability_id = $1 AND gate = 'tests'`, [NAME])).length, 1);
    await db.query('UPDATE platform.capability SET limits_text = $2 WHERE id = $1', [NAME, asShipped.limits_text]);
  });
});
