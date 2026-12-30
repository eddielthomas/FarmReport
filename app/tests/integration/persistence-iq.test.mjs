// PersistenceIQ through the API: the kit's 4-of-5 rule against the farm's other zones,
// what stays unavailable, and every way it must refuse. Made-up readings only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.FARM_RF2 = '1';   // the API process is started with this environment
const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'persistence-iq';
const NEEDED = ['scan.optical', 'crop-health', CAP];
const DAY = 86_400_000;
// Noon UTC n days back, so every zone's reading of one pass falls on the same day.
const at = (ago) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate(), 12) - ago * DAY);
const ymd = (ago) => at(ago).toISOString().slice(0, 10);
const PASSES = [25, 20, 15, 10, 5];

let manager; let viewer; let rival; let farm; let zone; let peers; let pond; let empty; let soloFarm; let soloZone; let rivalFarm; let fresh; let kind;
const path = (f = farm, qs = '') => `/farm/farms/${f}/persistence-iq${qs}`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const reading = (z, ago, value, { f = farm, tenant = manager.tenant } = {}) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`, [tenant, f, z, `ndvi:${z}:${ago}`, value, at(ago)]);
// target: value per pass (null: no reading that day); peers at 0.70, 0.72, 0.68.
const passes = async (target, { shift = 0 } = {}) => {
  for (const [i, ago] of PASSES.entries()) {
    if (target[i] !== null) await reading(zone, ago + shift, target[i]);
    for (const [k, p] of peers.entries()) await reading(p, ago + shift, [0.70, 0.72, 0.68][k]);
    await reading(pond, ago + shift, 0.05);
  }
};
const page = async (qs = '', who = viewer, f = farm) => { const r = await who.get(path(f, qs)); assert.equal(r.status, 200, r.text); return r.data; };
const zoneOf = (p, z = zone) => p.zones.find((x) => x.zone_id === z);

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [manager, viewer, rival] = await Promise.all([login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone, type: kind }] = await all('SELECT id, type FROM farm.zone WHERE farm_id = $1', [farm]);
  const addZone = async (tenant, f, name, type, lon) => (await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, $4, ST_GeomFromGeoJSON($5)::geography) RETURNING id`,
    [tenant, f, name, type, JSON.stringify(square(lon, 42))]))[0].id;
  peers = [];
  for (const [i, n] of ['East field', 'South field', 'West field'].entries()) peers.push(await addZone(manager.tenant, farm, n, kind, -93.61 - i * 0.01));
  pond = await addZone(manager.tenant, farm, 'Pond', 'pond', -93.65);
  empty = await addZone(manager.tenant, farm, 'New field', kind, -93.66);
  [{ id: soloFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [manager.tenant, 'One-field farm']);
  soloZone = await addZone(manager.tenant, soloFarm, 'Only field', kind, -93.5);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
  await addZone(rival.tenant, rivalFarm, 'Rival zone', kind, -93.7);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  for (const t of ['farm.observation', 'farm.public_reference', 'platform.demo_account']) await db.query(`DELETE FROM ${t}`);
});

describe('the rule', () => {
  test('a zone 0.10 or more below its neighbours in 4 of the last 5 passes is flagged, as a provisional finding', async () => {
    await passes([0.55, 0.55, 0.65, 0.55, 0.55]);
    const p = await page();
    assert.deepEqual(p.rule, {
      deficit: -0.1, window_days: 45, count: 5, need: 4, stale_days: 14, min_peers: 2,
      peer: 'median of the farm\'s other zones of the same kind, on the same day', provisional: true,
      source: 'RF2 kit, farm.py panel() (AGEO board, 2026-12-23)',
    });
    const z = zoneOf(p);
    assert.equal(z.flag, true);
    assert.equal(z.judged_on, ymd(5));
    assert.deepEqual(z.window.map((w) => [w.day, w.peer, w.peers, w.deficit, w.below]), [
      [ymd(25), 0.7, 3, -0.15, true], [ymd(20), 0.7, 3, -0.15, true], [ymd(15), 0.7, 3, -0.05, false],
      [ymd(10), 0.7, 3, -0.15, true], [ymd(5), 0.7, 3, -0.15, true],
    ]);
    const r = z.result;
    assert.deepEqual([r.state, r.provisional, r.ageDays], ['shown', true, 5]);
    assert.match(r.observation, /In 4 of the last 5/);
    assert.ok(r.inference && r.nextCheck && r.alternatives.length >= 3);
    assert.deepEqual([r.support.window, r.support.below, r.support.comparable, r.support.min_peers], [5, 4, 5, 2]);
    assert.ok(!/waste|saving|yield|leak|caused/i.test(JSON.stringify(r)));
  });
  test('three of five is not flagged; the neighbours themselves are judged against the others', async () => {
    await passes([0.55, 0.55, 0.65, 0.65, 0.55]);
    const p = await page();
    assert.deepEqual([zoneOf(p).flag, zoneOf(p).result.state], [false, 'shown']);
    for (const z of peers) assert.equal(zoneOf(p, z).flag, false);
  });
  test('no comparable zone means no reference; no reading means no data; never zero', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]);
    await reading(soloZone, 5, 0.4, { f: soloFarm });
    const p = await page();
    assert.deepEqual([zoneOf(p, pond).result.reason, zoneOf(p, pond).flag], ['no_reference', null], 'a pond is not compared with fields');
    assert.deepEqual([zoneOf(p, empty).result.state, zoneOf(p, empty).result.reason, zoneOf(p, empty).window], ['unavailable', 'no_data', []]);
    const solo = zoneOf(await page('', viewer, soloFarm), soloZone);
    assert.deepEqual([solo.result.reason, solo.flag], ['no_reference', null]);
  });
  test('fewer than five comparable passes: not judged', async () => {
    await passes([0.55, null, 0.55, null, 0.55]);
    const z = zoneOf(await page());
    assert.deepEqual([z.flag, z.result.reason, z.result.support.window], [null, 'no_data', 3]);
  });
  test('old readings only: stale', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55], { shift: 20 });
    const z = zoneOf(await page());
    assert.deepEqual([z.flag, z.result.reason], [null, 'stale']);
  });
  test('as of an earlier day, later readings do not count', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]);
    const p = await page(`?as_of=${ymd(12)}`);
    assert.equal(p.as_of, ymd(12));
    assert.deepEqual([zoneOf(p).result.reason, zoneOf(p).window.length], ['no_data', 3]);
    assert.equal(zoneOf(await page(`?as_of=${ymd(5)}`)).flag, true);
  });
  test('reading it twice changes nothing', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]);
    const n = await all('SELECT count(*)::int AS n FROM farm.observation');
    const a = await page(); const b = await page();
    assert.deepEqual(a, b);
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.observation'), n);
  });
});

describe('origins', () => {
  const asReference = () => db.query(`INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, outline_confidence, manifest_hash, geometry_hash)
    VALUES ($1, $2, 'RF-98', 'Made-up reference', 'estimated', 'x', 'y')`, [farm, manager.tenant]);
  test('a customer account never sees a public reference farm judged', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]); await asReference();
    const p = await page();
    assert.equal(p.origin, 'public_reference');
    for (const z of p.zones) assert.deepEqual([z.result.reason, z.flag, z.window, z.series], ['simulated_only', null, [], []]);
  });
  test('a demonstration account sees it, labelled', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]); await asReference();
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_640')`, [manager.tenant]);
    const p = await page();
    assert.deepEqual([p.origin, zoneOf(p).flag], ['public_reference', true]);
  });
});

describe('who may do what', () => {
  test('another customer gets 404', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]);
    assert.equal((await rival.get(path())).status, 404);
    assert.equal((await rival.get(path(farm, `?as_of=${ymd(5)}`))).status, 404);
    assert.equal((await viewer.get(path(rivalFarm))).status, 404);
    assert.equal((await rival.get(path(rivalFarm))).status, 200);
  });
  test('a viewer can read and cannot change anything', async () => {
    await passes([0.55, 0.55, 0.55, 0.55, 0.55]);
    const n = await all('SELECT count(*)::int AS n FROM farm.observation');
    for (const m of ['post', 'put', 'del', 'patch']) assert.equal((await viewer[m](path(), {})).status, 404, m);
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.observation'), n);
    assert.equal((await harness.raw('GET', path())).status, 401);
  });
  test('bad input is refused', async () => {
    const tomorrow2 = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
    for (const [qs, error] of [
      ['?as_of=yesterday', 'invalid_as_of'], ['?as_of=2026-02-30', 'invalid_as_of'], ['?as_of=20261201', 'invalid_as_of'],
      ['?as_of=', 'invalid_as_of'], [`?as_of=${ymd(1)}&as_of=${ymd(2)}`, 'invalid_as_of'], [`?as_of=${tomorrow2}`, 'as_of_in_future'],
      ['?as_of=2016-12-31', 'as_of_too_old'], ['?zone=x', 'unknown_parameter'],
    ]) {
      const r = await viewer.get(path(farm, qs));
      assert.deepEqual([r.status, r.json?.error], [400, error], qs);
    }
    assert.equal((await viewer.get('/farm/farms/not-an-id/persistence-iq')).status, 404);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: refused', async () => {
    for (const s of ['planned', 'retired']) { await state(s); assert.equal((await viewer.get(path())).status, 403, s); }
  });
  test('paused: still readable', async () => {
    await state('paused');
    assert.equal((await viewer.get(path())).status, 200);
  });
  test('crop health off refuses it', async () => {
    await state('planned', ['crop-health']);
    assert.equal((await viewer.get(path())).status, 403);
  });
  test('not in the plan: asked to upgrade', async () => {
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1 AND plan_version_id = platform.plan_for($2)', [CAP, manager.tenant]);
    const r = await viewer.get(path());
    assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']);
  });
  test('the migration builds it, does not switch it on, and is safe to run again', async () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /provisional/);
    const sql = readFileSync(new URL('../../api/v1/db/sql/653_feat_persistence-iq.sql', import.meta.url), 'utf8');
    assert.ok(!/state\s*=/.test(sql) && !/plan_capability|depends_on|credits/.test(sql));
    await db.query(sql); await db.query(sql);
    assert.deepEqual(await all('SELECT state, built FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on', built: true }]);
  });
});
