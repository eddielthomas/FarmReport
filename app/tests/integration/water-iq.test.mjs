// water-iq: delivery per zone and period with rain and probes, and the verified wetted area.
// Made-up data only.
//   node scripts/dev/test.mjs --features farm-instruments,water-iq tests/integration/water-iq.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { records, riseFrom, HEADER, H } = await import('../fixtures/farm-instruments-data.mjs');
const { setup, switchOn, state, agree, clean, upload } = await import('../fixtures/farm-instruments-setup.mjs');

const CAP = 'water-iq';
const NEEDED = ['farm-consent', 'farm-instruments', CAP];
const T0 = Date.UTC(2026, 6, 10, 6);
const JULY = '?from=2026-07-08&to=2026-07-13';
let s; let fresh;
const path = (f = s.farm, q = JULY) => `/farm/farms/${f}/water-iq${q}`;
const wetted = (z = s.zone, f = s.farm) => `/farm/farms/${f}/water-iq/zones/${z}/wetted-area`;
const zoneOf = (page, z = s.zone) => page.zones.find((x) => x.zone_id === z);

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  await harness.db.query('DELETE FROM farm.water_wetted_area');
  await agree(harness, s.farm, s.manager.tenant);
});

describe('what the meters delivered', () => {
  test('per zone, with rain and probes, in source units', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]], rain: (t) => (t === T0 + 30 * H ? 1.5 : 0), rise: riseFrom(T0 + H, [1, 3]) }));
    const r = await s.viewer.get(path());
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.consent, r.data.state, r.data.period], [true, 'shown', { from: '2026-07-08', to: '2026-07-13' }]);
    const z = zoneOf(r.data);
    assert.deepEqual([z.delivered.state, z.delivered.litres, z.delivered.unknown_intervals], ['shown', 6000, 0]);
    assert.match(z.delivered.observation, /1,585 gallons/);
    assert.deepEqual(z.delivered.days.filter((d) => d.litres > 0), [{ day: '2026-07-10', litres: 6000, at_least_litres: null }]);
    assert.deepEqual([z.rain.state, z.rain.mm], ['shown', 1.5]);
    assert.equal(z.probes.length, 6);
    assert.deepEqual(z.probes.find((p) => p.label === 'Port1').high, 0.21);
    assert.deepEqual([z.applied.state, z.applied.detail], ['unavailable', 'no_verified_wetted_area']);
  });
  test('a period with nothing in it is missing, not zero; a zone with no meter says so', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]] }));
    const z = zoneOf((await s.viewer.get(path(s.farm, '?from=2026-09-01&to=2026-09-05'))).data);
    assert.deepEqual([z.delivered.state, z.delivered.reason, z.rain.reason], ['unavailable', 'no_data', 'no_data']);
    // With no period asked for, it opens on the newest records, not on an empty last 30 days.
    const opened = (await s.viewer.get(path(s.farm, ''))).data;
    assert.equal(zoneOf(opened).delivered.state, 'shown');
  });
  test('a failed meter reading keeps the total unknown, with what was readable as "at least"', async () => {
    const text = records(s.zone, { water: [[T0, 3, 6000]], reset: T0 + 2 * H });
    await upload(harness, s.manager, s.farm, text);
    const z = zoneOf((await s.viewer.get(path())).data);
    assert.equal(z.delivered.litres, null);
    assert.ok(z.delivered.at_least_litres > 0);
    assert.equal(z.delivered.unknown_intervals, 1);
    assert.match(z.delivered.nextCheck, /reset, a rollover/);
  });
  test('without the data agreement every zone says so', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]] }));
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.consent, r.reason, zoneOf(r).delivered.reason, zoneOf(r).probes], [false, 'no_consent', 'no_consent', []]);
    assert.ok(!JSON.stringify(r).includes('6000'));
  });
  test('without the data agreement the default period does not reveal the newest reading day', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]] }));
    const given = (await s.viewer.get(path(s.farm, ''))).data;
    assert.ok(given.period.to.startsWith('2026-07'), 'with the agreement it opens on the readings');
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = (await s.viewer.get(path(s.farm, ''))).data;
    assert.equal(r.reason, 'no_consent');
    assert.ok(!r.period.to.startsWith('2026-07'), `period ends today, not on the farm's newest reading (${r.period.to})`);
  });
  test('reading twice gives the same answer', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]] }));
    const a = (await s.viewer.get(path())).data; const b = (await s.viewer.get(path())).data;
    assert.deepEqual(a.zones, b.zones);
  });
  test('bad periods are refused', async () => {
    for (const [qy, e] of [['?from=x', 'invalid_from'], ['?to=2026-13-01', 'invalid_to'], ['?from=2026-08-01&to=2026-07-01', 'from_after_to'],
      ['?from=2025-01-01&to=2026-07-01', 'period_too_long'], ['?zone=1', 'unknown_parameter']]) {
      const r = await s.viewer.get(path(s.farm, qy));
      assert.deepEqual([r.status, r.json.error], [400, e], qy);
    }
  });
});

describe('the verified wetted area', () => {
  test('gives applied inches; changing it is for managers; clearing takes it away', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { water: [[T0, 3, 6000]] }));
    const put = await s.manager.put(wetted(), { area_m2: 600, method: 'Walked the wetted edge after a watering' });
    assert.equal(put.status, 200, put.text);
    assert.deepEqual([put.data.area_m2, put.data.method], [600, 'Walked the wetted edge after a watering']);
    const z = zoneOf((await s.viewer.get(path())).data);
    assert.deepEqual([z.applied.state, z.applied.mm], ['shown', 10]);
    assert.match(z.applied.observation, /0\.39 inches on average/);
    assert.equal(z.wetted_area.method, 'Walked the wetted edge after a watering');
    const again = await s.manager.put(wetted(), { area_m2: 600, method: 'Walked the wetted edge after a watering' });
    assert.equal(String(again.data.verified_at), String(put.data.verified_at), 'the same again changes nothing');
    assert.equal((await s.manager.del(wetted())).status, 200);
    assert.equal((await s.manager.del(wetted())).status, 200, 'twice is harmless');
    assert.equal(zoneOf((await s.viewer.get(path())).data).applied.detail, 'no_verified_wetted_area');
  });
  test('acres work too; bad areas and words are refused', async () => {
    const ok = await s.owner.put(wetted(), { area_acres: 0.1, method: 'tape' });
    assert.deepEqual([ok.status, ok.data.acres], [200, 0.1]);
    for (const [body, e] of [
      [{ method: 'tape' }, 'give_area_acres_or_area_m2'], [{ area_m2: 5, area_acres: 1, method: 'tape' }, 'give_area_acres_or_area_m2'],
      [{ area_m2: -1, method: 'tape' }, 'invalid_area'], [{ area_m2: '600', method: 'tape' }, 'invalid_area'], [{ area_m2: 0.5, method: 'tape' }, 'invalid_area'],
      [{ area_m2: 600 }, 'invalid_method'], [{ area_m2: 600, method: 'x' }, 'invalid_method'], [{ area_m2: 600, method: 'x'.repeat(201) }, 'invalid_method'],
      [{ area_acres: 10_000, method: 'tape' }, 'larger_than_zone'],
    ]) {
      const r = await s.manager.put(wetted(), body);
      assert.deepEqual([r.status, r.json.error], [400, e], JSON.stringify(body));
    }
    assert.equal((await s.manager.put(wetted(), [])).status, 400);
  });
  test('a zone of another farm, another customer or none is 404', async () => {
    for (const [z, f] of [[s.otherZone, s.farm], [s.rivalZone, s.farm], [randomUUID(), s.farm], [s.zone, s.rivalFarm]]) {
      assert.equal((await s.manager.put(wetted(z, f), { area_m2: 100, method: 'tape' })).status, 404);
      assert.equal((await s.manager.del(wetted(z, f))).status, 404);
    }
    assert.equal((await s.all('SELECT count(*)::int AS n FROM farm.water_wetted_area'))[0].n, 0);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route', async () => {
    await s.manager.put(wetted(), { area_m2: 600, method: 'tape' });
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.rival.put(wetted(), { area_m2: 100, method: 'tape' })).status, 404);
    assert.equal((await s.rival.del(wetted())).status, 404);
    assert.equal((await s.all('SELECT area_m2 FROM farm.water_wetted_area'))[0].area_m2, 600);
  });
  test('a viewer reads and cannot change anything', async () => {
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.viewer.put(wetted(), { area_m2: 600, method: 'tape' })).status, 403);
    assert.equal((await s.viewer.del(wetted())).status, 403);
  });
  test('a customer never sees reference or simulated readings; a demo account does', async () => {
    const [{ id }] = await s.all(`INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode, origin) VALUES ($1, $2, $3, 'Sim meter', 'meter_litres', 'interval', 'simulated') RETURNING id`, [s.manager.tenant, s.farm, s.zone]);
    await harness.db.query(`INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, value, observed_at, local_day, quality_ok, origin)
      VALUES ($1, $2, $3, $4, 'meter_litres', 999, '2026-07-10T06:00:00Z', '2026-07-10', true, 'simulated')`, [s.manager.tenant, s.farm, s.zone, id]);
    const customer = zoneOf((await s.viewer.get(path())).data);
    assert.deepEqual([customer.delivered.reason, customer.origins], ['no_instrument', []]);
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const demo = zoneOf((await s.viewer.get(path())).data);
    assert.deepEqual([demo.delivered.litres, demo.origins], [999, ['simulated']]);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: refused', async () => {
    for (const st of ['planned', 'retired']) {
      await state(harness, st, [CAP]);
      assert.deepEqual([(await s.viewer.get(path())).status, (await s.manager.put(wetted(), { area_m2: 600, method: 'tape' })).status, (await s.manager.del(wetted())).status], [403, 403, 403], st);
    }
  });
  test('paused: readable; nothing changes', async () => {
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.manager.put(wetted(), { area_m2: 600, method: 'tape' })).status, 403);
  });
  test('farm instruments switched off refuses it', async () => {
    await state(harness, 'planned', ['farm-instruments']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /never zero/);
    assert.match(fresh.limits_text, /does not say whether water was lost, wasted/);
  });
});
