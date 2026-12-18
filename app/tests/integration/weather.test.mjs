// Weather: fetching, storing, warning, and not warning.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeNws } from '../fixtures/fake-nws.mjs';

process.env.NWS_BASE_URL = 'http://127.0.0.1:5196';
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { refreshFarm, runDue } = await import('../../api/v1/farm/weather/weather.mjs');
const { forgetCached } = await import('../../api/v1/farm/weather/nws.mjs');

let nws; let ops; let grower; let rival; let farm;
const RULES = { frost_f: 36, frost_from: '01-01', frost_to: '12-31', heat_f: 95, gust_mph: 40, rain_in: 1.5 };
const alerts = () => all('SELECT * FROM farm.alert WHERE farm_id = $1 ORDER BY created_at', [farm]);
const emails = () => all(`SELECT payload FROM email.outbox WHERE kind = 'farm_alert' AND recipient_email = 'ops@demo-buyer.demo' ORDER BY created_at`);
const state = (s, ids = ['scan.weather', 'weather-alerts']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
// The next hourly refresh.
const refresh = async (shape, now) => {
  if (shape !== undefined) nws.set(shape);
  forgetCached(); await db.query('UPDATE farm.weather_forecast SET next_try_at = now()');
  return refreshFarm(ops.tenant, farm, now);
};
const cold = (a, b, temp_f) => (i) => (i >= a && i < b ? { temp_f } : {});

before(async () => {
  nws = await startFakeNws(5196);
  await start();
  [ops, grower, rival] = await Promise.all([login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('ops', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
});
after(async () => { await stop(); await nws.close(); });
beforeEach(async () => {
  nws.down = false; nws.outside = false; nws.unit = undefined; nws.set(); nws.calls.length = 0; forgetCached();
  await state('on');
  for (const t of ['farm.alert', 'farm.weather_forecast', 'farm.weather_rule']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_alert'`);
  await ops.put(`/farm/farms/${farm}/weather-rules`, RULES);
});

describe('the forecast', () => {
  test('the page gets it the first time someone looks, then reuses it', async () => {
    const r = await grower.get(`/farm/farms/${farm}/weather`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.status, r.data.days[0].high_f, r.data.days.length, r.data.source], ['ok', 68, 7, 'National Weather Service']);
    assert.ok(Array.isArray(r.data.spray));
    const n = nws.calls.length;
    await grower.get(`/farm/farms/${farm}/weather`);
    assert.equal(nws.calls.length, n);
  });
  test('only a rounded position leaves us, and no customer details', async () => {
    await refresh();
    assert.match(nws.calls[0], /^\/points\/-?\d+\.\d\d,-?\d+\.\d\d$/);
    assert.deepEqual([...nws.agents], ['ReportFarm']);
  });
  test('a farm outside the United States is told so', async () => {
    nws.outside = true;
    const r = (await grower.get(`/farm/farms/${farm}/weather`)).data;
    assert.deepEqual([r.status, r.days, r.spray], ['unsupported', [], null]);
    assert.equal(await refreshFarm(ops.tenant, farm), 'fresh', 'not asked again for a week');
  });
  test('when the service is down the old forecast stays; too old, it gives no spray advice', async () => {
    await refresh(); nws.down = true;
    assert.equal(await refresh(), 'failed');
    assert.equal((await grower.get(`/farm/farms/${farm}/weather`)).data.status, 'ok');
    await db.query(`UPDATE farm.weather_forecast SET fetched_at = now() - interval '13 hours'`);
    const r = (await grower.get(`/farm/farms/${farm}/weather`)).data;
    assert.deepEqual([r.status, r.spray], ['stale', null]);
  });
  test('never had one: unavailable, not a blank good day', async () => {
    nws.down = true;
    const r = (await grower.get(`/farm/farms/${farm}/weather`)).data;
    assert.deepEqual([r.status, r.days, r.spray], ['unavailable', [], null]);
  });
  test('a change of units is a failure, not a heat wave', async () => {
    nws.unit = 'wmoUnit:degF';
    assert.equal(await refresh(), 'failed'); assert.equal((await alerts()).length, 0);
  });
  test('two refreshes at once ask once', async () => {
    const r = await Promise.all([refreshFarm(ops.tenant, farm), refreshFarm(ops.tenant, farm)]);
    assert.deepEqual(r.sort(), ['fresh', 'ok']);
  });
  test('the worker does every due farm, once', async () => {
    assert.equal((await runDue()).ok >= 1, true); assert.deepEqual(await runDue(), {});
  });
  test('another customer cannot see it; off or paused, nobody can, and nothing is fetched', async () => {
    assert.equal((await rival.get(`/farm/farms/${farm}/weather`)).status, 404);
    await state('paused'); nws.calls.length = 0;
    assert.equal((await grower.get(`/farm/farms/${farm}/weather`)).status, 403);
    assert.equal(await refresh(cold(10, 16, 30)), 'paused');
    assert.deepEqual([nws.calls.length, (await alerts()).length], [0, 0]);
  });
});

describe('warnings', () => {
  test('frost ahead: one alert, one email, however often it refreshes', async () => {
    assert.equal(await refresh(cold(20, 26, 33)), 'ok'); await refresh(); await refresh();
    const [a, ...more] = await alerts();
    assert.equal(more.length, 0); assert.deepEqual([a.category, a.status, a.severity], ['frost', 'open', 'medium']);
    const sent = await emails(); assert.equal(sent.length, 1);
    const { farmAlert } = await import('../../api/v1/email/templates.mjs');
    const m = farmAlert(sent[0].payload.vars);
    assert.match(m.subject, /Frost forecast/); assert.match(m.text, /33°F/); assert.match(m.text, /National Weather Service/); assert.doesNotMatch(m.text, /quiet period/);
  });
  test('it follows the forecast quietly, and speaks up again if it turns into a hard freeze', async () => {
    await refresh(cold(20, 26, 34)); await refresh(cold(20, 26, 32));
    assert.match((await alerts())[0].summary, /32°F/); assert.equal((await emails()).length, 1);
    await ops.post(`/farm/alerts/${(await alerts())[0].id}/ack`);
    await refresh(cold(20, 26, 25));
    const [a] = await alerts(); assert.deepEqual([a.severity, a.status], ['high', 'open']); assert.equal((await emails()).length, 2);
  });
  test('a small wobble does not withdraw it; a clear change does, and it can come back', async () => {
    await refresh(cold(20, 26, 35)); await refresh(cold(20, 26, 37));
    assert.equal((await alerts())[0].status, 'open');
    await refresh(cold(20, 26, 45));
    assert.deepEqual([(await alerts())[0].status, (await alerts())[0].close_reason], ['resolved', 'forecast_changed']);
    await refresh(cold(20, 26, 33));
    assert.equal((await alerts()).length, 2); assert.equal((await emails()).length, 2);
  });
  test('missing temperatures never withdraw a warning', async () => {
    await refresh(cold(60, 66, 33)); await refresh((i) => (i >= 55 ? { temp_f: null } : {}));
    assert.equal((await alerts())[0].status, 'open');
  });
  test('it closes when the night is over', async () => {
    await refresh(cold(20, 26, 33));
    await db.query(`UPDATE farm.alert SET evidence = evidence || jsonb_build_object('start', now() - interval '9 hours', 'end', now() - interval '3 hours', 'told_until', now() - interval '3 hours')`);
    await refresh(null);
    assert.equal((await alerts())[0].close_reason, 'passed');
    await refresh(cold(15, 20, 33));
    assert.equal((await alerts()).length, 2, 'the next cold night is a new warning');
  });
  test('closed by a person: the same night stays quiet, a hard freeze does not', async () => {
    await refresh(cold(20, 26, 34));
    assert.equal((await ops.post(`/farm/alerts/${(await alerts())[0].id}/resolve`, { reason: 'dealt_with' })).status, 200);
    await refresh(); assert.equal((await alerts()).length, 1);
    await refresh(cold(20, 26, 24)); assert.equal((await alerts()).length, 2);
  });
  test('several kinds at once are one email', async () => {
    await refresh((i) => ({ ...(i === 5 ? { gust: 50 } : {}), ...(i >= 10 && i < 20 ? { rain: 0.25, pop: 90 } : {}) }));
    assert.deepEqual((await alerts()).map((a) => a.category).sort(), ['rain', 'wind']);
    const sent = await emails(); assert.equal(sent.length, 1); assert.equal(sent[0].payload.vars.changes.length, 2);
  });
  test('turned off, or with other limits', async () => {
    await ops.put(`/farm/farms/${farm}/weather-rules`, { ...RULES, frost_f: null, heat_f: 80 });
    await refresh((i) => (i === 4 ? { temp_f: 85 } : cold(20, 26, 20)(i)));
    assert.deepEqual((await alerts()).map((a) => a.category), ['heat']);
  });
});

describe('who sees which alerts', () => {
  test('weather works on its own, without change alerts', async () => {
    await state('planned', ['zone-rules', 'change-alerts']);
    await refresh(cold(20, 26, 33));
    const list = (await grower.get('/farm/alerts')).data; assert.equal(list.length, 1);
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1, $2, 'medium', 'greenness-drop', 'hidden')`, [ops.tenant, farm]);
    assert.equal((await grower.get('/farm/alerts')).data.length, 1);
    const hidden = (await alerts()).find((a) => a.title === 'hidden');
    assert.equal((await ops.post(`/farm/alerts/${hidden.id}/ack`)).status, 403);
  });
  test('with neither, the answer is no', async () => {
    await state('planned', ['zone-rules', 'change-alerts', 'weather-alerts']);
    assert.equal((await grower.get('/farm/alerts')).status, 403);
  });
});

test('limits: nonsense, viewers and other customers are refused', async () => {
  const put = (b, who = ops) => who.put(`/farm/farms/${farm}/weather-rules`, b);
  for (const b of [{}, { ...RULES, frost_f: '36' }, { ...RULES, heat_f: 500 }, { ...RULES, gust_mph: 0 }, { ...RULES, rain_in: undefined }, { ...RULES, frost_from: '02-30' }, { ...RULES, frost_to: 'May' }]) {
    assert.equal((await put(b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await put(RULES, grower)).status, 403); assert.equal((await put(RULES, rival)).status, 404);
  assert.equal((await put({ ...RULES, frost_from: '11-01', frost_to: '02-29' })).status, 200);
});
