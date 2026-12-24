// FieldWatch through the API: newest clear reading per zone, its history, and every
// way it must refuse. Made-up readings only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';   // the API process is started with this environment
const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'field-watch';
const NEEDED = ['scan.optical', 'crop-health', CAP];
const DAY = 86_400_000;
const at = (ago) => new Date(Date.now() - ago * DAY);
const ymd = (ago) => at(ago).toISOString().slice(0, 10);
const YEAR = new Date().getUTCFullYear();

let owner; let manager; let viewer; let rival; let farm; let zone; let zoneB; let empty; let rivalFarm; let rivalZone; let fresh; let plan;
const path = (f = farm) => `/farm/farms/${f}/field-watch`;
const zonePath = (z = zone, f = farm) => `${path(f)}/zones/${z}`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const reading = (z, ago, value, { f = farm, tenant = manager.tenant, when = at(ago) } = {}) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`, [tenant, f, z, `ndvi:${z}:${when.toISOString()}`, value, when]);
const page = async (who = viewer, f = farm) => { const r = await who.get(path(f)); assert.equal(r.status, 200, r.text); return r.data; };
const zoneOf = (p, z = zone) => p.zones.find((x) => x.zone_id === z);

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ plan }] = await all('SELECT plan FROM iam.tenant WHERE id = $1', [manager.tenant]);
  const addZone = async (tenant, f, name, lon) => (await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
    [tenant, f, name, JSON.stringify(square(lon, 42))]))[0].id;
  zoneB = await addZone(manager.tenant, farm, 'East field', -93.61);
  empty = await addZone(manager.tenant, farm, 'New field', -93.62);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
  rivalZone = await addZone(rival.tenant, rivalFarm, 'Rival zone', -93.7);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  await db.query('UPDATE iam.tenant SET plan = $2 WHERE id = $1', [manager.tenant, plan]);
  for (const t of ['farm.observation', 'farm.public_reference', 'platform.demo_account']) await db.query(`DELETE FROM ${t}`);
  await reading(zone, 30, 0.70); await reading(zone, 25, 0.72); await reading(zone, 3, 0.74);
  await reading(zoneB, 8, 0.65);
});

describe('what it shows', () => {
  test('every zone with its newest clear reading, history and gaps, in the RF2 frame', async () => {
    const p = await page();
    assert.equal(p.origin, 'observed');
    assert.deepEqual(p.rules, { long_gap_days: 20, stale_days: 21, provisional: true });
    const z = zoneOf(p);
    assert.equal(z.name, 'Center Pivot A');
    assert.deepEqual([z.count, z.latest.value, z.latest.day], [3, 0.74, ymd(3)]);
    assert.deepEqual(z.history.map((h) => h.gap_days), [null, 5, 22]);
    assert.deepEqual(z.long_gaps, [{ from: ymd(25), to: ymd(3), days: 22 }]);
    assert.equal(z.result.state, 'shown');
    assert.equal(z.result.provisional, true);
    assert.equal(z.result.ageDays, 3);
    assert.ok(z.result.observation && z.result.nextCheck && Array.isArray(z.result.alternatives));
    assert.ok(z.result.support.readings === 3);
  });
  test('a zone with no reading is unavailable, never zero', async () => {
    const z = zoneOf(await page(), empty);
    assert.deepEqual([z.result.state, z.result.reason, z.latest, z.count, z.longest_gap_days], ['unavailable', 'no_data', null, 0, null]);
    assert.deepEqual(z.history, []);
  });
  test('a sharp drop with no later pass is set aside, not shown as the newest', async () => {
    await reading(zone, 1, 0.30);
    const z = zoneOf(await page());
    assert.deepEqual([z.latest.value, z.set_aside.unconfirmed], [0.74, 1]);
    assert.match(z.result.nextCheck, /set aside/);
  });
  test('a reading with no value is counted as missing, not as zero', async () => {
    await reading(empty, 2, null);
    const z = zoneOf(await page(), empty);
    assert.deepEqual([z.result.state, z.latest, z.set_aside.no_value], ['unavailable', null, 1]);
  });
  test('one zone: its whole history, and a limit', async () => {
    const r = await viewer.get(zonePath());
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.zone.zone_id, r.data.zone.history.length, r.data.zone.more], [zone, 3, false]);
    const two = (await viewer.get(`${zonePath()}?limit=2`)).data.zone;
    assert.deepEqual([two.history.map((h) => h.value), two.more, two.count], [[0.72, 0.74], true, 3]);
  });
  test('the plan\'s history limit hides older readings', async () => {
    await reading(zone, 0, 0.5, { when: new Date(`${YEAR - 4}-06-01T17:00:00Z`) });
    await db.query(`UPDATE platform.plan_version SET limits = limits || '{"history_years":2}' WHERE plan_key = 'starter'`);
    await db.query('UPDATE iam.tenant SET plan = $2 WHERE id = $1', [manager.tenant, 'starter']);
    const p = await page();
    assert.equal(p.history_from, `${YEAR - 2}-01-01`);
    assert.equal(zoneOf(p).count, 3);
    await db.query('UPDATE iam.tenant SET plan = $2 WHERE id = $1', [manager.tenant, plan]);
    const back = await page();
    if (back.history_from === null) assert.equal(zoneOf(back).count, 4, 'a plan with no limit shows it again');
  });
  test('the crop stage is shown only where the grower stored one', async () => {
    const [{ present }] = await all(`SELECT to_regclass('farm.irrigation_zone') IS NOT NULL AS present`);
    assert.equal(zoneOf(await page()).stage, null);
    if (!present) return;   // irrigation planning not loaded in this run
    await db.query(`INSERT INTO farm.irrigation_zone (zone_id, tenant_id, farm_id, crop, stage) VALUES ($1, $2, $3, 'corn', 'mid')
                    ON CONFLICT (zone_id) DO UPDATE SET stage = 'mid'`, [zone, manager.tenant, farm]);
    const p = await page();
    assert.equal(zoneOf(p).stage.stage, 'mid');
    assert.equal(zoneOf(p, zoneB).stage, null);
    await db.query('DELETE FROM farm.irrigation_zone WHERE zone_id = $1', [zone]);
  });
  test('reading it twice changes nothing', async () => {
    const before1 = await all('SELECT count(*)::int AS n FROM farm.observation');
    const a = await page(); const b = await page();
    assert.deepEqual(a, b);
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.observation'), before1);
  });
});

describe('origins', () => {
  test('a public reference farm is not shown to a customer account', async () => {
    await db.query(`INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, outline_confidence, manifest_hash, geometry_hash)
                    VALUES ($1, $2, 'RF-99', 'Made-up reference', 'estimated', 'x', 'y')`, [farm, manager.tenant]);
    const p = await page();
    assert.equal(p.origin, 'public_reference');
    for (const z of p.zones) {
      assert.deepEqual([z.result.state, z.result.reason, z.history.length], ['unavailable', 'simulated_only', 0]);
      assert.equal(z.latest, undefined);
    }
    assert.equal((await viewer.get(zonePath())).data.zone.history.length, 0);
  });
  test('a demonstration account sees it, labelled', async () => {
    await db.query(`INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, outline_confidence, manifest_hash, geometry_hash)
                    VALUES ($1, $2, 'RF-99', 'Made-up reference', 'estimated', 'x', 'y')`, [farm, manager.tenant]);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160')`, [manager.tenant]);
    const p = await page();
    assert.equal(p.origin, 'public_reference');
    assert.equal(zoneOf(p).result.state, 'shown');
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route', async () => {
    assert.equal((await rival.get(path())).status, 404);
    assert.equal((await rival.get(zonePath())).status, 404);
    assert.equal((await rival.get(zonePath(zone, rivalFarm))).status, 404, 'our zone under their farm');
    assert.equal((await manager.get(path(rivalFarm))).status, 404);
    assert.equal((await manager.get(zonePath(rivalZone, rivalFarm))).status, 404);
    assert.equal((await manager.get(zonePath(rivalZone))).status, 404, 'their zone under our farm');
    assert.equal((await rival.get(path(rivalFarm))).status, 200, 'they see their own');
  });
  test('a viewer can read and cannot change anything', async () => {
    const n = await all('SELECT count(*)::int AS n FROM farm.observation');
    assert.equal((await viewer.get(path())).status, 200);
    for (const m of ['post', 'put', 'del', 'patch']) {
      assert.equal((await viewer[m](path(), {})).status, 404, m);
      assert.equal((await viewer[m](zonePath(), {})).status, 404, m);
    }
    assert.deepEqual(await all('SELECT count(*)::int AS n FROM farm.observation'), n);
  });
  test('nobody gets in without signing in', async () => {
    assert.equal((await harness.raw('GET', path())).status, 401);
  });
  test('bad input is refused', async () => {
    for (const q of ['?limit=0', '?limit=501', '?limit=abc', '?limit=-1', '?limit=1.5', '?limit=2&limit=3', '?zone=x']) {
      const r = await viewer.get(`${zonePath()}${q}`);
      assert.equal(r.status, 400, q);
    }
    assert.deepEqual([(await viewer.get(`${path()}?x=1`)).status, (await viewer.get(`${path()}?x=1`)).json.error], [400, 'unknown_parameter']);
    assert.equal((await viewer.get(zonePath(randomUUID()))).status, 404);
    assert.equal((await viewer.get('/farm/farms/not-an-id/field-watch')).status, 404);
    assert.equal((await viewer.get(`${path()}/zones/not-an-id`)).status, 404);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: every route is refused', async () => {
    for (const s of ['planned', 'retired']) {
      await state(s);
      assert.deepEqual([(await viewer.get(path())).status, (await viewer.get(zonePath())).status], [403, 403], s);
    }
  });
  test('paused: it stays readable', async () => {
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
    const sql = readFileSync(new URL('../../api/v1/db/sql/652_feat_field-watch.sql', import.meta.url), 'utf8');
    assert.ok(!/state\s*=/.test(sql) && !/plan_capability|depends_on|credits/.test(sql));
    await db.query(sql); await db.query(sql);
    assert.deepEqual(await all('SELECT state, built FROM platform.capability WHERE id = $1', [CAP]), [{ state: 'on', built: true }]);
  });
});
