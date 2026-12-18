// Season so far: fetching, keeping and adding up the weather that has happened, and who
// may see or change it. The source is a stand-in (fixtures/season-weather-fake-power.mjs).
import test, { before, after, beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakePower } from '../fixtures/season-weather-fake-power.mjs';

const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;   // fakePort(1): it must be set before the harness loads
process.env.NASA_POWER_BASE_URL = `http://127.0.0.1:${PORT}`;
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { refreshFarm, runDue, PAGE_TIMEOUT_MS } = await import('../../api/v1/farm/features/season-weather/feature.mjs');
const { dayNum, dayStr } = await import('../../api/v1/farm/features/season-weather/rules.mjs');

const CAPS = ['scan.weather', 'weather-alerts'];
let power; let owner; let manager; let viewer; let rival; let farm; let url;
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const due = () => db.query('UPDATE farm.season_weather SET next_try_at = now()');
const stored = async (id = farm) => (await all('SELECT * FROM farm.season_weather WHERE farm_id = $1', [id]))[0];
const saved = () => all('SELECT season_start, crop, updated_by FROM farm.season_weather_setting');
const asked = (i) => Object.fromEntries(power.calls.at(i).searchParams);
const iso = (d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
const back = (date, days) => dayStr(dayNum(date) - days);

// Looks at the page, then starts the season 40 days before the latest day we have, so the
// sums do not depend on the day the tests run. The stand-in's `ago` counts back from the
// day the server calls today: the latest day there is 2, and the season runs to 41.
async function season(shape) {
  power.set(shape);
  const { as_of } = (await viewer.get(url)).data;
  const n = back(as_of, 39).slice(5) === '02-29' ? 40 : 39;
  const put = await manager.put(url, { season_start: back(as_of, n).slice(5), crop: 'corn' });
  assert.equal(put.status, 200, put.text);
  return { days: n + 1, as_of, page: (await viewer.get(url)).data };
}

before(async () => {
  assert.equal(harness.fakePort(1), PORT);
  power = await startFakePower(PORT);
  await start();
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  url = `/farm/farms/${farm}/season-weather`;
});
after(async () => { await stop(); await power.close(); });
beforeEach(async () => {
  power.reset();
  // A new database has everything off, and the demo plan may not include it.
  await state('on');
  for (const id of CAPS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await db.query('DELETE FROM farm.season_weather'); await db.query('DELETE FROM farm.season_weather_setting');
});

describe('the season so far', () => {
  test('the page gets the history the first time someone looks, then reuses it', async () => {
    const r = await viewer.get(url);
    assert.equal(r.status, 200, r.text);
    const today = iso(asked(0).end);
    assert.deepEqual([r.data.status, r.data.as_of, r.data.source.name, r.data.settings, r.data.rain_day_in], ['ok', back(today, 2), 'NASA POWER', { season_start: '04-01', crop: 'corn' }, 0.25]);
    assert.equal(asked(0).start, `${Number(today.slice(0, 4)) - 12}0101`, 'twelve years, so ten seasons can be compared');
    assert.ok(Date.now() - Date.parse(r.data.fetched_at) < 60_000);
    assert.deepEqual(r.data.crops.find((c) => c.key === 'corn'), { key: 'corn', label: 'Corn', base_f: 50, cap_f: 86, early_cap_f: null });
    assert.equal(r.data.days, undefined, 'the page gets the sums, not twelve years of days');
    await viewer.get(url); await owner.get(url);
    assert.equal(power.calls.length, 1);
  });

  test('rain, dry days and degree days are added up, beside the same dates in ten earlier years', async () => {
    const { days, as_of, page: p } = await season((_date, ago) => (ago === 6 ? { rain_mm: 12.7 } : {}));
    assert.deepEqual(p.season, { start: back(as_of, days - 1), through: as_of, days, missing_days: 0 });
    assert.deepEqual([p.rain.total_in, p.gdd.total], [Number(((days - 1) * 0.1 + 0.5).toFixed(2)), days * 18]);
    assert.deepEqual(p.dry, { days: 4, last_rain: back(as_of, 4), exact: true, usual_days: null, years: 0 });
    assert.equal(p.compared_years, 10);
    // An earlier year with a Feb 29 between the same dates has one day more.
    assert.ok(Math.abs(p.rain.usual_in - days * 0.1) < 0.04 && Math.abs(p.gdd.usual - days * 18) < 7, JSON.stringify(p));
    assert.equal(power.calls.length, 1, 'changing the season adds up again; it does not ask the source again');
  });

  test('only a rounded position leaves us, with nothing about the customer', async () => {
    await viewer.get(url);
    const q = asked(0); const h = power.headers[0];
    assert.deepEqual(Object.keys(q).sort(), ['community', 'end', 'format', 'latitude', 'longitude', 'parameters', 'start', 'time-standard']);
    assert.match(q.latitude, /^-?\d+\.\d\d$/); assert.match(q.longitude, /^-?\d+\.\d\d$/);
    assert.deepEqual([q.parameters, q.community, q.format, q['time-standard']], ['T2M_MAX,T2M_MIN,PRECTOTCORR', 'AG', 'JSON', 'LST']);
    assert.equal(h['user-agent'], 'ReportFarm');
    for (const k of ['authorization', 'cookie', 'x-tenant-id', 'referer', 'origin']) assert.equal(h[k], undefined, k);
    const sent = decodeURIComponent(power.calls[0].href) + JSON.stringify(h);
    for (const ours of [farm, owner.tenant, viewer.id, 'Demo Corn Farm', 'demo-buyer']) assert.ok(!sent.includes(ours), ours);
  });

  test('the next day it asks only for the last months, and keeps a day the source no longer has', async () => {
    await viewer.get(url);
    const was = await stored();
    await due();
    power.set((_date, ago) => (ago === 12 ? null : ago === 5 ? { rain_mm: 25.4 } : {}));
    assert.equal(await refreshFarm(owner.tenant, farm), 'ok');
    assert.equal(iso(asked(1).start), back(iso(asked(0).end), 2 + 120));
    const now = await stored();
    assert.equal(now.days.from, was.days.from);
    assert.equal(now.days.rain_mm.length, was.days.rain_mm.length + dayNum(iso(asked(1).end)) - dayNum(iso(asked(0).end)));
    const rain = (ago) => now.days.rain_mm.at(-1 - ago);
    assert.deepEqual([rain(12), rain(5), rain(3), rain(1)], [2.54, 25.4, 2.54, null]);
    assert.ok(now.fetched_at >= was.fetched_at && now.next_try_at - now.fetched_at > 23 * 3_600_000, 'next in a day');
  });

  test('when the source is down the stored days stay, and the page says how old they are', async () => {
    const first = (await viewer.get(url)).data;
    power.down = true; await due();
    assert.equal(await refreshFarm(owner.tenant, farm), 'failed');
    const again = (await viewer.get(url)).data;
    assert.deepEqual([again.status, again.as_of, again.fetched_at, again.gdd, again.dry], ['ok', first.as_of, first.fetched_at, first.gdd, first.dry]);
    assert.match((await stored()).error, /503/);
    assert.equal(power.calls.length, 2, 'tried again in an hour, not on every look');
    await db.query(`UPDATE farm.season_weather SET fetched_at = now() - interval '3 days'`);
    const old = (await viewer.get(url)).data;
    assert.deepEqual([old.status, old.as_of], ['stale', first.as_of]);
    assert.ok(Date.now() - Date.parse(old.fetched_at) > 2 * 86_400_000);
  });

  test('the dry spell says which day it counts to, and how many days after it are not in yet', async () => {
    power.set((_date, ago) => (ago === 2 ? { rain_mm: 12.7 } : {}));
    const r = (await viewer.get(url)).data;
    const today = iso(asked(0).end);
    assert.deepEqual([r.status, r.today, r.as_of, r.behind_days, r.dry.days, r.dry.last_rain, r.dry.exact], ['ok', today, back(today, 2), 2, 0, back(today, 2), true]);
  });

  test('a source that answers but has nothing recent is "behind", with where the numbers stop', async () => {
    power.lag = 30;
    const r = (await viewer.get(url)).data;
    const today = iso(asked(0).end);
    assert.deepEqual([r.status, r.as_of, r.behind_days], ['behind', back(today, 30), 30]);
    assert.ok(Date.now() - Date.parse(r.fetched_at) < 60_000, 'it did answer just now, so this is not "stale"');
    power.lag = 2; await due();
    const later = (await viewer.get(url)).data;
    assert.deepEqual([later.status, later.as_of], ['ok', back(today, 2)], 'ok again once the days arrive');
  });

  test('a source that never answers: the page gives up within seconds, keeps nothing half-done, and waits an hour', async () => {
    power.hang = true;
    const t0 = Date.now();
    const r = await viewer.get(url);
    const took = Date.now() - t0;
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.status, r.data.as_of, r.data.rain.total_in], ['unavailable', null, null]);
    assert.ok(took >= PAGE_TIMEOUT_MS - 1_000 && took < PAGE_TIMEOUT_MS + 5_000, `took ${took} ms`);
    const row = await stored();
    assert.equal(row.days, null); assert.match(row.error, /timeout|abort/i);
    assert.ok(row.next_try_at - Date.now() > 50 * 60_000, 'not again on every look');
    await viewer.get(url);
    assert.equal(power.calls.length, 1);
  });

  test('never had any: the page says so, and no number is shown as zero', async () => {
    power.down = true;
    const d = (await viewer.get(url)).data;
    assert.deepEqual([d.status, d.as_of, d.fetched_at, d.season.through, d.rain, d.gdd, d.dry],
      ['unavailable', null, null, null, { total_in: null, usual_in: null }, { total: null, usual: null }, null]);
  });

  test('a day the source does not have stays missing, and is left out of the sums', async () => {
    const { days, page: p } = await season((_date, ago) => (ago === 12 ? null : {}));
    assert.deepEqual([p.season.days, p.season.missing_days], [days - 1, 1]);
    assert.deepEqual([p.rain.total_in, p.gdd.total], [Number(((days - 1) * 0.1).toFixed(2)), (days - 1) * 18]);
  });

  test('a change of units is a failure, not a heat wave', async () => {
    power.units = { T2M_MAX: 'F' };
    assert.equal(await refreshFarm(owner.tenant, farm), 'failed');
    const row = await stored();
    assert.equal(row.days, null); assert.match(row.error, /T2M_MAX is in F/);
    assert.equal((await viewer.get(url)).data.status, 'unavailable');
  });

  test('two refreshes at once ask once, and running again changes nothing', async () => {
    const r = await Promise.all([refreshFarm(owner.tenant, farm), refreshFarm(owner.tenant, farm)]);
    assert.deepEqual(r.sort(), ['fresh', 'ok']); assert.equal(power.calls.length, 1);
    const was = await stored();
    assert.equal(await refreshFarm(owner.tenant, farm), 'fresh');
    assert.deepEqual(await stored(), was); assert.equal(power.calls.length, 1);
  });

  test('a farm that moves does not keep the old place\'s weather', async () => {
    assert.equal((await viewer.get(url)).data.status, 'ok');
    await db.query('UPDATE farm.farm_profile SET boundaries = ST_Translate(boundaries::geometry, 3, 0)::geography WHERE id = $1', [farm]);
    try {
      power.down = true;
      const moved = (await viewer.get(url)).data;
      assert.deepEqual([moved.status, moved.as_of, moved.fetched_at, moved.gdd.total], ['unavailable', null, null, null]);
      assert.equal(Math.round((asked(-1).longitude - asked(0).longitude) * 100), 300);
      assert.equal((await stored()).days, null);
      power.down = false; await due();
      assert.equal((await viewer.get(url)).data.status, 'ok');
      assert.equal(asked(-1).start, asked(0).start, 'the whole history again, for the new place');
    } finally {
      await db.query('UPDATE farm.farm_profile SET boundaries = ST_Translate(boundaries::geometry, -3, 0)::geography WHERE id = $1', [farm]);
    }
  });

  test('a farm with no outline is told so, and nothing is asked', async () => {
    const [{ id }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'No outline yet') RETURNING id`, [owner.tenant]);
    try {
      const d = (await viewer.get(`/farm/farms/${id}/season-weather`)).data;
      assert.deepEqual([d.status, d.as_of, d.rain.total_in], ['no_location', null, null]);
      assert.equal(power.calls.length, 0); assert.equal(await stored(id), undefined);
    } finally { await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [id]); }
  });
});

describe('the daily worker', () => {
  // Four more farms with an outline, each somewhere else, and one without.
  const place = (i) => [40.02, -100.1 - i];
  let extra = [];
  beforeEach(async () => {
    extra = [];
    for (let i = 0; i < 4; i++) {
      const [lat, lon] = place(i);
      extra.push((await all(`INSERT INTO farm.farm_profile (tenant_id, name, boundaries) VALUES ($1, $2, ST_Multi(ST_MakeEnvelope($3, $4, $5, $6, 4326))::geography) RETURNING id`,
        [rival.tenant, `Farm ${i}`, lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01]))[0].id);
    }
    extra.push((await all(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'No outline yet') RETURNING id`, [rival.tenant]))[0].id);
  });
  afterEach(() => db.query('DELETE FROM farm.farm_profile WHERE id = ANY($1)', [extra]));

  test('does every farm that is due, once; one that fails does not stop the rest', async () => {
    power.failAt = place(1).map((x) => x.toFixed(2)).join(',');
    assert.deepEqual(await runDue(), { ok: 4, failed: 1, no_location: 1 });
    assert.equal(power.calls.length, 5);
    assert.deepEqual((await all('SELECT (days IS NOT NULL) AS has, (error IS NULL) AS clean FROM farm.season_weather WHERE farm_id = $1', [extra[1]]))[0], { has: false, clean: false });
    assert.deepEqual(await runDue(), { no_location: 1 }, 'nothing is due again today');
    assert.equal(power.calls.length, 5);
    const rows = await all('SELECT tenant_id FROM farm.season_weather WHERE farm_id = ANY($1)', [extra]);
    assert.ok(rows.length === 4 && rows.every((r) => r.tenant_id === rival.tenant), 'each farm\'s days belong to its own customer');
  });

  test('stops for this round when the source says to slow down, or keeps failing', async () => {
    power.busy = true;
    assert.deepEqual(await runDue(), { throttled: 1 }); assert.equal(power.calls.length, 1);
    power.busy = false; power.down = true; await due();
    assert.deepEqual(await runDue(), { failed: 3 }); assert.equal(power.calls.length, 4);
    power.down = false; await due();
    assert.equal((await runDue()).ok, 5);
  });
});

describe('who may see and change it', () => {
  const good = { season_start: '04-15', crop: 'corn' };

  test('another customer gets 404 on every route, and nothing is fetched or saved for them', async () => {
    assert.equal((await rival.get(url)).status, 404);
    assert.equal((await rival.put(url, { season_start: '05-01', crop: 'wheat' })).status, 404);
    assert.equal(await refreshFarm(rival.tenant, farm), 'not_found');
    assert.equal(power.calls.length, 0);
    assert.deepEqual([await stored(), await saved()], [undefined, []]);
    assert.equal((await viewer.get('/farm/farms/not-an-id/season-weather')).status, 404);
    assert.equal((await viewer.get('/farm/farms/00000000-0000-4000-8000-000000000000/season-weather')).status, 404);
  });

  test('another customer cannot read the stored days, even asking the database as themselves', async () => {
    await viewer.get(url); await manager.put(url, good);
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, async (c) => [
      (await c.query('SELECT 1 FROM farm.season_weather')).rowCount, (await c.query('SELECT 1 FROM farm.season_weather_setting')).rowCount]);
    assert.deepEqual(seen, [0, 0]);
  });

  test('a viewer can look but not change; managers and owners can, and saving twice is the same as once', async () => {
    const body = { season_start: '05-10', crop: 'soybean' };
    assert.equal((await viewer.put(url, body)).status, 403);
    assert.deepEqual(await saved(), []);
    assert.deepEqual((await manager.put(url, body)).data, body);
    assert.deepEqual((await owner.put(url, body)).data, body);
    assert.deepEqual(await saved(), [{ ...body, updated_by: owner.id }]);
    assert.deepEqual((await viewer.get(url)).data.settings, body);
    assert.equal(power.calls.length, 1, 'only the look asked the source');
  });

  test('settings that make no sense are refused, and nothing is saved', async () => {
    for (const b of [undefined, {}, [], 'corn', { season_start: '04-15' }, { crop: 'corn' }, { ...good, season_start: '02-29' }, { ...good, season_start: '13-01' },
      { ...good, season_start: 'April' }, { ...good, season_start: 415 }, { ...good, crop: 'rice' }, { ...good, crop: '__proto__' }, { ...good, crop: ['corn'] },
      { ...good, tenant_id: rival.tenant }, { ...good, base_f: 40 }]) {
      const r = await manager.put(url, b);
      assert.equal(r.status, 400, `${JSON.stringify(b)} ${r.text}`);
    }
    assert.deepEqual(await saved(), []);
    assert.equal((await manager.put(url, good)).status, 200);
  });

  test('switched off: refused, and nothing is fetched', async () => {
    await state('planned');
    assert.deepEqual([(await viewer.get(url)).status, (await manager.put(url, good)).status], [403, 403]);
    assert.equal(await refreshFarm(owner.tenant, farm), 'not_released'); assert.deepEqual(await runDue(), {});
    await state('on', ['weather-alerts']);
    assert.equal((await viewer.get(url)).status, 403, 'also while the forecast it depends on is off');
    assert.equal(power.calls.length, 0); assert.deepEqual([await stored(), await saved()], [undefined, []]);
  });

  test('not in the customer\'s plan: refused, and nothing is fetched', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'weather-alerts'`);
    assert.equal((await viewer.get(url)).status, 402);
    assert.equal(await refreshFarm(owner.tenant, farm), 'not_in_plan'); assert.deepEqual(await runDue(), {});
    assert.equal(power.calls.length, 0);
  });

  test('paused: what is stored stays readable, nothing new is fetched, nothing can be changed', async () => {
    const first = (await viewer.get(url)).data;
    await state('paused'); await due(); power.calls.length = 0;
    const r = await viewer.get(url);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.status, r.data.as_of, r.data.fetched_at, r.data.gdd, r.data.dry], ['paused', first.as_of, first.fetched_at, first.gdd, first.dry]);
    assert.equal((await manager.put(url, good)).status, 403);
    assert.equal(await refreshFarm(owner.tenant, farm), 'paused'); assert.deepEqual(await runDue(), {});
    await state('on', ['weather-alerts']);
    assert.equal((await viewer.get(url)).data.status, 'paused', 'the same while the forecast it depends on is paused');
    assert.equal(power.calls.length, 0); assert.deepEqual(await saved(), []);
  });
});
