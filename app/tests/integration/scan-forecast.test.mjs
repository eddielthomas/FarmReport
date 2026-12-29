// scan-forecast through the API: forecasts, the yield report, contracted volumes and the
// contract-risk report. The gateway is a stand-in adapter (tests/fixtures/scan-forecast-
// adapter.mjs); nothing here reaches a real service. Switched on in this test database only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doc, forecast } from '../fixtures/scan-forecast-docs.mjs';

const dir = mkdtempSync(join(tmpdir(), 'scan-forecast-'));
const FAKE = join(dir, 'forecast.json');
Object.assign(process.env, {
  FARM_FORECAST_ADAPTER: fileURLToPath(new URL('../fixtures/scan-forecast-adapter.mjs', import.meta.url)),
  FAKE_FORECAST_FILE: FAKE,
});
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAPS = ['scan.optical', 'scan.weather', 'scan.forecast', 'reports', 'report.yield', 'report.contract'];
const setState = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const gatewayIs = (available, d = null) => writeFileSync(FAKE, JSON.stringify({ available, doc: d }));
const calls = () => { try { return readFileSync(`${FAKE}.calls`, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };

let owner; let manager; let viewer; let rival; let farm; let north; let south; let supplier; let rivalSupplier; let rivalFarm;

before(async () => {
  gatewayIs(false);
  await start();
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm, supplier_id: supplier }] = await all('SELECT id, supplier_id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]);
  if (!supplier) {
    [{ id: supplier }] = await all(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Prairie Co-op') RETURNING id`, [owner.tenant]);
    await db.query('UPDATE farm.farm_profile SET supplier_id = $2 WHERE id = $1', [farm, supplier]);
  }
  await db.query(`UPDATE farm.farm_profile SET crops = '{Corn}' WHERE id = $1`, [farm]);
  [{ id: north }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1 ORDER BY created_at, id LIMIT 1', [farm]);
  [{ id: south }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom)
    SELECT tenant_id, farm_id, 'South field', 'field', ST_Translate(geom::geometry, 0, -0.01)::geography FROM farm.zone WHERE id = $1 RETURNING id`, [north]);
  [{ id: rivalSupplier }] = await all(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Rival Growers') RETURNING id`, [rival.tenant]);
  [{ id: rivalFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id, boundaries) VALUES ($1, 'Rival Farm', $2, ST_Multi(ST_MakeEnvelope(-93.5, 41.5, -93.49, 41.51, 4326))::geography) RETURNING id`, [rival.tenant, rivalSupplier]);
});
after(async () => { await stop(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(async () => {
  gatewayIs(false);
  await setState('planned');
  for (const t of ['farm.crop_forecast', 'farm.supply_contract', 'farm.report', 'billing.credit_hold']) await db.query(`DELETE FROM ${t}`);
  await db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [owner.tenant]);
});
const on = async () => {
  await setState('on');
  for (const id of CAPS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await db.query(`UPDATE platform.capability SET credits = NULL, unit = NULL WHERE id IN ('report.yield', 'report.contract')`);
};
// Both fields forecast: z1 is the first field (north), z2 the second (south).
const bothFields = (n = {}, s = {}) => doc([forecast('z1', n), forecast('z2', s)]);

describe('as shipped', () => {
  test('built, still planned, saying it waits for the gateway', async () => {
    const rows = await all(`SELECT id, built, state, limits_text, calls_outside FROM platform.capability WHERE id IN ('scan.forecast','report.yield','report.contract') ORDER BY id`);
    assert.equal(rows.length, 3);
    for (const r of rows) {
      assert.equal(r.built, true, r.id);
      assert.equal(r.state, 'planned', r.id);
      assert.match(r.limits_text, /Waiting for the AlphaGeo gateway/, r.id);
    }
    assert.equal(rows.find((r) => r.id === 'scan.forecast').calls_outside, true);
  });
  test('off: every route and report is refused, and nothing is asked', async () => {
    gatewayIs(true, bothFields());
    const before = calls();
    for (const r of [await owner.get(`/farm/farms/${farm}/forecast`), await owner.post(`/farm/farms/${farm}/forecast/refresh`),
      await owner.get('/farm/scan-forecast/contracts'), await owner.put('/farm/scan-forecast/contracts', { supplier_id: supplier, crop: 'corn', season: 2027, volume: 1, unit: 'bu' }),
      await owner.post('/farm/reports/generate', { farm_id: farm, type: 'yield' }), await owner.post('/farm/reports/generate', { type: 'contract' })]) {
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error, 'feature_not_available');
    }
    assert.equal(calls(), before);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.crop_forecast'))[0].n, 0);
  });
});

describe('forecasts', () => {
  test('gateway not connected: the page says so, a refresh says not available yet, nothing is asked', async () => {
    await on();
    const before = calls();
    const r = await viewer.get(`/farm/farms/${farm}/forecast`);
    assert.equal(r.status, 200);
    assert.equal(r.data.available, false);
    assert.match(r.data.note, /not available yet/);
    assert.equal(r.data.fields.length, 2);
    for (const f of r.data.fields) for (const v of ['greenness', 'harvest_window', 'yield']) assert.equal(f[v].reason, 'missing');
    const x = await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    assert.equal(x.status, 503);
    assert.equal(x.json.error, 'not_available_yet');
    assert.equal(calls(), before);
  });
  test('connected: stored as ranges; running twice changes nothing; viewers cannot refresh', async () => {
    await on();
    gatewayIs(true, bothFields());
    assert.equal((await viewer.post(`/farm/farms/${farm}/forecast/refresh`)).status, 403);
    const first = await manager.post(`/farm/farms/${farm}/forecast/refresh`);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.data.fresh, 6);
    assert.equal((await owner.post(`/farm/farms/${farm}/forecast/refresh`)).data.fresh, 0);
    const r = await viewer.get(`/farm/farms/${farm}/forecast`);
    const n = r.data.fields.find((f) => f.id === north);
    assert.deepEqual([n.yield.state, n.yield.low, n.yield.high, n.yield.unit], ['shown', 150, 185, 'bu/ac']);
    assert.ok(!('p50' in n.yield) && !('value' in n.yield));
    assert.deepEqual([n.harvest_window.from, n.harvest_window.to], ['2027-09-20', '2027-10-12']);
    assert.equal(n.greenness.steps.length, 2);
    assert.equal(n.yield.certainty.qualified, true);
  });
  test('honesty: below T1 unlabelled, simulated and thin history are not shown; labelled below T1 is, with its label', async () => {
    await on();
    gatewayIs(true, bothFields({ qualification: { tier: 'T0', label: 'not_yet_qualified' }, history: { seasons: 2 } }, { origin: 'simulated' }));
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    gatewayIs(true, doc([forecast('z1', { qualification: { tier: 'T0' } })], { issued_at: '2026-12-28T07:00:00Z' }));
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);   // newer, below T1, no label
    let r = (await owner.get(`/farm/farms/${farm}/forecast`)).data;
    const n = r.fields.find((f) => f.id === north); const s = r.fields.find((f) => f.id === south);
    assert.deepEqual([n.yield.state, n.yield.reason], ['withheld', 'not_qualified']);
    assert.deepEqual([s.yield.state, s.yield.reason], ['withheld', 'simulated_only']);
    assert.ok(!('low' in s.yield));
    gatewayIs(true, doc([forecast('z1', { qualification: { tier: 'T0', label: 'not_yet_qualified' } })], { issued_at: '2026-12-28T08:00:00Z' }));
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    r = (await owner.get(`/farm/farms/${farm}/forecast`)).data;
    const labelled = r.fields.find((f) => f.id === north).yield;
    assert.equal(labelled.state, 'shown');
    assert.equal(labelled.certainty.label, 'not_yet_qualified');
    // A demo account sees the simulated one, labelled with its origin.
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'buyer') ON CONFLICT DO NOTHING`, [owner.tenant]);
    const demo = (await owner.get(`/farm/farms/${farm}/forecast`)).data.fields.find((f) => f.id === south).yield;
    assert.deepEqual([demo.state, demo.origin], ['shown', 'simulated']);
  });
  test('another customer gets 404; a bad document stores nothing', async () => {
    await on();
    gatewayIs(true, bothFields());
    assert.equal((await rival.get(`/farm/farms/${farm}/forecast`)).status, 404);
    assert.equal((await rival.post(`/farm/farms/${farm}/forecast/refresh`)).status, 404);
    assert.equal((await owner.get(`/farm/farms/${rivalFarm}/forecast`)).status, 404);
    gatewayIs(true, doc([forecast('z1', { yield: { crop: 'corn', unit: 'bu/ac', season: 2027, value: 160 } })]));
    const bad = await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    assert.equal(bad.status, 502);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.crop_forecast'))[0].n, 0);
  });
  test('paused: reading still works, refreshing does not', async () => {
    await on();
    gatewayIs(true, bothFields());
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    await setState('paused', ['scan.forecast']);
    assert.equal((await viewer.get(`/farm/farms/${farm}/forecast`)).status, 200);
    assert.equal((await owner.post(`/farm/farms/${farm}/forecast/refresh`)).status, 403);
  });
});

describe('the yield report', () => {
  test('ranges per field and a farm total, with the issue date and what it rests on', async () => {
    await on();
    gatewayIs(true, bothFields());
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    const r = await owner.post('/farm/reports/generate', { farm_id: farm, type: 'yield' });
    assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.equal(b.kind, 'yield');
    assert.equal(b.fields.length, 2);
    assert.ok(b.farm_total.low > 0 && b.farm_total.high > b.farm_total.low);
    assert.equal(b.fields[0].issued, '2026-12-28');
    assert.ok(b.fields[0].basis.length > 0);
    assert.ok(!JSON.stringify(b).includes('"p50"'));
    assert.ok(!JSON.stringify(b).includes(north), 'no ids in a report');
  });
  test('a field without a range is missing, never zero: no farm total', async () => {
    await on();
    gatewayIs(true, doc([forecast('z1')]));
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    const b = (await owner.post('/farm/reports/generate', { farm_id: farm, type: 'yield' })).data.sections;
    assert.equal(b.farm_total, null);
    assert.equal(b.fields.find((f) => f.name === 'South field').state, 'none');
    assert.ok(b.missing.some((m) => /South field/.test(m)));
  });
  test('nothing to report is refused and stores nothing; another customer gets 404', async () => {
    await on();
    const r = await owner.post('/farm/reports/generate', { farm_id: farm, type: 'yield' });
    assert.equal(r.status, 422);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.report'))[0].n, 0);
    assert.equal((await rival.post('/farm/reports/generate', { farm_id: farm, type: 'yield' })).status, 404);
  });
});

describe('contracted volumes', () => {
  const put = (who, over = {}) => who.put('/farm/scan-forecast/contracts', { supplier_id: supplier, crop: 'Corn', season: 2027, volume: 20000, unit: 'bu', ...over });
  test('owners and managers set them; the same again changes nothing; viewers read only', async () => {
    await on();
    const a = await owner.put('/farm/scan-forecast/contracts', { supplier_id: supplier, crop: 'Corn', season: 2027, volume: 20000, unit: 'bu' });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.data.changed, true);
    assert.equal((await put(manager)).data.changed, false);
    assert.equal((await put(manager, { volume: 25000 })).data.changed, true);
    assert.equal((await put(viewer)).status, 403);
    const list = await viewer.get('/farm/scan-forecast/contracts');
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.contracts.map((c) => [c.crop, c.season, c.volume, c.unit]), [['corn', 2027, 25000, 'bu']]);
    assert.ok(list.data.suppliers.some((s) => s.id === supplier));
    assert.equal((await viewer.del(`/farm/scan-forecast/contracts/${a.data.id}`)).status, 403);
    assert.equal((await owner.del(`/farm/scan-forecast/contracts/${a.data.id}`)).status, 200);
    assert.equal((await owner.del(`/farm/scan-forecast/contracts/${a.data.id}`)).status, 404);
  });
  test('bad input is refused, and no tenant can be chosen from the body', async () => {
    await on();
    for (const [over, err] of [[{ volume: 0 }, 'invalid_volume'], [{ volume: null }, 'invalid_volume'], [{ unit: 'kg' }, 'invalid_unit'], [{ season: 1990 }, 'invalid_season'],
      [{ crop: '' }, 'invalid_crop'], [{ supplier_id: 'nope' }, 'invalid_supplier_id'], [{ tenant_id: rival.tenant }, 'unknown_field']]) {
      const r = await put(owner, over);
      assert.equal(r.status, 400, JSON.stringify(over));
      assert.equal(r.json.error, err);
    }
    assert.equal((await owner.get('/farm/scan-forecast/contracts?season=abc')).status, 400);
    assert.equal((await owner.get('/farm/scan-forecast/contracts?seasn=2027')).status, 400);
  });
  test('another customer: its supplier is not found here, and it sees none of ours', async () => {
    await on();
    const mine = await put(owner);
    assert.equal((await put(owner, { supplier_id: rivalSupplier })).status, 404);
    assert.equal((await put(rival, { supplier_id: supplier })).status, 404);
    assert.deepEqual((await rival.get('/farm/scan-forecast/contracts')).data.contracts, []);
    assert.ok(!(await rival.get('/farm/scan-forecast/contracts')).data.suppliers.some((s) => s.id === supplier));
    assert.equal((await rival.del(`/farm/scan-forecast/contracts/${mine.data.id}`)).status, 404);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.supply_contract'))[0].n, 1);
  });
  test('paused: the list stays readable, changes stop', async () => {
    await on();
    await put(owner);
    await setState('paused', ['report.contract']);
    assert.equal((await viewer.get('/farm/scan-forecast/contracts')).status, 200);
    assert.equal((await put(owner, { volume: 1 })).status, 403);
  });
});

describe('the contract-risk report', () => {
  const putVolume = (volume, over = {}) => owner.put('/farm/scan-forecast/contracts', { supplier_id: supplier, crop: 'corn', season: 2027, volume, unit: 'bu', ...over });
  const make = (who = owner, input = { season: 2027 }) => who.post('/farm/reports/generate', { type: 'contract', input });
  test('likely, at risk and not enough data, from the forecast range', async () => {
    await on();
    gatewayIs(true, bothFields());
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    const [{ acres }] = await all('SELECT sum(ST_Area(geom) / 4046.8564)::float8 AS acres FROM farm.zone WHERE farm_id = $1', [farm]);
    await putVolume(Math.max(1, Math.floor(acres * 150 * 0.9)));
    let r = await make();
    assert.equal(r.status, 201, r.text);
    assert.equal(r.data.sections.contracts[0].status, 'likely');
    assert.ok(r.data.sections.contracts[0].forecast.low > 0);
    await putVolume(Math.ceil(acres * 185 * 1.1));
    r = await make();
    assert.equal(r.data.sections.contracts[0].status, 'at_risk');
    // One field loses its range: not enough data, never a smaller total.
    gatewayIs(true, doc([forecast('z2', { history: { seasons: 1 } })], { issued_at: '2026-12-28T09:00:00Z' }));
    await owner.post(`/farm/farms/${farm}/forecast/refresh`);
    r = await make();
    assert.equal(r.data.sections.contracts[0].status, 'not_enough_data');
    assert.equal(r.data.sections.contracts[0].forecast, null);
    assert.ok(!JSON.stringify(r.data.sections).includes('"p50"'));
    assert.ok(!JSON.stringify(r.data.sections).includes(supplier), 'no ids in a report');
  });
  test('no contracts: refused, nothing stored; another customer sees only its own (none)', async () => {
    await on();
    assert.equal((await make()).status, 422);
    await putVolume(100);
    assert.equal((await make(rival)).status, 422);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.report'))[0].n, 0);
  });
  test('someone limited to one supplier is refused everything here, also by the database', async () => {
    await on();
    await putVolume(100);
    await db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [manager.id, supplier]);
    try {
      for (const r of [await manager.get('/farm/scan-forecast/contracts'), await manager.put('/farm/scan-forecast/contracts', { supplier_id: supplier, crop: 'corn', season: 2027, volume: 5, unit: 'bu' })]) {
        assert.equal(r.status, 403, r.text);
        assert.equal(r.json.error, 'whole_account_only');
      }
      const rep = await make(manager);
      assert.equal(rep.status, 403);
      assert.equal(rep.json.error, 'whole_account_only');
      // The table's own rule, as the app's database role with that supplier set.
      const c = await harness.db.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('rwr.supplier_id', $2, true), set_config('role', 'farm_app', true)`, [owner.tenant, supplier]);
        assert.equal((await c.query('SELECT count(*)::int AS n FROM farm.supply_contract')).rows[0].n, 0);
        await assert.rejects(c.query(`INSERT INTO farm.supply_contract (tenant_id, supplier_id, crop, season, volume, unit) VALUES ($1, $2, 'oats', 2027, 1, 'bu')`, [owner.tenant, supplier]), /row-level security/);
        await c.query('ROLLBACK');
        await c.query('BEGIN');
        await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('rwr.supplier_id', '', true), set_config('role', 'farm_app', true)`, [owner.tenant]);
        assert.equal((await c.query('SELECT count(*)::int AS n FROM farm.supply_contract')).rows[0].n, 1);
        await c.query('ROLLBACK');
      } finally { c.release(); }
      // Their own farm's forecasts are theirs to read.
      assert.equal((await manager.get(`/farm/farms/${farm}/forecast`)).status, 200);
    } finally {
      await db.query('UPDATE iam.user_profile SET supplier_id = NULL WHERE id = $1', [manager.id]);
    }
  });
});
