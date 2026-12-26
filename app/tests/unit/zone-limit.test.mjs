// Long zone lists: ordering by need and cutting to the first ten.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ZONE_LIMIT, NO_KEEP, byNeed, isKept, keepOnToggle, keepPinned, limitZones, limitNote, toggleWords } from '../../src/crm/components/farm/zone-limit.ts';

const names = (xs) => xs.map((x) => x.name);
const zones = (n) => Array.from({ length: n }, (_, i) => ({ name: `Zone ${i + 1}` }));

describe('byNeed', () => {
  test('worst first by the signal, then by name', () => {
    const list = [{ name: 'B', flag: false }, { name: 'C', flag: true }, { name: 'A', flag: false }, { name: 'D', flag: true }];
    assert.deepEqual(names(byNeed(list, (z) => [z.flag ? 0 : 1], (z) => z.name)), ['C', 'D', 'A', 'B']);
  });
  test('keys compare item by item; a missing or NaN value counts as last', () => {
    const list = [
      { name: 'none', drop: null, sharp: false }, { name: 'small', drop: -0.02, sharp: false },
      { name: 'big', drop: -0.3, sharp: false }, { name: 'sharp', drop: 0.1, sharp: true }, { name: 'nan', drop: NaN, sharp: false },
    ];
    assert.deepEqual(names(byNeed(list, (z) => [z.sharp ? 0 : 1, z.drop ?? Infinity], (z) => z.name)), ['sharp', 'big', 'small', 'nan', 'none']);
  });
  test('names sort the way people read numbers in them', () => {
    const list = [{ name: 'Field 10' }, { name: 'field 2' }, { name: 'Field 1' }];
    assert.deepEqual(names(byNeed(list, () => [0], (z) => z.name)), ['Field 1', 'field 2', 'Field 10']);
  });
  test('equal items keep their order, a missing name sorts first, and the input is not changed', () => {
    const list = [{ name: 'Same', id: 1 }, { name: null, id: 2 }, { name: 'Same', id: 3 }];
    const copy = structuredClone(list);
    assert.deepEqual(byNeed(list, () => [0], (z) => z.name).map((z) => z.id), [2, 1, 3]);
    assert.deepEqual(list, copy);
  });
});

describe('limitZones', () => {
  test('the limit is ten', () => assert.equal(ZONE_LIMIT, 10));
  test('ten or fewer: shown whole, no button', () => {
    for (const n of [0, 1, 10]) {
      const r = limitZones(zones(n), false);
      assert.deepEqual([r.shown.length, r.total, r.hidden, r.limited], [n, n, 0, false]);
    }
  });
  test('more than ten: the first ten, and how many are behind the button', () => {
    const r = limitZones(zones(262), false);
    assert.deepEqual([r.shown.length, r.total, r.hidden, r.limited], [10, 262, 252, true]);
    assert.deepEqual(names(r.shown), names(zones(10)));
  });
  test('opened: every zone, in the same order', () => {
    const r = limitZones(zones(11), true);
    assert.deepEqual([r.shown.length, r.hidden, r.limited], [11, 0, true]);
    assert.deepEqual(names(r.shown), names(zones(11)));
  });
  test('another limit can be given', () => {
    assert.equal(limitZones(zones(5), false, 3).shown.length, 3);
  });
  test('kept items past the limit stay shown in their place while it is cut short', () => {
    const r = limitZones(zones(20), false, 10, (z) => z.name === 'Zone 15');
    assert.deepEqual([r.shown.length, r.hidden, r.limited], [11, 9, true]);
    assert.deepEqual(names(r.shown).slice(-2), ['Zone 10', 'Zone 15']);
    // A kept item inside the first ten changes nothing.
    assert.equal(limitZones(zones(20), false, 10, (z) => z.name === 'Zone 3').shown.length, 10);
  });
});

describe('keeping rows being edited or just saved', () => {
  const ids = new Set(['Zone 14']);
  test('cutting the list short keeps what is being edited; opening it keeps nothing', () => {
    const cut = keepOnToggle(false, ids);
    assert.ok(isKept(cut, 'Zone 14'));
    assert.ok(!isKept(cut, 'Zone 15'));
    assert.ok(!isKept(keepOnToggle(true, ids), 'Zone 14'));
  });
  test('what is being edited is copied, so a later change to the set does not leak in', () => {
    const editing = new Set(['Zone 14']);
    const cut = keepOnToggle(false, editing);
    editing.add('Zone 16');
    assert.ok(!isKept(cut, 'Zone 16'));
  });
  test('a just-saved row stays shown wherever it moves, until the list is next cut short', () => {
    let s = keepPinned(NO_KEEP, 'Zone 3');
    const order = [...zones(20).filter((z) => z.name !== 'Zone 3'), { name: 'Zone 3' }]; // the save moved it to the end
    const r = limitZones(order, false, 10, (z) => isKept(s, z.name));
    assert.deepEqual([r.shown.length, r.shown.at(-1).name], [11, 'Zone 3']);
    assert.equal(keepPinned(s, 'Zone 3'), s);
    s = keepOnToggle(false, new Set());
    assert.ok(!isKept(s, 'Zone 3'));
    assert.equal(NO_KEEP.kept.size + NO_KEEP.pinned.size, 0);
  });
});

describe('words', () => {
  test('the button', () => {
    assert.equal(toggleWords(262, false), 'Show all 262 zones');
    assert.equal(toggleWords(1200, false, 'blocks'), 'Show all 1,200 blocks');
    assert.equal(toggleWords(262, true), 'Show fewer');
    assert.equal(toggleWords(53, false, 'alerts'), 'Show all 53 alerts');
    assert.equal(toggleWords(53, false, 'cards'), 'Show all 53 cards');
  });
  test('the line beside it says how the list is ordered, or that it is not', () => {
    assert.equal(limitNote(10, 262, 'zones', 'those that need attention first'), 'Showing 10 of 262 zones, those that need attention first.');
    assert.equal(limitNote(10, 87), 'Showing the first 10 of 87 zones.');
    assert.equal(limitNote(10, 53, 'alerts', 'most urgent first'), 'Showing 10 of 53 alerts, most urgent first.');
  });
});

test('the button is a real button that says whether the rest is open', () => {
  const src = readFileSync(new URL('../../src/crm/components/farm/ZoneListLimit.tsx', import.meta.url), 'utf8');
  assert.match(src, /<button[\s\S]*type="button"[\s\S]*aria-expanded=\{limit\.open\}[\s\S]*aria-controls=\{limit\.listId\}/);
});
