// The draft gateway contract (features/_sat/contract.mjs), the gateway adapters and the
// water-use and heat rules. Pure: no database, no network.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCTS, TIERS, atLeastT1, enforceTier, gatewayStatus, toRows, checkValue, answerProblem, NOT_QUALIFIED, newestByZone,
} from '../../api/v1/farm/features/_sat/contract.mjs';
import { gatewayAdapter, thermalAdapter, hyperspectralAdapter } from '../../api/v1/farm/scans/gateway-adapters.mjs';
import { itemView, zoneView, CAVEAT } from '../../api/v1/farm/features/scan-thermal/rules.mjs';
import { adapterFor } from '../../api/v1/farm/scans/adapters.mjs';

const T = 'scan.thermal';
const job = { start: '2026-12-01', end: '2026-12-28', zones: [{ id: 'z1', geometry: null }, { id: 'z2', geometry: null }] };
const prop = (over = {}) => ({
  zoneRef: 'z1', day: '2026-12-20', acquiredAt: '2026-12-20T17:05:00Z', measurement: 'et_actual', value: 3.2, unit: 'mm/d',
  uncertainty: 0.6, uncertaintyKind: '1sigma', nativeResolutionM: 100, pixels: 40, minPixels: 9, sensor: 'landsat-9-tirs2',
  sceneId: 'LC09_X', cloudPct: 5, qualification: 'T1_L', origin: 'observed', contract: PRODUCTS[T].contract, ...over,
});
const answer = (props, over = {}) => ({ schema: 'farm.signal.v1', contract: PRODUCTS[T].contract, complete: true, type: 'FeatureCollection', features: props.map((p) => ({ type: 'Feature', geometry: null, properties: p })), ...over });
const row = (measurement, value, detail = {}) => ({ zone_id: 'z1', measurement, value, acquired_at: new Date(Date.now() - 2 * 86_400_000).toISOString(),
  props: { uncertainty: 0.5, qualification: 'T1_F', sensor: 'landsat-9-tirs2', native_resolution_m: 100, origin: 'observed', scan: T, ...detail } });

describe('availability', () => {
  test('not available while the gateway is unconfigured, or configured but the contract is not confirmed', () => {
    assert.deepEqual(gatewayStatus(T, {}), { available: false, reason: 'gateway_unconfigured' });
    assert.deepEqual(gatewayStatus(T, { ALPHAGEO_GATEWAY_ORIGIN: 'https://gw.example', ALPHAGEO_HARVEST_TOKEN: 'x' }), { available: false, reason: 'contract_unconfirmed' });
    assert.deepEqual(gatewayStatus(T, { ALPHAGEO_GATEWAY_ORIGIN: 'https://gw.example', ALPHAGEO_HARVEST_TOKEN: 'x', ALPHAGEO_SAT_CONTRACTS: 'farm.sat-thermal.v1' }), { available: false, reason: 'contract_unconfirmed' });
    assert.equal(gatewayStatus(T, { ALPHAGEO_GATEWAY_ORIGIN: 'https://gw.example', ALPHAGEO_HARVEST_TOKEN: 'x', ALPHAGEO_SAT_CONTRACTS: PRODUCTS[T].contract }).available, true);
    assert.equal(gatewayStatus('scan.optical', {}).available, false);
  });

  test('both adapters are registered in the plug and say "not available yet" here; reading does nothing', async () => {
    assert.equal(adapterFor(T), thermalAdapter);
    assert.equal(adapterFor('scan.hyperspectral'), hyperspectralAdapter);
    for (const a of [thermalAdapter, hyperspectralAdapter]) {
      assert.equal(a.available().ok, false);
      let rows = 0;
      await assert.rejects(a.read(job, () => { rows++; }), /not_available_yet/);
      assert.equal(rows, 0);
    }
  });

  test('even when told it is available, the default transport calls nothing: no endpoint is confirmed', async () => {
    const a = gatewayAdapter(T, { status: () => ({ available: true }) });
    const seen = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (...x) => { seen.push(x); throw new Error('no network in tests'); };
    try { await assert.rejects(a.read(job, () => {}), /not_available_yet/); } finally { globalThis.fetch = realFetch; }
    assert.equal(seen.length, 0);
  });
});

describe('the answer as a whole', () => {
  test('wrong schema, wrong contract, an incomplete answer or junk fail the run', () => {
    assert.equal(answerProblem(null, T), 'malformed');
    assert.equal(answerProblem([], T), 'malformed');
    assert.equal(answerProblem(answer([], { schema: 'farm.twin.v1' }), T), 'wrong_schema');
    assert.equal(answerProblem(answer([], { contract: 'farm.sat-thermal.v9' }), T), 'wrong_contract');
    assert.equal(answerProblem(answer([], { complete: false }), T), 'incomplete');
    assert.equal(answerProblem(answer([], { features: {} }), T), 'malformed');
    assert.throws(() => toRows(answer([], { complete: false }), job, T), /gateway_answer_incomplete/);
  });

  test('a reading for a zone that was not asked for fails the run, never lands on another zone', () => {
    assert.throws(() => toRows(answer([prop({ zoneRef: 'someone-else' })]), job, T), /unknown_zone/);
  });

  test('readings outside the asked dates are ignored', () => {
    assert.deepEqual(toRows(answer([prop({ day: '2026-11-01' })]), job, T), []);
  });
});

describe('each value', () => {
  const reason = (over) => checkValue(prop(over), T, 'z1').withheld ?? null;
  test('missing is not zero: null, absent or non-finite values are withheld', () => {
    assert.equal(reason({ value: null }), 'missing');
    assert.equal(reason({ value: undefined }), 'missing');
    assert.equal(reason({ value: Number.NaN }), 'missing');
    assert.equal(reason({ value: '3.2' }), 'missing');
    const rows = toRows(answer([prop({ value: null })]), job, T);
    assert.deepEqual(rows, [{ type: 'withheld', zone_id: 'z1', date: '2026-12-20', reason: 'missing' }]);
  });
  test('simulated readings are never stored; an unknown origin is withheld', () => {
    assert.equal(reason({ origin: 'simulated' }), 'simulated');
    assert.equal(reason({ origin: undefined }), 'no_origin');
    assert.equal(reason({ origin: 'public_reference' }), null);
  });
  test('a per-reading uncertainty, the contract unit, a sensor, a resolution and enough pixels are all required', () => {
    assert.equal(reason({ uncertainty: null }), 'no_uncertainty');
    assert.equal(reason({ uncertainty: 0 }), 'no_uncertainty');
    assert.equal(reason({ unit: 'in/d' }), 'wrong_unit');
    assert.equal(reason({ sensor: '' }), 'no_sensor');
    assert.equal(reason({ nativeResolutionM: null }), 'no_resolution');
    assert.equal(reason({ pixels: 4 }), 'below_min_scale');
    assert.equal(reason({ pixels: null }), 'no_support');
    assert.equal(reason({ measurement: 'yield_bu_ac' }), 'unknown_measurement');
    assert.equal(reason({ value: 45 }), 'impossible');
    assert.equal(reason({ measurement: 'heat_contrast', unit: 'K', value: -45 }), 'impossible');
    assert.equal(reason({ contract: 'farm.sat-thermal.v9' }), 'wrong_contract');
  });
  test('only whitelisted fields are kept: an irrigation command or schedule from the gateway never gets in', () => {
    const v = checkValue(prop({ recommendedAction: 'irrigate', command: { valve: 'open' }, schedule: '06:00', irrigate: true }), T, 'z1').value;
    const text = JSON.stringify(v);
    for (const word of ['recommendedAction', 'irrigate', 'valve', 'schedule', 'command']) assert.ok(!text.includes(word), word);
    assert.deepEqual(Object.keys(v.detail).sort(), ['contract', 'min_pixels', 'native_resolution_m', 'origin', 'pixels', 'qualification', 'sensor', 'uncertainty', 'uncertainty_kind', 'zone']);
  });
  test('an unknown qualification is stored as UNQUALIFIED', () => {
    assert.equal(checkValue(prop({ qualification: 'T1' }), T, 'z1').value.detail.qualification, 'UNQUALIFIED');
    assert.equal(checkValue(prop({ qualification: 'T2_PRODUCT' }), T, 'z1').value.detail.qualification, 'T2_PRODUCT');
  });
});

describe('rows for the engine', () => {
  test('one reading per zone and day with every good value; the smaller uncertainty wins a repeat', () => {
    const rows = toRows(answer([
      prop(), prop({ uncertainty: 0.4, value: 3.0 }), prop({ measurement: 'heat_contrast', unit: 'K', value: 2.5, uncertainty: 0.8 }),
      prop({ zoneRef: 'z2', value: null }),
    ]), job, T);
    assert.equal(rows.length, 2);
    const r = rows.find((x) => x.zone_id === 'z1');
    assert.equal(r.type, 'reading');
    assert.deepEqual(r.values.map((v) => [v.measurement, v.value]), [['et_actual', 3.0], ['heat_contrast', 2.5]]);
    assert.equal(r.clear_fraction, 0.95);
    assert.equal(r.provider, 'AlphaGeo');
    assert.deepEqual(rows.find((x) => x.zone_id === 'z2'), { type: 'withheld', zone_id: 'z2', date: '2026-12-20', reason: 'missing' });
  });
});

describe('tiers', () => {
  test('T1 and above count; below T1, unknown or absent do not', () => {
    for (const t of ['T1_L', 'T1_F', 'T2_COMPONENT', 'T2_SCIENCE_CORE', 'T2_PRODUCT']) assert.ok(atLeastT1(t), t);
    for (const t of ['UNQUALIFIED', 'T1', 'T3', null, undefined, 'QUALIFIED', '__proto__']) assert.ok(!atLeastT1(t), String(t));
    assert.equal(Object.keys(TIERS).length, 6);
  });
  test('below T1 nothing is shown but the "Not yet qualified" wording: no number, no sentence with a number, no judgment', () => {
    const out = enforceTier({ qualification: 'UNQUALIFIED', title: 'Water used', value_mm_per_day: 3.2, uncertainty_mm_per_day: 0.5, words: 'About 0.13 inches a day', review: true, ageDays: 3, hint: 'higher' });
    assert.equal(out.state, 'not_qualified');
    assert.equal(out.label, NOT_QUALIFIED.label);
    assert.equal(out.label, 'Not yet qualified');
    assert.equal(out.note, 'Not yet checked well enough to show.');
    assert.equal(out.words, out.note);
    assert.equal(out.value_mm_per_day, null); assert.equal(out.uncertainty_mm_per_day, null);
    assert.equal(out.review, false); assert.equal(out.hint, undefined);
    assert.equal(out.ageDays, 3);
  });
});

describe('water use and heat, zone by zone', () => {
  test('water use in inches a day with its uncertainty; heat in °F with the provisional review mark', () => {
    const et = itemView(row('et_actual', 5.08, { uncertainty: 0.508 }));
    assert.equal(et.state, 'shown'); assert.equal(et.value_in_per_day, 0.2); assert.equal(et.uncertainty_in_per_day, 0.02);
    assert.match(et.words, /0\.20 inches a day, give or take 0\.02/);
    const heat = itemView(row('heat_contrast', 2.5, { uncertainty: 1 }));
    assert.equal(heat.review, true); assert.equal(heat.value_f, 4.5);
    assert.match(heat.words, /\+4\.5 °F \(\+2\.5 K\).*review mark, though within its uncertainty of it/);
    assert.equal(itemView(row('heat_contrast', 1, { uncertainty: 0.3 })).review, false);
    assert.match(itemView(row('water_stress_index', 0.62, { uncertainty: 0.1 })).words, /62 out of 100, give or take 10/);
  });
  test('below T1: the item and the zone say "Not yet qualified" and carry no number', () => {
    const z = zoneView({ id: 'z1', name: 'North' }, new Map([['et_actual', row('et_actual', 3, { qualification: 'UNQUALIFIED' })], ['heat_contrast', row('heat_contrast', 4, { qualification: 'T1' })]]));
    assert.equal(z.state, 'not_qualified'); assert.equal(z.label, 'Not yet qualified'); assert.equal(z.review, false);
    for (const i of z.items) {
      assert.equal(i.state, 'not_qualified');
      assert.ok(!/\d/.test(i.words), i.words);
      for (const [k, v] of Object.entries(i)) if (typeof v === 'number') assert.ok(['ageDays', 'resolution_m'].includes(k), k);
    }
  });
  test('no readings: no_data, never zero', () => {
    const z = zoneView({ id: 'z1', name: 'North' }, undefined);
    assert.equal(z.state, 'unavailable'); assert.equal(z.reason, 'no_data'); assert.deepEqual(z.items, []);
  });
  test('an old pass says how old it is', () => {
    const r = row('et_actual', 3); r.acquired_at = new Date(Date.now() - 45 * 86_400_000).toISOString();
    assert.match(itemView(r).stale, /45 days old/);
  });
  test('simulated rows never reach a screen, and others only for the origins the caller may see', () => {
    const rows = [row('et_actual', 3, { origin: 'simulated' }), { ...row('heat_contrast', 1, { origin: 'public_reference' }) }];
    assert.equal(newestByZone(rows, ['observed']).size, 0);
    const demo = newestByZone(rows, ['observed', 'public_reference', 'simulated']);
    assert.deepEqual([...demo.get('z1').keys()], ['heat_contrast']);
  });
  test('the words never tell anyone to water, and say so', () => {
    assert.match(CAVEAT, /never starts, stops or changes watering/);
    const z = zoneView({ id: 'z1', name: 'North' }, new Map([['water_stress_index', row('water_stress_index', 0.9)], ['heat_contrast', row('heat_contrast', 5)]]));
    const text = JSON.stringify(z);
    assert.ok(!/\b(irrigate|turn on|apply \d|water now|start watering)\b/i.test(text), text);
  });
});
