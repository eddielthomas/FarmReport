// Sensor disagreement rules: matching, the provisional 0.05 mark, raw values kept,
// missing stays missing. Every number here is made up.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });   // never connected
const { compare, pairProblem, DIFF, NEXT_CHECK, inchesPerFoot } = await import('../../api/v1/farm/features/sensor-disagreement/rules.mjs');

const pair = { probe_label: 'P1', probe_depth_cm: 30, estimate_depth_cm: 30, support_note: 'Probe inside the survey footprint' };
const est = (o = {}) => ({ value: 0.2445, uncertainty: 0.02, null_reason: null, maturity: 'QUALIFIED', origin: 'observed',
  observed_at: '2026-08-30T21:00:00.000Z', local_day: '2026-08-30', contract_version: '1.0.0', ...o });
const rd = (o = {}) => ({ value: 0.171, observed_at: '2026-08-30T20:00:00.000Z', origin: 'observed', ...o });

describe('matching', () => {
  test('no pair, or a probe at another depth, is not compared', () => {
    assert.deepEqual([pairProblem(null).reason, pairProblem(null).detail], ['no_reference', 'no_pair']);
    const p = compare(est(), rd(), { ...pair, probe_depth_cm: 60 });
    assert.deepEqual([p.state, p.reason, p.detail], ['unavailable', 'no_reference', 'depth_not_matched']);
    assert.equal(pairProblem({ ...pair, probe_depth_cm: null }).detail, 'depth_not_matched');
  });
  test('a simulated estimate is never set against an observed probe', () => {
    const p = compare(est({ origin: 'simulated' }), rd(), pair);
    assert.deepEqual([p.reason, p.detail], ['no_reference', 'origins_differ']);
  });
  test('only a QUALIFIED estimate with a value, a day and a time is compared', () => {
    assert.equal(compare(est({ maturity: 'DEVELOPMENT_UNVALIDATED' }), rd(), pair).reason, 'not_qualified');
    assert.equal(compare(est({ maturity: 'RESEARCH_PREVIEW' }), rd(), pair).reason, 'not_qualified');
    const missing = compare(est({ value: null, null_reason: 'MOISTURE_BANDS_NOT_EXPORTED' }), rd(), pair);
    assert.deepEqual([missing.reason, missing.detail, missing.code], ['no_data', 'estimate_missing', 'MOISTURE_BANDS_NOT_EXPORTED']);
    assert.equal(compare(est({ local_day: null }), rd(), pair).detail, 'no_estimate_day');
    assert.equal(compare(est({ observed_at: null }), rd(), pair).detail, 'no_estimate_time');
    assert.equal(compare(est(), null, pair).detail, 'no_probe_reading_that_day');
    assert.equal(compare(undefined, rd(), pair).detail, 'no_estimate');
    assert.equal(compare(est({ value: 1.4 }), rd(), pair).reason, 'not_qualified');
    assert.equal(compare(est(), rd({ value: -0.1 }), pair).detail, 'probe_out_of_range');
  });
  test('missing never becomes zero: unavailable answers carry no numbers', () => {
    const p = compare(est({ value: null }), rd(), pair);
    for (const k of ['estimate_theta', 'probe_theta', 'difference_theta', 'flagged']) assert.equal(p[k], undefined);
  });
});

describe('the provisional 0.05 mark', () => {
  test('the kit\'s Pivot 07 last day: 0.2445 against 0.171 is flagged, both raw values kept', () => {
    const p = compare(est(), rd(), pair);
    assert.equal(DIFF, 0.05);
    assert.deepEqual([p.state, p.flagged, p.provisional], ['shown', true, true]);
    assert.deepEqual([p.estimate_theta, p.probe_theta, p.difference_theta, p.difference_points], [0.2445, 0.171, 0.0735, 7.4]);
    assert.equal(p.nextCheck, NEXT_CHECK);
    assert.match(p.nextCheck, /drift/); assert.match(p.nextCheck, /depth/); assert.match(p.nextCheck, /salt/); assert.match(p.nextCheck, /installed/);
    assert.ok(p.alternatives.length >= 4);
    assert.equal(p.support.hours_apart, 1);
    assert.equal(p.support.estimate_uncertainty, 0.02);
    assert.deepEqual([p.estimate_inches_per_foot, p.probe_inches_per_foot], [inchesPerFoot(0.2445), 2.05]);
  });
  test('within 0.05, either way, is not flagged and asks for nothing', () => {
    const p = compare(est({ value: 0.24 }), rd({ value: 0.24 }), pair);
    assert.deepEqual([p.flagged, p.nextCheck, p.alternatives], [false, null, []]);
    assert.equal(compare(est({ value: 0.20 }), rd({ value: 0.25 }), pair).flagged, false, 'exactly 0.05 is not more than 0.05');
    assert.equal(compare(est({ value: 0.10 }), rd({ value: 0.2 }), pair).flagged, true, 'the estimate lower also counts');
  });
  test('no word of irrigation change, waste, savings, yield, leak or cause', () => {
    const p = compare(est(), rd(), pair);
    const words = JSON.stringify(p).toLowerCase();
    for (const w of ['change irrigation', 'irrigate', 'waste', 'saving', 'yield', 'leak', 'because']) assert.ok(!words.includes(w), w);
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and every handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/sensor-disagreement/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    assert.equal(mod.ROUTES.length, 3);
    for (const r of mod.ROUTES) {
      let status = null;
      await r.handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (s) => { status = s; }, end: () => {} }, {});
      assert.equal(status, 404, r.path);
    }
  });
});

test('a qualified estimate with no uncertainty is not shown, the same bar as ElectricalIQ', () => {
  const p = compare(est({ uncertainty: null }), rd(), pair);
  assert.equal(p.state, 'unavailable'); assert.equal(p.reason, 'not_qualified');
});
