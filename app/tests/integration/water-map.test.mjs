// The water map and the drainage report through the API, against stand-in FEMA, USGS and
// USDA services: what is looked up, what is kept, who may see it, and what is left out.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeSources, PANEL_DATE } from '../fixtures/water-map-sources.mjs';

const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
Object.assign(process.env, {
  FEMA_NFHL_URL: `http://127.0.0.1:${PORT}/fema`, USGS_HYDRO_URL: `http://127.0.0.1:${PORT}/usgs`, SOIL_DATA_URL: `http://127.0.0.1:${PORT}/soil`,
});
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const NAME = 'water-map';
const CAPS = [NAME, 'scan.land', 'report.drainage', 'reports'];
const H = 3_600_000;
let maps; let owner; let manager; let viewer; let rival; let farm; let zone; let farmName; let shipped;
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const page = (who = viewer, f = farm) => who.get(`/farm/farms/${f}/${NAME}`);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
// Opens the page until the lookup it started is done.
async function settled(who = viewer) {
  for (let i = 0; i < 80; i++) {
    const r = await page(who);
    assert.equal(r.status, 200, r.text);
    if (!r.data.working) return r.data;
    await sleep(250);
  }
  throw new Error('the water map never finished');
}
const calls = () => maps.calls.filter((c) => c.kind !== 'unknown').length;
const report = (who = manager, f = farm) => who.post('/farm/reports/generate', { type: 'drainage', farm_id: f });
// Every part due now (each part keeps its own next time, and the row the soonest).
const due = () => db.query(`UPDATE farm.water_map SET next_try_at = now() - interval '1 minute',
  flood = CASE WHEN flood IS NULL THEN NULL ELSE flood || '{"due_at":"2000-01-01T00:00:00Z"}'::jsonb END,
  soil = CASE WHEN soil IS NULL THEN NULL ELSE soil || '{"due_at":"2000-01-01T00:00:00Z"}'::jsonb END,
  water = CASE WHEN water IS NULL THEN NULL ELSE water || '{"due_at":"2000-01-01T00:00:00Z"}'::jsonb END`);
// Moves an outline to another place for the length of fn, then puts it back.
async function movedTo(wkt, fn) {
  const [{ b, g }] = await all('SELECT ST_AsText(f.boundaries) AS b, ST_AsText(z.geom) AS g FROM farm.farm_profile f JOIN farm.zone z ON z.farm_id = f.id WHERE f.id = $1', [farm]);
  try {
    await db.query('UPDATE farm.farm_profile SET boundaries = ST_Multi(ST_GeomFromText($2, 4326))::geography WHERE id = $1', [farm, wkt]);
    await db.query('UPDATE farm.zone SET geom = ST_GeomFromText($2, 4326)::geography WHERE id = $1', [zone, wkt]);
    return await fn();
  } finally {
    await db.query('UPDATE farm.farm_profile SET boundaries = ST_GeogFromText($2) WHERE id = $1', [farm, b]);
    await db.query('UPDATE farm.zone SET geom = ST_GeogFromText($2) WHERE id = $1', [zone, g]);
  }
}
const square = (lon, lat, d) => `POLYGON((${lon} ${lat}, ${lon + d} ${lat}, ${lon + d} ${lat + d}, ${lon} ${lat + d}, ${lon} ${lat}))`;

before(async () => {
  maps = await startFakeSources(PORT);
  await start();
  shipped = Object.fromEntries((await all(`SELECT id, built, state, depends_on, summary, limits_text FROM platform.capability WHERE id = ANY($1)`, [[NAME, 'report.drainage']])).map((r) => [r.id, r]));
  // In the test only: in every plan. The demo customer's plan may not include these.
  for (const id of [...CAPS, 'land-profile', 'weather-alerts', 'scan.weather']) {
    await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  }
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm, name: farmName }] = await all('SELECT id, name FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(async () => { await stop(); await maps.close(); });
beforeEach(async () => {
  await state('on'); await state('planned', ['land-profile', 'weather-alerts', 'scan.weather']);
  for (const t of ['farm.water_map', 'farm.weather_forecast', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM farm.report WHERE sections->>'kind' = 'drainage'`);
  maps.reset(); maps.calls.length = 0;
});

test('as shipped: built, not switched on, no longer waiting for radar, and worded for what it does', () => {
  const w = shipped[NAME]; const d = shipped['report.drainage'];
  assert.deepEqual([w.built, w.state, w.depends_on], [true, 'planned', ['scan.land']]);
  assert.deepEqual([d.built, d.state], [true, 'planned']);
  assert.match(w.summary, /FEMA flood zones/);
  assert.match(w.limits_text, /does not show where water is now or how long it stays/);
  assert.match(w.limits_text, /United States only/);
  assert.match(d.limits_text, /United States only/);
});

describe('the water map', () => {
  test('the first look starts the lookup; then each part is there, measured against the field', async () => {
    const first = await page();
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.supported, true);
    const r = await settled();
    const [f, ...more] = r.fields;
    assert.equal(more.length, 0);
    assert.equal(f.id, zone); assert.ok(f.acres > 2000 && f.acres < 3000, `${f.acres} acres`);
    // A quarter of the zone lies in the high-risk area, the rest in minimal.
    assert.ok(Math.abs(f.flood.data.high - 0.25) < 0.01, `high ${f.flood.data.high}`);
    assert.ok(Math.abs(f.flood.data.minimal - 0.75) < 0.01);
    assert.equal(f.flood.data.moderate, 0);
    assert.deepEqual([f.flood.data.effective_from, f.flood.data.effective_to], ['2019-06-01', new Date(PANEL_DATE).toISOString().slice(0, 10)]);
    assert.ok(Date.now() - Date.parse(f.flood.at) < 60_000); assert.equal(f.flood.stale, false);
    // Soil: the survey's own ratings.
    assert.deepEqual([f.soil.data.mapped, f.soil.data.wet, f.soil.data.version], [1, 0.3, '2026-09-08']);
    assert.deepEqual(f.soil.data.units[0].wet, ['drainage', 'ponding', 'water_table', 'runoff']);
    // Streams: the creek runs right across, the connector is left out, the pond is inside.
    const creek = f.water.data.lines.find((l) => l.name === 'Worrell Creek');
    assert.ok(Math.abs(creek.inside_ft - 10_856) < 150, `${creek.inside_ft} ft`);
    assert.deepEqual(f.water.data.lines.map((l) => l.kind), ['stream', 'drainageway']);
    assert.deepEqual(f.water.data.bodies.map((b) => [b.kind, b.along_edge_only]), [['lake or pond', false]]);
    assert.equal(f.water.data.mapped_to, '2023-09-14');
    assert.ok(f.findings.some((s) => /high-risk flood zone/.test(s)) && f.findings.some((s) => /30% of this field as wet-prone/.test(s)));
    // Which FEMA zone, not only the class: the page shows these.
    assert.deepEqual(f.flood.data.zones.map((z) => [z.zone, z.kind]), [['X', 'minimal'], ['AE', 'high']]);
    assert.equal(r.live, true);
  });

  test('what leaves us: a rounded box to FEMA and USGS, the outline to USDA, nothing about the customer', async () => {
    await settled();
    assert.deepEqual([...maps.agents], ['ReportFarm']);
    for (const kind of ['flood', 'panels', 'lines', 'bodies']) {
      const [c, ...again] = maps.sent(kind);
      assert.ok(c && !again.length, `${kind} asked once`);
      assert.equal(c.q.geometry, '-93.701,41.989,-93.659,42.021');
      assert.equal(c.q.geometryType, 'esriGeometryEnvelope');
    }
    assert.equal(maps.sent('soil').length, 2);
    assert.match(maps.sent('soil')[0].q.query, /POLYGON/);
    const everything = maps.calls.map((c) => c.raw + JSON.stringify(c.headers)).join(' ');
    for (const secret of [farmName, farm, zone, owner.tenant, 'demo-buyer', 'Demo']) assert.ok(!everything.includes(secret), `"${secret}" was sent`);
  });

  test('kept: opening it again asks nothing; running the lookup again when nothing is due changes nothing', async () => {
    const one = await settled();
    const n = calls();
    const [before1] = await all('SELECT flood, soil, water, next_try_at FROM farm.water_map');
    assert.ok(Date.parse(before1.next_try_at) - Date.now() > 80 * 86_400_000, 'looked at again in 90 days');
    const two = await settled();
    assert.equal(calls(), n);
    assert.deepEqual(two, one);
    const { refreshFarm } = await import('../../api/v1/farm/features/water-map/feature.mjs');
    assert.equal(await refreshFarm(owner.tenant, farm), 0);
    assert.deepEqual((await all('SELECT flood, soil, water, next_try_at FROM farm.water_map'))[0], before1);
  });

  test('a map that is down: the others still come; what we had stays, marked old; tried again within the hour', async () => {
    maps.down.soil = true;
    let f = (await settled()).fields[0];
    assert.deepEqual(f.soil, { failed: true });
    assert.ok(f.flood.data && f.water.data);
    let [{ next_try_at: next }] = await all('SELECT next_try_at FROM farm.water_map');
    assert.ok(Date.parse(next) - Date.now() < H + 60_000);
    // It comes back, then FEMA fails with its own kind of error.
    maps.down.soil = false; await due();
    f = (await settled()).fields[0];
    assert.equal(f.soil.data.wet, 0.3);
    maps.mapError = true; await due();
    f = (await settled()).fields[0];
    assert.equal(f.flood.stale, true, 'the old flood zones are kept, marked old');
    assert.ok(Math.abs(f.flood.data.high - 0.25) < 0.01);
    assert.equal(f.water.stale, true);
    assert.equal(f.soil.stale, false);
    [{ next_try_at: next }] = await all('SELECT next_try_at FROM farm.water_map');
    assert.ok(Date.parse(next) - Date.now() < H + 60_000);
  });

  test('more FEMA areas than one page: every page is read', async () => {
    maps.pageSize = 1;
    const f = (await settled()).fields[0];
    assert.equal(maps.sent('flood').length, 2);
    assert.ok(Math.abs(f.flood.data.high + f.flood.data.minimal - 1) < 0.01);
  });

  test('missing stays missing: no FEMA map and no soil here, and no stream is an answer', async () => {
    maps.zones = []; maps.shares = [['mukey', 'share']]; maps.lines = []; maps.bodies = [];
    const f = (await settled()).fields[0];
    assert.equal(f.flood.none, 'no_map');
    assert.equal(f.soil.none, 'no_map');
    assert.deepEqual(f.water.data, { lines: [], bodies: [], mapped_to: null });
    // With neither FEMA nor the soil survey here, an empty stream map is not said as "no stream".
    assert.equal(f.findings.length, 1);
    assert.match(f.findings[0], /neither FEMA nor the soil survey has a map of this field/);
    // And there is nothing to report.
    assert.equal((await report()).status, 422);
  });

  test('a part that keeps failing: only it is asked again, after 1 hour, then 6', async () => {
    maps.down.soil = true;
    let f = (await settled()).fields[0];
    assert.deepEqual(f.soil, { failed: true });
    let [row] = await all('SELECT next_try_at, soil FROM farm.water_map');
    assert.ok(Math.abs(Date.parse(row.next_try_at) - Date.now() - H) < 60_000, 'the row is due when its soonest part is: in an hour');
    assert.equal(row.soil.fails, 1);
    // An hour on: only the soil is due.
    await db.query(`UPDATE farm.water_map SET next_try_at = now() - interval '1 minute', soil = soil || '{"due_at":"2000-01-01T00:00:00Z"}'::jsonb`);
    maps.calls.length = 0;
    f = (await settled()).fields[0];
    assert.ok(maps.sent('soil').length >= 1, 'the soil survey is asked again');
    for (const kind of ['flood', 'panels', 'lines', 'bodies']) assert.equal(maps.sent(kind).length, 0, `${kind} is not asked again`);
    assert.ok(f.flood.data && f.water.data && !f.flood.stale);
    [row] = await all('SELECT next_try_at, soil FROM farm.water_map');
    assert.equal(row.soil.fails, 2);
    assert.ok(Math.abs(Date.parse(row.next_try_at) - Date.now() - 6 * H) < 60_000, 'then in 6 hours');
  });

  test('more FEMA areas than five pages: kept as an answer for 90 days, not asked every hour', async () => {
    maps.pageSize = 1; maps.zones = [...maps.zones, ...maps.zones, ...maps.zones];   // six areas, one a page
    const f = (await settled()).fields[0];
    assert.deepEqual(f.flood, { none: 'too_much_mapped', at: f.flood.at });
    assert.equal(maps.sent('flood').length, 5);
    const [{ next_try_at: next }] = await all('SELECT next_try_at FROM farm.water_map');
    assert.ok(Date.parse(next) - Date.now() > 80 * 86_400_000);
  });

  test('an outline over the size limit is not looked up', async () => {
    await movedTo(square(-94.2, 41.6, 0.5), async () => {
      const f = (await settled()).fields[0];
      for (const p of ['flood', 'soil', 'water']) assert.equal(f[p].none, 'outline_too_large', p);
      assert.equal(calls(), 0);
    });
  });

  test('a deleted zone takes its facts with it', async () => {
    await db.query(`INSERT INTO farm.water_map (outline_id, tenant_id, farm_id, shape, flood) VALUES (gen_random_uuid(), $1, $2, 'gone', '{"none":"no_map"}')`, [owner.tenant, farm]);
    await settled();
    assert.deepEqual((await all('SELECT outline_id FROM farm.water_map')).map((x) => x.outline_id), [zone]);
  });

  test('a farm with no boundary and no zones is asked to draw one, not told it is outside the US', async () => {
    const [{ id }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Bare farm') RETURNING id`, [owner.tenant]);
    try {
      const r = await page(viewer, id);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual([r.data.supported, r.data.working, r.data.fields], [true, false, []]);
      assert.equal((await report(manager, id)).status, 422);
      assert.equal(calls(), 0);
    } finally { await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [id]); }
  });

  test('a changed outline never shows the old one\'s facts, and is looked up again', async () => {
    await settled();
    const [{ geom }] = await all('SELECT ST_AsText(geom) AS geom FROM farm.zone WHERE id = $1', [zone]);
    try {
      await db.query(`UPDATE farm.zone SET geom = ST_GeogFromText('POLYGON((-93.70 41.99, -93.68 41.99, -93.68 42.02, -93.70 42.02, -93.70 41.99))') WHERE id = $1`, [zone]);
      maps.calls.length = 0;
      const first = await page();
      assert.ok(first.data.working);
      const f = (await settled()).fields[0];
      assert.ok(calls() > 0);
      assert.ok(Math.abs(f.flood.data.high - 0.5) < 0.01, `the new outline is half in the high-risk area: ${f.flood.data.high}`);
    } finally {
      await db.query('UPDATE farm.zone SET geom = ST_GeogFromText($2) WHERE id = $1', [zone, geom]);
    }
  });

  // England, and places just over the US border the review found were taken for the US.
  for (const [where, lon, lat] of [['England', 0.10, 52.20], ['Guelph, Ontario', -80.26, 43.54], ['Windsor, Ontario', -83.04, 42.29], ['Monterrey, Mexico', -100.32, 25.66]]) {
    test(`outside the United States (${where}): said so, and nothing is asked`, async () => {
      await movedTo(square(lon, lat, 0.02), async () => {
        const r = await page();
        assert.deepEqual(r.data, { supported: false, live: true, working: false, more: false, fields: [] });
        const rep = await report();
        assert.equal(rep.status, 422, rep.text);
        await sleep(300);
        assert.equal(calls(), 0, 'no outline or box sent anywhere');
      });
    });
  }
});

describe('who may use it', () => {
  test('another customer: not found, and nothing is looked up', async () => {
    const r = await page(rival);
    assert.equal(r.status, 404, r.text);
    const rep = await report(rival);
    assert.equal(rep.status, 404, rep.text);
    await sleep(300);
    assert.equal(calls(), 0);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.water_map'))[0].n, 0);
  });

  test('a viewer reads it but cannot make a report', async () => {
    assert.equal((await settled(viewer)).fields.length, 1);
    const r = await report(viewer);
    assert.equal(r.status, 403, r.text);
  });

  test('switched off: refused, and nothing fetched', async () => {
    await state('planned', [NAME]);
    assert.equal((await page()).status, 403);
    const r = await report();
    assert.ok([402, 403].includes(r.status), r.text);
    await sleep(300);
    assert.equal(calls(), 0);
  });

  test('paused before anything was looked up: the page is told, so it does not say a map failed', async () => {
    await state('paused', [NAME]);
    const r = await page();
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.supported, r.data.live, r.data.working], [true, false, false]);
    assert.deepEqual([r.data.fields[0].flood, r.data.fields[0].soil, r.data.fields[0].water], [null, null, null]);
    await sleep(300);
    assert.equal(calls(), 0);
  });

  test('paused: what we have stays readable; nothing new is asked', async () => {
    const had = await settled();
    await due();
    await state('paused', [NAME]);
    maps.calls.length = 0;
    const r = await page();
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.working, false);
    assert.deepEqual(r.data.fields, had.fields);
    await sleep(300);
    assert.equal(calls(), 0);
    assert.equal((await report()).status, 403, 'no new report while paused');
  });

  test('bad input is refused', async () => {
    assert.equal((await viewer.get(`/farm/farms/not-a-farm/${NAME}`)).status, 404);
    assert.equal((await manager.post('/farm/reports/generate', { type: 'drainage', farm_id: 'nope' })).status, 400);
    assert.equal((await manager.post('/farm/reports/generate', { type: 'drainage' })).status, 400);
    assert.equal((await page(viewer, '00000000-0000-4000-8000-000000000000')).status, 404);
  });
});

describe('the drainage report', () => {
  const storeForecast = (hours) => db.query(
    `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, supported, lat, lon, tz, issued_at, fetched_at, hours, next_try_at)
     VALUES ($1, $2, 'test', true, 42.0, -93.68, 'America/Chicago', now(), now(), $3::jsonb, now() + interval '1 day')`, [farm, owner.tenant, JSON.stringify(hours)]);

  test('made from the maps; what the account lacks is listed, not put in; no ids', async () => {
    const r = await report();
    assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([b.version, b.kind, r.data.title], [2, 'drainage', `Water and drainage: ${farmName}`]);
    const [f] = b.fields;
    assert.ok(Math.abs(f.flood.high - 0.25) < 0.01); assert.equal(f.soil.wet, 0.3); assert.equal(f.slope, null);
    assert.equal(b.rain, null);
    assert.ok(b.missing.includes('Coming rain: weather warnings are not part of this account, so the forecast is not included.'));
    assert.ok(b.missing.includes('Slope: the soil and land profile is not part of this account.'));
    assert.ok(b.missing.at(-1).startsWith('Where water is now, and how long it stays'));
    assert.equal(b.sources.length, 3);
    const text = JSON.stringify(b);
    for (const id of [farm, zone, owner.tenant, owner.id]) assert.ok(!text.includes(id), 'no ids in a report outsiders may read');
    assert.equal(r.data.summary, b.highlights.join(' '));
  });

  test('with the land profile and weather warnings: slope and the coming rain', async () => {
    await state('on', ['land-profile', 'weather-alerts', 'scan.weather']);
    await settled();
    // The land profile's slope for the same outline (its fingerprint is made the same way).
    await db.query(`INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, terrain, next_try_at)
      SELECT outline_id, tenant_id, farm_id, shape, '{"data":{"low_ft":900,"high_ft":960,"slope_mean_pct":1.4,"slope_shares":[0.7,0.2,0.1,0,0]}}'::jsonb, now() + interval '1 day' FROM farm.water_map`);
    const now = Date.now();
    await storeForecast(Array.from({ length: 170 }, (_, i) => ({ t: new Date(Math.floor(now / H) * H + i * H).toISOString(), temp_c: 5, rh: 80, wind_kmh: 10, gust_kmh: 15, pop: i < 10 ? 80 : 5, rain_mm: i < 10 ? 2.54 : 0 })));
    const r = await report();
    assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual(b.fields[0].slope, { mean_pct: 1.4, level_share: 0.7 });
    assert.ok(b.rain.next3.inches >= 0.9 && b.rain.next3.inches <= 1, `${b.rain.next3.inches} in`);
    assert.ok(b.highlights.some((h) => h.startsWith('Forecast: ')));
    assert.equal(b.sources.length, 5);
    assert.ok(!b.missing.some((m) => m.startsWith('Slope') || m.startsWith('Coming rain: weather')));
  });

  test('nothing from any map: no report, and nobody charged', async () => {
    // In the test only: give the report a price, to see that nothing is taken.
    await db.query(`UPDATE platform.capability SET credits = 40, unit = 'each' WHERE id = 'report.drainage'`);
    await db.query(`DELETE FROM billing.credit_hold WHERE capability_id = 'report.drainage'`);
    try {
      maps.down = { flood: true, panels: true, lines: true, bodies: true, soil: true };
      const before = (await all('SELECT count(*)::int AS n FROM farm.report'))[0].n;
      const r = await report();
      assert.deepEqual([r.status, r.json?.error], [422, 'nothing_to_report'], r.text);
      assert.equal((await all('SELECT count(*)::int AS n FROM farm.report'))[0].n, before);
      const held = await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.drainage'`);
      assert.ok(held.every((h) => h.used === 0 && h.status !== 'held'), JSON.stringify(held));
      // And a report with something in it is charged.
      maps.down = { flood: false, panels: false, lines: false, bodies: false, soil: false }; await due();
      const made = await report();
      assert.equal(made.status, 201, made.text);
      assert.deepEqual((await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.drainage' ORDER BY created_at DESC LIMIT 1`))[0], { status: 'settled', used: 40 });
    } finally {
      await db.query(`UPDATE platform.capability SET credits = NULL, unit = NULL WHERE id = 'report.drainage'`);
    }
  });
});
