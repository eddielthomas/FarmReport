// The leaf and soil chemistry screen's rules: always a prompt to test, never a measurement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCTS, checkValue, toRows } from '../../api/v1/farm/features/_sat/contract.mjs';
import { itemView, zoneView, hintOf, CAVEAT, TESTS, MEASUREMENTS } from '../../api/v1/farm/features/scan-hyperspectral/rules.mjs';

const H = 'scan.hyperspectral';
const prop = (over = {}) => ({
  zoneRef: 'z1', day: '2026-12-10', acquiredAt: '2026-12-10T10:00:00Z', measurement: 'leaf_nitrogen_hint', value: -1.6, unit: 'relative_z',
  uncertainty: 0.4, nativeResolutionM: 30, pixels: 60, minPixels: 20, sensor: 'enmap-hsi', qualification: 'T1_L', origin: 'observed', ...over,
});
const row = (measurement, value, detail = {}) => ({ zone_id: 'z1', measurement, value, acquired_at: new Date(Date.now() - 5 * 86_400_000).toISOString(),
  props: { uncertainty: 0.4, qualification: 'T1_L', sensor: 'enmap-hsi', native_resolution_m: 30, origin: 'observed', scan: H, ...detail } });
const numbersIn = (o) => Object.entries(o).filter(([k, v]) => typeof v === 'number' && !['ageDays', 'resolution_m'].includes(k));

test('an absolute chemistry unit is refused outright: only a relative index is accepted', () => {
  for (const unit of ['%', 'ppm', 'mg/kg', 'g/kg', 'PPM', 'kg/ha']) assert.equal(checkValue(prop({ unit }), H, 'z1').withheld, 'absolute_chemistry_refused', unit);
  assert.equal(checkValue(prop({ unit: 'index' }), H, 'z1').withheld, 'wrong_unit');
  assert.equal(checkValue(prop({ measurement: 'soil_nitrate_ppm' }), H, 'z1').withheld, 'unknown_measurement');
  assert.ok(checkValue(prop(), H, 'z1').value);
  assert.deepEqual(MEASUREMENTS, Object.keys(PRODUCTS[H].measurements));
});

test('the hint needs the difference to be larger than its uncertainty; the mark is provisional', () => {
  assert.equal(hintOf(1.5, 0.4), 'higher');
  assert.equal(hintOf(-1.5, 0.4), 'lower');
  assert.equal(hintOf(0.8, 0.1), 'no_clear_difference');
  assert.equal(hintOf(1.2, 1.5), 'no_clear_difference');
});

test('a hint never carries the number, a unit or an amount, and always names the lab test', () => {
  for (const m of MEASUREMENTS) {
    const i = itemView(row(m, 2.2));
    assert.equal(i.kind, 'prompt_to_test');
    assert.deepEqual(numbersIn(i), [], m);
    assert.ok(!('value' in i));
    assert.ok(!/\d/.test(i.words), i.words);
    assert.ok(!/\b(measured|result|ppm|percent|mg)\b|%/i.test(i.words), i.words);
    assert.equal(i.test, m === 'leaf_nitrogen_hint' ? TESTS.leaf : TESTS.soil);
    assert.match(i.test, /lab/);
  }
  assert.match(itemView(row('leaf_nitrogen_hint', -1.6)).words, /may be lower than the rest of your farm/);
  assert.match(itemView(row('soil_clay_hint', 0.2)).words, /not an all-clear/);
  assert.match(CAVEAT, /prompt to test, not a soil or tissue result/);
});

test('below T1 even the hint is withheld: only "Not yet qualified"', () => {
  const z = zoneView({ id: 'z1', name: 'West' }, new Map([['leaf_nitrogen_hint', row('leaf_nitrogen_hint', -3, { qualification: 'UNQUALIFIED' })]]));
  assert.equal(z.state, 'not_qualified'); assert.equal(z.label, 'Not yet qualified');
  assert.equal(z.items[0].hint, undefined);
  assert.equal(z.items[0].words, 'Not yet checked well enough to show.');
});

test('missing stays missing: no readings is no_data, and a null value is withheld', () => {
  assert.equal(zoneView({ id: 'z1', name: 'West' }, new Map()).reason, 'no_data');
  const rows = toRows({ schema: 'farm.signal.v1', contract: PRODUCTS[H].contract, complete: true, features: [{ properties: prop({ value: null }) }] },
    { start: '2026-12-01', end: '2026-12-28', zones: [{ id: 'z1' }] }, H);
  assert.deepEqual(rows, [{ type: 'withheld', zone_id: 'z1', date: '2026-12-10', reason: 'missing' }]);
});
