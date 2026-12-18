// The partner shelf's rules: what staff may enter, and which farms an offer fits.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  readLink, readOffer, readRules, fits, pick, needsOf, describe as words, stateAt, cropKey,
  STATES, CHOICES, LIMITS, DRAINAGE_MIN_SHARE, HIDDEN,
} from '../../api/v1/farm/features/partner-shelf/rules.mjs';

const good = (over = {}) => ({ name: 'Drain tile', summary: 'Tile for wet fields.', url: 'https://example.com/tile', paid: false, rules: { crops: ['corn'] }, ...over });
const farm = (over = {}) => ({ farm: 'Home Farm', crops: ['corn', 'soybean'], alerts: [], state: { code: 'IA', name: 'Iowa' }, soil: [], ...over });

describe('links', () => {
  test('a plain https address is kept, tidied', () => {
    assert.equal(readLink('  https://Example.com/a?b=1 '), 'https://example.com/a?b=1');
    assert.equal(readLink('https://shop.example.co.uk'), 'https://shop.example.co.uk/');
  });
  test('anything else is refused', () => {
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'data:text/html,x', 'ftp://example.com', '//example.com', 'example.com',
      'https://user:pw@example.com', 'https://user@example.com', 'https://example.com:8443/', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/',
      'https://intranet/', 'https://example.com/a b', 'https://example.com/"x', 'https://example.com/<b>', 'https:\\\\example.com', 'https://exa\nmple.com',
      ` https://${'a'.repeat(LIMITS.url)}.com`, '', '   ', null, undefined, 7, {}, ['https://example.com']]) {
      assert.equal(readLink(bad), null, String(bad).slice(0, 40));
    }
  });
  test('the scheme may be typed in capitals, and still ends up https', () => assert.equal(readLink('HTTPS://example.com/x'), 'https://example.com/x'));
});

describe('an offer as staff type it', () => {
  test('a complete one is accepted and tidied', () => {
    const { offer } = readOffer(good({ name: '  Drain  tile ', rules: { crops: [' Corn ', 'corn', 'Soybeans'], states: ['ia', 'NE', 'IA'], alerts: [], drainage: ['poorly drained'] } }));
    assert.deepEqual(offer, { name: 'Drain tile', summary: 'Tile for wet fields.', url: 'https://example.com/tile', paid: false,
      rules: { crops: ['corn', 'soybeans'], drainage: ['Poorly drained'], states: ['IA', 'NE'] } });
  });
  test('the same offer always reads the same, whatever order it was typed in', () => {
    const a = readOffer(good({ rules: { states: ['IA'], crops: ['corn'] } })).offer;
    const b = readOffer(good({ rules: { crops: ['corn'], states: ['IA'] } })).offer;
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.deepEqual(readOffer(a).offer, a, 'reading it again changes nothing');
  });
  test('paid or not must be said: it is never assumed', () => {
    const { paid, ...rest } = good();
    assert.equal(readOffer(rest).error, 'paid_not_said');
    for (const v of ['yes', 1, null, 'false']) assert.equal(readOffer(good({ paid: v })).error, 'paid_not_said');
    assert.equal(readOffer(good({ paid: true })).offer.paid, true);
  });
  test('an offer with no rules is refused, so nothing is ever shown without a reason', () => {
    for (const rules of [undefined, null, {}, [], 'corn', { crops: [] }, { crops: [], states: [] }]) assert.equal(readOffer(good({ rules })).error, 'rules_required', JSON.stringify(rules));
  });
  test('what we do not understand is refused', () => {
    const bad = [
      [null, 'invalid_body'], [[], 'invalid_body'], ['x', 'invalid_body'],
      [good({ tenant_id: 'x' }), 'unknown_field'], [good({ clicks: 5 }), 'unknown_field'],
      [good({ name: '' }), 'invalid_name'], [good({ name: 'x'.repeat(LIMITS.name + 1) }), 'invalid_name'], [good({ name: 7 }), 'invalid_name'],
      [good({ summary: 'two\nlines' }), 'invalid_summary'], [good({ summary: 'x'.repeat(LIMITS.summary + 1) }), 'invalid_summary'], [good({ summary: '   ' }), 'invalid_summary'],
      [good({ url: 'http://example.com' }), 'invalid_link'], [good({ url: 'javascript:alert(1)' }), 'invalid_link'],
      [good({ rules: { weather: ['frost'] } }), 'unknown_rule'],
      // As they arrive from a request: "__proto__" is a key like any other, and not one we know.
      [good({ rules: JSON.parse('{"__proto__":["x"],"crops":["corn"]}') }), 'unknown_rule'], [JSON.parse(JSON.stringify(good()).replace('{', '{"__proto__":{"paid":true},')), 'unknown_field'],
      [good({ rules: { crops: 'corn' } }), 'invalid_crops'], [good({ rules: { crops: [7] } }), 'invalid_crops'], [good({ rules: { crops: ['<b>'] } }), 'invalid_crops'],
      [good({ rules: { crops: ['x'.repeat(LIMITS.crop + 1)] } }), 'invalid_crops'], [good({ rules: { crops: Array(LIMITS.list + 1).fill('corn') } }), 'invalid_crops'],
      [good({ rules: { alerts: ['tornado'] } }), 'invalid_alerts'], [good({ rules: { alerts: ['constructor'] } }), 'invalid_alerts'],
      [good({ rules: { drainage: ['Soggy'] } }), 'invalid_drainage'], [good({ rules: { states: ['ZZ'] } }), 'invalid_states'], [good({ rules: { states: ['Iowa'] } }), 'invalid_states'],
    ];
    for (const [body, want] of bad) assert.equal(readOffer(body).error ?? null, want, JSON.stringify(body)?.slice(0, 80));
  });
  test('crops are compared without capitals or a final s', () => {
    assert.equal(cropKey(' Soybeans '), cropKey('soybean')); assert.equal(cropKey('Sweet  Corn'), 'sweet corn');
    assert.notEqual(cropKey('potatoes'), cropKey('potato'), 'only a final s: staff enter both forms');
    assert.equal(cropKey('grass'), 'grass');
  });
  test('the form offers exactly what the rules accept', () => {
    assert.equal(readRules({ alerts: CHOICES.alerts.map((a) => a.id), drainage: CHOICES.drainage, states: CHOICES.states.map((s) => s.code) }).error, undefined);
    assert.equal(CHOICES.states.length, 56); assert.equal(CHOICES.alerts.length, 6); assert.equal(CHOICES.drainage.length, 7);
  });
});

describe('text customers see', () => {
  test('characters that hide or reverse text are refused in the name and the description', () => {
    for (const bad of ['Safe\u202Eelif.exe', 'x\u200By', 'x\u0085z', 'a\u200Fb', 'a\u2066b\u2069', 'a\uFEFFb', 'a\u2028b', 'a\u00ADb', 'a\u009Bb', 'tab\there']) {
      assert.equal(readOffer(good({ name: bad })).error, 'invalid_name', JSON.stringify(bad));
      assert.equal(readOffer(good({ summary: bad })).error, 'invalid_summary', JSON.stringify(bad));
    }
  });
  test('ordinary text in any language is kept', () => {
    for (const fine of ['Semillas Hernández', 'Café & Co.', 'Ölmühle', '\u0627\u0644\u0628\u0630\u0648\u0631', 'Seeds \u2013 50% off', 'Zoë’s “best” tile']) {
      assert.equal(HIDDEN.test(fine), false, fine); assert.equal(readOffer(good({ name: fine })).offer?.name, fine, fine);
    }
  });
});

describe('which farms an offer fits', () => {
  test('a crop in the list', () => {
    assert.deepEqual(fits({ crops: ['Corn', 'wheat'] }, farm()), ['Your crop list for Home Farm includes corn.']);
    assert.deepEqual(fits({ crops: ['corn', 'soybeans'] }, farm()), ['Your crop list for Home Farm includes corn and soybean.']);
    // Read right whatever the crop's name: one plural word is not "grapes is".
    assert.deepEqual(fits({ crops: ['grapes'] }, farm({ crops: ['grapes', 'almonds'] })), ['Your crop list for Home Farm includes grapes.']);
    assert.equal(fits({ crops: ['wheat'] }, farm()), null);
    assert.equal(fits({ crops: ['corn'] }, farm({ crops: [] })), null);
  });
  test('a live alert of a kind', () => {
    assert.deepEqual(fits({ alerts: ['frost', 'heat'] }, farm({ alerts: ['frost'] })), ['Home Farm has a live frost warning.']);
    assert.deepEqual(fits({ alerts: ['frost', 'greenness-drop'] }, farm({ alerts: ['greenness-drop', 'frost'] })), ['Home Farm has a live frost warning and a live alert for a drop in greenness.']);
    assert.equal(fits({ alerts: ['frost'] }, farm({ alerts: ['heat'] })), null);
    assert.equal(fits({ alerts: ['frost'] }, farm()), null);
  });
  test('a soil drainage class, when it covers enough of one field', () => {
    const wet = [{ name: 'Poorly drained', share: 0.3 }, { name: 'Well drained', share: 0.65 }];
    assert.deepEqual(fits({ drainage: ['Poorly drained', 'Very poorly drained'] }, farm({ soil: [wet] })), ['The USDA soil survey maps about 30% of a field on Home Farm as poorly drained.']);
    assert.equal(fits({ drainage: ['Poorly drained'] }, farm({ soil: [[{ name: 'Poorly drained', share: DRAINAGE_MIN_SHARE - 0.01 }]] })), null, 'too little of the field');
    assert.ok(fits({ drainage: ['Poorly drained'] }, farm({ soil: [[{ name: 'Poorly drained', share: DRAINAGE_MIN_SHARE }]] })), 'exactly at the limit counts');
    // Two listed classes add up within a field, never across fields.
    assert.deepEqual(fits({ drainage: ['Poorly drained', 'Very poorly drained'] }, farm({ soil: [[{ name: 'Poorly drained', share: 0.15 }, { name: 'Very poorly drained', share: 0.15 }]] })),
      ['The USDA soil survey maps about 30% of a field on Home Farm as poorly drained or very poorly drained.']);
    assert.equal(fits({ drainage: ['Poorly drained'] }, farm({ soil: [[{ name: 'Poorly drained', share: 0.15 }], [{ name: 'Poorly drained', share: 0.15 }]] })), null);
    assert.match(fits({ drainage: ['Poorly drained'] }, farm({ soil: [[{ name: 'Poorly drained', share: 0.3 }], [{ name: 'Poorly drained', share: 0.8 }]] }))[0], /about 80%/, 'the wettest field is the one named');
  });
  test('a state', () => {
    assert.deepEqual(fits({ states: ['IA', 'NE'] }, farm()), ['Home Farm is in Iowa.']);
    assert.equal(fits({ states: ['NE'] }, farm()), null);
  });
  test('every rule an offer has must be met, and each gives its reason', () => {
    const rules = { crops: ['corn'], alerts: ['frost'], states: ['IA'] };
    assert.equal(fits(rules, farm()), null);
    assert.deepEqual(fits(rules, farm({ alerts: ['frost'] })), ['Your crop list for Home Farm includes corn.', 'Home Farm has a live frost warning.', 'Home Farm is in Iowa.']);
  });
  test('what we do not know never fits: missing stays missing', () => {
    assert.equal(fits({ states: ['IA'] }, farm({ state: null })), null);
    assert.equal(fits({ drainage: ['Poorly drained'] }, farm({ soil: [] })), null);
    assert.equal(fits({ drainage: ['Poorly drained'] }, farm({ soil: undefined })), null);
    assert.equal(fits({ drainage: ['Poorly drained'] }, farm({ soil: [null, [{ name: 'Poorly drained', share: null }], [{ name: 'Poorly drained', share: NaN }]] })), null);
    assert.equal(fits({ alerts: ['frost'] }, farm({ alerts: undefined })), null);
    assert.equal(fits({ crops: ['corn'] }, farm({ crops: undefined })), null);
    for (const none of [{}, null, undefined]) assert.equal(fits(none, farm()), null, 'no rules fits nobody');
    assert.equal(fits({ crops: ['corn'] }, null), null);
  });
  test('a stored rule this code cannot check is never taken as met', () => {
    assert.equal(fits({ crops: ['corn'], rainfall: ['high'] }, farm()), null, 'a kind of rule added later');
    assert.equal(fits({ crops: 'corn' }, farm()), null); assert.equal(fits({ crops: ['corn'], states: null }, farm()), null);
    assert.deepEqual(pick([{ name: 'odd', rules: { crops: ['corn'], rainfall: ['high'] } }, { name: 'fine', rules: { crops: ['corn'] } }], [farm()]).map((s) => s.offer.name), ['fine']);
    assert.equal(words({ crops: 'corn' }), 'No farms: this offer has no rules.');
  });
  test('a very long farm name is cut short in the reason', () => {
    const [why] = fits({ states: ['IA'] }, farm({ farm: 'F'.repeat(300) })); assert.ok(why.length < 90, why);
  });
});

describe('what a customer is shown', () => {
  const offer = (name, rules, paid = false) => ({ name, paid, rules });
  test('in the order staff added them: neither being paid nor having more rules moves one up', () => {
    const shown = pick([offer('free, loose', { crops: ['corn'] }), offer('paid, close', { crops: ['corn'], states: ['IA'] }, true), offer('no fit', { states: ['NE'] })], [farm()]);
    assert.deepEqual(shown.map((s) => s.offer.name), ['free, loose', 'paid, close']);
    // A rule that always holds (every state) used to buy a better place. It no longer does.
    const padded = offer('paid, padded', { crops: ['corn'], states: CHOICES.states.map((x) => x.code) }, true);
    const free = Array.from({ length: LIMITS.shown }, (_, i) => offer(`free ${i}`, { crops: ['corn'] }));
    assert.deepEqual(pick([...free, padded], [farm()]).map((s) => s.offer.name), free.map((o) => o.name), 'added last, it waits its turn');
  });
  test('no more than a few at once', () => {
    const many = Array.from({ length: 10 }, (_, i) => offer(`o${i}`, { crops: ['corn'] }));
    assert.equal(pick(many, [farm()]).length, LIMITS.shown); assert.equal(LIMITS.shown, 3);
  });
  test('an offer is shown once, with the reasons from the first farm it fits', () => {
    const farms = [farm({ farm: 'North', crops: ['wheat'] }), farm({ farm: 'South' }), farm({ farm: 'East' })];
    const shown = pick([offer('a', { crops: ['corn'] })], farms);
    assert.equal(shown.length, 1); assert.deepEqual(shown[0].why, ['Your crop list for South includes corn.']);
  });
  test('nothing fits: nothing is shown', () => {
    assert.deepEqual(pick([offer('a', { states: ['NE'] })], [farm()]), []);
    assert.deepEqual(pick([offer('a', { crops: ['corn'] })], []), [], 'a customer with no farms');
    assert.deepEqual(pick([], [farm()]), [], 'the list starts empty');
    assert.deepEqual(pick([offer('a', {})], [farm()]), [], 'an offer that somehow has no rules');
  });
  test('only the facts some offer asks about are needed', () => {
    assert.deepEqual(needsOf([offer('a', { crops: ['corn'] }), offer('b', { alerts: ['frost', 'heat'] }), offer('c', { alerts: ['frost', 'nonsense'] })]),
      { crops: true, alerts: ['frost', 'heat'], drainage: false, states: false });
    assert.deepEqual(needsOf([]), { crops: false, alerts: [], drainage: false, states: false });
  });
  test('the rules in words, for staff', () => {
    assert.equal(words({ crops: ['corn', 'soybeans'], alerts: ['frost'], drainage: ['Poorly drained'], states: ['IA', 'NE'] }),
      'Farms that list corn or soybeans as a crop, and have a live frost warning, and have a field mapped at least a quarter poorly drained, and are in Iowa or Nebraska.');
    assert.equal(words({ states: ['IA'] }), 'Farms that are in Iowa.');
    assert.match(words({}), /No farms/);
  });
});

describe('which state a farm is in', () => {
  test('places well inside a state', () => {
    const places = { IA: [42.03, -93.62], NE: [40.81, -96.7], CA: [36.74, -119.79], TX: [33.58, -101.85], WA: [46.6, -120.51], PA: [40.04, -76.31],
      ME: [46.68, -68.02], MI: [46.5, -87.4], HI: [21.5, -158], AK: [64.84, -147.72], PR: [18.2, -67.14] };
    for (const [code, [lat, lon]] of Object.entries(places)) assert.equal(stateAt(lat, lon)?.code, code, code);
    assert.deepEqual(stateAt(42.0, -93.68), { code: 'IA', name: 'Iowa' });
  });
  test('both sides of a river that is a state line', () => {
    assert.equal(stateAt(41.26, -95.94)?.code, 'NE'); assert.equal(stateAt(41.26, -95.86)?.code, 'IA');
  });
  test('outside the United States, or nowhere, is unknown and never guessed', () => {
    for (const [lat, lon] of [[49.9, -97.14], [19.43, -99.13], [43.65, -79.38], [35, -50], [0, 0], [51.5, -0.12]]) assert.equal(stateAt(lat, lon), null, `${lat},${lon}`);
    for (const bad of [[null, null], [undefined, -93], ['42', '-93'], [NaN, -93], [42, Infinity]]) assert.equal(stateAt(...bad), null);
  });
  test('a point two outlines both claim is unknown', () => {
    const box = (code, w, s, e, n) => ({ code, name: code, rings: [[w, s, e, s, e, n, w, n, w, s]], box: [w, s, e, n] });
    const two = [box('AA', 0, 0, 2, 2), box('BB', 1, 0, 3, 2)];
    assert.equal(stateAt(1, 0.5, two)?.code, 'AA'); assert.equal(stateAt(1, 1.5, two), null); assert.equal(stateAt(1, 2.5, two)?.code, 'BB');
  });
  test('the outlines are the Census Bureau\'s 50 states, the District and five territories', () => {
    assert.equal(STATES.length, 56); assert.equal(new Set(STATES.map((s) => s.code)).size, 56);
    for (const s of STATES) { assert.match(s.code, /^[A-Z]{2}$/); assert.ok(s.rings.length > 0 && s.rings.every((r) => r.length >= 8 && r.length % 2 === 0), s.code); }
  });
});
