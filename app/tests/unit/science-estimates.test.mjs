// The experimenter's zone_science v1 document: what is accepted, what is refused, and the
// rows it becomes. All data here is made up.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  check, checkMap, digestOf, canonical, rowsOf, ZONE_FIELDS, MAX_ZONES,
} from '../../api/v1/farm/features/science-estimates/contract.mjs';
import { zone, doc } from '../fixtures/science-estimates-doc.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const Z1 = '11111111-1111-4111-8111-111111111111';
const Z2 = '22222222-2222-4222-8222-222222222222';

const refused = (d) => { const r = check(d); assert.equal(r.ok, false, JSON.stringify(d).slice(0, 200)); return r; };

describe('the document', () => {
  test('a well-formed document is accepted, also with no zones', () => {
    assert.deepEqual(check(doc()), { ok: true });
    assert.deepEqual(check(doc({}, [])), { ok: true });
    assert.deepEqual(check(doc({ version: '1.12.3' })), { ok: true });
  });
  test('a zone can carry values and every allowed shape', () => {
    const z = zone('Zone 03', {
      thermal_contrast_k: -0.4, moisture_indicator: 0.21, drydown_days: 3, surface_class: 'made-up',
      persistence_score: { hits: 2, dates: 5, fraction: 0.4, kit_flag: 'flag', maturity: 'RESEARCH_PREVIEW' },
      observability_status: null, validation_status: null, notes: null,
      null_reasons: { observability_status: 'X', validation_status: 'Y', notes: 'Z' },
    });
    assert.deepEqual(check(doc({}, [z])), { ok: true });
  });
  test('the top level is exact', () => {
    assert.equal(refused(null).error, 'invalid_document');
    assert.equal(refused([]).error, 'invalid_document');
    assert.equal(refused({ ...doc(), extra: 1 }).error, 'unexpected_field');
    const { zones: _z, ...noZones } = doc();
    assert.deepEqual(refused(noZones), { ok: false, error: 'missing_field', at: '$.zones' });
    assert.equal(refused(doc({ contract: 'other' })).error, 'wrong_contract');
    for (const v of ['2.0.0', '1.0', 'v1.0.0', 1]) assert.equal(refused(doc({ version: v })).error, 'unsupported_version', String(v));
    for (const g of ['2026-02-30', '20261220', null]) assert.equal(refused(doc({ generated: g })).at, '$.generated');
    assert.equal(refused(doc({ development_only: false })).at, '$.development_only');
    assert.equal(refused(doc({ reason_codes: { A: 3 } })).at, '$.reason_codes.A');
    assert.equal(refused(doc({ zones: {} })).at, '$.zones');
  });
  test('zones are exact, field by field', () => {
    const at = (over) => refused(doc({}, [zone('Zone 01', over)]));
    assert.equal(at({ extra: 1 }).error, 'unexpected_field');
    const z = zone('Zone 01'); delete z.notes;
    assert.deepEqual(refused(doc({}, [z])), { ok: false, error: 'missing_field', at: '$.zones[0].notes' });
    for (const [over, field] of [
      [{ zone_id: 'Zone 1' }, 'zone_id'], [{ zone_id: 'zone 01' }, 'zone_id'], [{ area_ha: -1 }, 'area_ha'], [{ area_ha: '1' }, 'area_ha'],
      [{ observation_period: { from: '2026-05-01' } }, 'observation_period.to'], [{ observation_period: { from: 'x', to: '2026-01-01' } }, 'observation_period.from'],
      [{ sensor_sources: 'one' }, 'sensor_sources'], [{ sensor_sources: [1] }, 'sensor_sources[0]'],
      [{ valid_observations: 1.5 }, 'valid_observations'], [{ valid_observations: -1 }, 'valid_observations'],
      [{ thermal_contrast_k: '2' }, 'thermal_contrast_k'], [{ moisture_indicator: true }, 'moisture_indicator'], [{ drydown_days: -2 }, 'drydown_days'],
      [{ persistence_score: { hits: 1, dates: 0, fraction: 0.5, kit_flag: 'flag', maturity: 'RESEARCH_PREVIEW' } }, 'persistence_score.dates'],
      [{ persistence_score: { hits: 1, dates: 2, fraction: 1.5, kit_flag: 'flag', maturity: 'RESEARCH_PREVIEW' } }, 'persistence_score.fraction'],
      [{ persistence_score: { hits: 1, dates: 2, fraction: 0.5, kit_flag: 'yes', maturity: 'RESEARCH_PREVIEW' } }, 'persistence_score.kit_flag'],
      [{ persistence_score: { hits: 1, dates: 2, fraction: 0.5, kit_flag: 'flag', maturity: 'QUALIFIED' } }, 'persistence_score.maturity'],
      [{ spatial_support_m: { native_pixel_m: 10, aggregation: 'mean', equivalent_square_side_m: -1 } }, 'spatial_support_m.equivalent_square_side_m'],
      [{ measurement_uncertainty: { kind: 'SENSOR_ERROR', quantity: 'q', sd: 1, iqr: 1, n: 1 } }, 'measurement_uncertainty.kind'],
      [{ measurement_uncertainty: { kind: 'TEMPORAL_SPREAD_NOT_SENSOR_ERROR', quantity: 'q', sd: 1, iqr: 1, n: 0 } }, 'measurement_uncertainty.n'],
      [{ observability_status: 'GOOD' }, 'observability_status'],
      [{ validation_status: 'QUALIFIED' }, 'validation_status'],
      [{ null_reasons: { thermal_contrast_k: 'lower case' } }, 'null_reasons.thermal_contrast_k'],
      [{ null_reasons: [] }, 'null_reasons'],
      [{ notes: 7 }, 'notes'], [{ recommended_inspection: 'x'.repeat(5000) }, 'recommended_inspection'],
    ]) assert.equal(at(over).at, `$.zones[0].${field}`, JSON.stringify(over));
  });
  test('v1 can never say QUALIFIED: the importer refuses it rather than trusting it', () => {
    assert.equal(refused(doc({}, [zone('Zone 01', { validation_status: 'QUALIFIED' })])).at, '$.zones[0].validation_status');
  });
  test('every null field must carry its reason code', () => {
    const r = refused(doc({}, [zone('Zone 01', { null_reasons: { surface_class: 'A', moisture_indicator: 'B', drydown_days: 'C', persistence_score: 'D' } })]));
    assert.deepEqual(r, { ok: false, error: 'missing_null_reason', at: '$.zones[0].null_reasons.thermal_contrast_k' });
    assert.equal(refused(doc({}, [zone('Zone 01', { null_reasons: { ...zone('Zone 01').null_reasons, zone_id: 'X' } })])).error, 'unexpected_field');
  });
  test('a label may appear once, and the number of zones is limited', () => {
    assert.equal(refused(doc({}, [zone('Zone 01'), zone('Zone 01')])).error, 'duplicate_zone');
    const many = Array.from({ length: MAX_ZONES + 1 }, () => zone('Zone 01'));
    assert.equal(refused(doc({}, many)).error, 'too_many_zones');
  });
  test('the zone fields are the schema\'s nineteen', () => assert.equal(ZONE_FIELDS.length, 19));
});

describe('the mapping', () => {
  const d = doc();
  test('every label maps to one zone of this farm', () => {
    const r = checkMap(d, { 'Zone 01': Z1, 'Zone 02': Z2.toUpperCase() }, UUID_RE);
    assert.equal(r.ok, true);
    assert.deepEqual([...r.map], [['Zone 01', Z1], ['Zone 02', Z2]]);
  });
  test('missing, unknown, doubled and malformed mappings are refused', () => {
    assert.equal(checkMap(d, { 'Zone 01': Z1 }, UUID_RE).error, 'unmapped_zone');
    assert.equal(checkMap(d, { 'Zone 01': Z1, 'Zone 02': Z2, 'Zone 09': Z1 }, UUID_RE).error, 'unknown_label');
    assert.equal(checkMap(d, { 'Zone 01': Z1, 'Zone 02': Z1 }, UUID_RE).error, 'zone_mapped_twice');
    assert.equal(checkMap(d, { 'Zone 01': Z1, 'Zone 02': 'north' }, UUID_RE).error, 'invalid_zone_id');
    for (const m of [null, [], 'x']) assert.equal(checkMap(d, m, UUID_RE).error, 'invalid_zone_map');
  });
});

describe('the digest', () => {
  test('does not depend on key order or spacing, and changes with any value', () => {
    const a = doc(); const b = JSON.parse(JSON.stringify(a));
    const reordered = Object.fromEntries(Object.entries(b).reverse());
    assert.equal(digestOf(a), digestOf(reordered));
    assert.match(digestOf(a), /^[0-9a-f]{64}$/);
    assert.notEqual(digestOf(a), digestOf(doc({ generated: '2026-12-21' })));
    assert.equal(canonical({ b: 1, a: [null, 'x'] }), '{"a":[null,"x"],"b":1}');
  });
});

describe('the rows', () => {
  test('one row per zone and kind; missing stays null with its reason; nothing is qualified', () => {
    const d = doc({}, [zone('Zone 01'), zone('Zone 02', { thermal_contrast_k: 2.5, null_reasons: { surface_class: 'A', moisture_indicator: 'B', drydown_days: 'C', persistence_score: 'D' } })]);
    const { map } = checkMap(d, { 'Zone 01': Z1, 'Zone 02': Z2 }, UUID_RE);
    const rows = rowsOf(d, map, { digest: 'f'.repeat(64), origin: 'observed' });
    assert.equal(rows.length, 4);
    assert.deepEqual(rows.map((r) => [r.zone_id, r.kind, r.value, r.null_reason]), [
      [Z1, 'thermal_contrast_k', null, 'NO_THERMAL'], [Z1, 'moisture_theta', null, 'NO_MOISTURE'],
      [Z2, 'thermal_contrast_k', 2.5, null], [Z2, 'moisture_theta', null, 'B'],
    ]);
    for (const r of rows) {
      assert.deepEqual([r.uncertainty, r.observed_at, r.local_day, r.maturity, r.contract_version, r.origin],
        [null, null, '2026-09-30', 'DEVELOPMENT_UNVALIDATED', '1.0.0', 'observed']);
      assert.notEqual(r.value, 0);
    }
  });
  test('no observation period means no day', () => {
    const d = doc({}, [zone('Zone 01', { observation_period: null, null_reasons: { ...zone('Zone 01').null_reasons, observation_period: 'NONE' } })]);
    assert.deepEqual(check(d), { ok: true });
    const rows = rowsOf(d, new Map([['Zone 01', Z1]]), { digest: 'a'.repeat(64), origin: 'simulated' });
    assert.deepEqual(rows.map((r) => r.local_day), [null, null]);
  });
});
