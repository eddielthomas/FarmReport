// Certainty labels through the API: what each kind says, who may see it, and that
// nothing is invented, fetched, started or written.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { startOutside } from '../fixtures/certainty-labels-outside.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort } = harness;
// Every outside service points at a stand-in that only counts. Readers are stand-ins too.
const OUTSIDE = `http://127.0.0.1:${fakePort(1)}`;
Object.assign(process.env, {
  NWS_BASE_URL: `${OUTSIDE}/nws`, SOIL_DATA_URL: `${OUTSIDE}/soil`, CROP_MAP_URL: `${OUTSIDE}/crops`, PYTHON_BIN: process.execPath,
  LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)),
  CROP_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url)),
});
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const ME = 'certainty-labels';
const BUILT_ON = ['crop-health', 'scan.optical', 'weather-alerts', 'scan.weather', 'land-profile', 'scan.land'];
const KINDS = ['greenness', 'forecast', 'land'];
const MIGRATIONS = ['440_feat_certainty-labels.sql', '441_feat_certainty-labels__more.sql'].map((f) => readFileSync(new URL(`../../api/v1/db/sql/${f}`, import.meta.url), 'utf8'));
const state = (s, ids = [ME]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);

let outside; let owner; let manager; let viewer; let admin; let rival; let farm; let zone;
const get = (who, kind, f = farm) => who.get(`/farm/farms/${f}/certainty-labels/${kind}`);
const label = async (kind, who = viewer) => { const r = await get(who, kind); assert.equal(r.status, 200, r.text); return r.data; };

// One clear pass `days` ago, in the demo zone or in zone `z`.
const reading = (days, value, z = zone) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   SELECT z.tenant_id, z.farm_id, z.id, $2::text, 'ndvi', $3::numeric, 'index', 'satellite', now() - make_interval(days => $4::int) FROM farm.zone z WHERE z.id = $1`,
  [z, `certainty-${z}-${days}`, value, days]);
// The stored forecast: issued and fetched so many hours (and 20 minutes, to stay clear of the hour) ago. null: never.
const forecast = (issued, fetched, supported = true) => db.query(
  `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, supported, lat, lon, tz, issued_at, fetched_at)
   SELECT f.id, f.tenant_id, 'National Weather Service', $4::boolean, 42.03, -93.65, 'America/Chicago', now() - make_interval(hours => $2::int, mins => 20), now() - make_interval(hours => $3::int, mins => 20)
     FROM farm.farm_profile f WHERE f.id = $1
   ON CONFLICT (farm_id) DO UPDATE SET supported = EXCLUDED.supported, issued_at = EXCLUDED.issued_at, fetched_at = EXCLUDED.fetched_at`, [farm, issued, fetched, supported]);
// What the land lookup keeps for the zone. The fingerprint is the platform's (FIELDS in farm/land/land.mjs).
const SHAPE = 'md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(z.geom::geometry, 0.00001)), 3))))';
const land = (soil, crops, terrain) => db.query(
  `INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain, next_try_at)
   SELECT z.id, z.tenant_id, z.farm_id, ${SHAPE}, $2::jsonb, $3::jsonb, $4::jsonb, now() + interval '180 days' FROM farm.zone z WHERE z.id = $1
   ON CONFLICT (outline_id) DO UPDATE SET soil = EXCLUDED.soil, crops = EXCLUDED.crops, terrain = EXCLUDED.terrain`,
  [zone, ...[soil, crops, terrain].map((p) => (p ? JSON.stringify(p) : null))]);
const at = (days) => new Date(Date.now() - days * 86_400_000).toISOString();
const years = (n) => ({ years: Array.from({ length: n }, (_, i) => ({ year: 2025 - i, cover: [{ name: 'Corn', share: 0.9 }] })) });
const counts = async () => (await all(
  `SELECT (SELECT count(*) FROM farm.observation)::int AS readings, (SELECT count(*) FROM farm.weather_forecast)::int AS forecasts,
          (SELECT count(*) FROM farm.land_profile)::int AS land, (SELECT count(*) FROM farm.scan)::int AS scans,
          (SELECT count(*) FROM farm.alert)::int AS alerts, (SELECT count(*) FROM email.outbox)::int AS emails`))[0];

before(async () => {
  outside = await startOutside(fakePort(1));
  await start();
  // A new database has everything off, and a plan may not include it: only here, never in a migration.
  await state('on', [ME, ...BUILT_ON]);
  for (const id of [ME, ...BUILT_ON]) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
// The stand-in is closed even if the database has gone away, so a failed run still ends and frees its place.
after(async () => { try { await stop(); } finally { await outside.close(); } });
beforeEach(async () => {
  await state('on', [ME, ...BUILT_ON]);
  for (const t of ['farm.observation', 'farm.weather_forecast', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
});

describe('what the labels say', () => {
  test('missing stays missing: no reading, no forecast, no land lookup, and asking starts none', async () => {
    const had = await counts();
    const g = await label('greenness');
    assert.deepEqual([g.kind, g.available, g.zones.length], ['greenness', true, 1]);
    const { id, ...z } = g.zones[0];
    assert.equal(id, zone);
    assert.deepEqual(z, { name: 'Center Pivot A', level: null, reasons: ['No clear satellite pass over this zone has been read yet, so there is no number to label.'], newest: null, age_days: null, passes: null, drop: null });

    const f = await label('forecast');
    assert.deepEqual([f.level, f.source, f.issued_at, f.fetched_at, f.reasons], [null, null, null, null, ['No forecast has been fetched for this farm yet.']]);

    const l = await label('land');
    assert.deepEqual([l.pending, l.fields.length, l.fields[0].id, l.fields[0].name], [true, 1, zone, 'Center Pivot A']);
    for (const part of ['soil', 'crops', 'slope']) assert.deepEqual([l.fields[0][part].level, l.fields[0][part].looked_up], [null, null], part);
    assert.match(l.fields[0].soil.reasons[0], /^Not looked up yet/);

    const now = await counts();
    assert.deepEqual(now, had, 'nothing was written');
    assert.deepEqual([now.readings, now.forecasts, now.land, now.scans], [0, 0, 0, 0], 'no lookup was claimed or started');
  });

  test('greenness: recent and repeated is strong; a sharp drop on the newest pass is held back and thin', async () => {
    await reading(16, 0.71); await reading(9, 0.72); await reading(3, 0.74);
    let z = (await label('greenness')).zones[0];
    assert.deepEqual([z.level, z.passes, z.drop], ['strong', 3, null]);
    assert.ok(z.age_days >= 3 && z.age_days <= 4, `age ${z.age_days}`);
    assert.match(z.reasons.join(' '), /3 clear passes in the last 30 days\./);
    const trusted = z.newest;

    await reading(1, 0.31);
    z = (await label('greenness')).zones[0];
    assert.deepEqual([z.level, z.newest, z.passes, z.drop.state], ['thin', trusted, 3, 'waiting']);
    assert.match(z.reasons.join(' '), /held back until a second clear pass agrees/);
    assert.equal(JSON.stringify(z).includes('0.31'), false, 'labels carry no readings of their own');
  });

  test('greenness: an old reading is thin, and says how old', async () => {
    await reading(48, 0.6);
    const z = (await label('greenness')).zones[0];
    assert.deepEqual([z.level, z.passes], ['thin', 0]);
    assert.ok(z.age_days >= 48 && z.age_days <= 49);
    assert.match(z.reasons.join(' '), /too old to say how the field looks now/);
  });

  test('greenness: a drop whose next pass came too late is left out, and keeps the zone from strong', async () => {
    await reading(40, 0.7); await reading(28, 0.5); await reading(5, 0.72); await reading(3, 0.72); await reading(1, 0.72);
    const z = (await label('greenness')).zones[0];
    assert.deepEqual([z.level, z.passes, z.drop?.state], ['fair', 3, 'unsettled']);
    assert.match(z.reasons.join(' '), /came too late to say whether it was real/);
  });

  test('greenness: each zone gets its own label and name; land lists each outline', async () => {
    const [{ id: second }] = await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
       SELECT tenant_id, farm_id, 'Certainty second field', 'field', ST_Translate(geom::geometry, 0.01, 0)::geography FROM farm.zone WHERE id = $1 RETURNING id`, [zone]);
    try {
      await reading(16, 0.71); await reading(9, 0.72); await reading(3, 0.74);
      await reading(45, 0.6, second);
      const g = await label('greenness');
      assert.deepEqual(g.zones.map((z) => [z.id, z.name, z.level, z.passes]),
        [[zone, 'Center Pivot A', 'strong', 3], [second, 'Certainty second field', 'thin', 0]]);
      const l = await label('land');
      assert.deepEqual([l.pending, l.fields.map((f) => [f.id, f.name])], [true, [[zone, 'Center Pivot A'], [second, 'Certainty second field']]]);
    } finally {
      await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [second]);
      await db.query('DELETE FROM farm.land_profile WHERE outline_id = $1', [second]);
      await db.query('DELETE FROM farm.zone WHERE id = $1', [second]);
    }
  });

  test('a farm with no outline and no zones: nothing is labelled, and the forecast says to draw the boundary', async () => {
    const [{ id: bare }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Certainty bare farm') RETURNING id`, [owner.tenant]);
    try {
      const g = await get(viewer, 'greenness', bare);
      assert.deepEqual([g.status, g.data.available, g.data.zones], [200, true, []]);
      const f = await get(viewer, 'forecast', bare);
      assert.deepEqual([f.status, f.data.level, f.data.reasons], [200, null, ["Draw the farm's boundary first, so there is a place to forecast for."]]);
      const l = await get(viewer, 'land', bare);
      assert.deepEqual([l.status, l.data.available, l.data.pending, l.data.fields], [200, true, false, []]);
      assert.equal((await get(rival, 'forecast', bare)).status, 404);
    } finally {
      await db.query('DELETE FROM farm.farm_profile WHERE id = $1', [bare]);
    }
  });

  test('the forecast: current is fair and never strong; one we could not renew is thin; outside the United States there is none', async () => {
    await forecast(2, 1);
    let f = await label('forecast');
    assert.deepEqual([f.kind, f.level, f.source], ['forecast', 'fair', 'National Weather Service']);
    assert.match(f.reasons[0], /^Issued [A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d\d [AP]M, (1 hour|2 hours) ago, by the National Weather Service\.$/);
    assert.match(f.reasons.join(' '), /one forecast for the whole farm/);
    assert.ok(Date.parse(f.issued_at) < Date.parse(f.fetched_at));

    await forecast(15, 13);
    f = await label('forecast');
    assert.equal(f.level, 'thin'); assert.match(f.reasons.join(' '), /have not been able to get a newer one since/);

    await forecast(null, null, false);
    f = await label('forecast');
    assert.deepEqual([f.level, f.issued_at, f.reasons], [null, null, ['Forecasts cover farms in the United States only for now.']]);
  });

  test('land: map facts are fair at best, with the source and the day we looked', async () => {
    await land({ data: { mapped: 0.97, soils: [] }, at: at(2) }, { data: years(10), at: at(2) }, { data: { slope_mean_pct: 1.8 }, at: at(2) });
    const l = await label('land');
    const f = l.fields[0];
    assert.ok(f.soil.looked_up, 'if this is missing, SHAPE in this test no longer matches the platform\'s fingerprint of an outline');
    assert.deepEqual([l.pending, f.soil.level, f.crops.level, f.slope.level], [false, 'fair', 'fair', 'fair']);
    assert.deepEqual([f.soil.source, f.crops.source, f.slope.source], ['USDA soil survey (SSURGO)', 'USDA Cropland Data Layer', 'U.S. Geological Survey elevation map']);
    assert.match(f.soil.reasons[0], /^From the USDA soil survey \(SSURGO\), looked up [A-Z][a-z]{2} \d{1,2}(, \d{4})?\.$/);
    assert.match(f.crops.reasons.join(' '), /It holds 10 years for this field, 2016 to 2025\./);
    assert.match(f.crops.reasons.join(' '), /It states that the main crops in a state are normally 85% to 95% right/);
  });

  test('land: a part-covered field, a short history and an old lookup are thin; no map, a failed lookup and a pending one have no label', async () => {
    await land({ data: { mapped: 0.55 }, at: at(2) }, { data: years(3), at: at(2) }, { none: 'no_map', at: at(2) });
    let f = (await label('land')).fields[0];
    assert.deepEqual([f.soil.level, f.crops.level, f.slope.level], ['thin', 'thin', null]);
    assert.match(f.soil.reasons.join(' '), /covers only 55% of this field/);
    assert.deepEqual(f.slope.reasons, ['The public map does not cover this field.']);

    await land({ data: { mapped: 1 }, at: at(500) }, { failed: true }, null);
    const l = await label('land'); f = l.fields[0];
    assert.deepEqual([l.pending, f.soil.level, f.crops.level, f.slope.level], [true, 'thin', null, null]);
    assert.match(f.soil.reasons.join(' '), /more than a year ago/);
    assert.match(f.crops.reasons[0], /could not reach this map/);
  });
});

describe('who may see what', () => {
  test('another customer gets 404 on every route, and so does an id that is not one', async () => {
    await reading(3, 0.7); await forecast(2, 1);
    for (const kind of KINDS) {
      assert.equal((await get(rival, kind)).status, 404, kind);
      assert.equal((await get(owner, kind, 'not-an-id')).status, 404, kind);
      assert.equal((await get(owner, kind, '00000000-0000-4000-8000-000000000000')).status, 404, kind);
    }
  });

  test('everyone in the account can read; nobody can change anything through it', async () => {
    await reading(3, 0.7); await forecast(2, 1); await land({ data: { mapped: 1 }, at: at(2) }, null, null);
    const had = await counts();
    for (const who of [viewer, manager, owner, admin]) for (const kind of KINDS) assert.equal((await get(who, kind)).status, 200, kind);
    for (const who of [viewer, owner]) for (const method of ['post', 'put', 'del']) {
      const r = await who[method](`/farm/farms/${farm}/certainty-labels/greenness`, {});
      assert.equal(r.status, 404, `${method} ${r.text}`);
    }
    assert.deepEqual(await counts(), had);
    assert.equal((await harness.raw('GET', `/farm/farms/${farm}/certainty-labels/greenness`, { pass: owner.pass })).status, 401, 'not without signing in');
  });

  test('off means refused; paused keeps reading', async () => {
    await reading(3, 0.7);
    await state('planned');
    for (const kind of KINDS) for (const who of [viewer, owner]) assert.equal((await get(who, kind)).status, 403, kind);
    await state('paused');
    for (const kind of KINDS) assert.equal((await get(viewer, kind)).status, 200, kind);
    assert.equal((await label('greenness')).zones[0].level, 'fair');
  });

  test('weather or land paused: their labels stop too, as the platform stops showing those numbers', async () => {
    await reading(3, 0.7); await forecast(2, 1); await land({ data: { mapped: 1 }, at: at(2) }, null, null);
    await state('paused', ['weather-alerts', 'land-profile']);
    for (const who of [viewer, owner, admin]) {
      assert.deepEqual((await get(who, 'forecast')).data, { kind: 'forecast', available: false });
      assert.deepEqual((await get(who, 'land')).data, { kind: 'land', available: false });
    }
    assert.equal((await label('greenness')).zones[0].level, 'fair', 'crop health is not affected');
    await state('on', ['weather-alerts', 'land-profile']);
    assert.equal((await label('forecast')).level, 'fair');
    assert.equal((await label('land')).available, true);
  });

  test('a part the customer cannot use is not labelled, also when staff look; paused crop health keeps its labels', async () => {
    await reading(3, 0.7); await forecast(2, 1);
    await state('planned', ['crop-health']);
    assert.deepEqual((await get(viewer, 'greenness')).data, { kind: 'greenness', available: false });
    assert.deepEqual((await get(admin, 'greenness')).data, { kind: 'greenness', available: false });
    assert.equal((await label('forecast')).level, 'fair', 'the other parts are not affected');
    await state('paused', ['crop-health']);
    assert.equal((await label('greenness')).zones[0].level, 'fair');

    const gone = await all(`DELETE FROM platform.plan_capability WHERE capability_id = 'weather-alerts' RETURNING plan_version_id`);
    try {
      assert.deepEqual((await get(owner, 'forecast')).data, { kind: 'forecast', available: false });
      assert.deepEqual((await get(admin, 'forecast')).data, { kind: 'forecast', available: false }, 'staff see what the customer bought');
    } finally {
      for (const g of gone) await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) VALUES ($1, 'weather-alerts') ON CONFLICT DO NOTHING`, [g.plan_version_id]);
    }
  });

  test('bad input is refused', async () => {
    for (const kind of ['soil', 'everything', 'constructor', 'tostring', '1']) {
      const r = await get(owner, kind);
      assert.deepEqual([r.status, r.json.error], [400, 'unknown_kind'], kind);
    }
    for (const kind of ['__proto__', 'land%2Fx', 'land/extra']) assert.equal((await get(owner, kind)).status, 404, kind);
    assert.equal((await get(rival, 'soil')).status, 400, 'the same answer whoever asks, so nothing is learned about the farm');
  });
});

describe('nothing changes and nothing leaves', () => {
  test('asking twice gives the same answer and writes nothing', async () => {
    await reading(16, 0.71); await reading(9, 0.72); await reading(3, 0.74); await forecast(2, 1);
    await land({ data: { mapped: 0.97 }, at: at(2) }, { data: years(10), at: at(2) }, { data: {}, at: at(2) });
    const had = await counts();
    for (const kind of KINDS) {
      const { checked_at: a, ...first } = await label(kind); const { checked_at: b, ...second } = await label(kind);
      assert.deepEqual(second, first, kind); assert.ok(Date.parse(a) <= Date.parse(b));
    }
    assert.deepEqual(await counts(), had);
  });

  test('the migrations can run twice, never switch the feature on, and record only the tests gate', async () => {
    const row = async () => (await all(`SELECT to_jsonb(c) - 'updated_at' AS c, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks FROM platform.capability c WHERE c.id = $1`, [ME]))[0];
    await state('paused');
    const had = await row();
    assert.deepEqual([had.c.built, had.c.state, had.checks, had.c.depends_on, had.c.credits], [true, 'paused', 1, [], null]);
    assert.deepEqual(await all('SELECT gate FROM platform.capability_check WHERE capability_id = $1', [ME]), [{ gate: 'tests' }]);
    assert.match(had.c.limits_text, /not a measured accuracy/);
    for (const sql of [...MIGRATIONS, ...MIGRATIONS]) await db.query(sql);
    assert.deepEqual(await row(), had);
    for (const sql of MIGRATIONS) assert.doesNotMatch(sql, /\bstate\b\s*=/i);
  });

  test('through every test above, no outside service was called and no scan was started', async () => {
    assert.deepEqual(outside.calls, []);
    assert.equal((await counts()).scans, 0);
  });
});
