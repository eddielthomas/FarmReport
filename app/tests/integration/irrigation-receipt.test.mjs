// irrigation-receipt: one receipt per watering, the summary, and qualified estimates only.
// Made-up data only. Run with package D's estimates table so both paths are seen:
//   node scripts/dev/test.mjs --features farm-instruments,irrigation-receipt,science-estimates tests/integration/irrigation-receipt.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { records, H } = await import('../fixtures/farm-instruments-data.mjs');
const { setup, switchOn, state, agree, clean, upload, importedWindow } = await import('../fixtures/farm-instruments-setup.mjs');

const CAP = 'irrigation-receipt';
const NEEDED = ['farm-consent', 'farm-instruments', 'water-iq', 'response-iq', CAP];
const T0 = Date.UTC(2026, 6, 10, 6);
const T1 = Date.UTC(2026, 6, 13, 6);
let s; let fresh; let science;
const path = (f = s.farm) => `/farm/farms/${f}/irrigation-receipt`;
const twoWaterings = () => records(s.zone, {
  days: 9, water: [[T0, 3, 6000], [T1, 3, 5000]],
  rise: (port, t) => (t > T0 + H && t < T0 + 30 * H && [1, 3].includes(port) ? 0.01 : 0),
});
const estimate = (o) => harness.db.query(
  `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, observed_at, local_day, maturity, contract_version, source_digest, origin)
   VALUES ($1, $2, $3, $4, $5, 0.4, $6::date + time '10:00', $6::date, $7, '1.0.0', encode(sha256(convert_to($9, 'UTF8')), 'hex'), $8)`,
  [s.manager.tenant, s.farm, s.zone, o.kind, o.value, o.day, o.maturity, o.origin ?? 'observed', JSON.stringify(o)]);

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [{ science }] = await s.all(`SELECT to_regclass('farm.science_estimate') IS NOT NULL AS science`);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  if (science) await harness.db.query('DELETE FROM farm.science_estimate');
  await agree(harness, s.farm, s.manager.tenant);
});

describe('receipts', () => {
  test('one per watering, newest first, with water loss undetermined and never "wasted"', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    const r = await s.viewer.get(path());
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.data.receipts.map((x) => [x.day, x.delivered.litres, x.rain.state, x.shallow.responded, x.deep.responded]),
      [['2026-07-13', 5000, 'dry', false, false], ['2026-07-10', 6000, 'dry', true, false]]);
    const [second, first] = r.data.receipts;
    assert.match(second.next_check, /shallow probes sit/);
    assert.match(first.next_check, /deep ones did not/);
    for (const x of r.data.receipts) assert.equal(x.water_loss.state, 'undetermined');
    assert.deepEqual([r.data.summary.rain_free, r.data.summary.rain_free_litres, r.data.summary.to_review, r.data.summary.to_review_litres], [2, 11000, 1, 5000]);
    const words = JSON.stringify(r.data).replaceAll(r.data.water_loss.note, '');
    assert.doesNotMatch(words, /wasted|leak|saving|yield/i);
    const one = await s.viewer.get(`${path()}/${first.id}`);
    assert.deepEqual([one.status, one.data.id, one.data.delivered.litres], [200, first.id, 6000]);
  });
  test('heat and soil-electrical: unavailable unless the experimenter qualified them', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    let first = (await s.viewer.get(path())).data.receipts.find((x) => x.day === '2026-07-10');
    if (!science) {
      assert.deepEqual([first.thermal.state, first.thermal.detail, first.electrical.state], ['unavailable', 'no_estimates_yet', 'unavailable']);
      return;
    }
    assert.deepEqual([first.thermal.reason, first.electrical.reason], ['no_data', 'no_data']);
    await estimate({ kind: 'thermal_contrast_k', value: 2.5, day: '2026-07-10', maturity: 'QUALIFIED' });
    await estimate({ kind: 'moisture_theta', value: 0.3, day: '2026-07-10', maturity: 'RESEARCH_PREVIEW' });
    await estimate({ kind: 'moisture_theta', value: 0.9, day: '2026-07-10', maturity: 'QUALIFIED', origin: 'simulated' });
    first = (await s.viewer.get(path())).data.receipts.find((x) => x.day === '2026-07-10');
    assert.deepEqual([first.thermal.state, first.thermal.value], ['shown', 2.5]);
    assert.match(first.thermal.observation, /\+4\.5 °F/);
    assert.deepEqual([first.electrical.state, first.electrical.reason], ['unavailable', 'not_qualified'], 'a simulated qualified row is not shown to a customer');
  });
  test('a meter gap leaves delivery unavailable and out of the summary sum', async () => {
    await upload(harness, s.manager, s.farm, records(s.zone, { days: 5, water: [[T0, 3, 6000]], reset: T0 + 2 * H }));
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.receipts[0].delivered.state, r.receipts[0].delivered.detail], ['unavailable', 'meter_gap']);
    assert.match(r.receipts[0].next_check, /meter record/);
    assert.deepEqual([r.summary.meter_gaps, r.summary.rain_free_litres], [1, null]);
  });
  test('nothing brought in: missing, not zero', async () => {
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.state, r.reason, r.receipts, r.summary], ['unavailable', 'no_data', [], null]);
  });
  test('a control period, another farm\'s watering or a made-up id is 404', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    const [control] = await s.all(`SELECT id FROM farm.irrigation_window WHERE kind = 'control' LIMIT 1`);
    assert.equal((await s.viewer.get(`${path()}/${control.id}`)).status, 404);
    assert.equal((await s.viewer.get(`${path()}/${randomUUID()}`)).status, 404);
    const [ev] = await s.all(`SELECT id FROM farm.irrigation_window WHERE kind = 'event' LIMIT 1`);
    assert.equal((await s.viewer.get(`${path(s.otherFarm)}/${ev.id}`)).status, 404);
  });
  test('without the data agreement: unavailable', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = (await s.viewer.get(path())).data;
    assert.deepEqual([r.consent, r.reason, r.receipts], [false, 'no_consent', []]);
    const [ev] = await s.all(`SELECT id FROM farm.irrigation_window WHERE kind = 'event' LIMIT 1`);
    assert.equal((await s.viewer.get(`${path()}/${ev.id}`)).status, 404);
  });
  test('reading twice gives the same', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    assert.deepEqual((await s.viewer.get(path())).data, (await s.viewer.get(path())).data);
  });
});

describe('reference and simulated waterings', () => {
  test('a customer never sees them; a demo account sees the Gallipoli-style case', async () => {
    const id = await importedWindow(harness, { tenant: s.manager.tenant, farm: s.farm, zone: s.zone, origin: 'public_reference' });
    assert.deepEqual((await s.viewer.get(path())).data.receipts, []);
    assert.equal((await s.viewer.get(`${path()}/${id}`)).status, 404);
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const r = (await s.viewer.get(`${path()}/${id}`)).data;
    assert.deepEqual([r.origin, r.delivered.litres, r.shallow.responded, r.deep.responded, r.water_loss.state], ['public_reference', 53091, false, false, 'undetermined']);
    assert.match(r.delivered.observation, /14,025 gallons/);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route', async () => {
    await upload(harness, s.manager, s.farm, twoWaterings());
    const [ev] = await s.all(`SELECT id FROM farm.irrigation_window WHERE kind = 'event' LIMIT 1`);
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.rival.get(`${path()}/${ev.id}`)).status, 404);
    assert.equal((await s.rival.get(`${path(s.rivalFarm)}/${ev.id}`)).status, 404);
  });
  test('a viewer reads; there is nothing to change', async () => {
    assert.equal((await s.viewer.get(path())).status, 200);
    assert.equal((await s.manager.post(path(), {})).status, 404);
  });
  test('off refuses, paused reads, what it depends on off refuses', async () => {
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    await state(harness, 'on', [CAP]);
    await state(harness, 'retired', ['response-iq']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /undetermined/);
    assert.match(fresh.limits_text, /never says water was wasted/);
  });
});
