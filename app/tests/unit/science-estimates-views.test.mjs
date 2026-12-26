// ThermalIQ, ElectricalIQ and GroundIQ: what one zone may show. Made-up numbers only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as thermal from '../../api/v1/farm/features/thermal-iq/rules.mjs';
import * as electrical from '../../api/v1/farm/features/electrical-iq/rules.mjs';
import * as ground from '../../api/v1/farm/features/ground-iq/rules.mjs';

const row = (over = {}) => ({
  value: 1, uncertainty: 0.5, null_reason: null, maturity: 'QUALIFIED', origin: 'observed',
  contract_version: '1.0.0', observed_at: null, local_day: '2026-12-01', ...over,
});
const BANNED = /\b(leak|leaking|waste|wasted|saving|savings|yield|safe|unsafe|safety finding is|caused|because)\b/i;

for (const [name, m] of [['thermal', thermal], ['electrical', electrical], ['ground', ground]]) {
  describe(`${name}: what is not shown`, () => {
    test('no row: no usable reading', () => {
      const v = m.zoneView(undefined);
      assert.deepEqual([v.state, v.reason, v.origin], ['unavailable', 'no_data', null]);
    });
    test('a missing value keeps its reason code and is never zero', () => {
      const v = m.zoneView(row({ value: null, null_reason: 'SOMETHING_NEW' }));
      assert.deepEqual([v.state, v.reason, v.code], ['unavailable', 'no_data', 'SOMETHING_NEW']);
      assert.ok(!('observation' in v));
      for (const k of ['contrast_k', 'theta', 'los_mm']) assert.equal(v[k], undefined);
    });
    test('anything not QUALIFIED is "not yet checked"', () => {
      for (const maturity of ['DEVELOPMENT_UNVALIDATED', 'RESEARCH_PREVIEW', 'qualified', null]) {
        const v = m.zoneView(row({ maturity }));
        assert.deepEqual([v.state, v.reason], ['unavailable', 'not_qualified'], String(maturity));
      }
    });
    test('QUALIFIED without an uncertainty is not shown', () => {
      for (const uncertainty of [null, 0, -1]) {
        const v = m.zoneView(row({ uncertainty }));
        assert.deepEqual([v.state, v.reason, v.missing], ['unavailable', 'not_qualified', 'uncertainty']);
      }
    });
    test('a qualified value is a finding with the full frame, labelled provisional, and its origin', () => {
      const v = m.zoneView(row({ value: name === 'electrical' ? 0.25 : 1, origin: 'simulated' }));
      assert.equal(v.state, 'shown');
      for (const k of ['observation', 'inference', 'alternatives', 'observedAt', 'ageDays', 'support', 'nextCheck', 'provisional', 'source']) assert.ok(k in v, k);
      assert.equal(v.provisional, true);
      assert.equal(v.origin, 'simulated');
      assert.ok(v.alternatives.length >= 2);
      assert.equal(v.observedAt, '2026-12-01');
      assert.ok(!BANNED.test(`${v.observation} ${v.inference} ${v.nextCheck ?? ''}`), `${v.observation} ${v.inference}`);
    });
  });
}

describe('thermal', () => {
  test('the review mark is +2 K, provisional', () => {
    assert.equal(thermal.REVIEW_K, 2);
    assert.match(thermal.CAVEAT, /provisional/);
    assert.equal(thermal.zoneView(row({ value: 1.99 })).review, false);
    const at = thermal.zoneView(row({ value: 2, uncertainty: 0.5 }));
    assert.equal(at.review, true);
    assert.match(at.inference, /within its uncertainty/);
    const clear = thermal.zoneView(row({ value: 3, uncertainty: 0.5 }));
    assert.equal(clear.review, true);
    assert.doesNotMatch(clear.inference, /within its uncertainty/);
    assert.ok(clear.nextCheck);
    assert.equal(thermal.zoneView(row({ value: 1 })).nextCheck, null);
  });
  test('kelvin is shown as °F, the source number kept', () => {
    const v = thermal.zoneView(row({ value: 2.5, uncertainty: 0.5 }));
    assert.deepEqual([v.contrast_k, v.uncertainty_k, v.contrast_f, v.uncertainty_f], [2.5, 0.5, 4.5, 0.9]);
    assert.match(v.observation, /\+4\.5 °F \(\+2\.5 K\) warmer than matched neighbours/);
    assert.match(thermal.zoneView(row({ value: -1 })).observation, /cooler than/);
    assert.match(thermal.zoneView(row({ value: 0 })).observation, /0\.0 °F \(0\.0 K\) against/);
  });
  test('the experimenter\'s reason codes become plain reasons', () => {
    assert.equal(thermal.reasonFor('NO_VALIDATED_SATELLITE_THERMAL_AT_ZONE_SCALE'), 'not_qualified');
    assert.equal(thermal.reasonFor('NO_COMPARISON_GROUP'), 'no_reference');
    assert.equal(thermal.reasonFor('toString'), 'no_data');
    assert.equal(thermal.reasonFor(null), 'no_data');
  });
});

describe('electrical', () => {
  test('shows the delivered estimate in US units, no review mark', () => {
    const v = electrical.zoneView(row({ value: 0.25, uncertainty: 0.03 }));
    assert.equal(v.state, 'shown');
    assert.deepEqual([v.theta, v.uncertainty_theta, v.inches_per_foot, v.calibration], [0.25, 0.03, 3, null]);
    assert.match(v.observation, /25\.0% water by volume \(about 3\.0 inches of water per foot of soil\), give or take 3\.0%/);
    assert.match(v.support, /calibration range was not supplied/);
    assert.equal(v.review, undefined);
  });
  test('the calibration range is shown when given, and values outside it are not', () => {
    const cal = { min: 0.1, max: 0.4 };
    assert.match(electrical.zoneView(row({ value: 0.25 }), cal).support, /calibrated from 10\.0% to 40\.0%/);
    assert.deepEqual(electrical.zoneView(row({ value: 0.45 }), cal).outside, 'calibration');
    for (const value of [-0.01, 1.2]) assert.deepEqual(electrical.zoneView(row({ value })).outside, 'physical_range');
  });
  test('the reason codes in v1 today', () => {
    assert.equal(electrical.reasonFor('MOISTURE_BANDS_NOT_EXPORTED'), 'no_data');
    assert.equal(electrical.reasonFor('OUTSIDE_CALIBRATION_DOMAIN'), 'not_qualified');
  });
});

describe('ground', () => {
  test('the exploratory review mark is three times the uncertainty, either sign', () => {
    assert.equal(ground.REVIEW_SIGMA, 3);
    assert.equal(ground.zoneView(row({ value: 2.9, uncertainty: 1 })).review, false);
    assert.equal(ground.zoneView(row({ value: 3, uncertainty: 1 })).review, true);
    assert.equal(ground.zoneView(row({ value: -6, uncertainty: 2 })).review, true);
    assert.match(ground.zoneView(row({ value: -6, uncertainty: 2 })).inference, /Not a safety finding/);
  });
  test('millimetres are shown as inches, the source number kept', () => {
    const v = ground.zoneView(row({ value: 12.7, uncertainty: 2.54 }));
    assert.deepEqual([v.los_mm, v.sigma_mm, v.los_in, v.sigma_in], [12.7, 2.54, 0.5, 0.1]);
    assert.match(v.observation, /moved \+0\.50 inches \(\+12\.7 mm\) along the satellite's line of sight/);
    assert.match(ground.CAVEAT, /not a safety assessment/);
  });
});
