// Regional trends through the API and the database: a farm's yes and stop, each farm's own
// numbers made inside its own account, an organization seeing only groups that pass the
// disclosure rule, and that no farm-level row crosses accounts. RF2 is on for this file.
//
// node scripts/dev/test.mjs --features regional-intel,irrigation-planning,farm-instruments,water-iq,farm-consent tests/integration/regional-intel.test.mjs
process.env.FARM_RF2 = '1';   // before the harness starts the API, so the server sees it
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

const CAP = 'regional-intel';
let R; let contrib; let SHARE_VERSION;
let owner; let manager; let viewer; let admin; let rival;
let farm; let farmZone; let rivalFarm; let lon0; let lat0; let area; let otherArea; let fresh; let since; let thisMonth;
const customers = [];   // accounts made here: A, B, C, D, E

const state = (s) => db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, CAP]);
const inPlans = () => db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
const monthsAgo = async (n) => (await one(`SELECT to_char((date_trunc('month', now()) - make_interval(months => $1))::date, 'YYYY-MM-DD') AS d`, [n])).d;
const shareUrl = (f = farm) => `/farm/farms/${f}/regional-share`;
const give = (who = owner, body = { version: SHARE_VERSION }, f = farm) => who.post(shareUrl(f), body);
const stopIt = (who = owner, f = farm) => who.del(shareUrl(f));
const trends = (who = viewer, a = area) => who.get(`/farm/regional-intel/areas/${a}`);
const groups = async (who = viewer) => { const r = await trends(who); assert.equal(r.status, 200, r.text); return r.data.groups; };
const audits = async (action, n) => {
  for (let i = 0; i < 40; i++) {
    const got = await all('SELECT actor_id, tenant_id, payload FROM iam.audit_event WHERE action = $1 AND created_at >= $2 ORDER BY created_at', [action, since]);
    if (got.length >= n) return got;
    await new Promise((r) => setTimeout(r, 100));
  }
  return all('SELECT actor_id, tenant_id, payload FROM iam.audit_event WHERE action = $1 AND created_at >= $2', [action, since]);
};

// As the database sees a customer request: the role and the account.
async function asApp(tenantId, fn) {
  const c = await harness.db.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('app.tenant_id', $1, true), set_config('rwr.supplier_id', '', true), set_config('role', 'farm_app', true)`, [tenantId ?? '']);
    return await fn(c);
  } finally { await c.query('ROLLBACK'); c.release(); }
}

// A farm (one zone) of an account, at an offset from the area's middle.
async function placeFarm(tenantId, { dx = 0, dy = 0, name = `Farm ${randomUUID().slice(0, 6)}`, crop = 'corn-grain', stage = 'mid' } = {}) {
  const lon = lon0 + dx; const lat = lat0 + dy;
  const { id } = await one(`INSERT INTO farm.farm_profile (tenant_id, name, boundaries) VALUES ($1, $2, ST_Multi(ST_GeomFromGeoJSON($3))::geography) RETURNING id`,
    [tenantId, name, JSON.stringify(square(lon, lat))]);
  const { id: zoneId } = await one(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Block 1', 'irrigation-zone', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
    [tenantId, id, JSON.stringify(square(lon, lat, 0.0015))]);
  if (crop) await db.query('INSERT INTO farm.irrigation_zone (zone_id, tenant_id, farm_id, crop, stage) VALUES ($1, $2, $3, $4, $5)', [zoneId, tenantId, id, crop, stage]);
  return { farmId: id, zoneId, tenantId, name };
}
const say = async (tenantId, farmId, { version = SHARE_VERSION, ago = '30 minutes' } = {}) =>
  (await one(`INSERT INTO farm.regional_share (tenant_id, farm_id, version, given_by, given_at) VALUES ($1, $2, $3, $4, now() - $5::interval) RETURNING id`,
    [tenantId, farmId, version, randomUUID(), ago])).id;
const add = (tenantId, farmId, shareId, { value, acres = 100, metric = 'greenness', crop = 'corn-grain', stage = 'mid', period = thisMonth }) => db.query(
  `INSERT INTO farm.regional_contribution (tenant_id, farm_id, share_id, period, crop, stage, metric, value, acres, zones, support)
   VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, 1, 3)`, [tenantId, farmId, shareId, period, crop, stage, metric, value, acres]);
// A farm inside the area that said yes and added one number.
async function contributor(tenantId, value, opts = {}) {
  const f = await placeFarm(tenantId, { dx: opts.dx ?? (Math.random() - 0.5) * 0.4, dy: opts.dy ?? (Math.random() - 0.5) * 0.4, name: opts.name });
  const shareId = await say(tenantId, f.farmId, opts);
  await add(tenantId, f.farmId, shareId, { value, ...opts });
  return { ...f, shareId };
}
const consent = (tenantId, farmId) => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version, given_by) VALUES ($1, $2, 'v1', $3)`, [tenantId, farmId, randomUUID()]);
const ndvi = (f, values, ago = 10) => Promise.all(values.map((v, i) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', now() - make_interval(mins => $6) + make_interval(secs => $7))`,
  [f.tenantId, f.farmId, f.zoneId, `t-${randomUUID()}`, v, ago, i])));

before(async () => {
  await start();
  R = await import('../../api/v1/farm/features/regional-intel/rules.mjs');
  contrib = await import('../../api/v1/farm/features/regional-intel/contribute.mjs');
  ({ SHARE_VERSION } = await import('../../api/v1/farm/features/regional-intel/agreement.mjs'));
  [fresh] = await all('SELECT built, state, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  await state('on'); await inPlans();
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm, lon: lon0, lat: lat0 } = await one(
    `SELECT f.id, ST_X(ST_Centroid(COALESCE(f.boundaries::geometry, (SELECT ST_Collect(z.geom::geometry) FROM farm.zone z WHERE z.farm_id = f.id))))::float8 AS lon,
            ST_Y(ST_Centroid(COALESCE(f.boundaries::geometry, (SELECT ST_Collect(z.geom::geometry) FROM farm.zone z WHERE z.farm_id = f.id))))::float8 AS lat
       FROM farm.farm_profile f WHERE f.tenant_id = $1 ORDER BY f.created_at LIMIT 1`, [owner.tenant]));
  ({ id: farmZone } = await one('SELECT id FROM farm.zone WHERE farm_id = $1 ORDER BY created_at LIMIT 1', [farm]));
  const made = await rival.post('/farm/farms', { name: 'Rival farm', boundaries: square(lon0 + 0.05, lat0 + 0.05) });
  assert.equal(made.status, 201, made.text);
  rivalFarm = made.data.id;
  for (const k of ['a', 'b', 'c', 'd', 'e']) {
    customers.push((await one(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ($1, $1, 'growth') RETURNING id`, [`ri-${k}-${randomUUID().slice(0, 6)}`])).id);
  }
  // The district account (demo-buyer) gets one area around its farm, from staff.
  const half = 0.5;
  const outline = { type: 'Polygon', coordinates: [[[lon0 - half, lat0 - half], [lon0 + half, lat0 - half], [lon0 + half, lat0 + half], [lon0 - half, lat0 + half], [lon0 - half, lat0 - half]]] };
  const a = await admin.post(`/farm/regional-intel/accounts/${owner.tenant}/areas`, { name: 'Westside Irrigation District', kind: 'district', outline });
  assert.equal(a.status, 201, a.text);
  area = a.data.id;
  // The same outline given to another account, for the isolation checks.
  const b = await admin.post(`/farm/regional-intel/accounts/${rival.tenant}/areas`, { name: 'Rival co-op', kind: 'cooperative', outline });
  assert.equal(b.status, 201, b.text);
  otherArea = b.data.id;
  thisMonth = await monthsAgo(0);
});
after(stop);
beforeEach(async () => {
  await state('on'); await inPlans();
  await db.query('DELETE FROM farm.regional_contribution');
  await db.query('DELETE FROM farm.regional_share');
  await db.query('DELETE FROM farm.farm_consent');
  await db.query('DELETE FROM platform.demo_account WHERE tenant_id = ANY($1)', [customers]);
  await db.query('DELETE FROM farm.farm_profile WHERE tenant_id = ANY($1)', [customers]);
  await db.query('DELETE FROM farm.regional_area WHERE tenant_id = ANY($1)', [customers]);
  await db.query('DELETE FROM farm.irrigation_zone WHERE farm_id = ANY($1)', [[farm, rivalFarm]]);
  await db.query('UPDATE iam.user_profile SET supplier_id = NULL WHERE tenant_id = $1 AND supplier_id IS NOT NULL', [owner.tenant]);
  await new Promise((r) => setTimeout(r, 300));   // let the last test's audit entries land first
  [{ since }] = await all('SELECT clock_timestamp() AS since');
});

describe('a farm says yes, and stops', () => {
  test('never given: not given, with the approved words; looking stores nothing', async () => {
    const r = await viewer.get(shareUrl());
    assert.equal(r.status, 200, r.text);
    const d = r.data;
    assert.deepEqual([d.state, d.current_version, d.live, d.history, d.adds, d.data_agreement], ['not_given', SHARE_VERSION, null, [], [], false]);
    assert.deepEqual([d.agreement_text.version, d.agreement_text.draft], ['r1', false]);
    assert.match(d.agreement_text.paragraphs[0], /separate from your data agreement/);
    assert.deepEqual([d.rule.min_farms, d.rule.min_customers, d.rule.max_top_share], [5, 3, 0.5]);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share')).n, 0);
  });
  test('an owner says yes; saying it again changes nothing; it is in the audit log', async () => {
    const r = await give();
    assert.deepEqual([r.status, r.data], [201, { state: 'given', version: SHARE_VERSION, changed: true }], r.text);
    const again = await give();
    assert.deepEqual([again.status, again.data.changed], [200, false]);
    const d = (await viewer.get(shareUrl())).data;
    assert.deepEqual([d.state, d.live.version, d.live.given_by], ['given', SHARE_VERSION, 'owner']);
    assert.deepEqual(await all('SELECT given_by, revoked_at FROM farm.regional_share'), [{ given_by: owner.id, revoked_at: null }]);
    const [logged] = await audits('farm.regional_share.given', 1);
    assert.deepEqual([logged.actor_id, logged.payload.farm_id, logged.payload.version], [owner.id, farm, SHARE_VERSION]);
  });
  test('the data agreement does not count as a yes, and its version is refused as one', async () => {
    await consent(owner.tenant, farm);
    const d = (await viewer.get(shareUrl())).data;
    assert.deepEqual([d.state, d.data_agreement], ['not_given', true]);
    const r = await give(owner, { version: 'v1' });
    assert.deepEqual([r.status, r.json.error], [400, 'not_the_current_version']);
    assert.equal(await contrib.contribute({ farmId: farm, tenantId: owner.tenant }), null);
  });
  test('stopping removes every number the farm added, at once, and says how many', async () => {
    await give();
    const { id: shareId } = await one('SELECT id FROM farm.regional_share WHERE farm_id = $1', [farm]);
    await add(owner.tenant, farm, shareId, { value: 0.6 });
    await add(owner.tenant, farm, shareId, { value: 0.6, period: await monthsAgo(1) });
    const r = await stopIt();
    assert.deepEqual([r.status, r.data], [200, { state: 'not_given', changed: true, removed: 2 }], r.text);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_contribution WHERE farm_id = $1', [farm])).n, 0);
    assert.deepEqual((await stopIt()).data, { state: 'not_given', changed: false, removed: 0 });
    const d = (await viewer.get(shareUrl())).data;
    assert.deepEqual([d.state, d.history.length, d.history[0].revoked_by], ['not_given', 1, 'owner']);
    const [logged] = await audits('farm.regional_share.revoked', 1);
    assert.deepEqual([logged.payload.numbers_removed, logged.payload.by_staff], [2, false]);
  });
  test('a yes to the draft (r1-draft) is "outdated", not a yes to r1; saying yes again replaces it and drops its numbers', async () => {
    const old = await say(owner.tenant, farm, { version: 'r1-draft' });
    await add(owner.tenant, farm, old, { value: 0.6 });
    assert.equal((await viewer.get(shareUrl())).data.state, 'outdated');
    assert.equal((await give()).status, 201);
    assert.deepEqual((await all('SELECT version, revoked_at IS NOT NULL AS revoked FROM farm.regional_share ORDER BY given_at')).map((x) => [x.version, x.revoked]),
      [['r1-draft', true], [SHARE_VERSION, false]]);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_contribution')).n, 0);
  });
  test('two yeses at once make one row', async () => {
    const [a, b] = await Promise.all([give(), give()]);
    assert.deepEqual([a.status, b.status].sort(), [200, 201]);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share')).n, 1);
  });
  test('someone who has left the account is not named', async () => {
    await say(owner.tenant, farm);
    assert.equal((await viewer.get(shareUrl())).data.live.given_by, null);
  });
  test('the farm sees what it adds', async () => {
    await give();
    const { id: shareId } = await one('SELECT id FROM farm.regional_share WHERE farm_id = $1', [farm]);
    await add(owner.tenant, farm, shareId, { value: 0.61, crop: 'soybeans', stage: 'late' });
    const d = (await viewer.get(shareUrl())).data;
    assert.deepEqual(d.adds.map((a) => [a.month, a.crop_name, a.stage_name, a.metric, a.value]), [[thisMonth, 'Soybeans', 'Ripening', 'greenness', 0.61]]);
  });
});

describe('who may do what on a farm', () => {
  test('managers and viewers read it and can neither say yes nor stop', async () => {
    await give();
    for (const who of [manager, viewer]) {
      assert.equal((await who.get(shareUrl())).status, 200);
      assert.equal((await give(who)).status, 403);
      assert.equal((await stopIt(who)).status, 403);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share WHERE revoked_at IS NULL')).n, 1);
  });
  test('staff cannot say yes for a farm, and can stop it for one', async () => {
    const r = await give(admin);
    assert.deepEqual([r.status, r.json.error], [403, 'owner_must_agree']);
    await give();
    assert.equal((await stopIt(admin)).status, 200);
    const [logged] = await audits('farm.regional_share.revoked', 1);
    assert.equal(logged.payload.by_staff, true);
  });
  test('another customer gets 404 on every farm route, both ways', async () => {
    await give();
    for (const r of [await rival.get(shareUrl()), await give(rival), await stopIt(rival)]) assert.equal(r.status, 404, r.text);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share WHERE revoked_at IS NULL')).n, 1);
    for (const r of [await owner.get(shareUrl(rivalFarm)), await give(owner, { version: SHARE_VERSION }, rivalFarm), await stopIt(owner, rivalFarm)]) assert.equal(r.status, 404, r.text);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share WHERE farm_id = $1', [rivalFarm])).n, 0);
    assert.equal((await owner.get(shareUrl(randomUUID()))).status, 404);
  });
  test('bad input is refused and nothing is stored', async () => {
    for (const [body, error] of [[{ version: 'r0' }, 'not_the_current_version'], [{ version: 'r1-draft' }, 'not_the_current_version'], [{}, 'version_must_be_text'], [{ version: 1 }, 'version_must_be_text'],
      [[], 'invalid_body'], [null, 'invalid_body'], [SHARE_VERSION, 'invalid_body']]) {
      const r = await give(owner, body);
      assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body));
    }
    assert.deepEqual([(await owner.post(shareUrl())).json.error], ['invalid_body']);
    assert.equal((await viewer.get(`${shareUrl()}?x=1`)).json.error, 'unknown_parameter');
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_share')).n, 0);
  });
});

describe('the switch', () => {
  test('off: reading and saying yes are refused, nothing is made, and stopping still works', async () => {
    await give();
    await state('planned');
    for (const r of [await viewer.get(shareUrl()), await give(), await trends(), await viewer.get('/farm/regional-intel')]) {
      assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available'], r.text);
    }
    assert.deepEqual(await contrib.farmsToRefresh(), []);
    const s = await stopIt();
    assert.deepEqual([s.status, s.data.changed], [200, true]);
  });
  test('paused: still readable; no new yes; nothing new is made', async () => {
    await give();
    await state('paused');
    assert.equal((await viewer.get(shareUrl())).data.state, 'given');
    assert.equal((await trends()).status, 200);
    assert.equal((await viewer.get('/farm/regional-intel')).status, 200);
    assert.deepEqual(await contrib.farmsToRefresh(), []);
    await stopIt();
    assert.equal((await give()).status, 403);
  });
  test('not in the plan: refused as an upgrade, and the farm is not added', async () => {
    await give();
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [CAP]);
    const r = await viewer.get(shareUrl());
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
    assert.deepEqual(await contrib.farmsToRefresh(), []);
    assert.equal((await stopIt()).status, 200);
  });
});

describe('each farm\'s own numbers, made in its own account', () => {
  test('greenness: the middle clear reading since the yes, per crop and stage; twice changes nothing', async () => {
    const f = await placeFarm(customers[0], { crop: 'corn-grain', stage: 'mid' });
    await say(f.tenantId, f.farmId);
    await ndvi(f, [0.61, 0.65, 0.63]);
    assert.deepEqual(await contrib.contribute(f), { month: thisMonth, rows: 1 });
    const rows = await all('SELECT to_char(period, \'YYYY-MM-DD\') AS period, crop, stage, metric, value, zones, support, computed_at FROM farm.regional_contribution WHERE farm_id = $1', [f.farmId]);
    assert.deepEqual(rows.map((x) => [x.period, x.crop, x.stage, x.metric, x.value, x.zones, x.support]), [[thisMonth, 'corn-grain', 'mid', 'greenness', 0.63, 1, 3]]);
    await contrib.contribute(f);
    const [again] = await all('SELECT computed_at FROM farm.regional_contribution WHERE farm_id = $1', [f.farmId]);
    assert.equal(again.computed_at.getTime(), rows[0].computed_at.getTime(), 'an unchanged number is not written again');
  });
  test('readings from before the yes are not used', async () => {
    const f = await placeFarm(customers[0]);
    await say(f.tenantId, f.farmId, { ago: '5 minutes' });
    await ndvi(f, [0.7], 10);
    assert.deepEqual(await contrib.contribute(f), { month: thisMonth, rows: 0 });
    // The reading before the yes still serves as the baseline crop health judges a drop by
    // (a fall of more than 0.1 waits for the next pass), but it is not added.
    await ndvi(f, [0.66], 1);
    await contrib.contribute(f);
    assert.deepEqual((await all('SELECT value FROM farm.regional_contribution WHERE farm_id = $1', [f.farmId])).map((x) => x.value), [0.66]);
  });
  test('missing stays missing: no crop and stage set, or no clear reading, adds nothing', async () => {
    const bare = await placeFarm(customers[0], { crop: null });
    await say(bare.tenantId, bare.farmId);
    await ndvi(bare, [0.6]);
    assert.deepEqual(await contrib.contribute(bare), { month: thisMonth, rows: 0 });
    const cloudy = await placeFarm(customers[1]);
    await say(cloudy.tenantId, cloudy.farmId);
    assert.deepEqual(await contrib.contribute(cloudy), { month: thisMonth, rows: 0 });
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_contribution')).n, 0);
  });
  test('the record measures need the data agreement; withdrawing it removes them', async () => {
    const f = await placeFarm(customers[0], { crop: 'alfalfa-hay', stage: 'development' });
    await say(f.tenantId, f.farmId);
    await ndvi(f, [0.55]);
    // Four waterings: two responded, one judged without a response, one in the rain (not judged).
    const watering = async (rain, rises) => {
      const { id } = await one(
        `INSERT INTO farm.irrigation_window (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id, derived_from)
         VALUES ($1, $2, $3, 'event', now() - interval '20 minutes', (now() AT TIME ZONE 'UTC')::date, $4, 1000, 'observed', $5, 'readings') RETURNING id`,
        [f.tenantId, f.farmId, f.zoneId, rain, `w-${randomUUID()}`]);
      for (const [i, rise] of rises.entries()) {
        await db.query('INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise) VALUES ($1, $2, $3, 30, $4)', [id, f.tenantId, `P${i + 1}`, rise]);
      }
    };
    await watering(0, [0.004, 0.004, 0]); await watering(0, [0.001, 0, 0]); await watering(2, [0.01, 0.01, 0.01]); await watering(0, [0.005, 0.005, 0.005]);
    // An interval meter that delivered 25,400 litres over a checked 1,000 m²: one inch.
    const { id: meter } = await one(`INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode) VALUES ($1, $2, $3, 'M1', 'meter_litres', 'interval') RETURNING id`, [f.tenantId, f.farmId, f.zoneId]);
    for (const mins of [15, 5]) {
      await db.query(`INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, value, observed_at, local_day, quality_ok)
                      VALUES ($1, $2, $3, $4, 'meter_litres', 12700, now() - make_interval(mins => $5), ((now() - make_interval(mins => $5)) AT TIME ZONE 'UTC')::date, true)`,
      [f.tenantId, f.farmId, f.zoneId, meter, mins]);
    }
    await db.query('INSERT INTO farm.water_wetted_area (zone_id, tenant_id, farm_id, area_m2, method) VALUES ($1, $2, $3, 1000, $4)', [f.zoneId, f.tenantId, f.farmId, 'walked the edge']);
    const of = async () => Object.fromEntries((await all('SELECT metric, value, support FROM farm.regional_contribution WHERE farm_id = $1', [f.farmId])).map((x) => [x.metric, [x.value, x.support]]));
    await contrib.contribute(f);
    assert.deepEqual(await of(), { greenness: [0.55, 1] }, 'without the data agreement only greenness');
    await consent(f.tenantId, f.farmId);
    await contrib.contribute(f);
    assert.deepEqual(await of(), { greenness: [0.55, 1], event_coverage: [0.75, 4], probe_response: [0.6667, 3], water_in: [1, 1] });
    await db.query('UPDATE farm.farm_consent SET revoked_at = now() WHERE farm_id = $1', [f.farmId]);
    await contrib.contribute(f);
    assert.deepEqual(await of(), { greenness: [0.55, 1] });
  });
  test('a meter interval that could not be read leaves water out, not part of it', async () => {
    const f = await placeFarm(customers[0]);
    await say(f.tenantId, f.farmId);
    await consent(f.tenantId, f.farmId);
    const { id: meter } = await one(`INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode) VALUES ($1, $2, $3, 'M1', 'meter_litres', 'interval') RETURNING id`, [f.tenantId, f.farmId, f.zoneId]);
    for (const [mins, v] of [[15, 12700], [5, null]]) {
      await db.query(`INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, value, observed_at, local_day, quality_ok)
                      VALUES ($1, $2, $3, $4, 'meter_litres', $6, now() - make_interval(mins => $5), ((now() - make_interval(mins => $5)) AT TIME ZONE 'UTC')::date, $6::float8 IS NOT NULL)`,
      [f.tenantId, f.farmId, f.zoneId, meter, mins, v]);
    }
    await db.query('INSERT INTO farm.water_wetted_area (zone_id, tenant_id, farm_id, area_m2, method) VALUES ($1, $2, $3, 1000, $4)', [f.zoneId, f.tenantId, f.farmId, 'walked the edge']);
    await contrib.contribute(f);
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.regional_contribution WHERE farm_id = $1 AND metric = 'water_in'`, [f.farmId])).n, 0);
  });
  test('only farms that said yes to the current words, of real open accounts, are refreshed', async () => {
    const yes = await placeFarm(customers[0]); await say(yes.tenantId, yes.farmId);
    const old = await placeFarm(customers[1]); await say(old.tenantId, old.farmId, { version: 'r1-draft' });
    const demo = await placeFarm(customers[2]); await say(demo.tenantId, demo.farmId);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'business')`, [customers[2]]);
    const ref = await placeFarm(customers[3]); await say(ref.tenantId, ref.farmId);
    await db.query(`INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, outline_confidence, manifest_hash, geometry_hash) VALUES ($1, $2, 'RF-99', 'Ref', 'estimated', 'x', 'x')`, [ref.farmId, ref.tenantId]);
    const shut = await placeFarm(customers[4]); await say(shut.tenantId, shut.farmId);
    await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [customers[4]]);
    try {
      assert.deepEqual((await contrib.farmsToRefresh()).map((x) => x.farmId), [yes.farmId]);
    } finally { await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = $1`, [customers[4]]); }
  });
  test('a farm that stopped since the list was made: its numbers are removed, not refreshed', async () => {
    const f = await placeFarm(customers[0]);
    const s = await say(f.tenantId, f.farmId);
    await add(f.tenantId, f.farmId, s, { value: 0.5, period: await monthsAgo(2) });
    await db.query('UPDATE farm.regional_share SET revoked_at = now() WHERE id = $1', [s]);
    assert.equal(await contrib.contribute(f), null);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_contribution')).n, 0);
  });
  test('the worker\'s pass sweeps numbers made under a withdrawn or outdated yes', async () => {
    const a = await contributor(customers[0], 0.5, { period: await monthsAgo(3) });
    const b = await contributor(customers[1], 0.5, { version: 'r1-draft', period: await monthsAgo(3) });
    const c = await contributor(customers[2], 0.5, { period: await monthsAgo(3) });
    await db.query('UPDATE farm.regional_share SET revoked_at = now() WHERE id = $1', [c.shareId]);
    await contrib.refreshAll();
    assert.deepEqual((await all('SELECT farm_id FROM farm.regional_contribution')).map((x) => x.farm_id), [a.farmId]);
    assert.ok(b);
  });
});

describe('an organization sees only groups that pass the rule', () => {
  const six = [[0, 0.512], [0, 0.597], [1, 0.633], [1, 0.701], [2, 0.689], [2, 0.455]];
  const makeSix = () => Promise.all(six.map(([k, v]) => contributor(customers[k], v)));
  test('6 farms from 3 customers, 2 each: one group, as cellOf works it out by hand', async () => {
    await makeSix();
    const g = await groups();
    assert.equal(g.length, 1);
    assert.deepEqual([g[0].metric, g[0].crop, g[0].crop_name, g[0].stage, g[0].stage_name], ['greenness', 'corn-grain', 'Corn for grain', 'mid', 'Full cover']);
    const expected = R.cellOf('greenness', six.map(([k, v], i) => ({ tenantId: customers[k], farmId: String(i), value: v, acres: 100 })));
    assert.deepEqual(g[0].months, [{ month: thisMonth, ...expected }]);
    assert.deepEqual(expected, { farms: '5 to 9', low: 0.54, middle: 0.62, high: 0.68 });
  });
  test('the answer holds no farm, zone, account, name or unrounded value', async () => {
    const made = await makeSix();
    const r = await trends();
    for (const m of made) for (const id of [m.farmId, m.zoneId, m.tenantId, m.shareId, m.name]) assert.ok(!r.text.includes(id), `found ${id}`);
    for (const v of six.map(([, x]) => String(x))) assert.ok(!r.text.includes(v), `found the exact value ${v}`);
    for (const m of r.data.groups[0].months) {
      assert.deepEqual(Object.keys(m).sort(), ['farms', 'high', 'low', 'middle', 'month']);
      for (const v of [m.low, m.middle, m.high]) assert.ok(Math.abs(Math.round(v / 0.02) * 0.02 - v) < 1e-9, `${v} is on the 0.02 grid`);
    }
  });
  test('4 farms: not listed at all', async () => {
    await Promise.all([[0, 0.5], [1, 0.6], [2, 0.7], [3, 0.4]].map(([k, v]) => contributor(customers[k], v)));
    assert.deepEqual(await groups(), []);
  });
  test('5 farms from only 2 customers: not listed', async () => {
    await Promise.all([[0, 0.5], [0, 0.6], [1, 0.7], [1, 0.4], [1, 0.5]].map(([k, v]) => contributor(customers[k], v)));
    assert.deepEqual(await groups(), []);
  });
  test('one customer with 3 of 5 farms: not listed', async () => {
    await Promise.all([[0, 0.5], [0, 0.6], [0, 0.7], [1, 0.4], [2, 0.5]].map(([k, v]) => contributor(customers[k], v)));
    assert.deepEqual(await groups(), []);
  });
  test('one customer with more than half the acres: not listed', async () => {
    await Promise.all([[0, 0.5, 700], [1, 0.6], [1, 0.7], [2, 0.4], [2, 0.5], [3, 0.6]].map(([k, v, acres = 100]) => contributor(customers[k], v, { acres })));
    assert.deepEqual(await groups(), []);
  });
  test('a farm outside the area does not count; inside, the edge is the farm\'s middle', async () => {
    await Promise.all([[0, 0.5], [0, 0.6], [1, 0.7], [1, 0.4], [2, 0.5]].map(([k, v]) => contributor(customers[k], v)));
    await contributor(customers[3], 0.99, { dx: 3, dy: 3 });
    const g = await groups();
    assert.deepEqual(g[0].months[0], { month: thisMonth, farms: '5 to 9', low: 0.5, middle: 0.5, high: 0.6 });
  });
  test('stopping takes a farm out of the very next answer', async () => {
    // demo-buyer's own farm and acme's farm take part beside three other accounts' farms.
    await db.query('INSERT INTO farm.irrigation_zone (zone_id, tenant_id, farm_id, crop, stage) VALUES ($1, $2, $3, \'corn-grain\', \'mid\')', [farmZone, owner.tenant, farm]);
    for (const [who, f] of [[owner, farm], [rival, rivalFarm]]) {
      assert.equal((await give(who, { version: SHARE_VERSION }, f)).status, 201);
      const { id } = await one('SELECT id FROM farm.regional_share WHERE farm_id = $1 AND revoked_at IS NULL', [f]);
      await add(who.tenant, f, id, { value: 0.6 });
    }
    await Promise.all([[0, 0.5], [1, 0.7], [2, 0.4]].map(([k, v]) => contributor(customers[k], v)));
    assert.equal((await groups()).length, 1);
    assert.equal((await stopIt(rival, rivalFarm)).status, 200);
    assert.deepEqual(await groups(), []);
  });
  test('a yes stopped, or to older words, is left out when adding up, even if its numbers are still there', async () => {
    const made = await makeSix();
    await db.query('UPDATE farm.regional_share SET revoked_at = now() WHERE id = $1', [made[0].shareId]);
    await db.query(`UPDATE farm.regional_share SET version = 'r1-draft' WHERE id = $1`, [made[2].shareId]);
    assert.deepEqual(await groups(), []);   // 4 left
  });
  test('the record measures count only while the farm\'s data agreement is live', async () => {
    const made = await Promise.all(six.map(([k, v]) => contributor(customers[k], v, { metric: 'probe_response' })));
    assert.deepEqual(await groups(), []);   // no data agreement on any of them
    for (const m of made) await consent(m.tenantId, m.farmId);
    assert.deepEqual((await groups()).map((g) => g.metric), ['probe_response']);
    // One withdrawn: the group is worked out again from the five left, at once.
    await db.query('UPDATE farm.farm_consent SET revoked_at = now() WHERE farm_id = $1', [made[0].farmId]);
    const five = R.cellOf('probe_response', made.slice(1).map((m, i) => ({ tenantId: m.tenantId, farmId: m.farmId, value: six[i + 1][1], acres: 100 })));
    assert.deepEqual((await groups())[0].months[0], { month: thisMonth, ...five });
    await db.query('UPDATE farm.farm_consent SET revoked_at = now() WHERE farm_id = $1', [made[1].farmId]);
    assert.deepEqual(await groups(), [], 'four left');
  });
  test('demonstration accounts and public reference farms never count', async () => {
    const made = await makeSix();
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'business')`, [customers[0]]);
    assert.deepEqual(await groups(), []);
    await db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [customers[0]]);
    const ref = (m, id) => db.query(`INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, outline_confidence, manifest_hash, geometry_hash) VALUES ($1, $2, $3, 'Ref', 'estimated', 'x', 'x')`, [m.farmId, m.tenantId, id]);
    await ref(made[2], 'RF-98');
    const left = [0, 1, 3, 4, 5].map((i) => ({ tenantId: made[i].tenantId, farmId: made[i].farmId, value: six[i][1], acres: 100 }));
    assert.deepEqual((await groups())[0].months[0], { month: thisMonth, ...R.cellOf('greenness', left) }, 'the five real farms only');
    await ref(made[3], 'RF-97');
    assert.deepEqual(await groups(), [], 'four left');
  });
  test('the last 12 months only, newest first', async () => {
    const m11 = await monthsAgo(11); const m13 = await monthsAgo(13);
    for (const period of [thisMonth, m11, m13]) await Promise.all(six.map(([k, v]) => contributor(customers[k], v, { period })));
    assert.deepEqual((await groups())[0].months.map((m) => m.month), [thisMonth, m11]);
  });
  test('people who see one supplier\'s farms are refused; viewers may read', async () => {
    await makeSix();
    const { id: s } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Supplier one') RETURNING id`, [owner.tenant]);
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [manager.id, s]);
    for (const r of [await trends(manager), await manager.get('/farm/regional-intel')]) assert.deepEqual([r.status, r.json.error], [403, 'whole_account_only'], r.text);
    assert.equal((await groups(viewer)).length, 1);
    const list = await viewer.get('/farm/regional-intel');
    assert.deepEqual(list.data.areas.map((a) => [a.name, a.kind]), [['Westside Irrigation District', 'district']]);
  });
  test('another account\'s area is 404, and an account with no area sees none', async () => {
    await makeSix();
    assert.equal((await trends(viewer, otherArea)).status, 404);
    assert.equal((await trends(rival, area)).status, 404);
    assert.equal((await trends(viewer, randomUUID())).status, 404);
    // Each account lists its own areas only.
    assert.deepEqual((await rival.get('/farm/regional-intel')).data.areas.map((a) => a.name), ['Rival co-op']);
  });
});

describe('no farm-level row crosses accounts', () => {
  test('as the customer role, each account sees only its own numbers and yeses', async () => {
    await Promise.all(six().map(([k, v]) => contributor(customers[k], v)));
    const seen = async (t) => asApp(t, async (c) => ({
      numbers: (await c.query('SELECT DISTINCT tenant_id FROM farm.regional_contribution')).rows.map((x) => x.tenant_id),
      yeses: (await c.query('SELECT DISTINCT tenant_id FROM farm.regional_share')).rows.map((x) => x.tenant_id),
    }));
    assert.deepEqual(await seen(owner.tenant), { numbers: [], yeses: [] }, 'the organization sees no contributor row');
    assert.deepEqual(await seen(customers[0]), { numbers: [customers[0]], yeses: [customers[0]] });
    assert.deepEqual(await seen(customers[1]), { numbers: [customers[1]], yeses: [customers[1]] });
    // Nor can it write a number into another account.
    await assert.rejects(asApp(owner.tenant, async (c) => {
      await c.query(`INSERT INTO farm.regional_contribution (tenant_id, farm_id, share_id, period, crop, stage, metric, value, acres, zones, support)
                     VALUES ($1, $2, $3, $4::date, 'corn-grain', 'mid', 'greenness', 0.5, 1, 1, 1)`, [customers[0], farm, randomUUID(), thisMonth]);
    }), /row-level security|violates/);
  });
  test('the function answers only for the asking account\'s own area, only with groups', async () => {
    await Promise.all(six().map(([k, v]) => contributor(customers[k], v)));
    const cells = (t, a) => asApp(t, async (c) => (await c.query('SELECT * FROM farm.regional_intel_cells($1, $2, $3, 12)', [a, SHARE_VERSION, 'v1'])).rows);
    const mine = await cells(owner.tenant, area);
    assert.equal(mine.length, 1);
    assert.deepEqual(Object.keys(mine[0]), ['period', 'crop', 'stage', 'metric', 'farms', 'low', 'middle', 'high']);
    assert.deepEqual(await cells(owner.tenant, otherArea), [], 'another account\'s area answers nothing');
    assert.deepEqual(await cells(customers[0], area), [], 'a contributor cannot ask for the organization\'s area');
    assert.equal((await cells(rival.tenant, otherArea)).length, 1, 'the same outline for its own account works');
    await assert.rejects(asApp(null, (c) => c.query('SELECT * FROM farm.regional_intel_cells($1, $2, $3, 12)', [area, SHARE_VERSION, 'v1'])), /no account/);
    await assert.rejects(asApp(owner.tenant, (c) => c.query('SELECT * FROM farm.regional_intel_cells($1, $2, $3, 99)', [area, SHARE_VERSION, 'v1'])), /months/);
  });
  test('customer transactions cannot write areas; the function is definer, pinned and not public', async () => {
    await assert.rejects(asApp(owner.tenant, (c) => c.query(
      `INSERT INTO farm.regional_area (tenant_id, name, kind, outline, acres) VALUES ($1, 'Mine', 'district', ST_Multi(ST_GeomFromGeoJSON($2))::geography, 1000)`,
      [owner.tenant, JSON.stringify(square(lon0, lat0, 0.5))])), /permission denied/);
    await assert.rejects(asApp(owner.tenant, (c) => c.query('DELETE FROM farm.regional_area')), /permission denied/);
    const fn = await one(`SELECT prosecdef, proconfig, proacl::text AS acl FROM pg_proc WHERE proname = 'regional_intel_cells' AND pronamespace = 'farm'::regnamespace`);
    assert.equal(fn.prosecdef, true);
    assert.ok(fn.proconfig.some((s) => s.startsWith('search_path=')), fn.proconfig);
    assert.doesNotMatch(fn.acl, /(^|[{,])=X/, 'PUBLIC may not run it');
    assert.match(fn.acl, /farm_app=X/);
    const policies = await all(`SELECT tablename FROM pg_policies WHERE schemaname = 'farm' AND policyname = 'tenant_iso' AND tablename = ANY($1) ORDER BY tablename`,
      [['regional_area', 'regional_contribution', 'regional_share']]);
    assert.deepEqual(policies.map((p) => p.tablename), ['regional_area', 'regional_contribution', 'regional_share']);
    const scoped = await all(`SELECT tablename FROM pg_policies WHERE schemaname = 'farm' AND policyname = 'supplier_scope' AND tablename = ANY($1) ORDER BY tablename`,
      [['regional_contribution', 'regional_share']]);
    assert.deepEqual(scoped.map((p) => p.tablename), ['regional_contribution', 'regional_share']);
  });
});

describe('areas, by staff', () => {
  const outline = (d = 0.2) => ({ type: 'Polygon', coordinates: [[[lon0, lat0], [lon0 + d, lat0], [lon0 + d, lat0 + d], [lon0, lat0 + d], [lon0, lat0]]] });
  test('staff add, list and remove; it is in the audit log of the account it is about', async () => {
    const r = await admin.post(`/farm/regional-intel/accounts/${customers[0]}/areas`, { name: 'North county', kind: 'county', outline: outline() });
    assert.equal(r.status, 201, r.text);
    // 0.2 degrees each way: about 121,800 acres at the equator, times the cosine of the latitude.
    const expect = 121_800 * Math.cos((lat0 + 0.1) * Math.PI / 180);
    assert.ok(Math.abs(r.data.acres - expect) / expect < 0.02, `${r.data.acres} acres, expected about ${Math.round(expect)}`);
    assert.deepEqual((await admin.get(`/farm/regional-intel/accounts/${customers[0]}/areas`)).data.areas.map((a) => a.name), ['North county']);
    const [logged] = await audits('farm.regional_area.created', 1);
    assert.equal(logged.tenant_id, customers[0]);
    assert.equal((await admin.del(`/farm/regional-intel/accounts/${customers[0]}/areas/${r.data.id}`)).status, 200);
    assert.equal((await admin.del(`/farm/regional-intel/accounts/${customers[0]}/areas/${r.data.id}`)).status, 404);
    assert.equal((await admin.del(`/farm/regional-intel/accounts/${customers[1]}/areas/${area}`)).status, 404, 'an area is removed only through its own account');
  });
  test('only staff', async () => {
    for (const who of [owner, manager, viewer, rival]) {
      for (const r of [await who.get(`/farm/regional-intel/accounts/${owner.tenant}/areas`),
        await who.post(`/farm/regional-intel/accounts/${owner.tenant}/areas`, { name: 'Mine', kind: 'county', outline: outline() }),
        await who.del(`/farm/regional-intel/accounts/${owner.tenant}/areas/${area}`)]) assert.deepEqual([r.status, r.json.error], [403, 'operator_required'], r.text);
    }
  });
  test('bad outlines, sizes and accounts are refused', async () => {
    const at = `/farm/regional-intel/accounts/${customers[0]}/areas`;
    const bow = { type: 'Polygon', coordinates: [[[lon0, lat0], [lon0 + 0.2, lat0 + 0.2], [lon0 + 0.2, lat0], [lon0, lat0 + 0.2], [lon0, lat0]]] };
    for (const [body, error] of [
      [{ name: 'X', kind: 'county', outline: outline() }, 'invalid_name'], [{ name: 'Area', kind: 'state', outline: outline() }, 'invalid_kind'],
      [{ name: 'Area', kind: 'county', outline: bow }, 'invalid_outline'], [{ name: 'Area', kind: 'county', outline: outline(0.001) }, 'area_too_small'],
      [{ name: 'Area', kind: 'county', outline: outline(), tenant_id: owner.tenant }, 'unknown_field'], [null, 'invalid_body'],
    ]) {
      const r = await admin.post(at, body);
      assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body)?.slice(0, 60));
    }
    assert.equal((await admin.post(`/farm/regional-intel/accounts/${randomUUID()}/areas`, { name: 'Area', kind: 'county', outline: outline() })).status, 404);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.regional_area WHERE tenant_id = $1', [customers[0]])).n, 0);
  });
  test('at most 50 areas an account', async () => {
    await db.query(`INSERT INTO farm.regional_area (tenant_id, name, kind, outline, acres)
                    SELECT $1, 'Area ' || g, 'county', ST_Multi(ST_GeomFromGeoJSON($2))::geography, 1000 FROM generate_series(1, 50) g`,
    [customers[1], JSON.stringify(outline())]);
    const r = await admin.post(`/farm/regional-intel/accounts/${customers[1]}/areas`, { name: 'One more', kind: 'county', outline: outline() });
    assert.deepEqual([r.status, r.json.error], [409, 'too_many_areas']);
    await db.query('DELETE FROM farm.regional_area WHERE tenant_id = $1', [customers[1]]);
  });
});

test('the migration ships it built, worded honestly, not switched on, and runs twice', async () => {
  const src = readFileSync(new URL('../../api/v1/db/sql/684_feat_regional-intel.sql', import.meta.url), 'utf8');
  assert.ok(!/SET\s+state\s*=|state\s*=\s*'on'/i.test(src), 'it never sets state');
  assert.deepEqual([fresh.built, fresh.state], [true, 'planned']);
  assert.match(fresh.limits_text, /at least 5 farms from at least 3 different customers/);
  // 684 called the wording a draft; 694 took that out once the owner approved it (r1).
  assert.doesNotMatch(fresh.limits_text, /draft|not approved/i);
  await db.query(src);
  const [again] = await all('SELECT built, summary FROM platform.capability WHERE id = $1', [CAP]);
  assert.deepEqual([again.built, again.summary], [true, fresh.summary]);
});

function six() { return [[0, 0.512], [0, 0.597], [1, 0.633], [1, 0.701], [2, 0.689], [2, 0.455]]; }
