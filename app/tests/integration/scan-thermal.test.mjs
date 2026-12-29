// The gateway-fed satellite screens through the API: the water-use and heat scan, the heat
// and crop stress report, and the leaf and soil chemistry screen. The gateway is a stand-in
// (tests/fixtures/scan-thermal-gateway-standin.mjs) plugged into the real adapter; the real
// gateway is never called. Everything is switched on in this throwaway database only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const FIX = (f) => fileURLToPath(new URL(`../fixtures/${f}`, import.meta.url));
process.env.SCAN_ADAPTERS = [FIX('scan-thermal-standin.mjs'), FIX('scan-hyperspectral-standin.mjs')].join(',');

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const standin = await import(pathToFileURL(FIX('scan-thermal-gateway-standin.mjs')).href);
const { PRODUCTS } = await import('../../api/v1/farm/features/_sat/contract.mjs');
const MIGRATIONS = ['687_feat_scan-thermal.sql', '687_feat_report-stress.sql', '688_feat_scan-hyperspectral.sql']
  .map((f) => readFileSync(new URL(`../../api/v1/db/sql/${f}`, import.meta.url), 'utf8'));

const T = 'scan.thermal'; const H = 'scan.hyperspectral'; const R = 'report.stress';
const NEEDS = ['reports', T, R, H];
const DAY = 86_400_000;
let engine; let owner; let manager; let viewer; let rival; let farm; let rivalFarm;
const zone = {};
const state = (s, ids = NEEDS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10);
const ours = () => all(`SELECT zone_id, measurement, value::float8 AS value, props FROM farm.observation WHERE props->>'scan' IN ($1, $2) ORDER BY zone_id, measurement`, [T, H]);

const P = (scan, over) => ({
  zoneRef: zone.A, day: ymd(Date.now() - 3 * DAY), acquiredAt: new Date(Date.now() - 3 * DAY).toISOString(), uncertainty: 0.5, uncertaintyKind: '1sigma',
  nativeResolutionM: scan === T ? 100 : 30, pixels: 50, minPixels: 9, sensor: scan === T ? 'landsat-9-tirs2' : 'enmap-hsi', sceneId: 'S1', cloudPct: 0,
  qualification: 'T1_L', origin: 'observed', contract: PRODUCTS[scan].contract, ...over,
});
const answer = (scan, props) => ({ schema: 'farm.signal.v1', contract: PRODUCTS[scan].contract, complete: true, type: 'FeatureCollection',
  features: props.map((p) => ({ type: 'Feature', geometry: null, properties: p })) });

// Zone A: checked water use, shortfall and heat (past the review mark). Zone B: heat not yet
// qualified. Plus a missing value, a simulated one and one carrying an irrigation command.
const THERMAL = () => [
  P(T, { measurement: 'et_actual', value: 5.08, unit: 'mm/d', uncertainty: 0.508, recommendedAction: 'irrigate', command: { valve: 'open' } }),
  P(T, { measurement: 'water_stress_index', value: 0.62, unit: 'index', uncertainty: 0.1 }),
  P(T, { measurement: 'heat_contrast', value: 2.6, unit: 'K', uncertainty: 0.4 }),
  P(T, { zoneRef: zone.B, measurement: 'heat_contrast', value: 5.5, unit: 'K', qualification: 'UNQUALIFIED' }),
  P(T, { zoneRef: zone.B, measurement: 'et_actual', value: null, unit: 'mm/d' }),
  P(T, { zoneRef: zone.B, measurement: 'water_stress_index', value: 0.9, unit: 'index', origin: 'simulated' }),
];
const CHEM = () => [
  P(H, { measurement: 'leaf_nitrogen_hint', value: -1.8, unit: 'relative_z', uncertainty: 0.4 }),
  P(H, { measurement: 'soil_carbonate_hint', value: 2.1, unit: 'relative_z', uncertainty: 0.3, qualification: 'UNQUALIFIED' }),
  P(H, { measurement: 'soil_clay_hint', value: 31, unit: '%', uncertainty: 2 }),
  P(H, { zoneRef: zone.B, measurement: 'soil_iron_oxide_hint', value: 0.3, unit: 'relative_z', uncertainty: 0.2 }),
];
const scan = async (id, props) => {
  standin.setAnswer(id, () => answer(id, props));
  const r = await engine.startScan({ tenant: { id: owner.tenant } }, id, farm);
  if (r.done) r.result = await r.done;
  return r;
};
const panel = (who, id = farm, kind = 'scan-thermal') => who.get(`/farm/farms/${id}/${kind}`);
const week = () => ({ start: new Date(Date.now() - 7 * DAY).toISOString(), end: new Date().toISOString() });
const make = (who = owner, id = farm) => who.post('/farm/reports/generate', { farm_id: id, type: 'stress', period: week() });
const numbers = (o, allowed = ['ageDays', 'resolution_m']) => Object.entries(o).filter(([k, v]) => typeof v === 'number' && !allowed.includes(k)).map(([k]) => k);

let shipped;
before(async () => {
  await start();
  engine = await import('../../api/v1/farm/scans/engine.mjs');
  shipped = await all('SELECT id, built, state, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id', [[T, H, R]]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]);
  [{ id: rivalFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, timezone, status) VALUES ($1, 'Rival farm', 'America/Chicago', 'active') RETURNING id`, [rival.tenant]);
  [{ id: zone.A }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1 ORDER BY created_at LIMIT 1', [farm]);
  [{ id: zone.B }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, created_at) VALUES ($1,$2,'South block','field', ST_GeomFromGeoJSON($3)::geography, now() + interval '1 second') RETURNING id`,
    [owner.tenant, farm, JSON.stringify(square(-93.62, 42.01, 0.004))]);
});
after(stop);

test('the migrations ship all three built, waiting for the gateway, and switched off; running them again changes nothing', async () => {
  assert.deepEqual(shipped.map((r) => [r.id, r.built, r.state]), [[R, true, 'planned'], [H, true, 'planned'], [T, true, 'planned']]);
  for (const r of shipped) assert.match(r.limits_text, /Waits for the AlphaGeo gateway/);
  assert.match(shipped.find((r) => r.id === H).limits_text, /never a soil or tissue result/);
  assert.match(shipped.find((r) => r.id === T).limits_text, /never starts, stops or changes watering/);
  for (const sql of MIGRATIONS) await db.query(sql);
  assert.deepEqual(await all('SELECT id, built, state, summary, limits_text FROM platform.capability WHERE id = ANY($1) ORDER BY id', [[T, H, R]]), shipped);
  assert.equal((await all(`SELECT count(*)::int AS n FROM platform.capability_check WHERE capability_id = ANY($1) AND gate = 'tests'`, [[T, H, R]]))[0].n, 3);
});

test('off: every screen and the report are refused, and no scan starts or asks the gateway', async () => {
  standin.reset();
  for (const kind of ['scan-thermal', 'scan-hyperspectral']) assert.equal((await panel(owner, farm, kind)).status, 403, kind);
  assert.equal((await make()).status, 403);
  for (const id of [T, H]) assert.deepEqual(await engine.startScan({ tenant: { id: owner.tenant } }, id, farm), { state: 'not_available', reason: 'not_released' });
  assert.equal(await engine.runDue(T), 0);
  assert.equal(standin.calls.length, 0);
  assert.equal((await all(`SELECT count(*)::int AS n FROM farm.scan WHERE source = ANY($1)`, [[T, H]]))[0].n, 0);
});

describe('switched on (in this test database only)', () => {
  beforeEach(async () => {
    await state('on');
    for (const id of NEEDS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id, included) SELECT id, $1, true FROM platform.plan_version ON CONFLICT (plan_version_id, capability_id) DO UPDATE SET included = true', [id]);
    await db.query(`DELETE FROM farm.observation WHERE props->>'scan' = ANY($1)`, [[T, H]]);
    for (const t of ['farm.report', 'billing.credit_hold']) await db.query(`DELETE FROM ${t}`);
    await db.query('DELETE FROM farm.scan WHERE source = ANY($1)', [[T, H]]);
    await db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [owner.tenant]);
    standin.reset(); standin.setAvailable(true);
  });

  test('gateway not connected: "not available yet", no run, no scan row, nothing asked', async () => {
    standin.setAvailable(false);
    assert.deepEqual(await engine.startScan({ tenant: { id: owner.tenant } }, T, farm), { state: 'not_available', reason: 'not_available_yet', detail: 'gateway_unconfigured' });
    assert.equal(standin.calls.length, 0);
    assert.equal((await all(`SELECT count(*)::int AS n FROM farm.scan WHERE source = $1`, [T]))[0].n, 0);
    const r = await panel(owner);
    assert.equal(r.status, 200);
    assert.equal(r.data.source.available, false);   // the harness's gateway has no confirmed contract
    assert.match(r.data.source.note, /Not available yet.*not an all-clear/);
    assert.deepEqual(r.data.zones.map((z) => z.reason), ['no_data', 'no_data']);
    assert.equal(r.data.automatic_watering, false);
    assert.equal((await make()).status, 422, 'nothing to report, nothing charged');
  });

  test('a scan stores only what passed: no simulated, no missing-as-zero, no irrigation command', async () => {
    const outbox = (await all('SELECT count(*)::int AS n FROM email.outbox'))[0].n;
    const r = await scan(T, THERMAL());
    assert.equal(r.state, 'started'); assert.equal(r.result.status, 'complete');
    assert.equal(standin.calls.length, 1);
    assert.equal(standin.calls[0].job.zones.length, 2);
    const rows = await ours();
    assert.deepEqual(rows.map((x) => [x.zone_id === zone.A ? 'A' : 'B', x.measurement, x.value]).sort(), [
      ['A', 'et_actual', 5.08], ['A', 'heat_contrast', 2.6], ['A', 'water_stress_index', 0.62], ['B', 'heat_contrast', 5.5]]);
    assert.ok(!rows.some((x) => x.value === 0));
    assert.ok(!rows.some((x) => x.props.origin === 'simulated'));
    const text = JSON.stringify(rows);
    for (const w of ['recommendedAction', 'irrigate', 'valve', 'command']) assert.ok(!text.includes(w), w);
    const [run] = await all(`SELECT status, result_summary FROM farm.scan WHERE source = $1`, [T]);
    assert.equal(run.status, 'complete');
    assert.equal(run.result_summary.readings, 2); assert.equal(run.result_summary.withheld, 0);
    // Nothing is sent and nothing acts on the farm: no email, no event that could drive a pump.
    assert.equal((await all('SELECT count(*)::int AS n FROM email.outbox'))[0].n, outbox);
    assert.equal((await all(`SELECT count(*)::int AS n FROM platform.event WHERE payload::text ~* '(irrigat|valve|pump)'`))[0].n, 0);
  });

  test('the screen: checked figures with their uncertainty; below T1 only "Not yet qualified", with no number', async () => {
    await scan(T, THERMAL());
    const r = await panel(viewer);
    assert.equal(r.status, 200);
    const [a, b] = r.data.zones;
    assert.equal(a.state, 'shown'); assert.equal(a.review, true);
    const et = a.items.find((i) => i.measurement === 'et_actual');
    assert.equal(et.value_in_per_day, 0.2); assert.equal(et.uncertainty_in_per_day, 0.02);
    assert.equal(et.sensor, 'Landsat 9 thermal'); assert.equal(et.resolution_m, 100); assert.equal(et.qualification, 'T1_L');
    assert.match(a.items.find((i) => i.measurement === 'heat_contrast').words, /\+4\.7 °F \(\+2\.6 K\)/);
    assert.ok(a.nextCheck && a.alternatives.length);
    assert.equal(b.state, 'not_qualified'); assert.equal(b.label, 'Not yet qualified');
    for (const i of b.items) {
      assert.equal(i.label, 'Not yet qualified'); assert.ok(!/\d/.test(i.words));
      assert.deepEqual(numbers(i), []);
    }
    assert.ok(!JSON.stringify(b).includes('5.5'));
  });

  test('running it twice changes nothing', async () => {
    await scan(T, THERMAL());
    const first = await ours();
    await db.query(`UPDATE farm.scan SET started_at = started_at - interval '2 days' WHERE source = $1`, [T]);
    const again = await scan(T, THERMAL());
    assert.equal(again.result.status, 'complete');
    assert.deepEqual((await ours()).map((x) => [x.zone_id, x.measurement, x.value]), first.map((x) => [x.zone_id, x.measurement, x.value]));
  });

  test('a broken gateway answer fails the run, stores nothing and costs nothing', async () => {
    standin.setAnswer(T, () => ({ schema: 'farm.signal.v1', contract: 'farm.sat-thermal.v9', complete: true, features: [] }));
    const r = await engine.startScan({ tenant: { id: owner.tenant } }, T, farm);
    const done = await r.done;
    assert.equal(done.status, 'failed'); assert.equal(done.credits, 0);
    assert.deepEqual(await ours(), []);
    const [run] = await all(`SELECT status, error FROM farm.scan WHERE source = $1`, [T]);
    assert.equal(run.status, 'failed'); assert.match(run.error, /wrong_contract/);
  });

  test('the raw observations list never carries these readings: only their own screens, with their rules', async () => {
    await scan(T, THERMAL()); await scan(H, CHEM());
    await state('on', ['crop-health', 'scan.optical']);
    await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'crop-health' FROM platform.plan_version ON CONFLICT DO NOTHING`);
    const r = await owner.get(`/farm/observations?farm_id=${farm}`);
    assert.equal(r.status, 200);
    assert.ok(!r.data.some((o) => /et_actual|heat_contrast|water_stress_index|_hint$/.test(o.measurement)), JSON.stringify(r.data.map((o) => o.measurement)));
  });

  test('the chemistry screen: hints and the lab test, never a number, an amount or "measured"; a % reading is refused', async () => {
    await scan(H, CHEM());
    const rows = await ours();
    assert.ok(!rows.some((x) => x.measurement === 'soil_clay_hint'), 'the % reading was refused');
    const r = await panel(owner, farm, 'scan-hyperspectral');
    assert.equal(r.status, 200);
    assert.equal(r.data.kind, 'prompt_to_test');
    const [a, b] = r.data.zones;
    const leaf = a.items.find((i) => i.measurement === 'leaf_nitrogen_hint');
    assert.equal(leaf.hint, 'lower'); assert.match(leaf.words, /may be lower than the rest of your farm/); assert.match(leaf.test, /leaf-tissue test from a lab/);
    const lime = a.items.find((i) => i.measurement === 'soil_carbonate_hint');
    assert.equal(lime.label, 'Not yet qualified'); assert.equal(lime.hint, undefined);
    assert.match(b.items[0].words, /no clear difference.*not an all-clear/);
    for (const z of r.data.zones) for (const i of z.items) {
      assert.deepEqual(numbers(i), [], i.measurement);
      assert.ok(!('value' in i));
      assert.ok(!/\bmeasured\b|ppm|%/i.test(i.words), i.words);
    }
  });

  test('the report: zones under stress, below-T1 listed with no number, no ids, never an instruction to water', async () => {
    await scan(T, THERMAL());
    const r = await make(manager);
    assert.equal(r.status, 201, r.text);
    const [stored] = await all('SELECT title, summary, sections FROM farm.report ORDER BY created_at DESC LIMIT 1');
    const b = stored.sections;
    assert.equal(b.kind, 'stress');
    assert.deepEqual(b.zones.map((z) => z.status), ['under_stress', 'not_shown']);
    assert.match(stored.summary, /1 zone was at or past a provisional stress mark/);
    const south = b.zones[1];
    assert.equal(south.items[0].label, 'Not yet qualified'); assert.equal(south.items[0].value_k, null);
    const text = JSON.stringify(b);
    for (const id of [zone.A, zone.B, farm, owner.tenant]) assert.ok(!text.includes(id));
    assert.ok(!/\b(irrigate|water now|start watering|turn on)\b/i.test(text));
    assert.match(b.watering, /never starts, stops or changes watering/);
  });

  test('a customer sees observed readings only; a demonstration account also sees labelled examples; simulated never', async () => {
    const at = new Date(Date.now() - 2 * DAY).toISOString();
    const put = (z, m, v, origin) => db.query(
      `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at, props)
       VALUES ($1,$2,$3,$4,$5,$6,'K','satellite',$7,$8::jsonb)`,
      [owner.tenant, farm, z, `${m}:${z}:${origin}`, m, v, at, JSON.stringify({ scan: T, origin, qualification: 'T1_F', uncertainty: 0.3, sensor: 'landsat-9-tirs2', native_resolution_m: 100 })]);
    await put(zone.A, 'heat_contrast', 1.2, 'public_reference');
    await put(zone.B, 'heat_contrast', 9.9, 'simulated');
    let r = await panel(owner);
    assert.deepEqual(r.data.zones.map((z) => z.reason ?? z.state), ['no_data', 'no_data']);
    assert.equal(r.data.demo, false);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [owner.tenant]);
    r = await panel(owner);
    assert.equal(r.data.demo, true);
    assert.equal(r.data.zones[0].items[0].origin, 'public_reference');
    assert.equal(r.data.zones[1].reason, 'no_data', 'simulated is never shown, even in a demonstration');
    assert.ok(!JSON.stringify(r.data).includes('9.9'));
  });

  test('another customer gets 404 on every route; a viewer reads but cannot make the report', async () => {
    for (const kind of ['scan-thermal', 'scan-hyperspectral']) {
      assert.equal((await panel(rival, farm, kind)).status, 404, kind);
      assert.equal((await panel(owner, rivalFarm, kind)).status, 404, kind);
    }
    assert.equal((await make(rival)).status, 404);
    assert.equal((await panel(viewer)).status, 200);
    assert.equal((await make(viewer)).status, 403);
  });

  test('paused: what was stored stays readable; no new scan and no new report', async () => {
    await scan(T, THERMAL());
    await state('paused', [T, H, R]);
    assert.equal((await panel(owner)).status, 200);
    assert.equal((await panel(owner, farm, 'scan-hyperspectral')).status, 200);
    assert.equal((await engine.startScan({ tenant: { id: owner.tenant } }, T, farm)).reason, 'paused');
    assert.equal((await make()).status, 403);
  });

  test('bad input is refused', async () => {
    for (const p of ['/farm/farms/not-a-farm/scan-thermal', '/farm/farms/00000000-0000-0000-0000-000000000000/scan-thermal', `/farm/farms/${farm}/scan-thermal/x`]) {
      assert.ok([400, 404].includes((await owner.get(p)).status), p);
    }
    assert.equal((await owner.post('/farm/reports/generate', { farm_id: 'nope', type: 'stress', period: week() })).status >= 400, true);
  });
});
