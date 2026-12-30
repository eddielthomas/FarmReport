// Open alerts and action cards: most urgent first, then cut to the first ten.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { byUrgency, byNewest, URGENT_ORDER } from '../../src/crm/components/farm/alert-order.ts';
import { limitList, LIST_LIMIT } from '../../src/crm/components/farm/zone-limit.ts';

const al = (id, severity, day, status = 'open') => ({ id, severity, status, title: `Alert ${id}`, created_at: `2026-12-${String(day).padStart(2, '0')}T08:00:00Z` });
const ids = (xs) => xs.map((x) => x.id);

describe('byUrgency', () => {
  test('serious first, then newest', () => {
    const list = [al('a', 'medium', 20), al('b', 'high', 3), al('c', 'medium', 25), al('d', 'high', 10)];
    assert.deepEqual(ids(byUrgency(list)), ['d', 'b', 'c', 'a']);
  });
  test('marking one as seen does not move it', () => {
    const list = [al('a', 'high', 20), al('b', 'high', 10), al('c', 'high', 5)];
    const seen = list.map((x) => (x.id === 'a' ? { ...x, status: 'ack' } : x));
    assert.deepEqual(ids(byUrgency(seen)), ids(byUrgency(list)));
  });
  test('a date that cannot be read sorts last within its severity; the input is not changed', () => {
    const list = [{ ...al('x', 'high', 1), created_at: 'nonsense' }, al('y', 'high', 2), al('z', 'medium', 3)];
    const copy = structuredClone(list);
    assert.deepEqual(ids(byUrgency(list)), ['y', 'x', 'z']);
    assert.deepEqual(list, copy);
  });
  test('closed alerts: newest first', () => {
    assert.deepEqual(ids(byNewest([al('a', 'high', 1), al('b', 'medium', 9), al('c', 'high', 5)])), ['b', 'c', 'a']);
  });
});

describe('cut to ten', () => {
  test('53 open alerts: the ten most urgent are shown', () => {
    const list = Array.from({ length: 53 }, (_, i) => al(`n${i}`, i % 5 === 0 ? 'high' : 'medium', (i % 28) + 1));
    const r = limitList(byUrgency(list), false);
    assert.equal(LIST_LIMIT, 10);
    assert.deepEqual([r.shown.length, r.total, r.hidden, r.limited], [10, 53, 43, true]);
    // All eleven serious alerts outrank every medium one, so the first ten are all serious.
    assert.ok(r.shown.every((a) => a.severity === 'high'));
  });
  test('closed alerts do not take a place among the open ones', () => {
    const src = readFileSync(new URL('../../src/crm/components/farm/AlertList.tsx', import.meta.url), 'utf8');
    assert.match(src, /byUrgency\(\(q\.data \?\? \[\]\)\.filter\(live\)\)/);
    const cards = readFileSync(new URL('../../src/crm/features/action-cards/ActionCards.tsx', import.meta.url), 'utf8');
    assert.match(cards, /byUrgency\(live\.filter/);
  });
  test('both lists say how they are ordered and keep a card that is being edited', () => {
    assert.equal(URGENT_ORDER, 'most urgent first');
    for (const f of ['../../src/crm/components/farm/AlertList.tsx', '../../src/crm/features/action-cards/ActionCards.tsx']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      assert.match(src, /useListLimit\([^)]*\{ key: \(a\) => a\.id, editing \}\)/);
      assert.match(src, /useMarkEditing\(mark, a(lert)?\.id,/);
    }
  });
});
