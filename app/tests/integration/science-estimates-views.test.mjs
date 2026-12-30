// ThermalIQ, ElectricalIQ and GroundIQ through the API: consent, origins, qualification,
// other customers, switches. Every number here is made up.
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { zone as docZone, doc } from '../fixtures/science-estimates-doc.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const VIEWS = { 'thermal-iq': 'thermal_contrast_k', 'electrical-iq': 'moisture_theta', 'ground-iq': 'los_mm' };
const CAPS = Object.keys(VIEWS);
const QUALIFIED = { 'thermal-iq': [2.5, 0.5], 'electrical-iq': [0.25, 0.03], 'ground-iq': [6, 1] };

let owner; let manager; let viewer; let admin; let rival; let farm; let z1; let z2; let rivalFarm;
const path = (view, f = farm) => `/farm/farms/${f}/${view}`;
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const consent = () => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
const demo = (on) => (on
  ? db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [manager.tenant])
  : db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]));
// One estimate, straight into the table, the way a qualified import would leave it.
const put = (view, zoneId, over = {}) => {
  const [value, uncertainty] = QUALIFIED[view];
  const r = { value, uncertainty, null_reason: null, maturity: 'QUALIFIED', origin: 'observed', local_day: '2026-12-01', digest: 'a'.repeat(64), ...over };
  return db.query(
    `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, null_reason, local_day, maturity, contract_version, source_digest, origin)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '1.0.0', $10, $11)`,
    [manager.tenant, farm, zoneId, VIEWS[view], r.value, r.uncertainty, r.null_reason, r.local_day, r.maturity, r.digest, r.origin]);
};
const zonesOf = async (view, who = viewer) => {
  const r = await who.get(path(view));
  assert.equal(r.status, 200, r.text);
  return new Map(r.data.zones.map((z) => [z.zone_id, z]));
};

before(async () => {
  await start();
  [owner, manager, viewer, admin, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: z1 }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: z2 }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'North block', 'field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
    [manager.tenant, farm, JSON.stringify(square(-93.5, 42))]);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
});
after(stop);
beforeEach(async () => {
  await state('on');
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  for (const t of ['farm.science_estimate', 'farm.science_import', 'farm.farm_consent']) await db.query(`DELETE FROM ${t}`);
  await demo(false);
  await consent();
});

describe('what each zone shows', () => {
  for (const view of CAPS) {
    test(`${view}: a qualified estimate is a finding; a zone with none says so and shows no number`, async () => {
      await put(view, z1);
      const zones = await zonesOf(view);
      const a = zones.get(z1); const b = zones.get(z2);
      assert.deepEqual([a.state, a.zone_name, a.origin, a.provisional, a.observedAt], ['shown', 'Center Pivot A', 'observed', true, '2026-12-01']);
      assert.ok(a.observation && a.inference && a.alternatives.length && a.support);
      assert.deepEqual([b.state, b.reason, b.zone_name], ['unavailable', 'no_data', 'North block']);
      for (const k of ['contrast_k', 'theta', 'los_mm', 'observation']) assert.equal(b[k], undefined);
    });
    test(`${view}: anything not qualified, or with no uncertainty, is not shown`, async () => {
      await put(view, z1, { maturity: 'RESEARCH_PREVIEW' });
      await put(view, z2, { uncertainty: null });
      const zones = await zonesOf(view);
      assert.deepEqual([zones.get(z1).state, zones.get(z1).reason], ['unavailable', 'not_qualified']);
      assert.deepEqual([zones.get(z2).reason, zones.get(z2).missing], ['not_qualified', 'uncertainty']);
    });
    test(`${view}: without the farm's agreement every zone is unavailable and nothing is read`, async () => {
      await put(view, z1);
      await db.query('DELETE FROM farm.farm_consent');
      const r = await viewer.get(path(view));
      assert.equal(r.data.consent, false);
      for (const z of r.data.zones) assert.deepEqual([z.state, z.reason, z.observation], ['unavailable', 'no_consent', undefined]);
      await consent();
      await db.query('UPDATE farm.farm_consent SET revoked_at = now()');
      assert.ok((await viewer.get(path(view))).data.zones.every((z) => z.reason === 'no_consent'), 'a revoked agreement counts as none');
    });
    test(`${view}: a customer never sees public-reference or simulated rows; a demo account sees them labelled`, async () => {
      await put(view, z1, { origin: 'public_reference' });
      await put(view, z2, { origin: 'simulated' });
      const customer = await zonesOf(view);
      assert.deepEqual([customer.get(z1).reason, customer.get(z2).reason], ['no_data', 'no_data']);
      assert.ok(!JSON.stringify([...customer.values()]).includes('public_reference'));
      assert.equal((await viewer.get(path(view))).data.demo, false);
      await demo(true);
      const shown = await zonesOf(view);
      assert.deepEqual([shown.get(z1).state, shown.get(z1).origin, shown.get(z2).origin], ['shown', 'public_reference', 'simulated']);
      assert.equal((await viewer.get(path(view))).data.demo, true);
    });
    test(`${view}: another customer gets 404; a viewer reads and cannot change anything`, async () => {
      await put(view, z1);
      assert.equal((await rival.get(path(view))).status, 404);
      assert.equal((await rival.get(path(view, rivalFarm))).status, 200, 'their own farm works');
      assert.equal((await owner.get(path(view, randomUUID()))).status, 404);
      assert.equal((await viewer.get(`/farm/farms/not-a-farm/${view}`)).status, 404, 'a malformed id is refused');
      for (const m of ['post', 'put', 'del']) assert.equal((await viewer[m](path(view), {})).status, 404, `${m}: no route changes anything`);
      assert.equal((await viewer.post(`/farm/farms/${farm}/science-estimates`, {})).status, 403);
    });
    test(`${view}: off is refused, paused still reads, looking twice changes nothing`, async () => {
      await put(view, z1);
      await state('planned', [view]);
      assert.equal((await viewer.get(path(view))).status, 403);
      await state('paused', [view]);
      const first = await viewer.get(path(view));
      assert.equal(first.status, 200);
      const before = await all('SELECT * FROM farm.science_estimate ORDER BY id');
      const second = await viewer.get(path(view));
      assert.deepEqual(second.data.zones.map(({ ageDays: _a, ...z }) => z), first.data.zones.map(({ ageDays: _a, ...z }) => z));
      assert.deepEqual(await all('SELECT * FROM farm.science_estimate ORDER BY id'), before);
    });
  }
});

describe('the review marks', () => {
  test('thermal: +2 K, in °F on the answer, labelled provisional', async () => {
    await put('thermal-iq', z1, { value: 2.5, uncertainty: 0.4 });
    await put('thermal-iq', z2, { value: 1.2, uncertainty: 0.4 });
    const r = await viewer.get(path('thermal-iq'));
    assert.deepEqual(r.data.review_mark, { contrast_k: 2, contrast_f: 3.6, provisional: true });
    const zones = new Map(r.data.zones.map((z) => [z.zone_id, z]));
    assert.deepEqual([zones.get(z1).review, zones.get(z1).contrast_f, zones.get(z2).review], [true, 4.5, false]);
  });
  test('ground: three times the uncertainty; electrical: none', async () => {
    await put('ground-iq', z1, { value: -3.5, uncertainty: 1 });
    await put('ground-iq', z2, { value: 2, uncertainty: 1 });
    const g = await zonesOf('ground-iq');
    assert.deepEqual([g.get(z1).review, g.get(z2).review], [true, false]);
    await put('electrical-iq', z1);
    const e = (await viewer.get(path('electrical-iq'))).data;
    assert.equal(e.review_mark, null);
    assert.deepEqual([e.zones[0].inches_per_foot, e.zones[0].calibration], [3, null]);
  });
});

describe('from an imported document', () => {
  test('the v1 export today: every zone unavailable with its reason, never zero; the newest import wins', async () => {
    const reasons = { surface_class: 'A', thermal_contrast_k: 'NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE', moisture_indicator: 'MOISTURE_BANDS_NOT_EXPORTED', drydown_days: 'C', persistence_score: 'NO_COMPARISON_GROUP' };
    const r = await admin.post(`/farm/farms/${farm}/science-estimates`, {
      document: doc({}, [docZone('Zone 01', { null_reasons: reasons }), docZone('Zone 02', { null_reasons: reasons })]), zone_map: { 'Zone 01': z1, 'Zone 02': z2 }, origin: 'observed' });
    assert.equal(r.status, 201, r.text);
    const t = await zonesOf('thermal-iq');
    assert.deepEqual([t.get(z1).reason, t.get(z1).code, t.get(z1).contrast_k], ['not_qualified', 'NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE', undefined]);
    const e = await zonesOf('electrical-iq');
    assert.deepEqual([e.get(z2).reason, e.get(z2).code], ['no_data', 'MOISTURE_BANDS_NOT_EXPORTED']);
    const g = await zonesOf('ground-iq');
    assert.deepEqual([g.get(z1).reason, g.get(z2).reason], ['no_data', 'no_data'], 'v1 carries no ground movement');

    // A later document with a value: stored, but v1 cannot qualify it, so still not shown.
    const later = doc({ generated: '2026-12-22' }, [docZone('Zone 01', { thermal_contrast_k: 3.1, null_reasons: { ...reasons, thermal_contrast_k: undefined } }), docZone('Zone 02', { null_reasons: reasons })]);
    delete later.zones[0].null_reasons.thermal_contrast_k;
    assert.equal((await admin.post(`/farm/farms/${farm}/science-estimates`, { document: later, zone_map: { 'Zone 01': z1, 'Zone 02': z2 }, origin: 'observed' })).status, 201);
    const t2 = await zonesOf('thermal-iq');
    assert.deepEqual([t2.get(z1).reason, t2.get(z1).maturity, t2.get(z1).code], ['not_qualified', 'DEVELOPMENT_UNVALIDATED', undefined]);
  });
});
