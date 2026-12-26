// The rules of the farm-settings feature: what a change to a farm's name, crops and
// supplier may be, and who may move a farm. No database.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  CROPS_MAX, CROP_MAX, FIND_MAX, NAME_MAX, changes, likeAnywhere, readCrops, readEdit, readFind, readName, readSupplier, supplierRefusal,
} from '../../api/v1/farm/features/farm-settings/rules.mjs';

const S1 = '11111111-1111-4111-8111-111111111111';
const S2 = '22222222-2222-4222-8222-222222222222';

describe('name', () => {
  test('is tidied', () => assert.equal(readName('  North   Field  '), 'North Field'));
  test('keeps letters of any language', () => assert.equal(readName('Granja São João'), 'Granja São João'));
  test('empty, blank, too long or not text is refused', () => {
    for (const v of ['', '   ', 'x'.repeat(NAME_MAX + 1), 12, null, undefined, ['a'], { a: 1 }]) assert.equal(readName(v), null, String(v));
  });
  test('the longest allowed passes', () => assert.equal(readName('x'.repeat(NAME_MAX)), 'x'.repeat(NAME_MAX)));
  test('control characters are refused', () => {
    assert.equal(readName('North\nField'), null);
    assert.equal(readName('North\u0000'), null);
  });
});

describe('hidden characters', () => {
  test('a name made only of invisible characters is refused', () => {
    for (const v of ['\u200b', '\u200b \u200b', '\ufeff', '\u2060']) assert.equal(readName(v), null, JSON.stringify(v));
  });
  test('text-direction overrides and zero-width spaces are refused inside a name', () => {
    for (const v of ['Farm \u202Egnirps\u202C', 'Fa\u200brm', 'Farm\u2066x\u2069', 'North\u2028Field', 'Farm\u00ad']) assert.equal(readName(v), null, JSON.stringify(v));
  });
  test('a name needs a letter or a digit', () => {
    assert.equal(readName('---'), null);
    assert.equal(readName('Farm 7'), 'Farm 7');
    assert.equal(readName('7'), '7');
  });
  test('joiners that scripts and emoji need are kept', () => {
    assert.equal(readName('\u{1F468}\u200D\u{1F33E} farm'), '\u{1F468}\u200D\u{1F33E} farm');
    assert.equal(readName('\u0645\u06cc\u200c\u062e\u0648\u0627\u0645'), '\u0645\u06cc\u200c\u062e\u0648\u0627\u0645');
  });
  test('the same goes for crops', () => {
    assert.equal(readCrops(['\u200b']), null);
    assert.equal(readCrops(['corn\u202E']), null);
    assert.equal(readCrops(['--']), null);
  });
});

describe('crops', () => {
  test('a crop with a comma is refused: the screen would split it into two', () => {
    assert.equal(readCrops(['corn, wheat']), null);
    assert.equal(readCrops(['corn,']), null);
    assert.deepEqual(readEdit({ crops: ['corn, wheat'] }), { error: 'invalid_crops' });
  });
  test('lower case, tidied and each said once, in the order given', () => {
    assert.deepEqual(readCrops([' Corn ', 'soybean', 'CORN', 'Palm   Oil']), ['corn', 'soybean', 'palm oil']);
  });
  test('an empty list means none recorded', () => assert.deepEqual(readCrops([]), []));
  test('not a list, too many, too long, empty or not text is refused', () => {
    assert.equal(readCrops('corn'), null);
    assert.equal(readCrops(null), null);
    assert.equal(readCrops(Array.from({ length: CROPS_MAX + 1 }, (_, i) => `c${i}`)), null);
    assert.equal(readCrops(['x'.repeat(CROP_MAX + 1)]), null);
    assert.equal(readCrops(['corn', '  ']), null);
    assert.equal(readCrops(['corn', 3]), null);
    assert.equal(readCrops(['corn\twheat']), null);
  });
  test('the most allowed passes', () => assert.equal(readCrops(Array.from({ length: CROPS_MAX }, (_, i) => `c${i}`)).length, CROPS_MAX));
});

describe('supplier search', () => {
  test('none asked is empty', () => { assert.equal(readFind(null), ''); assert.equal(readFind(undefined), ''); });
  test('tidied', () => assert.equal(readFind('  Zulu   co '), 'Zulu co'));
  test('too long or with control characters is refused', () => {
    assert.equal(readFind('x'.repeat(FIND_MAX + 1)), null);
    assert.equal(readFind('a\nb'), null);
    assert.equal(readFind('a\u202Eb'), null);
  });
  test('LIKE wildcards are taken literally', () => {
    assert.equal(likeAnywhere('50%_off'), '%50\\%\\_off%');
    assert.equal(likeAnywhere('a\\b'), '%a\\\\b%');
  });
});

describe('supplier', () => {
  test('an id, in lower case', () => assert.deepEqual(readSupplier(S1.toUpperCase()), { id: S1 }));
  test('null means no supplier', () => assert.deepEqual(readSupplier(null), { id: null }));
  test('anything else is refused, never read as "none"', () => {
    for (const v of ['', 'nope', undefined, 5, {}, [S1]]) assert.equal(readSupplier(v), null, String(v));
  });
});

describe('the body', () => {
  test('reads each field given', () => {
    assert.deepEqual(readEdit({ name: ' A ', crops: ['Wheat'], supplier_id: null }), { edit: { name: 'A', crops: ['wheat'], supplierId: null } });
    assert.deepEqual(readEdit({ crops: [] }), { edit: { crops: [] } });
  });
  test('refuses what it does not understand', () => {
    assert.deepEqual(readEdit(null), { error: 'invalid_body' });
    assert.deepEqual(readEdit([]), { error: 'invalid_body' });
    assert.deepEqual(readEdit('name'), { error: 'invalid_body' });
    assert.deepEqual(readEdit({}), { error: 'nothing_to_change' });
    // The outline, status and deleting are not changed here.
    assert.deepEqual(readEdit({ name: 'A', boundaries: {} }), { error: 'unknown_field' });
    assert.deepEqual(readEdit({ status: 'archived' }), { error: 'unknown_field' });
    assert.deepEqual(readEdit({ tenant_id: S1 }), { error: 'unknown_field' });
    assert.deepEqual(readEdit({ name: '' }), { error: 'invalid_name' });
    assert.deepEqual(readEdit({ crops: 'corn' }), { error: 'invalid_crops' });
    assert.deepEqual(readEdit({ supplier_id: 'x' }), { error: 'invalid_supplier' });
  });
  test('a key inherited from Object is not a field', () => {
    assert.deepEqual(readEdit(JSON.parse('{"__proto__": {"name": "A"}}')), { error: 'unknown_field' });
  });
});

describe('who may move a farm', () => {
  test('someone who sees the whole account may move it anywhere, or to none', () => {
    assert.equal(supplierRefusal(null, S1, S2), null);
    assert.equal(supplierRefusal(null, S1, null), null);
    assert.equal(supplierRefusal(null, null, S1), null);
  });
  test('a limited person may keep it with their supplier', () => {
    assert.equal(supplierRefusal(S1, S1, S1.toUpperCase()), null);
  });
  test('a limited person may not move it to another supplier or to none', () => {
    assert.equal(supplierRefusal(S1, S1, S2), 'farm_must_stay_with_your_supplier');
    assert.equal(supplierRefusal(S1, S1, null), 'farm_must_stay_with_your_supplier');
  });
  test('nor claim a farm that is not their supplier\'s', () => {
    assert.equal(supplierRefusal(S1, S2, S1), 'farm_must_stay_with_your_supplier');
    assert.equal(supplierRefusal(S1, null, S1), 'farm_must_stay_with_your_supplier');
  });
});

describe('what really changes', () => {
  const now = { name: 'North', crops: ['corn', 'soybean'], supplierId: S1 };
  test('the same values change nothing', () => {
    assert.deepEqual(changes(now, { name: 'North', crops: ['corn', 'soybean'], supplierId: S1.toLowerCase() }), {});
  });
  test('only what differs', () => {
    assert.deepEqual(changes(now, { name: 'South', crops: ['corn', 'soybean'] }), { name: 'South' });
    assert.deepEqual(changes(now, { crops: ['soybean', 'corn'] }), { crops: ['soybean', 'corn'] });
    assert.deepEqual(changes(now, { crops: [] }), { crops: [] });
    assert.deepEqual(changes(now, { supplierId: null }), { supplierId: null });
    assert.deepEqual(changes({ ...now, supplierId: null }, { supplierId: S2 }), { supplierId: S2 });
  });
  test('a farm with no crops recorded yet', () => {
    assert.deepEqual(changes({ name: 'A', crops: null, supplierId: null }, { crops: [] }), {});
  });
});
