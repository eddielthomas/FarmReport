// Action cards: which checks go on a card, and what "at stake" may say.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { LISTS, MADE_BY, SOURCES, ZONE_KINDS } from '../../api/v1/farm/features/action-cards/checklists.mjs';
import { card, isRepeat, kindsByCapability, listFor, madeBy, readNote, readValue, stake, stepOf, MAX_NOTE, MAX_USD_PER_ACRE } from '../../api/v1/farm/features/action-cards/rules.mjs';

const figure = (usd_per_acre, extra = {}) => ({ usd_per_acre, entered_at: '2026-12-01T10:00:00Z', entered_by: 'Maria', ...extra });

describe('the list for an alert', () => {
  test('each kind the platform makes has its own list', () => {
    for (const kind of ['greenness-drop', 'below-minimum', 'frost', 'heat', 'wind', 'rain']) assert.equal(listFor(kind).key, kind);
  });
  test('anything else gets the general list, also names that only look like a list', () => {
    for (const kind of ['irrigation-short', 'general', '', null, undefined, 7, '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      assert.equal(listFor(kind).key, 'general', String(kind));
    }
  });
  test('a step belongs to its own list only', () => {
    assert.equal(stepOf('frost', 'thermometer').key, 'thermometer');
    assert.equal(stepOf('heat', 'thermometer'), null);
    assert.equal(stepOf('some-feature', 'look').key, 'look');
    for (const key of ['', 'nope', '__proto__', 'constructor', null, undefined, 3]) assert.equal(stepOf('frost', key), null, String(key));
  });
  test('who must be able to read an alert: the platform\'s kinds are known, a feature\'s are not', () => {
    assert.deepEqual(['greenness-drop', 'below-minimum'].map(madeBy), ['change-alerts', 'change-alerts']);
    assert.deepEqual(['frost', 'heat', 'wind', 'rain'].map(madeBy), Array(4).fill('weather-alerts'));
    for (const kind of ['irrigation-short', 'general', '__proto__', 'constructor', null, undefined]) assert.equal(madeBy(kind), null, String(kind));
    assert.deepEqual(Object.keys(MADE_BY).sort(), Object.keys(LISTS).filter((k) => k !== 'general').sort());
  });
  test('the kinds that get a card, by the capability that makes them', () => {
    assert.deepEqual(kindsByCapability(), { 'change-alerts': ['greenness-drop', 'below-minimum'], 'weather-alerts': ['frost', 'heat', 'wind', 'rain'] });
  });
  test('only greenness alerts are always about one zone', () => {
    assert.deepEqual([...ZONE_KINDS].sort(), ['below-minimum', 'greenness-drop']);
    for (const k of ZONE_KINDS) assert.equal(madeBy(k), 'change-alerts');
  });
});

describe('the lists themselves', () => {
  const all = Object.entries(LISTS);
  test('every list has a few steps, a line about itself and sources that exist', () => {
    for (const [name, l] of all) {
      assert.ok(l.steps.length >= 4 && l.steps.length <= 8, name);
      assert.ok(l.about.length > 10 && l.about.length <= 140, name);
      assert.ok(l.sources.length >= 1, name);
      for (const s of l.sources) assert.ok(Object.hasOwn(SOURCES, s), `${name}: ${s}`);
    }
  });
  test('step keys are unique in a list, short, and fit the address of a tick', () => {
    for (const [name, l] of all) {
      const keys = l.steps.map((s) => s.key);
      assert.equal(new Set(keys).size, keys.length, name);
      for (const k of keys) assert.match(k, /^[a-z0-9][a-z0-9-]{0,39}$/, `${name}: ${k}`);
    }
  });
  test('steps are short, plain sentences', () => {
    for (const [name, l] of all) for (const s of l.steps) {
      assert.ok(s.text.length >= 20 && s.text.length <= 210, `${name}/${s.key}: ${s.text.length}`);
      assert.match(s.text, /[.?]$/, `${name}/${s.key}`);
    }
  });
  // Checks, never prescriptions: nothing to apply, no amounts, no diagnosis.
  test('no step names a product, a rate or a dose, or says what is wrong', () => {
    const banned = [
      /\b(fungicide|herbicide|insecticide|pesticide|miticide|nematicide|glyphosate|atrazine|urea|nitrogen|potash|phosphorus|lime|sulfur|copper|chlor\w+)\b/i,
      /\b\d+(\.\d+)?\s*(oz|ounces?|lbs?|pounds?|gal|gallons?|pints?|quarts?|ml|l|kg|g|ppm|%)\b/i,
      /\b(per acre|rate|dose|dosage|tank mix|spray (it|them|with)|apply (a|an|the|\d))\b/i,
      /\b(you have|it is|this is) (a |an )?(disease|pest|deficiency|blight|rust|mildew|infestation)\b/i,
    ];
    for (const [name, l] of all) for (const s of [...l.steps.map((x) => x.text), l.about]) {
      for (const re of banned) assert.ok(!re.test(s), `${name}: "${s}" matches ${re}`);
    }
  });
  test('every source is a university extension page with a link', () => {
    for (const [k, s] of Object.entries(SOURCES)) {
      assert.match(s.url, /^https:\/\/[a-z0-9.-]+\.edu\//, k);
      assert.match(s.publisher, /Extension/, k);
      assert.ok(s.title.length > 5, k);
    }
    const used = new Set(all.flatMap(([, l]) => l.sources));
    assert.deepEqual([...used].sort(), Object.keys(SOURCES).sort(), 'no source is listed that no list uses');
  });
});

describe('what is at stake', () => {
  const zone = { zoneId: 'z1', acres: 31.04 };
  test('the zone\'s acres times the customer\'s own figure, and the sum can be redone from what is shown', () => {
    const { stake: s, no_stake } = stake({ ...zone, zoneValue: figure(400) });
    assert.equal(no_stake, null);
    assert.deepEqual(s, { usd: 12400, acres: 31, usd_per_acre: 400, from: 'zone', entered_at: '2026-12-01T10:00:00Z', entered_by: 'Maria' });
    assert.equal(s.usd, Math.round(s.acres * s.usd_per_acre));
  });
  test('small zones keep two decimals, so a market garden is not rounded away', () => {
    assert.deepEqual([stake({ zoneId: 'z', acres: 0.337, zoneValue: figure(20000) }).stake.acres, stake({ zoneId: 'z', acres: 0.337, zoneValue: figure(20000) }).stake.usd], [0.34, 6800]);
    assert.equal(stake({ zoneId: 'z', acres: 9.994, zoneValue: figure(1) }).stake.acres, 9.99);
    assert.equal(stake({ zoneId: 'z', acres: 10.04, zoneValue: figure(1) }).stake.acres, 10);
  });
  test('the zone\'s own figure wins over the farm\'s; the farm\'s is used when the zone has none', () => {
    assert.deepEqual([stake({ ...zone, zoneValue: figure(400), farmValue: figure(900) }).stake.from, stake({ ...zone, zoneValue: figure(400), farmValue: figure(900) }).stake.usd], ['zone', 12400]);
    const viaFarm = stake({ ...zone, farmValue: figure(900, { entered_by: 'Sam' }) }).stake;
    assert.deepEqual([viaFarm.from, viaFarm.usd, viaFarm.entered_by], ['farm', 27900, 'Sam']);
  });
  test('no figure entered: nothing is shown, and never a zero', () => {
    assert.deepEqual(stake(zone), { stake: null, no_stake: 'no_figure' });
    for (const bad of [figure(0), figure(-5), figure(null), figure(NaN), {}]) assert.deepEqual(stake({ ...zone, zoneValue: bad }), { stake: null, no_stake: 'no_figure' });
  });
  test('an alert about the whole farm has no zone, so no figure, even when the farm has one', () => {
    assert.deepEqual(stake({ zoneId: null, acres: null, farmValue: figure(900) }), { stake: null, no_stake: 'whole_farm' });
    assert.deepEqual(stake({ zoneId: undefined, acres: 500, farmValue: figure(900) }), { stake: null, no_stake: 'whole_farm' });
  });
  test('a zone alert whose zone was removed is not called a whole-farm alert, and gets no figure', () => {
    assert.deepEqual(stake({ zoneId: null, zoneKind: true, acres: null, farmValue: figure(900) }), { stake: null, no_stake: 'zone_gone' });
    assert.deepEqual(stake({ zoneId: null, zoneKind: false, acres: null, farmValue: figure(900) }), { stake: null, no_stake: 'whole_farm' });
    assert.equal(stake({ zoneId: 'z1', zoneKind: true, acres: 31.04, zoneValue: figure(400) }).stake.usd, 12400);
  });
  test('unknown or empty acres stay unknown', () => {
    for (const acres of [null, undefined, NaN, 0, -3, 0.004, '31', Infinity]) {
      assert.deepEqual(stake({ zoneId: 'z1', acres, zoneValue: figure(400) }), { stake: null, no_stake: 'no_acres' }, String(acres));
    }
  });
  test('who entered the figure may be unknown', () => {
    const s = stake({ ...zone, zoneValue: { usd_per_acre: 10 } }).stake;
    assert.deepEqual([s.entered_at, s.entered_by], [null, null]);
  });
});

describe('a value per acre from a request', () => {
  test('a positive amount of dollars, kept to the cent', () => {
    assert.deepEqual(readValue(400), { value: 400 });
    assert.deepEqual(readValue(1234.567), { value: 1234.57 });
    assert.deepEqual(readValue(0.01), { value: 0.01 });
    assert.deepEqual(readValue(MAX_USD_PER_ACRE), { value: MAX_USD_PER_ACRE });
  });
  test('null takes the figure away', () => assert.deepEqual(readValue(null), { value: null }));
  test('zero, negative, too big and anything that is not a number are refused', () => {
    for (const v of [0, -1, 0.004, MAX_USD_PER_ACRE + 1]) assert.equal(readValue(v).error, 'value_per_acre_out_of_range', String(v));
    for (const v of ['400', '', NaN, Infinity, true, undefined, {}, [400]]) assert.equal(readValue(v).error, 'value_per_acre_must_be_a_number', String(v));
  });
});

describe('a note from a request', () => {
  test('trimmed, line breaks kept, other control characters removed', () => {
    assert.deepEqual(readNote('  Walked the north end.\r\nNothing odd.  '), { text: 'Walked the north end.\nNothing odd.' });
    assert.deepEqual(readNote('a\u0000b\tc\u0007'), { text: 'a b c' });
  });
  test('empty, too long or not text is refused', () => {
    for (const v of ['', '   ', '\n\t ']) assert.equal(readNote(v).error, 'note_is_empty');
    assert.equal(readNote('x'.repeat(MAX_NOTE + 1)).error, 'note_too_long');
    assert.equal(readNote('x'.repeat(MAX_NOTE)).text.length, MAX_NOTE);
    for (const v of [null, undefined, 5, {}, ['a']]) assert.equal(readNote(v).error, 'note_must_be_text', String(v));
  });
});

describe('a repeated note', () => {
  const me = 'AAAAAAAA-0000-4000-8000-000000000001';
  test('the same words from the same person, in either letter case of the id, are a repeat', () => {
    assert.equal(isRepeat({ body: 'Checked.', written_by: me.toLowerCase() }, 'Checked.', me), true);
  });
  test('other words, another person or no last note are not', () => {
    assert.equal(isRepeat({ body: 'Checked.', written_by: me }, 'Checked again.', me), false);
    assert.equal(isRepeat({ body: 'Checked.', written_by: 'bbbbbbbb-0000-4000-8000-000000000002' }, 'Checked.', me), false);
    assert.equal(isRepeat(null, 'Checked.', me), false);
  });
  test('people with no id cannot be told apart, so their notes are never a repeat', () => {
    assert.equal(isRepeat({ body: 'Checked.', written_by: null }, 'Checked.', null), false);
    assert.equal(isRepeat({ body: 'Checked.', written_by: me }, 'Checked.', null), false);
  });
});

describe('a card', () => {
  const alert = { id: 'a1', category: 'greenness-drop', zone_id: 'z1', zone_acres: 31.04 };
  test('shows every step, who ticked it and when, and what is still to do', () => {
    const c = card(alert, { ticks: [{ step: 'walk', by: 'Maria', at: '2026-12-10T09:00:00Z' }] });
    assert.deepEqual([c.alert_id, c.zone_id, c.list], ['a1', 'z1', 'greenness-drop']);
    assert.deepEqual(c.steps.map((s) => s.key), LISTS['greenness-drop'].steps.map((s) => s.key));
    assert.deepEqual(c.steps.find((s) => s.key === 'walk').done, { by: 'Maria', at: '2026-12-10T09:00:00Z' });
    assert.equal(c.steps.filter((s) => s.done).length, 1);
    assert.ok(c.steps.every((s) => s.text.length > 0));
  });
  test('a tick whose step has left the list is not shown as something else', () => {
    const c = card(alert, { ticks: [{ step: 'thermometer', by: 'Maria', at: '2026-12-10T09:00:00Z' }] });
    assert.equal(c.steps.filter((s) => s.done).length, 0);
  });
  test('a person who is no longer known stays unknown', () => {
    const c = card(alert, { ticks: [{ step: 'walk', at: '2026-12-10T09:00:00Z' }], notes: [{ id: 'n1', text: 'Dry at the north end.', at: '2026-12-10T09:05:00Z' }] });
    assert.equal(c.steps.find((s) => s.key === 'walk').done.by, null);
    assert.deepEqual(c.notes, [{ id: 'n1', text: 'Dry at the north end.', by: null, at: '2026-12-10T09:05:00Z' }]);
  });
  test('carries where its checks come from', () => {
    const c = card(alert);
    assert.ok(c.sources.length >= 1 && c.sources.every((s) => s.url && s.title && s.publisher));
  });
  test('no figure: nothing at stake is shown, and the form starts empty', () => {
    const c = card(alert);
    assert.deepEqual([c.stake, c.no_stake, c.figures], [null, 'no_figure', { zone: null, farm: null }]);
  });
  test('with figures: the amount, whose figure it is, and both figures for the form', () => {
    const c = card(alert, { zoneValue: figure(400), farmValue: figure(900) });
    assert.deepEqual([c.stake.usd, c.stake.from, c.no_stake, c.figures], [12400, 'zone', null, { zone: 400, farm: 900 }]);
  });
  test('a greenness alert whose zone is gone says so; a weather alert is about the whole farm', () => {
    for (const category of ['greenness-drop', 'below-minimum']) {
      const c = card({ id: 'a3', category, zone_id: null, zone_acres: null }, { farmValue: figure(900) });
      assert.deepEqual([c.list, c.zone_id, c.stake, c.no_stake], [category, null, null, 'zone_gone'], category);
    }
    for (const category of ['frost', 'heat', 'wind', 'rain']) {
      assert.equal(card({ id: 'a4', category, zone_id: null, zone_acres: null }, { farmValue: figure(900) }).no_stake, 'whole_farm', category);
    }
  });
  test('a whole-farm alert of an unknown kind: the general list and no figure', () => {
    const c = card({ id: 'a2', category: 'something-new', zone_id: null, zone_acres: null }, { farmValue: figure(900) });
    assert.deepEqual([c.list, c.zone_id, c.stake, c.no_stake], ['general', null, null, 'whole_farm']);
  });
});
