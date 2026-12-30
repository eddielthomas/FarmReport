// supplier-admin rules: names, bodies, and when a supplier or region may be deleted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readName, nameKey, nameTaken, readSupplier, readRegion, supplierInUse, regionInUse, LIMITS } from '../../api/v1/farm/features/supplier-admin/rules.mjs';

const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';

test('a name is tidied, and refused when missing, too long, not text or a spreadsheet formula', () => {
  assert.deepEqual(readName('  River\u200b  Bend\tGrowers '), { name: 'River Bend Growers' });
  assert.deepEqual(readName(undefined), { error: 'name_required' });
  assert.deepEqual(readName(null), { error: 'name_required' });
  assert.deepEqual(readName('   \u200b '), { error: 'name_required' });
  assert.deepEqual(readName(42), { error: 'name_invalid' });
  assert.deepEqual(readName(['a']), { error: 'name_invalid' });
  for (const f of ['=SUM(A1)', '+1', '-x', '@me', ' =x', '\uFF1Dx']) assert.deepEqual(readName(f), { error: 'name_invalid' }, f);
  assert.deepEqual(readName('x'.repeat(LIMITS.name)), { name: 'x'.repeat(LIMITS.name) });
  assert.deepEqual(readName('x'.repeat(LIMITS.name + 1)), { error: 'name_too_long' });
  assert.deepEqual(readName('Co-op 1'), { name: 'Co-op 1' }, 'a dash inside a name is fine');
  // Tidying strips controls and direction marks, so the test must see past them.
  for (const f of ['\u0001=SUM(1)', '\u202a=HYPERLINK("x")', '\u0007+cmd', '\u0000+cmd', '\u007f-2+3', '\u0085=1',
    '\u202e@SUM(1)', '\u00ad=1', '\u2028=1', '\u200b\u0001 =1', '\u3000\uFF0B1']) {
    assert.deepEqual(readName(f), { error: 'name_invalid' }, JSON.stringify(f));
  }
});

test('names that differ only in capitals, spacing or letter forms are the same', () => {
  assert.equal(nameKey('Prairie  Grain'), nameKey('prairie grain'));
  assert.equal(nameKey('ＡＢＣ'), nameKey('abc'));
  assert.notEqual(nameKey('Prairie'), nameKey('Prairies'));
  const rows = [{ id: ID1, name: 'Prairie Grain Cooperative' }, { id: ID2, name: 'River Bend' }];
  assert.equal(nameTaken(rows, 'prairie grain cooperative'), true);
  assert.equal(nameTaken(rows, 'prairie grain cooperative', ID1), false, 'renaming a row to itself in other capitals');
  assert.equal(nameTaken(rows, 'prairie grain cooperative', ID1.toUpperCase()), false);
  assert.equal(nameTaken(rows, 'River bend', ID1), true);
  assert.equal(nameTaken([], 'x'), false);
});

test('adding a supplier needs a name; a region is optional', () => {
  assert.deepEqual(readSupplier({ name: 'A' }), { name: 'A' });
  assert.deepEqual(readSupplier({ name: 'A', region_id: ID1.toUpperCase() }), { name: 'A', regionId: ID1 });
  assert.deepEqual(readSupplier({ name: 'A', region_id: null }), { name: 'A', regionId: null });
  assert.deepEqual(readSupplier({}), { error: 'name_required' });
  assert.deepEqual(readSupplier({ name: 'A', region_id: 'nope' }), { error: 'region_invalid' });
  assert.deepEqual(readSupplier({ name: 'A', region_id: 5 }), { error: 'region_invalid' });
  for (const b of [null, 5, 'x', [], undefined]) assert.deepEqual(readSupplier(b), { error: 'invalid_body' });
});

test('changing a supplier: only what is sent changes, and something must be sent', () => {
  assert.deepEqual(readSupplier({ name: 'B' }, { partial: true }), { name: 'B' });
  assert.deepEqual(readSupplier({ region_id: null }, { partial: true }), { regionId: null });
  assert.deepEqual(readSupplier({ region_id: '' }, { partial: true }), { regionId: null });
  assert.deepEqual(readSupplier({}, { partial: true }), { error: 'nothing_to_change' });
  assert.deepEqual(readSupplier({ other: 1 }, { partial: true }), { error: 'nothing_to_change' });
  assert.deepEqual(readSupplier({ name: '' }, { partial: true }), { error: 'name_required' });
  assert.deepEqual(readSupplier({ name: null }, { partial: true }), { error: 'name_required' });
});

test('a region needs a name', () => {
  assert.deepEqual(readRegion({ name: ' Central  Iowa ' }), { name: 'Central Iowa' });
  assert.deepEqual(readRegion({}), { error: 'name_required' });
  assert.deepEqual(readRegion('Central Iowa'), { error: 'invalid_body' });
});

test('a supplier with farms, people (on the team or removed) or a running schedule is not deleted', () => {
  assert.equal(supplierInUse({ farms: 0, people: 0, schedules: 0, removed_people: 0 }), null);
  assert.equal(supplierInUse(), null);
  assert.deepEqual(supplierInUse({ farms: 2, people: 0, schedules: 0 }), { error: 'supplier_in_use', in_use: { farms: 2, people: 0, schedules: 0, removed_people: 0 } });
  assert.deepEqual(supplierInUse({ removed_people: 1 }), { error: 'supplier_in_use', in_use: { farms: 0, people: 0, schedules: 0, removed_people: 1 } });
  assert.deepEqual(supplierInUse({ farms: 0, people: 1, schedules: 0 }).error, 'supplier_in_use');
  assert.deepEqual(supplierInUse({ farms: 0, people: 0, schedules: 1 }).error, 'supplier_in_use');
});

test('a region that suppliers belong to is not deleted', () => {
  assert.equal(regionInUse({ suppliers: 0 }), null);
  assert.deepEqual(regionInUse({ suppliers: 3 }), { error: 'region_in_use', in_use: { suppliers: 3 } });
});
