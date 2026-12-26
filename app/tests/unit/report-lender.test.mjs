// The lender field report's rules: the fingerprint, the seasons, and the report as stored.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonical, fingerprint, seal, verify, seasonOf, seasons, compareWords, compose, outcome, periodOk, NOT, CHECKING, SEAL_METHOD, STILL_OPEN, KIND } from '../../api/v1/farm/features/report-lender/rules.mjs';

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const END = '2026-08-15T12:00:00.000Z';
const ok = (date, value, status = 'ok') => ({ date: new Date(date).toISOString(), value, status });
const ZONE = { name: 'North 80', acres: 79.64, lat: 42.01, lon: -93.5, shape: { type: 'Polygon', coordinates: [[[-93.5, 42], [-93.49, 42], [-93.49, 42.01], [-93.5, 42]]] } };
const LAND = {
  soil: { data: { soils: [{ name: 'Clarion loam', share: 0.7, drainage: 'Well drained' }, { name: 'Webster clay loam', share: 0.3, drainage: 'Poorly drained' }], others: 0, drainage: [{ name: 'Well drained', share: 0.7 }, { name: 'Poorly drained', share: 0.3 }], mapped: 1 }, at: '2026-06-01T00:00:00Z' },
  crops: { data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }, { year: 2024, cover: [{ name: 'Soybeans', share: 0.88 }] }] }, at: '2026-06-01T00:00:00Z' },
  terrain: { data: { low_ft: 1010, high_ft: 1030, slope_mean_pct: 1.8, slope_shares: [0.6, 0.3, 0.1, 0, 0] }, at: '2026-06-01T00:00:00Z' },
};
const base = (over = {}) => ({ farm: { name: 'Demo Corn Farm' }, zone: ZONE, land: LAND, readings: [], alerts: [], reference: 'ref-1', madeAt: END, ...over });

describe('canonical JSON and the fingerprint', () => {
  test('keys are sorted at every depth, with no spaces; arrays keep their order', () => {
    assert.equal(canonical({ b: 1, a: { d: [3, 1], c: 'x' } }), '{"a":{"c":"x","d":[3,1]},"b":1}');
    assert.equal(canonical([{ z: 1, y: 2 }]), '[{"y":2,"z":1}]');
  });
  test('it writes values exactly as JSON does, and leaves out what JSON leaves out', () => {
    assert.equal(canonical({ a: undefined, b: null, c: 1.5, d: -0, e: 'é "q"\n', f: true }), '{"b":null,"c":1.5,"d":0,"e":"é \\"q\\"\\n","f":true}');
    assert.equal(canonical([undefined, NaN]), '[null,null]');
    assert.equal(canonical({ 'é': 1, Z: 2, a: 3, '10': 4, '9': 5 }), '{"10":4,"9":5,"Z":2,"a":3,"é":1}', 'sorted by code unit, as RFC 8785 says');
  });
  test('the fingerprint is SHA-256 of the canonical JSON, leaving out the seal', () => {
    assert.equal(fingerprint({}), sha('{}'));
    assert.equal(fingerprint({}), '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
    assert.equal(fingerprint({ b: 2, a: 1, seal: { sha256: 'x' } }), sha('{"a":1,"b":2}'));
  });
  test('key order does not change it; any change to the content does', () => {
    const a = seal({ x: 1, y: { p: [1, 2] } });
    assert.equal(a.seal.sha256, seal({ y: { p: [1, 2] }, x: 1 }).seal.sha256);
    assert.notEqual(a.seal.sha256, seal({ x: 1, y: { p: [2, 1] } }).seal.sha256);
    assert.notEqual(a.seal.sha256, seal({ x: 1.01, y: { p: [1, 2] } }).seal.sha256);
  });
  test('a sealed body checks out, survives a JSON round trip, and fails once changed', () => {
    const s = seal({ when: new Date('2026-01-01T00:00:00Z'), n: 1, seal: { sha256: 'old' } });
    assert.equal(s.when, '2026-01-01T00:00:00.000Z', 'sealed as it will be stored');
    assert.equal(s.seal.method, SEAL_METHOD);
    assert.ok(verify(s)); assert.ok(verify(JSON.parse(JSON.stringify(s))));
    assert.ok(!verify({ ...s, n: 2 })); assert.ok(!verify({ n: 1 })); assert.ok(!verify(null));
  });
});

describe('seasons', () => {
  test('a season is the calendar year up to the end', () => {
    assert.deepEqual(seasonOf(END), { year: 2026, start: '2026-01-01T00:00:00.000Z', end: END });
  });
  test('earlier seasons are cut at the same moment of their year; only clear passes count', () => {
    const r = [ok('2026-07-01', 0.7), ok('2026-07-20', 0.82), ok('2026-08-01', 0.4, 'unconfirmed'),
      ok('2025-07-25', 0.79), ok('2025-08-15T11:00:00Z', 0.85), ok('2025-08-16', 0.95), ok('2025-06-01', 0.5, 'rejected'),
      ok('2023-05-01', 0.3)];
    const s = seasons(r, END);
    assert.deepEqual(s.map((x) => x.year), [2026, 2025, 2023], 'a year with nothing held is not listed');
    assert.deepEqual(s[0], { year: 2026, passes: 2, peak: { value: 0.82, date: '2026-07-20T00:00:00.000Z' }, set_aside: 1, whole_year: null });
    assert.deepEqual(s[1], { year: 2025, passes: 2, peak: { value: 0.85, date: '2025-08-15T11:00:00.000Z' }, set_aside: 1,
      whole_year: { passes: 3, peak: { value: 0.95, date: '2025-08-16T00:00:00.000Z' }, set_aside: 1 } }, 'Aug 16 is after the same date, but in the whole year');
  });
  test('this season is listed even with nothing in it; nothing is made up', () => {
    assert.deepEqual(seasons([], END), [{ year: 2026, passes: 0, peak: null, set_aside: 0, whole_year: null }]);
    assert.deepEqual(seasons([ok('2026-03-01', 0.3, 'unconfirmed')], END)[0], { year: 2026, passes: 0, peak: null, set_aside: 1, whole_year: null });
  });
  test('at most ten earlier seasons', () => {
    const r = Array.from({ length: 14 }, (_, i) => ok(`${2026 - i}-05-01`, 0.5));
    assert.equal(seasons(r, END).length, 11);
  });
});

describe('the comparison in words', () => {
  const now = { year: 2026, passes: 5, peak: { value: 0.82, date: '2026-07-20T00:00:00Z' }, set_aside: 0, end: END };
  test('higher, lower and about the same', () => {
    const w = compareWords([now, { year: 2025, passes: 4, peak: { value: 0.7, date: '2025-07-25T00:00:00Z' } }, { year: 2024, passes: 6, peak: { value: 0.9, date: '2024-07-10T00:00:00Z' } }, { year: 2023, passes: 3, peak: { value: 0.8, date: '2023-07-10T00:00:00Z' } }]);
    assert.equal(w[0], 'This season, to Aug 15: highest greenness 0.82 on Jul 20, from 5 clear passes.');
    assert.equal(w[1], "2025, to the same date: highest 0.70 on Jul 25, from 4 clear passes. This season's highest is 0.12 higher.");
    assert.equal(w[2], "2024, to the same date: highest 0.90 on Jul 10, from 6 clear passes. This season's highest is 0.08 lower.");
    assert.match(w[3], /About the same as this season\.$/);
  });
  test('too few passes are not compared; no earlier season is said plainly', () => {
    assert.match(compareWords([now, { year: 2025, passes: 2, peak: { value: 0.5, date: '2025-07-25T00:00:00Z' } }])[1], /Too few clear passes/);
    assert.match(compareWords([now])[1], /^We hold no greenness readings for this field from earlier seasons/);
    assert.equal(compareWords([{ ...now, passes: 0, peak: null }])[0], 'This season: no clear satellite pass yet, so there is nothing to compare.');
    assert.match(compareWords([now, { year: 2025, passes: 0, peak: null, set_aside: 2 }])[1], /none clear enough to use/);
  });
});

describe('the report as stored', () => {
  test('it holds the field, the land, the seasons, the alerts, what it is not, and a fingerprint that checks', () => {
    const b = compose(base({
      readings: [ok('2025-07-01', 0.6), ok('2025-07-10', 0.7), ok('2025-07-20', 0.75), ok('2026-07-01', 0.62), ok('2026-07-12', 0.8), ok('2026-07-24', 0.81)],
      alerts: [{ title: 'Greenness fell', summary: 'Down 0.12', created_at: new Date('2026-06-01T00:00:00Z'), closed_at: new Date('2026-06-20T00:00:00Z'), close_reason: 'harvest' },
        { title: 'Below minimum', summary: null, created_at: new Date('2026-08-01T00:00:00Z'), closed_at: null, close_reason: null }],
    }));
    assert.deepEqual([b.version, b.kind, b.reference, b.made_at], [2, KIND, 'ref-1', END]);
    assert.deepEqual(b.season, { year: 2026, start: '2026-01-01T00:00:00.000Z', end: END }, 'as of the moment it was made');
    assert.deepEqual(b.field, { name: 'North 80', farm: 'Demo Corn Farm', acres: 79.6, near: { lat: 42.01, lon: -93.5 }, shape: ZONE.shape });
    assert.deepEqual(b.not, NOT);
    for (const word of ['valuation', 'yield', 'credit opinion', 'inspection']) assert.ok(b.not.some((s) => s.includes(word)), word);
    assert.equal(b.land.soil.soils[0].name, 'Clarion loam');
    assert.deepEqual(b.land.terrain.slopes.map((s) => s.share), [0.6, 0.3, 0.1, 0, 0]);
    assert.deepEqual(b.greenness.seasons.map((s) => [s.year, s.passes, s.peak.value]), [[2026, 3, 0.81], [2025, 3, 0.75]]);
    assert.equal(b.greenness.series.length, 3, 'the chart shows this season only');
    assert.match(b.greenness.comparison[1], /This season's highest is 0\.06 higher\./);
    assert.deepEqual(b.alerts.map((a) => [a.outcome, a.closed]), [['Closed by the account holder as harvest, mowing or planned work', '2026-06-20T00:00:00.000Z'], [STILL_OPEN, null]]);
    assert.ok(b.highlights.includes('2 crop alerts this season, 1 still open.'));
    assert.ok(b.sources.some((s) => s.endsWith('Contains modified Copernicus Sentinel data 2025, 2026.')));
    assert.ok(b.sources.some((s) => /85% to 95%/.test(s)), 'the stated accuracy of the crop history');
    assert.ok(b.missing.some((m) => /^County and state/.test(m)));
    assert.ok(verify(b)); assert.equal(b.seal.sha256, fingerprint(b));
  });
  test('an alert closed after the moment it was made (a clock a little off) is still open in it', () => {
    const b = compose(base({ alerts: [{ title: 'x', created_at: '2026-08-01T00:00:00Z', closed_at: '2026-08-15T12:00:05Z', close_reason: 'dealt_with', status: 'resolved' }] }));
    assert.deepEqual([b.alerts[0].closed, b.alerts[0].outcome], [null, STILL_OPEN]);
  });
  test('a closed alert with no close time is not called open', () => {
    const b = compose(base({ alerts: [{ title: 'x', created_at: '2026-08-01T00:00:00Z', closed_at: null, close_reason: null, status: 'resolved' }] }));
    assert.equal(b.alerts[0].outcome, 'Closed; who closed it and why is not recorded');
    assert.ok(b.highlights.includes('1 crop alert this season, all closed.'));
  });
  test('what the plan does not include is left out and said; missing land is said part by part', () => {
    const b = compose(base({ land: { soil: { none: 'no_map' }, crops: { failed: true }, terrain: null }, readings: [ok('2026-07-01', 0.6)], alerts: null }));
    assert.equal(b.land, null); assert.equal(b.alerts, null);
    assert.ok(b.missing.includes('No soil and drainage: the USDA soil survey does not cover this field.'));
    assert.ok(b.missing.includes("No crop history: USDA's Cropland Data Layer could not be reached."));
    assert.ok(b.missing.includes('No slope: the USGS elevation map had not been looked up for this field when the report was made (a field drawn or redrawn recently is looked up within minutes).'));
    assert.ok(b.missing.some((m) => /^Alerts: crop alerts are not part/.test(m)));
    assert.ok(b.missing.includes('Greenness in earlier seasons: we hold no readings for this field before this season.'));
    const c = compose(base({ readings: null }));
    assert.equal(c.greenness, null); assert.ok(c.missing.some((m) => /^Greenness: crop health is not part/.test(m)));
  });
  test('greenness we hold but nothing clear this season is said, not filled in', () => {
    const b = compose(base({ land: null, readings: [ok('2025-07-01', 0.6), ok('2026-08-01', 0.2, 'unconfirmed')] }));
    assert.equal(b.greenness.seasons[0].peak, null);
    assert.ok(b.missing.includes('Greenness this season: no clear satellite pass yet.'));
    assert.ok(b.missing.some((m) => /1 pass this season set aside/.test(m)));
  });
  test('nothing to report: no land, no readings, no alerts', () => {
    assert.equal(compose(base({ land: { soil: { failed: true }, crops: null, terrain: { none: 'no_map' } }, readings: [], alerts: [] })), null);
    assert.equal(compose(base({ land: null, readings: null, alerts: null })), null);
  });
  test('no ids or people in it: only what was passed in, by name', () => {
    const text = JSON.stringify(compose(base()));
    assert.ok(!/[0-9a-f]{8}-[0-9a-f]{4}-/.test(text));
  });
  test('close reasons in words; anything unknown is just "Closed"', () => {
    assert.equal(outcome('recovered'), 'Closed by Report.Farm: greenness came back');
    assert.equal(outcome('toString'), 'Closed; who closed it and why is not recorded'); assert.equal(outcome(null), 'Closed; who closed it and why is not recorded');
  });
  test('a reason the account holder chose is said to be theirs, never as our finding', () => {
    for (const r of ['harvest', 'dealt_with', 'false_alarm', 'other']) assert.match(outcome(r), /^Closed by the account holder/, r);
    assert.equal(outcome('false_alarm'), 'Closed by the account holder, who marked it a false alarm');
    for (const r of ['harvest', 'dealt_with', 'false_alarm', 'other', 'recovered', 'passed', null]) assert.ok(!/nothing was wrong/i.test(outcome(r)), r);
    const b = compose(base({ alerts: [{ title: 'x', created_at: '2026-06-01T00:00:00Z', closed_at: '2026-06-03T00:00:00Z', close_reason: 'false_alarm', status: 'resolved' }] }));
    assert.equal(b.alerts[0].outcome, 'Closed by the account holder, who marked it a false alarm');
    assert.ok(b.sources.some((x) => /reason is the one they chose from a list; Report\.Farm did not check it/.test(x)));
  });
});

describe('a report made before this season\'s readings start', () => {
  // Made on Apr 15, 2027. Last year's readings are May to August: none before Apr 15.
  const SPRING = '2027-04-15T12:00:00.000Z';
  const last = [ok('2026-05-10', 0.4), ok('2026-06-10', 0.7), ok('2026-07-10', 0.85), ok('2026-08-10', 0.6)];
  test('every earlier year we hold is listed, with its whole-year highest', () => {
    const s = seasons(last, SPRING);
    assert.deepEqual(s.map((x) => x.year), [2027, 2026]);
    assert.deepEqual(s[1], { year: 2026, passes: 0, peak: null, set_aside: 0, whole_year: { passes: 4, peak: { value: 0.85, date: '2026-07-10T00:00:00.000Z' }, set_aside: 0 } });
    assert.equal(s[0].whole_year, null, 'this season is not over');
  });
  test('it never says we hold no earlier readings when we do', () => {
    const b = compose(base({ land: null, madeAt: SPRING, readings: last }));
    const words = [...b.greenness.comparison, ...b.missing].join(' ');
    assert.ok(!/We hold no greenness readings for this field from earlier seasons/.test(words), words);
    assert.ok(!b.missing.includes('Greenness in earlier seasons: we hold no readings for this field before this season.'));
    assert.equal(b.greenness.comparison[1], '2026: we hold readings for this year, but none before Apr 15, so it cannot be compared with this season to the same date. Over the whole of 2026: highest 0.85 on Jul 10, from 4 clear passes.');
    assert.ok(b.missing.some((m) => m.startsWith('Greenness in 2026: we hold readings, but none from before Apr 15 in that year')));
    assert.ok(b.sources.some((x) => x.endsWith('Contains modified Copernicus Sentinel data 2026.')));
  });
  test('a year with readings to the same date also gives its whole year when it has more', () => {
    const w = compose(base({ land: null, madeAt: '2027-06-15T00:00:00.000Z', readings: last })).greenness.comparison[1];
    assert.match(w, /^2026, to the same date: highest 0\.70 on Jun 10, from 2 clear passes\./);
    assert.match(w, /Over the whole of 2026: highest 0\.85 on Jul 10, from 4 clear passes\.$/);
  });
  test('readings held after the moment it was made are not used', () => {
    const b = compose(base({ land: null, madeAt: '2026-07-01T00:00:00.000Z', readings: [ok('2026-06-01', 0.5), ok('2026-08-01', 0.9)] }));
    assert.deepEqual(b.greenness.series.map((r) => r.value), [0.5]);
  });
});

describe('the period, and lists that are cut', () => {
  const NOW = Date.parse('2026-12-19T12:00:00Z');
  test('only an end close to now is accepted: not the future, not long past, not nonsense', () => {
    assert.ok(periodOk('2026-12-19T12:00:00Z', NOW));
    assert.ok(periodOk('2026-12-19T12:04:00Z', NOW), 'a clock a little ahead');
    assert.ok(periodOk('2026-12-18T13:00:00Z', NOW), 'within a day');
    assert.ok(!periodOk('2030-06-01T00:00:00Z', NOW), 'a year that has not happened');
    assert.ok(!periodOk('2026-12-19T12:10:00Z', NOW));
    assert.ok(!periodOk('2026-03-01T00:00:00Z', NOW), 'long past');
    assert.ok(!periodOk('soon', NOW)); assert.ok(!periodOk(undefined, NOW));
  });
  test('more alerts than listed: the true count is given and the cut is said', () => {
    const alerts = Array.from({ length: 100 }, (_, i) => ({ title: `a${i}`, created_at: new Date(Date.UTC(2026, 1, 1) + i * 86_400_000).toISOString(), closed_at: new Date(Date.UTC(2026, 1, 1) + i * 86_400_000 + 3_600_000).toISOString(), close_reason: 'recovered', status: 'resolved' }));
    const b = compose(base({ alerts, alertsHeld: 105 }));
    assert.ok(b.highlights.includes('105 crop alerts this season. The 100 most recent are listed, all of them closed.'), b.highlights.join(' | '));
    assert.ok(b.missing.includes('Alerts: only the 100 most recent of 105 are listed.'));
    assert.ok(!b.highlights.some((h) => /^100 crop alerts/.test(h)));
  });
  test('cut readings are said', () => {
    const b = compose(base({ land: null, readings: [ok('2020-05-01', 0.5), ok('2026-05-01', 0.6)], readingsCut: true }));
    assert.ok(b.missing.some((m) => /^Greenness: only the newest readings could be used; .* The earliest used is from May 1, 2020\.$/.test(m)));
  });
});

describe('what the fingerprint can and cannot prove', () => {
  test('the words never say that comparing fingerprints alone catches a changed copy', () => {
    const all = [SEAL_METHOD, ...CHECKING].join(' ');
    assert.ok(!/compare the two fingerprints/i.test(all));
    assert.ok(!/if anything in the report had changed, they would differ/i.test(all));
    assert.ok(CHECKING.some((c) => /does not prove that a printed or forwarded copy is unchanged/.test(c)));
    assert.ok(CHECKING.some((c) => /compare the copy with that page/.test(c)));
    assert.ok(CHECKING.some((c) => /cannot be used to look the report up/.test(c)), 'the number is only a label');
  });
  test('the words are sealed into each report', () => {
    const b = compose(base());
    assert.deepEqual(b.checking, CHECKING);
    assert.ok(!verify({ ...b, checking: ['Comparing fingerprints is enough.'] }));
  });
});

describe('the check on the page', () => {
  test('the downloaded sealed content hashes to the fingerprint with any SHA-256 tool', async () => {
    const page = await import('../../src/crm/features/report-lender/seal.ts');
    const b = JSON.parse(JSON.stringify(compose(base({ readings: [ok('2026-07-01', 0.6)] }))));
    assert.equal(sha(page.sealedText(b)), b.seal.sha256);
    assert.ok(!page.sealedText(b).includes('"seal"'));
  });
  test('a page that cannot hash (not a secure page) says it could not check', async () => {
    const page = await import('../../src/crm/features/report-lender/seal.ts');
    const b = JSON.parse(JSON.stringify(compose(base())));
    const had = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
    try {
      assert.equal(await page.check(b), 'cannot');
    } finally {
      Object.defineProperty(globalThis, 'crypto', had);
    }
    assert.equal(await page.check(b), 'match');
  });
  test('the screen writes the same canonical JSON and finds the same fingerprint', async () => {
    const page = await import('../../src/crm/features/report-lender/seal.ts');
    const b = JSON.parse(JSON.stringify(compose(base({ readings: [ok('2026-07-01', 0.6)] }))));
    const { seal: _s, ...rest } = b;
    assert.equal(page.canonical(rest), canonical(rest));
    assert.equal(await page.check(b), 'match');
    assert.equal(await page.check({ ...b, field: { ...b.field, acres: 80 } }), 'differs');
    assert.equal(await page.check({ ...rest }), 'cannot');
  });
});
