// Pasture and livestock tools through the API: heat levels from the stored forecast,
// the heat alert, and the pasture trend. Nothing here uses the network: the feature
// asks no outside service, and the forecast is put in the test database directly.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { checkFarm, checkAll } = await import('../../api/v1/farm/features/livestock/feature.mjs');

const H = 3_600_000;
const C = (f) => (f - 32) * 5 / 9;
const between = (a, b, v) => (i) => (i >= a && i < b ? v : undefined);
const hot = (v) => between(26, 32, v);          // six hours, a little more than a day from now

let owner; let manager; let viewer; let rival; let farm; let zone; let zone2; let rivalFarm; let rivalZone;
let T;                                           // the hour the last forecast starts at
const now = (h = 0) => T + h * H + 60_000;
const state = (s, ids = ['livestock']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const url = (what, f = farm) => `/farm/farms/${f}/livestock/${what}`;
const alerts = () => all(`SELECT * FROM farm.alert WHERE farm_id = $1 AND category = 'livestock-heat' ORDER BY dedup_key`, [farm]);
const emails = () => all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert' AND recipient_email = 'manager@demo-buyer.demo' ORDER BY created_at`);
const saved = async () => (await all('SELECT * FROM farm.livestock_farm WHERE farm_id = $1', [farm]))[0];
const check = (h) => checkFarm(manager.tenant, farm, now(h));

// f(i) is the heat index of hour i from now: null for "no humidity", undefined for a mild 60.
// At 100% humidity the index equals the temperature in °F.
async function giveForecast(f = () => undefined, { n = 168, age = '10 minutes' } = {}) {
  T = Math.floor(Date.now() / H) * H;
  const hours = Array.from({ length: n }, (_, i) => {
    const v = f(i);
    return { t: new Date(T + i * H).toISOString(), temp_c: v === null ? 30 : C(v ?? 60), rh: v === null ? null : 100, wind_kmh: 10, gust_kmh: 15, pop: 0, rain_mm: 0 };
  });
  await db.query(
    `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, supported, lat, lon, grid, tz, located_at, issued_at, fetched_at, hours, next_try_at)
     VALUES ($1, $2, 'National Weather Service', true, 42.03, -93.62, 'test', 'America/Chicago', now(), now(), now() - $4::interval, $3::jsonb, now() + interval '1 hour')
     ON CONFLICT (farm_id) DO UPDATE SET hours = EXCLUDED.hours, fetched_at = EXCLUDED.fetched_at, issued_at = EXCLUDED.issued_at`,
    [farm, manager.tenant, JSON.stringify(hours), age]);
}
const giveReadings = (zoneId, list) => Promise.all(list.map(([daysAgo, value]) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', now() - make_interval(days => $6))`,
  [manager.tenant, farm, zoneId, `livestock-${zoneId}-${daysAgo}`, value, daysAgo])));

before(async () => {
  await start();
  // A new database has everything off, and the demo customer's plan does not include this.
  await state('on', ['livestock', 'scan.weather', 'scan.land']);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'livestock' FROM platform.plan_version ON CONFLICT DO NOTHING`);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  const z = await manager.post(`/farm/farms/${farm}/zones`, { name: 'North pasture', type: 'pasture', geom: square(-93.65, 42.0) });
  assert.equal(z.status, 201, z.text); zone2 = z.data.id;
  const f = await rival.post('/farm/farms', { name: 'Their farm', boundaries: square(-93.1, 42.1) });
  assert.equal(f.status, 201, f.text); rivalFarm = f.data.id;
  const rz = await rival.post(`/farm/farms/${rivalFarm}/zones`, { name: 'Their zone', type: 'pasture', geom: square(-93.1, 42.1) });
  assert.equal(rz.status, 201, rz.text); rivalZone = rz.data.id;
});
after(stop);
beforeEach(async () => {
  await state('on', ['livestock', 'scan.weather', 'scan.land']); await state('testing', ['crop-health']);
  for (const t of ['farm.alert', 'farm.weather_forecast', 'farm.livestock_farm', 'farm.livestock_pasture']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM farm.observation WHERE measurement = 'ndvi'`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_alert'`);
});
const choose = async (species = 'beef') => assert.equal((await manager.put(url('species'), { species })).status, 200);

describe('heat levels on the page', () => {
  test('until the animals are chosen there are only the choices', async () => {
    await giveForecast(hot(90));
    const r = await viewer.get(url('heat'));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.species, r.data.status, r.data.days, r.data.next], [null, 'choose', [], null]);
    assert.deepEqual(r.data.choices.map((c) => c.key), ['beef', 'dairy', 'sheep', 'goats']);
    assert.equal(await check(), 'no_animals'); assert.equal((await alerts()).length, 0);
  });
  test('a manager chooses; the days then carry the levels for those animals', async () => {
    await giveForecast(() => 80);
    await choose('beef');
    const beef = (await viewer.get(url('heat'))).data;
    assert.deepEqual([beef.species, beef.status, beef.tz, beef.lead_days, beef.unknown_hours], ['beef', 'ok', 'America/Chicago', 3, 0]);
    assert.ok(beef.days.length >= 6 && beef.days.every((d) => d.level === 'Danger' && d.serious && d.peak === 80 && d.missing_hours <= 1), JSON.stringify(beef.days));
    assert.match(beef.days[1].text, /^The index peaks at 80 around .+\. \d\d hours at 75 or above\./);
    assert.deepEqual([beef.next.level, beef.next.serious], ['Danger', true]);
    await choose('sheep');                       // 80 is below the first level for sheep
    const sheep = (await viewer.get(url('heat'))).data;
    assert.ok(sheep.days.every((d) => d.level === null && d.peak === 80)); assert.equal(sheep.next, null);
    assert.match(sheep.days[1].text, /The first level starts at 82\.$/);
  });
  test('no forecast, or one too old to trust, is said to be missing', async () => {
    await choose();
    assert.deepEqual((({ status, days, next }) => [status, days, next])((await viewer.get(url('heat'))).data), ['no_forecast', [], null]);
    await giveForecast(hot(90), { age: '13 hours' });
    assert.deepEqual((({ status, days, next }) => [status, days, next])((await viewer.get(url('heat'))).data), ['no_forecast', [], null]);
    assert.equal(await check(), 'ok'); assert.equal((await alerts()).length, 0, 'and nothing is raised from it');
  });
  test('says whether the forecast is being renewed, which needs weather alerts', async () => {
    await choose();
    let v = (await viewer.get(url('heat'))).data;
    assert.deepEqual([v.status, v.forecast_kept], ['no_forecast', false], 'weather alerts are not on in a new database');
    await state('on', ['weather-alerts']);
    await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'weather-alerts' FROM platform.plan_version ON CONFLICT DO NOTHING`);
    try {
      v = (await viewer.get(url('heat'))).data;
      assert.deepEqual([v.status, v.forecast_kept], ['no_forecast', true]);
      await giveForecast(hot(80));
      assert.deepEqual((({ status, forecast_kept }) => [status, forecast_kept])((await viewer.get(url('heat'))).data), ['ok', true]);
    } finally { await state('planned', ['weather-alerts']); }
    assert.equal((await viewer.get(url('heat'))).data.forecast_kept, false);
  });
  test('hours the forecast says nothing about are shown as unknown, never as fine', async () => {
    // Twelve hours tomorrow with no humidity, and nothing at all from the fifth day on.
    await choose(); await giveForecast((i) => ((i >= 30 && i < 42) || i >= 100 ? null : undefined));
    const v = (await viewer.get(url('heat'))).data;
    assert.deepEqual([v.status, v.next, v.unknown_hours], ['ok', null, 12]);
    const last = v.days.at(-1);
    assert.deepEqual([last.level, last.peak, last.hot_hours, last.text], [null, null, null, 'No forecast for this day.']);
    assert.ok(last.missing_hours >= 23);
    assert.ok(v.days.some((d) => d.peak !== null && d.missing_hours > 0 && /no forecast\.$/.test(d.text)), 'a day with some hours says how many are missing');
  });
});

describe('the heat alert', () => {
  test('a hot spell ahead: one alert, one email, however often it is checked', async () => {
    await choose(); await giveForecast(hot(80));
    assert.equal(await check(), 'raised'); assert.equal(await check(), 'ok'); assert.equal((await checkAll(now())).ok, 1);
    const [a, ...more] = await alerts();
    assert.equal(more.length, 0);
    assert.deepEqual([a.status, a.severity, a.dedup_key, a.zone_id], ['open', 'high', 'livestock-heat:1', null]);
    assert.match(a.title, /^Heat stress forecast for beef cattle: Danger, /);
    assert.match(a.summary, /reach 80 around .+ For beef cattle that is the Danger level, which starts at 79\. It is at 75 or above for about 6 hours, (on|between) /);
    assert.deepEqual([a.evidence.species, a.evidence.level, a.evidence.peak], ['beef', 'danger', 80]);
    const sent = await emails();
    assert.equal(sent.length, 1);
    assert.deepEqual([sent[0].payload.vars.changes[0].title, sent[0].payload.vars.kind], [a.title, 'other']);
    assert.match(sent[0].payload.vars.note, /Forecasts change/);
    assert.deepEqual((await viewer.get(`/farm/alerts?farm_id=${farm}`)).data.map((x) => x.category), ['livestock-heat']);
  });
  test('a mild spell now and a worse one two days later: one alert, at the worse level, from the first check', async () => {
    await choose(); await giveForecast((i) => (i >= 2 && i < 6 ? 76 : i >= 50 && i < 55 ? 90 : undefined));
    const v = (await viewer.get(url('heat'))).data;
    assert.deepEqual([v.next.level, v.next.serious], ['Emergency', true]);
    assert.match(v.next.title, /: Emergency, /);
    assert.equal(await check(), 'raised');
    const [a, ...more] = await alerts();
    assert.equal(more.length, 0);
    assert.deepEqual([a.severity, a.evidence.level, a.evidence.peak], ['high', 'emergency', 90]);
    assert.equal(await check(6), 'ok', 'once the mild stretch has passed, nothing new to tell');
    assert.equal((await alerts()).length, 1); assert.equal((await emails()).length, 1);
  });
  test('a worse level is told, and the milder alert is withdrawn; a milder forecast afterwards is not news', async () => {
    await choose(); await giveForecast(hot(76)); await check();
    await giveForecast(hot(86));
    assert.equal(await check(), 'raised'); assert.equal(await check(), 'ok');
    const [first, second, ...more] = await alerts();
    assert.equal(more.length, 0);
    assert.deepEqual([first.status, first.close_reason, first.severity], ['resolved', 'forecast_changed', 'medium']);
    assert.deepEqual([second.status, second.severity, second.dedup_key], ['open', 'high', 'livestock-heat:2']);
    assert.match(second.title, /: Emergency, /);
    assert.equal((await emails()).length, 2);
    await giveForecast(hot(80));
    assert.equal(await check(), 'ok'); assert.equal((await alerts()).length, 2); assert.equal((await emails()).length, 2);
  });
  test('missing hours and a near miss do not call it off; a clearly cooler forecast does, and it can come back', async () => {
    await choose(); await giveForecast(hot(80)); await check();
    await giveForecast((i) => (i >= 20 ? null : undefined));
    assert.equal(await check(), 'ok'); assert.equal((await alerts())[0].status, 'open');
    await giveForecast(hot(74));
    assert.equal(await check(), 'ok'); assert.equal((await alerts())[0].status, 'open');
    await giveForecast();
    assert.equal(await check(), 'closed');
    assert.deepEqual((({ status, close_reason }) => [status, close_reason])((await alerts())[0]), ['resolved', 'forecast_changed']);
    assert.equal((await saved()).spell, null);
    assert.equal(await check(), 'ok');
    await giveForecast(hot(80));
    assert.equal(await check(), 'raised');
    assert.deepEqual((await alerts()).map((a) => a.status), ['resolved', 'open']); assert.equal((await emails()).length, 2);
  });
  test('a cool forecast that stops soon after the spell does not call it off: the hours after it are unknown', async () => {
    await choose(); await giveForecast(hot(80)); assert.equal(await check(), 'raised');
    await giveForecast(undefined, { n: 35 });       // cool, but ends three hours after the spell would have
    assert.equal(await check(), 'ok'); assert.equal((await alerts())[0].status, 'open');
    await giveForecast();                            // cool for the whole week
    assert.equal(await check(), 'closed'); assert.equal((await alerts())[0].close_reason, 'forecast_changed');
  });
  test('it closes when the spell is behind us', async () => {
    await choose(); await giveForecast(hot(80)); await check();
    assert.equal(await check(28), 'ok', 'still hot');
    assert.equal(await check(33), 'closed');
    assert.deepEqual((({ status, close_reason }) => [status, close_reason])((await alerts())[0]), ['resolved', 'passed']);
    assert.equal(await check(34), 'ok'); assert.equal((await alerts()).length, 1);
  });
  test('with no forecast to go by, it stays open until a day after the spell was to end', async () => {
    await choose(); await giveForecast(hot(80)); await check();
    await db.query(`UPDATE farm.weather_forecast SET fetched_at = now() - interval '13 hours'`);
    assert.equal(await check(40), 'ok'); assert.equal((await alerts())[0].status, 'open');
    assert.equal(await check(32 + 24 + 1), 'closed'); assert.equal((await alerts())[0].close_reason, 'passed');
  });
  test('closed by a person: the same spell stays quiet, a worse one does not', async () => {
    await choose(); await giveForecast(hot(80)); await check();
    assert.equal((await manager.post(`/farm/alerts/${(await alerts())[0].id}/resolve`, { reason: 'dealt_with' })).status, 200);
    assert.equal(await check(), 'ok'); assert.equal(await check(27), 'ok'); assert.equal((await alerts()).length, 1);
    await giveForecast(hot(86));
    assert.equal(await check(), 'raised'); assert.equal((await alerts()).length, 2);
  });
  test('other animals, other levels: the old warning is closed and the next check starts again', async () => {
    await choose('beef'); await giveForecast(hot(80)); await check();
    await choose('sheep');
    assert.deepEqual((({ status, close_reason }) => [status, close_reason])((await alerts())[0]), ['resolved', 'setting_changed']);
    assert.equal((await saved()).spell, null);
    assert.equal(await check(), 'ok'); assert.equal((await alerts()).length, 1, '80 is below the first level for sheep');
    await giveForecast(hot(85));
    assert.equal(await check(), 'raised');
    assert.match((await alerts())[1].title, /^Heat stress forecast for sheep: Severe, /);
    assert.equal((await manager.put(url('species'), { species: null })).status, 200);
    assert.equal((await alerts())[1].status, 'resolved'); assert.equal(await check(), 'no_animals');
  });
});

describe('pasture', () => {
  const zoneOf = (r, id) => r.data.zones.find((z) => z.zone_id === id);
  test('nothing is pasture until someone says so', async () => {
    await giveReadings(zone, [[40, 0.5], [8, 0.62]]);
    const r = await viewer.get(url('pasture'));
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.greenness, r.data.zones.length], ['ok', 2]);
    for (const z of r.data.zones) assert.deepEqual([z.pasture, z.trend, z.readings], [false, null, []]);
    assert.ok(zoneOf(r, zone2).acres > 0); assert.equal(zoneOf(r, zone2).name, 'North pasture');
  });
  test('marked zones show the trend of their checked readings, and nothing about forage', async () => {
    await giveReadings(zone, [[40, 0.5], [8, 0.62]]);
    assert.deepEqual((await manager.put(url('pastures'), { zone_ids: [zone, zone2] })).data, { zone_ids: [zone, zone2] });
    let r = await viewer.get(url('pasture'));
    const a = zoneOf(r, zone);
    assert.deepEqual([a.pasture, a.trend.direction, a.trend.value, a.trend.change, a.trend.age_days, a.trend.unconfirmed, a.readings.length], [true, 'up', 0.62, 0.12, 8, false, 2]);
    assert.match(a.trend.text, /^Greenness was 0\.62 on .+, up 0\.12 from .+\.$/);
    assert.deepEqual(Object.keys(a).sort(), ['acres', 'name', 'pasture', 'readings', 'trend', 'zone_id']);
    assert.doesNotMatch(JSON.stringify(r.data), /forage|grazing|stocking/i);
    // A pasture with no reading has no number, not a zero.
    const b = zoneOf(r, zone2);
    assert.deepEqual([b.pasture, b.trend.value, b.trend.change, b.trend.direction, b.readings], [true, null, null, null, []]);
    assert.equal(b.trend.text, 'No clear satellite pass over this pasture yet.');
    // A sharp drop is held back until a second pass agrees.
    await giveReadings(zone, [[1, 0.3]]);
    r = await viewer.get(url('pasture'));
    assert.deepEqual([zoneOf(r, zone).trend.value, zoneOf(r, zone).trend.unconfirmed, zoneOf(r, zone).readings.at(-1).status], [0.62, true, 'unconfirmed']);
    assert.match(zoneOf(r, zone).trend.text, /sharp drop/);
  });
  test('saving the same list twice changes nothing; an empty list clears it', async () => {
    await manager.put(url('pastures'), { zone_ids: [zone] });
    const first = await all('SELECT zone_id, marked_at FROM farm.livestock_pasture');
    assert.equal((await manager.put(url('pastures'), { zone_ids: [zone, zone.toUpperCase()] })).status, 200);
    assert.deepEqual(await all('SELECT zone_id, marked_at FROM farm.livestock_pasture'), first);
    assert.deepEqual((await manager.put(url('pastures'), { zone_ids: [zone2] })).data, { zone_ids: [zone2] });
    assert.deepEqual((await all('SELECT zone_id FROM farm.livestock_pasture')).map((x) => x.zone_id), [zone2]);
    assert.equal((await manager.put(url('pastures'), { zone_ids: [] })).status, 200);
    assert.equal((await all('SELECT 1 FROM farm.livestock_pasture')).length, 0);
  });
  test('without crop health the marks stay, and no greenness is shown', async () => {
    await giveReadings(zone, [[40, 0.5], [8, 0.62]]); await manager.put(url('pastures'), { zone_ids: [zone] });
    await state('planned', ['crop-health']);
    const r = await viewer.get(url('pasture'));
    assert.equal(r.data.greenness, 'unavailable');
    assert.deepEqual((({ pasture, trend, readings }) => [pasture, trend, readings])(zoneOf(r, zone)), [true, null, []]);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route, and cannot use our zones or we theirs', async () => {
    await choose(); await manager.put(url('pastures'), { zone_ids: [zone] });
    assert.equal((await rival.get(url('heat'))).status, 404);
    assert.equal((await rival.get(url('pasture'))).status, 404);
    assert.equal((await rival.put(url('species'), { species: 'goats' })).status, 404);
    assert.equal((await rival.put(url('pastures'), { zone_ids: [] })).status, 404);
    assert.equal((await rival.put(url('pastures', rivalFarm), { zone_ids: [zone] })).status, 404);
    assert.equal((await manager.put(url('pastures'), { zone_ids: [zone, rivalZone] })).status, 404);
    assert.deepEqual([(await saved()).species, (await all('SELECT zone_id FROM farm.livestock_pasture')).map((x) => x.zone_id)], ['beef', [zone]]);
    assert.equal(await checkFarm(rival.tenant, farm, Date.now()), 'no_animals', 'their check finds nothing of ours');
    assert.equal((await manager.get(url('heat', 'not-an-id'))).status, 404);
  });
  test('a viewer reads and changes nothing', async () => {
    assert.deepEqual([(await viewer.get(url('heat'))).status, (await viewer.get(url('pasture'))).status], [200, 200]);
    assert.equal((await viewer.put(url('species'), { species: 'beef' })).status, 403);
    assert.equal((await viewer.put(url('pastures'), { zone_ids: [zone] })).status, 403);
    assert.deepEqual([await saved(), (await all('SELECT 1 FROM farm.livestock_pasture')).length], [undefined, 0]);
    assert.equal((await owner.put(url('species'), { species: 'dairy' })).status, 200);
  });
  test('bad input is refused', async () => {
    for (const b of [{}, { species: 'pigs' }, { species: 5 }, { species: ['beef'] }, { species: '__proto__' }, { species: 'Beef' }, []]) {
      assert.equal((await manager.put(url('species'), b)).status, 400, JSON.stringify(b));
    }
    const many = Array.from({ length: 501 }, () => zone);
    for (const b of [{}, { zone_ids: zone }, { zone_ids: ['not-an-id'] }, { zone_ids: [5] }, { zone_ids: [null] }, { zone_ids: many }, { zone_ids: { 0: zone } }]) {
      assert.equal((await manager.put(url('pastures'), b)).status, 400, JSON.stringify(b).slice(0, 80));
    }
    assert.equal((await manager.put(url('pastures'), { zone_ids: ['00000000-0000-4000-8000-000000000000'] })).status, 404);
    // A body that is not JSON at all.
    for (const what of ['species', 'pastures']) {
      const headers = { authorization: `Bearer ${manager.token}`, 'x-tenant-id': manager.tenant, 'content-type': 'application/json' };
      if (manager.pass) headers['x-access-pass'] = manager.pass;
      const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1${url(what)}`, { method: 'PUT', headers, body: '{"species": "beef", "zone_ids": [' });
      assert.equal(r.status, 400, `${what}: ${await r.text()}`);
    }
    assert.deepEqual([await saved(), (await all('SELECT 1 FROM farm.livestock_pasture')).length], [undefined, 0]);
  });
  test('choosing the same animals twice changes nothing', async () => {
    await choose(); await giveForecast(hot(80)); await check();
    const before = await saved();
    await choose();
    assert.deepEqual(await saved(), before);
    assert.equal((await alerts())[0].status, 'open', 'and the warning stands');
  });
  test('off: every route is refused and nothing is raised', async () => {
    await choose(); await giveForecast(hot(90));
    for (const ids of [['livestock'], ['scan.weather']]) {
      await state('planned', ids);
      assert.deepEqual([(await manager.get(url('heat'))).status, (await manager.get(url('pasture'))).status,
        (await manager.put(url('species'), { species: 'goats' })).status, (await manager.put(url('pastures'), { zone_ids: [zone] })).status], [403, 403, 403, 403], ids[0]);
      assert.equal(await check(), 'not_released'); assert.deepEqual(await checkAll(now()), {});
      await state('on', ids);
    }
    assert.equal((await alerts()).length, 0); assert.equal((await saved()).species, 'beef');
  });
  test('paused: what is there stays readable, nothing changes and nothing new is raised', async () => {
    await choose(); await manager.put(url('pastures'), { zone_ids: [zone] }); await giveForecast(hot(90));
    await state('paused');
    const [h, p] = [await viewer.get(url('heat')), await viewer.get(url('pasture'))];
    assert.deepEqual([h.status, h.data.status, p.status, p.data.zones.filter((z) => z.pasture).length], [200, 'ok', 200, 1]);
    assert.equal((await manager.put(url('species'), { species: 'goats' })).status, 403);
    assert.equal((await manager.put(url('pastures'), { zone_ids: [] })).status, 403);
    assert.equal(await check(), 'paused'); assert.equal((await alerts()).length, 0);
  });
  test('not in the plan: refused', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'livestock'`);
    try { assert.equal((await manager.get(url('heat'))).status, 402); assert.equal(await check(), 'not_in_plan'); }
    finally { await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'livestock' FROM platform.plan_version ON CONFLICT DO NOTHING`); }
  });
});
