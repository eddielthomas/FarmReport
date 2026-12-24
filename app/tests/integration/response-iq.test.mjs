// response-iq: probe response per watering and depth, controls beside them, tallies.
// Made-up data only.
//   node scripts/dev/test.mjs --features farm-instruments,response-iq tests/integration/response-iq.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { records, riseFrom, H } = await import('../fixtures/farm-instruments-data.mjs');
const { setup, switchOn, state, agree, clean, upload, importedWindow } = await import('../fixtures/farm-instruments-setup.mjs');

const CAP = 'response-iq';
const NEEDED = ['farm-consent', 'farm-instruments', CAP];
const T0 = Date.UTC(2026, 6, 10, 6);
const T1 = Date.UTC(2026, 6, 13, 6);
let s; let fresh;
const path = (f = s.farm, qy = '') => `/farm/farms/${f}/response-iq${qy}`;
// Two waterings: the first wets 30 cm (ports 1, 3) and 60 cm (port 2 only); the second wets nothing.
const twoWaterings = () => records(s.zone, {
  days: 9, water: [[T0, 3, 6000], [T1, 3, 5000]],
  rise: (port, t) => (t > T0 + H && t < T0 + 30 * H && [1, 3, 2].includes(port) ? 0.01 : 0),
});

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  await agree(harness, s.farm, s.manager.tenant);
});

describe('responses', () => {
  test('each watering, depth by depth, with the kit\'s two rules; controls beside them', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    const r = await s.viewer.get(path());
    assert.equal(r.status, 200, r.text);
    const events = r.data.windows.filter((w) => w.kind === 'event');
    assert.deepEqual(events.map((e) => [e.day, e.litres, e.rain_state, e.zone_name]), [['2026-07-13', 5000, 'dry', 'Center Pivot A'], ['2026-07-10', 6000, 'dry', 'Center Pivot A']]);
    const [second, first] = events;
    assert.deepEqual(first.depths.map((d) => [d.depth_cm, d.band, d.majority.state, d.majority.responds, d.majority.hits]), [[30, 'shallow', 'shown', true, 2], [60, 'deep', 'shown', false, 1]]);
    assert.deepEqual(second.depths.map((d) => d.majority.responds), [false, false]);
    assert.match(second.depths[0].majority.nextCheck, /where the probes sit/);
    assert.equal(first.depths[0].pre_post.state, 'shown');
    const controls = r.data.windows.filter((w) => w.kind === 'control');
    assert.ok(controls.length >= 1);
    assert.ok(events.every((e) => e.nearest_control === null || controls.some((c) => c.id === e.nearest_control.id)));
    const shallow = r.data.tallies.find((t) => t.depth_cm === 30);
    assert.deepEqual(shallow.events, { responded: 1, judged: 2 });
    assert.equal(shallow.controls.rose, 0);
    assert.deepEqual([r.data.threshold, r.data.provisional], [0.003, true]);
    assert.doesNotMatch(JSON.stringify(r.data), /wasted|leak|saving|yield/i);
  });
  test('rain around a watering keeps it out of the tallies; failed probe readings stay missing', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, {
      days: 5, water: [[T0, 3, 6000]], rain: (t) => (t === T0 + 5 * H ? 3 : 0),
      rise: riseFrom(T0 + H, [1, 3]), blankProbe: (port, t) => port === 5 && t > T0,
    }));
    const r = (await s.viewer.get(path())).data;
    const ev = r.windows.find((w) => w.kind === 'event');
    assert.deepEqual([ev.rain_state, ev.rain_mm], ['rain', 3]);
    const shallow = ev.depths.find((d) => d.depth_cm === 30);
    assert.deepEqual([shallow.majority.state, shallow.majority.detail], ['unavailable', 'probe_reading_missing']);
    assert.equal(shallow.probes.find((p) => p.label === 'Port5').rise, null);
    assert.ok(!r.tallies.some((t) => t.events.judged > 0));
  });
  test('one zone only; a zone that is not this farm\'s is 404; bad input refused', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    const r = (await s.viewer.get(path(s.farm, `?zone_id=${s.zone}`))).data;
    assert.ok(r.windows.length > 0 && r.windows.every((w) => w.zone_id === s.zone));
    for (const z of [s.otherZone, s.rivalZone, randomUUID()]) assert.equal((await s.viewer.get(path(s.farm, `?zone_id=${z}`))).status, 404);
    for (const qy of ['?zone_id=north', '?zone=1']) assert.equal((await s.viewer.get(path(s.farm, qy))).status, 400, qy);
  });
  test('nothing brought in: missing, not zero; reading twice gives the same', async () => {
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.state, r.reason, r.windows, r.tallies], ['unavailable', 'no_data', [], []]);
    await upload(harness, s.manager, s.farm, twoWaterings());
    assert.deepEqual((await s.viewer.get(path())).data, (await s.viewer.get(path())).data);
  });
  test('without the data agreement: unavailable, and nothing of the farm\'s own is shown', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.consent, r.state, r.reason, r.windows], [false, 'unavailable', 'no_consent', []]);
  });
});

describe('reference and simulated windows', () => {
  test('a customer never sees them; a demo account sees them, labelled, even before its own agreement', async () => {
    await importedWindow(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'public_reference' });
    await importedWindow(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'simulated', day: '2026-08-30' });
    const customer = (await s.viewer.get(path())).data;
    assert.deepEqual(customer.windows, []);
    await harness.db.query('DELETE FROM farm.farm_consent');
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const demo = (await s.viewer.get(path())).data;
    assert.deepEqual(demo.windows.map((w) => [w.origin, w.derived_from]).sort(), [['public_reference', 'imported'], ['simulated', 'imported']]);
    const ref = demo.windows.find((w) => w.origin === 'public_reference');
    assert.deepEqual(ref.depths.map((d) => [d.depth_cm, d.majority.responds, d.pre_post.state]), [[30, false, 'unavailable'], [60, false, 'unavailable']],
      'the kit\'s 7 September case: no majority rise; imported windows carry no pre/post difference');
  });
});

describe('who may do what', () => {
  test('another customer gets 404; a viewer reads', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.manager.get(path(s.rivalFarm))).status, 404);
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.viewer.post(path(), {})).status, 404, 'there is nothing to change');
  });
  test('off refuses, paused reads, farm instruments off refuses', async () => {
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    await state(harness, 'on', [CAP]);
    await state(harness, 'planned', ['farm-instruments']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /provisional/);
    assert.match(fresh.limits_text, /does not show that water was lost/);
  });
});
