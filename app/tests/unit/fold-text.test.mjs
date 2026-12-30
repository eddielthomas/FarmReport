// Folding long per-item text on the crop tab: a sentence every item repeats is said once.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { foldWords, shared, sharedList } from '../../src/crm/components/farm/fold-text.ts';

describe('shared', () => {
  const t = (x) => x.t;
  test('the text when every item gives the same one', () => {
    assert.equal(shared([{ t: 'Walk it.' }, { t: 'Walk it.' }, { t: ' Walk it. ' }], t), 'Walk it.');
  });
  test('null as soon as two differ', () => {
    assert.equal(shared([{ t: 'A' }, { t: 'A' }, { t: 'B' }], t), null);
  });
  test('items with no text are skipped, unless every item must give it', () => {
    const list = [{ t: 'A' }, { t: null }, { t: '' }, { t: 'A' }];
    assert.equal(shared(list, t), 'A');
    assert.equal(shared(list, t, 2, true), null);
  });
  test('one item, or none, is not shared', () => {
    assert.equal(shared([{ t: 'A' }], t), null);
    assert.equal(shared([], t), null);
    assert.equal(shared([{ t: 'A' }], t, 1), 'A');
  });
});

describe('sharedList', () => {
  const l = (x) => x.l;
  test('a list every item gives in full, in the same order', () => {
    assert.deepEqual(sharedList([{ l: ['a', 'b'] }, { l: ['a', 'b'] }], l), ['a', 'b']);
  });
  test('null when one differs in any entry or in order', () => {
    assert.equal(sharedList([{ l: ['a', 'b'] }, { l: ['b', 'a'] }], l), null);
    assert.equal(sharedList([{ l: ['a', 'b'] }, { l: ['a'] }], l), null);
  });
  test('an empty or missing list stops it only when every item must give it', () => {
    const list = [{ l: ['a'] }, { l: [] }, { l: ['a'] }];
    assert.deepEqual(sharedList(list, l), ['a']);
    assert.equal(sharedList(list, l, 2, true), null);
  });
});

test('the button says what it shows or hides', () => {
  assert.equal(foldWords(false), 'Show details');
  assert.equal(foldWords(true, 'the curve'), 'Hide the curve');
});

test('the button is a real disclosure: a button with aria-expanded and aria-controls, drawn only when open', () => {
  const src = readFileSync(new URL('../../src/crm/components/farm/Fold.tsx', import.meta.url), 'utf8');
  assert.match(src, /<button\s[^>]*type="button"/);
  assert.match(src, /aria-expanded=\{open\}/);
  assert.match(src, /aria-controls=\{id\}/);
  assert.match(src, /hidden=\{!open\}/);
});
