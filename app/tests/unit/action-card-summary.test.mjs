// Action cards: the short summary each card shows while shut, and which cards are open.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextCheck, seriousWords, toggleOpen, unsavedWords, whereWords } from '../../src/crm/features/action-cards/card-summary.ts';

describe('nextCheck', () => {
  test('the first check not done, in the card order', () => {
    const steps = [{ text: 'A', done: { by: 'x', at: '2026-12-01' } }, { text: 'B', done: null }, { text: 'C', done: null }];
    assert.equal(nextCheck(steps), 'B');
  });
  test('none when every check is done, or there are none', () => {
    assert.equal(nextCheck([{ text: 'A', done: { by: null, at: '2026-12-01' } }]), null);
    assert.equal(nextCheck([]), null);
  });
});

describe('seriousWords', () => {
  test('the alert list words for serious alerts, nothing for medium', () => {
    assert.equal(seriousWords('high', 'greenness-drop'), 'Big drop');
    assert.equal(seriousWords('high', 'below-minimum'), 'Big drop');
    assert.equal(seriousWords('high', 'frost'), 'Serious');
    assert.equal(seriousWords('medium', 'frost'), null);
  });
});

describe('whereWords', () => {
  test('the zone, a removed zone, or the whole farm', () => {
    assert.equal(whereWords('North block', null), 'North block');
    assert.equal(whereWords(null, 'zone_gone'), 'A zone that has since been removed');
    assert.equal(whereWords(null, 'whole_farm'), 'Whole farm');
  });
});

describe('unsavedWords', () => {
  test('a typed note or an open value form is named; whitespace is not a note', () => {
    assert.equal(unsavedWords({ note: 'saw rust', valueOpen: false }), 'Unsaved note');
    assert.equal(unsavedWords({ note: '', valueOpen: true }), 'Value per acre being changed');
    assert.equal(unsavedWords({ note: 'x', valueOpen: true }), 'Unsaved note and value per acre');
    assert.equal(unsavedWords({ note: '   ', valueOpen: false }), null);
  });
});

describe('toggleOpen', () => {
  test('opens and shuts by id without changing the set it was given', () => {
    const none = new Set();
    const one = toggleOpen(none, 'a');
    assert.deepEqual([...one], ['a']);
    assert.equal(none.size, 0);
    assert.deepEqual([...toggleOpen(toggleOpen(one, 'b'), 'a')], ['b']);
  });
});

describe('the card', () => {
  const src = readFileSync(new URL('../../src/crm/features/action-cards/ActionCards.tsx', import.meta.url), 'utf8');
  test('a real disclosure button controls the details', () => {
    assert.match(src, /<button type="button" aria-expanded=\{open\} aria-controls=\{detailsId\}/);
    assert.match(src, /<div id=\{detailsId\} hidden=\{!open\}/);
  });
  test('shut details stay mounted (hidden), so unsaved words are kept', () => {
    assert.doesNotMatch(src, /\{open && \(/);
  });
  test('open state lives above the list limiter, not in the card', () => {
    assert.match(src, /open=\{open\.has\(a\.id\)\}/);
  });
});
