// irrigation-receipt: one receipt per watering, its next check, estimates and the summary. Made-up data.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { receipt, summary, estimate, nextCheck, bands, WATER_LOSS } = await import('../../api/v1/farm/features/irrigation-receipt/rules.mjs');

const probes = (shallow, deep) => [
  ...shallow.map((rise, i) => ({ probe_label: `S${i}`, depth_cm: 30, rise, onset_h: null, post_minus_pre: rise })),
  ...deep.map((rise, i) => ({ probe_label: `D${i}`, depth_cm: 60, rise, onset_h: null, post_minus_pre: rise })),
];
const w = (o = {}) => ({ id: 'w', zone_id: 'z', day: '2022-09-07', starts_at: '2022-09-07T06:00:00Z', rain_mm: 0, litres: 53_091, origin: 'observed', derived_from: 'readings', overlapped: false, ...o });

describe('a receipt', () => {
  test('delivered, rain, both depths, estimates unavailable, and water loss undetermined', () => {
    const r = receipt(w(), probes([0.002, -0.001, 0.0005], [0, 0, 0]), null);
    assert.deepEqual([r.delivered.state, r.delivered.litres, r.rain.state, r.shallow.responded, r.deep.responded], ['shown', 53091, 'dry', false, false]);
    assert.match(r.delivered.observation, /14,025 gallons/);
    assert.deepEqual([r.thermal.state, r.thermal.detail, r.electrical.state], ['unavailable', 'no_estimates_yet', 'unavailable']);
    assert.deepEqual(r.water_loss, WATER_LOSS);
    assert.equal(r.water_loss.state, 'undetermined');
    assert.match(r.next_check, /shallow probes sit/);
    assert.doesNotMatch(JSON.stringify(r).replace(WATER_LOSS.note, ''), /wasted|leak|saving|yield/i);
  });
  test('the next check follows what is known, first rule first', () => {
    const b = (s, d) => bands(probes(s, d));
    assert.match(nextCheck(w({ litres: null }), b([0.01, 0.01, 0.01], [])), /meter record/);
    assert.match(nextCheck(w({ rain_mm: null }), b([0.01, 0.01, 0.01], [])), /No rain record/);
    assert.match(nextCheck(w({ rain_mm: 3 }), b([0.01, 0.01, 0.01], [])), /Rain fell/);
    assert.match(nextCheck(w({ overlapped: true }), b([0.01, 0.01, 0.01], [])), /Another watering/);
    assert.match(nextCheck(w(), b([null, 0.01, 0.01], [])), /could not be judged/);
    assert.match(nextCheck(w(), b([0.01, 0.01, 0], [0, 0, 0])), /deep ones did not/);
    assert.equal(nextCheck(w(), b([0.01, 0.01, 0], [0.01, 0.01, 0])), 'Routine review.');
  });
  test('a meter gap leaves delivery unavailable, never zero', () => {
    const r = receipt(w({ litres: null }), probes([0.01, 0.01, 0.01], []), null);
    assert.deepEqual([r.delivered.state, r.delivered.detail], ['unavailable', 'meter_gap']);
  });
});

describe('estimates from the experimenter', () => {
  const row = (o) => ({ kind: 'thermal_contrast_k', value: 2, uncertainty: 0.5, maturity: 'QUALIFIED', null_reason: null, observed_at: '2022-09-07T10:00:00Z', contract_version: '1.0.0', ...o });
  test('only qualified ones are shown, in °F difference', () => {
    const e = estimate([row({})], 'thermal_contrast_k');
    assert.deepEqual([e.state, e.value, e.unit], ['shown', 2, 'K']);
    assert.match(e.observation, /\+3\.6 °F/);
    assert.equal(estimate([row({ maturity: 'RESEARCH_PREVIEW' })], 'thermal_contrast_k').reason, 'not_qualified');
    assert.equal(estimate([row({ value: null, null_reason: 'CLOUD' })], 'thermal_contrast_k').detail, 'CLOUD');
    assert.equal(estimate([], 'moisture_theta').reason, 'no_data');
    assert.equal(estimate(null, 'moisture_theta').detail, 'no_estimates_yet');
    assert.match(estimate([row({ kind: 'moisture_theta', value: 0.31 })], 'moisture_theta').observation, /31 percent by volume/);
  });
});

describe('the summary', () => {
  test('litres on rain-free waterings and on those with no shallow response; gaps counted apart', () => {
    const rs = [
      receipt(w({ litres: 50_000 }), probes([0, 0, 0], []), null),
      receipt(w({ litres: 30_000 }), probes([0.01, 0.01, 0], []), null),
      receipt(w({ litres: null }), probes([0, 0, 0], []), null),
      receipt(w({ litres: 9_000, rain_mm: 4 }), probes([0, 0, 0], []), null),
    ];
    const s = summary(rs);
    assert.deepEqual([s.waterings, s.rain_free, s.meter_gaps, s.rain_free_litres, s.to_review, s.to_review_litres], [4, 3, 1, 80_000, 1, 50_000]);
    assert.equal(s.water_loss.state, 'undetermined');
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and every handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/irrigation-receipt/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    for (const r of mod.ROUTES) {
      let status = null;
      await r.handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (s) => { status = s; }, end: () => {} }, {});
      assert.equal(status, 404, r.path);
    }
  });
});
