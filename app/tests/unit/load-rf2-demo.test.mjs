// The RF2 demo loader's pure parts: where it may write, and how it reads the two kit files.
// Every row here is made up in the files' formats; the real files are not copied in.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { rf2DemoGuard, readGallipoli, readPivot, pivotEstimates, DEMO_DATABASE, PORTS } from '../../scripts/demo/load-rf2-demo.mjs';

const ON = { DEMO_PORTFOLIO: '1' };
const G_HEAD = 'day,cls,t0,rain_mm,supply_l,day_volume_l,Port1,Port3,Port5,Port2,Port4,Port6,Port1_onset_h,Port3_onset_h,Port5_onset_h,Port2_onset_h,Port4_onset_h,Port6_onset_h';
const gRow = (day, cls, litres, ports = [0.01, 0.01, 0, 0, 0, 0], t = '07:15:00') => `${day},${cls},${day} ${t},0.0,${litres},${litres},${ports.join(',')},1.5,,,,,`;
const P_HEAD = 'tenant,farm,zone,origin,day,optical_ok,ndvi,peer_ndvi,lst_c,peer_c,thermal_ok,rho25_ohmm,calibration,electrical_ok,rho_min,rho_max,intercept,slope,litres,rain_mm,theta_pre,theta_post,probe_ok,los_mm,sigma_mm,reference_ok,matched';
const pRow = (o = {}) => {
  const r = { tenant: 'lab', farm: 'Test pivot', zone: 'North', origin: 'synthetic', day: '2030-01-02', optical_ok: 1, ndvi: 0.5, peer_ndvi: 0.6, lst_c: 20, peer_c: 18,
    thermal_ok: 1, rho25_ohmm: 50, calibration: 'made-up', electrical_ok: 1, rho_min: 10, rho_max: 100, intercept: 0.5, slope: -0.05, litres: 1000, rain_mm: 0,
    theta_pre: 0.2, theta_post: 0.25, probe_ok: 1, los_mm: 2, sigma_mm: 1, reference_ok: 1, matched: 1, ...o };
  return P_HEAD.split(',').map((k) => r[k]).join(',');
};

describe('where it may write', () => {
  test('needs DEMO_PORTFOLIO=1', () => {
    assert.throws(() => rf2DemoGuard({}, DEMO_DATABASE), /demo switch is off/);
    assert.throws(() => rf2DemoGuard({ DEMO_PORTFOLIO: '0' }, DEMO_DATABASE), /demo switch is off/);
  });
  test('only farm_demo_test, unless the tests run it on a *_test database', () => {
    assert.equal(rf2DemoGuard(ON, 'farm_demo_test'), 'farm_demo_test');
    for (const name of ['farm', 'rwr', 'farm_demo', 'farm_s1_test', 'postgres', '', undefined]) assert.throws(() => rf2DemoGuard(ON, name), /refusing/, String(name));
    assert.equal(rf2DemoGuard(ON, 'farm_s1_test', { byTests: true }), 'farm_s1_test');
    for (const name of ['farm', 'rwr', 'farm_test_x', 'x;drop']) assert.throws(() => rf2DemoGuard(ON, name, { byTests: true }), /refusing/, name);
    assert.throws(() => rf2DemoGuard({}, 'farm_s1_test', { byTests: true }), /demo switch/);
  });
});

describe('the Gallipoli format', () => {
  test('reads windows and the six ports at their depths: odd 30 cm, even 60 cm', () => {
    const w = readGallipoli([G_HEAD, gRow('2030-05-01', 'event', 5000), gRow('2030-05-03', 'control', 0, [0, 0, 0, 0, 0, 0], '08:00:00')].join('\n'));
    assert.equal(w.length, 2);
    assert.deepEqual(PORTS.map(([p, d]) => `${p}:${d}`), ['Port1:30', 'Port3:30', 'Port5:30', 'Port2:60', 'Port4:60', 'Port6:60']);
    assert.deepEqual(w[0].probes.map((p) => [p.label, p.depth_cm, p.rise, p.onset_h]).slice(0, 2), [['Port1', 30, 0.01, 1.5], ['Port3', 30, 0.01, null]]);
    assert.deepEqual([w[0].kind, w[0].litres, w[1].kind, w[1].litres], ['event', 5000, 'control', 0]);
  });
  test('the kit\'s checks refuse the file', () => {
    const bad = (rows, re) => assert.throws(() => readGallipoli([G_HEAD, ...rows].join('\n')), re);
    bad([gRow('2030-05-01', 'event', 5000), gRow('2030-05-01', 'event', 5000)], /not a new ISO date/);
    bad([gRow('2030-05-01', 'event', 1500)], /outside the kit's selection/);
    bad([gRow('2030-05-01', 'control', 10)], /outside the kit's selection/);
    bad([gRow('2030-05-01', 'event', 5000).replace(',0.0,5000', ',2.0,5000')], /rain-free/);
    bad([gRow('2030-05-01', 'event', 5000, [2, 0, 0, 0, 0, 0])], /from -1 to 1/);
    bad([gRow('2030-05-01', 'event', 5000, ['', 0, 0, 0, 0, 0])], /empty/);
    bad([gRow('2030-02-30', 'event', 5000)], /ISO date/);
    assert.throws(() => readGallipoli('day,cls\n2030-05-01,event'), /header lacks/);
  });
});

describe('the Pivot 07 format', () => {
  test('only rows marked synthetic', () => {
    assert.equal(readPivot([P_HEAD, pRow()].join('\n')).length, 1);
    assert.throws(() => readPivot([P_HEAD, pRow({ origin: 'observed' })].join('\n')), /synthetic/);
    assert.throws(() => readPivot([P_HEAD, pRow(), pRow()].join('\n')), /second row/);
  });
  test('the example\'s estimates follow the kit; anything not accepted stays empty with a reason', () => {
    const [r] = readPivot([P_HEAD, pRow()].join('\n'));
    const e = pivotEstimates(r);
    assert.equal(e.thermal_contrast_k.value, 2);
    assert.equal(e.moisture_theta.value, Math.round((0.5 - 0.05 * Math.log(50)) * 1e6) / 1e6);
    assert.deepEqual([e.los_mm.value, e.los_mm.uncertainty], [2, 1]);
    const [out] = readPivot([P_HEAD, pRow({ rho25_ohmm: 500 })].join('\n'));
    assert.deepEqual(pivotEstimates(out).moisture_theta, { value: null, uncertainty: null, null_reason: 'OUTSIDE_CALIBRATION_DOMAIN' });
    const [cold] = readPivot([P_HEAD, pRow({ thermal_ok: 0, reference_ok: 0, calibration: '' })].join('\n'));
    const c = pivotEstimates(cold);
    assert.deepEqual([c.thermal_contrast_k.value, c.thermal_contrast_k.null_reason, c.los_mm.null_reason, c.moisture_theta.null_reason],
      [null, 'THERMAL_NOT_ACCEPTED', 'REFERENCE_NOT_ACCEPTED', 'NO_CALIBRATION']);
    const [blank] = readPivot([P_HEAD, pRow({ theta_post: '' })].join('\n'));
    assert.equal(blank.theta_post, null, 'a blank cell stays empty, never 0');
  });
});
