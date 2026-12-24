// Sensor disagreement through the API: pairing, comparing, consent, origins, other
// customers, roles, switches. Every number here is made up.
process.env.FARM_RF2 = '1';   // the RF2 family is off without it; the API process inherits this

import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const harness = await import('./harness.mjs');
const { start, stop, login, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'sensor-disagreement';
const CAPS = [CAP, 'electrical-iq', 'farm-instruments', 'farm-consent'];
const DAY = '2030-06-10';
const AT = `${DAY}T15:00:00Z`;

let owner; let manager; let viewer; let rival; let farm; let z1; let z2; let rivalFarm; let rivalZone; let probe; let probe60; let meter; let otherFarmProbe;
const base = (f = farm) => `/farm/farms/${f}/${CAP}`;
const pairPath = (z = z1, f = farm) => `${base(f)}/zones/${z}/pair`;
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const consent = () => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [manager.tenant, farm]);
const demo = (on) => (on
  ? db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'pro_160') ON CONFLICT DO NOTHING`, [manager.tenant])
  : db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]));
const instrument = async (f, zoneId, label, kind, depth, origin = 'observed', tenant = manager.tenant) => (await all(
  `INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode, depth_cm, origin)
   VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
  [tenant, f, zoneId, label, kind, kind === 'meter_litres' ? 'interval' : null, depth, origin]))[0].id;
const reading = (inst, zoneId, value, at = AT, { origin = 'observed', ok = true, day = DAY } = {}) => db.query(
  `INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, depth_cm, value, observed_at, local_day, quality_ok, origin)
   VALUES ($1, $2, $3, $4, 'probe_theta', 30, $5, $6, $7, $8, $9)`, [manager.tenant, farm, zoneId, inst, value, at, day, ok && value !== null, origin]);
const estimate = (zoneId, over = {}) => {
  const r = { value: 0.30, uncertainty: 0.02, null_reason: null, maturity: 'QUALIFIED', origin: 'observed', observed_at: AT, local_day: DAY, digest: 'b'.repeat(64), ...over };
  return db.query(
    `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, null_reason, observed_at, local_day, maturity, contract_version, source_digest, origin)
     VALUES ($1, $2, $3, 'moisture_theta', $4, $5, $6, $7, $8, $9, '1.0.0', $10, $11)`,
    [manager.tenant, farm, zoneId, r.value, r.uncertainty, r.null_reason, r.observed_at, r.local_day, r.maturity, r.digest, r.origin]);
};
const PAIR = () => ({ probe_id: probe, estimate_depth_cm: 30, support_note: 'Probe sits inside the electrical survey line' });
const zonesOf = async (who = viewer) => {
  const r = await who.get(base());
  assert.equal(r.status, 200, r.text);
  return new Map(r.data.zones.map((z) => [z.zone_id, z]));
};

before(async () => {
  await start();
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: z1 }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: z2 }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'North block', 'field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
    [manager.tenant, farm, JSON.stringify(square(-93.5, 42))]);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
  [{ id: rivalZone }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival zone', 'field', ST_GeomFromGeoJSON($3)::geography) RETURNING id`,
    [rival.tenant, rivalFarm, JSON.stringify(square(-93.7, 42))]);
  const [{ id: secondFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [manager.tenant, 'Second farm']);
  probe = await instrument(farm, z1, 'Probe A', 'probe_theta', 30);
  probe60 = await instrument(farm, z1, 'Probe deep', 'probe_theta', 60);
  meter = await instrument(farm, z1, 'Meter A', 'meter_litres', null);
  otherFarmProbe = await instrument(secondFarm, null, 'Probe elsewhere', 'probe_theta', 30);
  await reading(probe, z1, 0.22, `${DAY}T14:00:00Z`);
  await reading(probe, z1, 0.40, `${DAY}T03:00:00Z`);          // the same day, further from the estimate's time
  await reading(probe, z1, null, `${DAY}T15:00:00Z`, { ok: false });   // a failed reading at the very time: never used, never 0
});
after(stop);
beforeEach(async () => {
  await state('on');
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [CAPS]);
  for (const t of ['farm.sensor_pair', 'farm.science_estimate', 'farm.science_import', 'farm.farm_consent']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM farm.instrument_reading WHERE origin <> 'observed'`);
  await db.query(`DELETE FROM farm.instrument WHERE origin <> 'observed'`);
  await demo(false);
  await consent();
});

describe('comparing', () => {
  test('a paired probe and a checked estimate: both raw readings, flagged above the provisional 0.05', async () => {
    const put = await manager.put(pairPath(), PAIR());
    assert.equal(put.status, 200, put.text);
    assert.deepEqual([put.data.probe_id, put.data.estimate_depth_cm, put.data.origin], [probe, 30, 'observed']);
    await estimate(z1);
    const r = await viewer.get(base());
    assert.deepEqual(r.data.threshold, { theta: 0.05, points: 5, provisional: true });
    assert.equal(r.data.consent, true);
    const a = new Map(r.data.zones.map((z) => [z.zone_id, z])).get(z1);
    assert.deepEqual([a.state, a.flagged, a.provisional, a.estimate_theta, a.probe_theta, a.difference_theta, a.difference_points], ['shown', true, true, 0.3, 0.22, 0.08, 8]);
    assert.equal(a.probe_observed_at, `${DAY}T14:00:00.000Z`, 'the good reading nearest in time on the same day');
    assert.deepEqual([a.pair.probe_label, a.pair.probe_depth_cm, a.support.hours_apart, a.support.estimate_uncertainty], ['Probe A', 30, 1, 0.02]);
    assert.match(a.nextCheck, /drift/);
    assert.ok(!/irrigat/i.test(a.nextCheck));
    assert.equal(a.comparisons.length, 1);
    const b = new Map(r.data.zones.map((z) => [z.zone_id, z])).get(z2);
    assert.deepEqual([b.state, b.reason, b.detail], ['unavailable', 'no_reference', 'no_pair']);
    assert.ok(r.data.probes.some((p) => p.id === probe) && !r.data.probes.some((p) => p.id === meter), 'only probes are offered for pairing');
  });
  test('within the mark is shown and not flagged; history is newest first', async () => {
    await manager.put(pairPath(), PAIR());
    await estimate(z1, { value: 0.25 });
    await estimate(z1, { value: 0.5, local_day: '2030-06-09', observed_at: '2030-06-09T15:00:00Z', digest: 'c'.repeat(64) });
    const a = (await zonesOf()).get(z1);
    assert.deepEqual([a.state, a.flagged, a.nextCheck, a.local_day], ['shown', false, null, DAY]);
    assert.equal(a.comparisons.length, 2);
    assert.deepEqual([a.comparisons[1].local_day, a.comparisons[1].detail], ['2030-06-09', 'no_probe_reading_that_day']);
  });
  test('missing stays missing: no value, no time, not qualified, no reading', async () => {
    await manager.put(pairPath(), PAIR());
    await estimate(z1, { value: null, uncertainty: null, null_reason: 'MOISTURE_BANDS_NOT_EXPORTED' });
    let a = (await zonesOf()).get(z1);
    assert.deepEqual([a.state, a.reason, a.detail, a.code], ['unavailable', 'no_data', 'estimate_missing', 'MOISTURE_BANDS_NOT_EXPORTED']);
    for (const k of ['estimate_theta', 'probe_theta', 'difference_theta', 'flagged']) assert.equal(a[k], undefined, k);
    await db.query('DELETE FROM farm.science_estimate');
    await estimate(z1, { maturity: 'DEVELOPMENT_UNVALIDATED' });
    assert.equal((await zonesOf()).get(z1).reason, 'not_qualified');
    await db.query('DELETE FROM farm.science_estimate');
    await estimate(z1, { observed_at: null });
    assert.equal((await zonesOf()).get(z1).detail, 'no_estimate_time');
    await db.query('DELETE FROM farm.science_estimate');
    a = (await zonesOf()).get(z1);
    assert.deepEqual([a.state, a.detail, a.comparisons.length], ['unavailable', 'no_estimate', 0]);
  });
  test('without the farm\'s agreement: every zone unavailable, and pairing is refused', async () => {
    await manager.put(pairPath(), PAIR());
    await estimate(z1);
    await db.query('UPDATE farm.farm_consent SET revoked_at = now()');
    const r = await viewer.get(base());
    assert.equal(r.data.consent, false);
    assert.deepEqual(r.data.probes, []);
    for (const z of r.data.zones) assert.deepEqual([z.state, z.reason, z.estimate_theta, z.pair], ['unavailable', 'no_consent', undefined, null]);
    const put = await manager.put(pairPath(z2), PAIR());
    assert.deepEqual([put.status, put.json?.error], [409, 'no_consent']);
  });
  test('a customer never sees public-reference or simulated rows; a demo account sees them labelled', async () => {
    const simProbe = await instrument(farm, z2, 'Probe simulated', 'probe_theta', 30, 'simulated');
    await reading(simProbe, z2, 0.10, `${DAY}T15:00:00Z`, { origin: 'simulated' });
    await db.query(`INSERT INTO farm.sensor_pair (tenant_id, farm_id, zone_id, probe_id, estimate_depth_cm, support_note, origin) VALUES ($1, $2, $3, $4, 30, 'made up', 'simulated')`,
      [manager.tenant, farm, z2, simProbe]);
    await estimate(z2, { origin: 'simulated', digest: 'd'.repeat(64) });
    await manager.put(pairPath(), PAIR());
    await estimate(z1, { origin: 'public_reference', digest: 'e'.repeat(64) });
    const r = await viewer.get(base());
    assert.equal(r.data.demo, false);
    const text = JSON.stringify(r.data);
    assert.ok(!text.includes('simulated') && !text.includes('public_reference') && !text.includes(simProbe), 'nothing of the other origins leaks');
    const zones = new Map(r.data.zones.map((z) => [z.zone_id, z]));
    assert.deepEqual([zones.get(z1).detail, zones.get(z2).detail], ['no_estimate', 'no_pair']);
    assert.equal((await manager.put(pairPath(z2), { ...PAIR(), probe_id: simProbe })).json?.error, 'unknown_probe', 'a customer cannot pair a simulated probe');
    await demo(true);
    const d = await zonesOf();
    assert.deepEqual([d.get(z2).state, d.get(z2).origin, d.get(z2).flagged, d.get(z2).probe_theta], ['shown', 'simulated', true, 0.1]);
    assert.deepEqual([d.get(z1).reason, d.get(z1).detail], ['no_reference', 'origins_differ'], 'a public-reference estimate is not set against an observed probe');
  });
});

describe('pairing', () => {
  test('bad input is refused, and nothing is stored', async () => {
    const bad = async (body, code, z = z1) => {
      const r = await manager.put(pairPath(z), body);
      assert.deepEqual([r.status, r.json?.error], [400, code], JSON.stringify(body));
    };
    await bad({ ...PAIR(), probe_id: 'nope' }, 'invalid_probe_id');
    await bad({ ...PAIR(), estimate_depth_cm: 30.5 }, 'invalid_estimate_depth_cm');
    await bad({ ...PAIR(), estimate_depth_cm: 0 }, 'invalid_estimate_depth_cm');
    await bad({ ...PAIR(), estimate_depth_cm: '30' }, 'invalid_estimate_depth_cm');
    await bad({ ...PAIR(), support_note: 'x' }, 'invalid_support_note');
    await bad({ ...PAIR(), support_note: 'y'.repeat(301) }, 'invalid_support_note');
    await bad({ ...PAIR(), extra: 1 }, 'unknown_field');
    await bad({ ...PAIR(), estimate_depth_cm: 45 }, 'depth_not_matched');
    await bad({ ...PAIR(), probe_id: probe60 }, 'depth_not_matched');
    await bad({ ...PAIR(), probe_id: meter }, 'not_a_probe');
    await bad({ ...PAIR(), probe_id: otherFarmProbe }, 'unknown_probe');
    await bad({ ...PAIR(), probe_id: randomUUID() }, 'unknown_probe');
    await bad(PAIR(), 'probe_in_another_zone', z2);
    await bad([1], 'invalid_body');
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair'))[0].n, 0);
  });
  test('setting it twice changes nothing; clearing removes it', async () => {
    await manager.put(pairPath(), PAIR());
    const first = await all('SELECT * FROM farm.sensor_pair');
    const again = await owner.put(pairPath(), PAIR());
    assert.equal(again.status, 200);
    assert.deepEqual(await all('SELECT * FROM farm.sensor_pair'), first);
    await estimate(z1);
    const a = await viewer.get(base()); const b = await viewer.get(base());
    const strip = (r) => r.data.zones.map(({ ageDays: _a, comparisons, ...z }) => ({ ...z, comparisons: comparisons.map(({ ageDays: _b, ...x }) => x) }));
    assert.deepEqual(strip(a), strip(b));
    assert.equal((await manager.del(pairPath())).status, 200);
    assert.equal((await manager.del(pairPath())).status, 200, 'clearing twice is fine');
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair'))[0].n, 0);
  });
  test('removing a science import keeps the pairing; a new import is compared again', async () => {
    await manager.put(pairPath(), PAIR());
    const digest = 'f'.repeat(64);
    await db.query(
      `INSERT INTO farm.science_import (tenant_id, farm_id, contract, contract_version, generated, source_digest, origin, zone_count)
       VALUES ($1, $2, 'zone_science', '1.0.0', $3, $4, 'observed', 1)`, [manager.tenant, farm, DAY, digest]);
    await estimate(z1, { digest });
    assert.equal((await zonesOf()).get(z1).state, 'shown');
    // An import is removed with its estimates (there is no route for it yet; staff do it by hand).
    await db.query('DELETE FROM farm.science_estimate WHERE source_digest = $1', [digest]);
    await db.query('DELETE FROM farm.science_import WHERE source_digest = $1', [digest]);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair WHERE zone_id = $1', [z1]))[0].n, 1, 'the pairing stays');
    const gone = (await zonesOf()).get(z1);
    assert.deepEqual([gone.state, gone.detail, gone.pair?.probe_id], ['unavailable', 'no_estimate', probe]);
    await estimate(z1, { digest: 'a'.repeat(64) });
    assert.equal((await zonesOf()).get(z1).state, 'shown', 'the next import is compared without pairing again');
    // Nothing in the database ties a pairing to an import or an estimate, so no cascade can reach it.
    const refs = await all(
      `SELECT confrelid::regclass::text AS target FROM pg_constraint WHERE contype = 'f' AND conrelid = 'farm.sensor_pair'::regclass`);
    assert.ok(!refs.some((r) => /science_/.test(r.target)), JSON.stringify(refs));
  });
  test('an agreement to older words counts as none', async () => {
    await manager.put(pairPath(), PAIR());
    await estimate(z1);
    await db.query('DELETE FROM farm.farm_consent');
    await db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v0')`, [manager.tenant, farm]);
    const r = await viewer.get(base());
    assert.equal(r.data.consent, false);
    for (const z of r.data.zones) assert.equal(z.reason, 'no_consent');
    assert.equal((await manager.put(pairPath(), PAIR())).json?.error, 'no_consent');
  });
  test('a viewer reads and cannot change anything', async () => {
    assert.equal((await viewer.get(base())).status, 200);
    assert.equal((await viewer.put(pairPath(), PAIR())).status, 403);
    await manager.put(pairPath(), PAIR());
    assert.equal((await viewer.del(pairPath())).status, 403);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair'))[0].n, 1);
  });
  test('another customer gets 404 on every route', async () => {
    await manager.put(pairPath(), PAIR());
    assert.equal((await rival.get(base())).status, 404);
    assert.equal((await rival.put(pairPath(), PAIR())).status, 404);
    assert.equal((await rival.del(pairPath())).status, 404);
    assert.equal((await rival.put(pairPath(rivalZone, farm), PAIR())).status, 404, 'their zone under our farm');
    assert.equal((await manager.put(pairPath(rivalZone, rivalFarm), PAIR())).status, 404, 'we cannot reach theirs either');
    assert.equal((await manager.put(pairPath(rivalZone), PAIR())).status, 404, 'their zone under our farm id');
    assert.equal((await owner.get(base(randomUUID()))).status, 404);
    assert.equal((await rival.get(base(rivalFarm))).status, 200, 'their own farm works');
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair'))[0].n, 1);
  });
  test('off is refused; paused still reads but changes nothing', async () => {
    await state('planned', [CAP]);
    assert.equal((await viewer.get(base())).status, 403);
    assert.equal((await manager.put(pairPath(), PAIR())).status, 403);
    await state('paused', [CAP]);
    assert.equal((await viewer.get(base())).status, 200);
    assert.notEqual((await manager.put(pairPath(), PAIR())).status, 200);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.sensor_pair'))[0].n, 0);
  });
});
