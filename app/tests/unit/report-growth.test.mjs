// The season growth curve's rules: aligning seasons by date, reading a day, which seasons
// count, the band, where this season sits, crops, and the words.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  yearsBefore, readAt, growth, words, compose, mainCrops, cropThisYear, listedCrop, sameCrop, isNamedCrop,
  GAP_DAYS, MIN_SEASONS, NOW_DAYS, METHOD,
} from '../../api/v1/farm/features/report-growth/curve.mjs';

const DAY = 86_400_000;
const at = (s) => Date.parse(s);
const r = (date, value, status = 'ok') => ({ date: new Date(date).toISOString(), value, status });
// A season: passes on these days of July (and around), in one year, with these values.
const season = (year, points) => points.map(([md, v, st]) => r(`${year}-${md}T17:00:00Z`, v, st));
const END = '2026-07-20T23:59:59Z';
// Three passes around Jul 15 in each earlier year: enough to count.
const around = (year, v) => season(year, [['06-25', v - 0.1], ['07-10', v - 0.02], ['07-20', v + 0.02]]);

describe('aligning by date', () => {
  test('the same calendar date, k years earlier, keeping the time of day', () => {
    assert.equal(new Date(yearsBefore(at('2026-07-15T17:00:00Z'), 1)).toISOString(), '2025-07-15T17:00:00.000Z');
    assert.equal(new Date(yearsBefore(at('2026-07-15T17:00:00Z'), 3)).toISOString(), '2023-07-15T17:00:00.000Z');
  });
  test('Feb 29 becomes Feb 28 in a year without one', () => {
    assert.equal(new Date(yearsBefore(at('2028-02-29T10:00:00Z'), 1)).toISOString(), '2027-02-28T10:00:00.000Z');
    assert.equal(new Date(yearsBefore(at('2028-02-29T10:00:00Z'), 4)).toISOString(), '2024-02-29T10:00:00.000Z');
  });
  test('early January reads across New Year, not cut at it', () => {
    const passes = [{ t: at('2024-12-28T00:00:00Z'), value: 0.3 }, { t: at('2025-01-07T00:00:00Z'), value: 0.5 }];
    assert.equal(readAt(passes, at('2025-01-02T00:00:00Z')), 0.4);
  });
});

describe('reading one day', () => {
  const passes = [{ t: at('2025-07-01T00:00:00Z'), value: 0.5 }, { t: at('2025-07-11T00:00:00Z'), value: 0.7 }, { t: at('2025-08-20T00:00:00Z'), value: 0.6 }];
  test('a pass on the day is that pass', () => { assert.equal(readAt(passes, at('2025-07-11T00:00:00Z')), 0.7); });
  test('between two passes close enough, a straight line', () => { assert.ok(Math.abs(readAt(passes, at('2025-07-06T00:00:00Z')) - 0.6) < 1e-9); });
  test(`passes more than ${GAP_DAYS} days apart are not joined: null, never a guess`, () => { assert.equal(readAt(passes, at('2025-08-01T00:00:00Z')), null); });
  test('exactly the gap apart still joins', () => {
    const p = [{ t: 0, value: 0.2 }, { t: GAP_DAYS * DAY, value: 0.4 }];
    assert.ok(Math.abs(readAt(p, (GAP_DAYS / 2) * DAY) - 0.3) < 1e-9);
  });
  test('nothing before the first pass or after the last', () => {
    assert.equal(readAt(passes, at('2025-06-30T00:00:00Z')), null);
    assert.equal(readAt(passes, at('2025-08-21T00:00:00Z')), null);
    assert.equal(readAt([], 0), null);
  });
});

describe('which seasons count, and the band', () => {
  const now = season(2026, [['07-15', 0.8]]);
  test('two earlier seasons with enough passes: compared; the band is their lowest and highest on the date', () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...now], { end: END });
    assert.deepEqual(g.now, { date: '2026-07-15T17:00:00.000Z', value: 0.8 });
    assert.deepEqual(g.seasons.map((s) => [s.year, s.value, s.passes, s.counted]), [[2025, 0.7, 3, true], [2024, 0.6, 3, true]]);
    assert.deepEqual([g.held, g.counted, g.enough], [2, 2, true]);
    assert.deepEqual(g.band, { low: 0.6, high: 0.7 });
    assert.deepEqual([g.position, g.by, g.fromLow, g.toHigh], ['above', 0.1, 0.2, -0.1]);
  });
  test('below and within', () => {
    const below = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.4]])], { end: END });
    assert.deepEqual([below.position, below.by], ['below', -0.2]);
    const within = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.65]])], { end: END });
    assert.deepEqual([within.position, within.by, within.fromLow, within.toHigh], ['within', null, 0.05, 0.05]);
  });
  test('on the edge of the band is within', () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.7]])], { end: END });
    assert.deepEqual([g.position, g.toHigh], ['within', 0]);
  });
  test('one earlier season is not enough, and how many we hold is said', () => {
    const g = growth([...around(2025, 0.7), ...now], { end: END });
    assert.deepEqual([g.held, g.counted, g.enough, g.band, g.position, g.by], [1, 1, false, null, null, null]);
    assert.deepEqual(g.curve, []);
    assert.match(words(g, { end: END }).headline, /^Not enough history yet: we hold 1 earlier season of this field for this time of year, and only 1 has enough clear passes\. At least 2 are needed\.$/);
  });
  test('a season with too few passes near the date is held but does not count', () => {
    const thin = season(2024, [['07-10', 0.5], ['07-20', 0.55]]);   // two passes: readable, but too few
    const g = growth([...thin, ...around(2025, 0.7), ...now], { end: END });
    assert.deepEqual(g.seasons.map((s) => [s.year, s.passes, s.counted]), [[2025, 3, true], [2024, 2, false]]);
    assert.deepEqual([g.held, g.counted, g.enough], [2, 1, false]);
  });
  test('a season with passes but a gap over the date does not count', () => {
    const gap = season(2024, [['06-20', 0.5], ['06-25', 0.5], ['06-30', 0.5], ['07-30', 0.6]]);
    const g = growth([...gap, ...around(2025, 0.7), ...now], { end: END });
    const s = g.seasons.find((x) => x.year === 2024);
    assert.deepEqual([s.value, s.counted], [null, false]);
    assert.equal(g.enough, false);
  });
  test('no earlier season at all', () => {
    const g = growth(now, { end: END });
    assert.deepEqual([g.held, g.counted, g.enough], [0, 0, false]);
    assert.match(words(g, { end: END }).headline, /^Not enough history yet: we hold no earlier season/);
  });
  test(`"now" must be a clear pass within ${NOW_DAYS} days of the end; nothing is compared otherwise`, () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['05-01', 0.5]])], { end: END });
    assert.deepEqual([g.now, g.enough, g.seasons, g.position], [null, false, [], null]);
    assert.match(words(g, { end: END }).headline, /^No clear satellite pass in the 45 days up to Jul 20/);
  });
  test('passes after the end are not used', () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...now, ...season(2026, [['07-25', 0.1]])], { end: END });
    assert.equal(g.now.value, 0.8);
  });
  test('passes not trusted are left out; a held-back drop is named, not counted', () => {
    const rows = [...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-10', 0.8], ['07-15', 0.3, 'unconfirmed']])];
    const g = growth(rows, { end: END });
    assert.deepEqual([g.now.value, g.pending.value], [0.8, 0.3]);
    assert.ok(words(g, { end: END }).notes.some((x) => /sharp drop.*not counted until a second clear pass agrees/.test(x)));
    const rejected = growth([...around(2024, 0.6), ...season(2025, [['06-25', 0.6], ['07-10', 0.1, 'rejected'], ['07-15', 0.68], ['07-20', 0.7]]), ...now], { end: END });
    assert.equal(rejected.seasons.find((s) => s.year === 2025).passes, 3, 'the rejected pass is not one of them');
  });
  test('a season that has a value but does not count stays out of the band, also when the others are enough', () => {
    const thin = season(2023, [['07-10', 0.1], ['07-20', 0.1]]);   // readable on the date (0.10), but only two passes
    const g = growth([...thin, ...around(2024, 0.6), ...around(2025, 0.7), ...now], { end: END });
    const s = g.seasons.find((x) => x.year === 2023);
    assert.deepEqual([s.value, s.counted, g.enough], [0.1, false, true]);
    assert.deepEqual(g.band, { low: 0.6, high: 0.7 }, 'the band is the counted seasons only');
    assert.deepEqual([g.position, g.by], ['above', 0.1]);
    assert.ok(g.curve.every((p) => p.low === null || p.low >= 0.5), 'nor in the chart band');
    assert.ok(words(g, { end: END }).notes.some((x) => /^Not counted, .*: 2023\.$/.test(x)));
  });
  test('ten years back at most', () => {
    const old = [];
    for (let y = 2010; y <= 2025; y += 1) old.push(...around(y, 0.6));
    const g = growth([...old, ...now], { end: END });
    assert.deepEqual([g.held, g.seasons.at(-1).year], [10, 2016]);
  });
});

describe('the curve for the chart', () => {
  test('weekly, from about six months before now to six weeks after; null where fewer than two seasons can be read', () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['06-01', 0.5], ['07-15', 0.8]])], { end: END });
    assert.equal(g.curve.length, 33);
    assert.equal(g.curve[26].date, g.now.date);
    assert.deepEqual([g.curve[26].low, g.curve[26].high], [g.band.low, g.band.high]);
    assert.deepEqual([g.curve[0].low, g.curve[0].high], [null, null]);
    assert.deepEqual([g.curve.at(-1).low, g.curve.at(-1).high], [null, null]);
    assert.deepEqual(g.series.map((s) => s.value), [0.5, 0.8]);
    assert.deepEqual(g.series.map((s) => s.joined), [false, false], 'Jun 1 to Jul 15 is too far apart to draw a line');
  });
  test('this year\'s passes are joined only where they are close enough to read between', () => {
    const g = growth([...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['03-01', 0.2], ['06-20', 0.5], ['07-05', 0.7], ['07-15', 0.8]])], { end: END });
    assert.deepEqual(g.series.map((s) => [s.date.slice(5, 10), s.joined]), [['03-01', false], ['06-20', false], ['07-05', true], ['07-15', true]]);
  });
});

describe('crops', () => {
  const years = [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }, { year: 2024, cover: [{ name: 'Soybeans', share: 0.8 }, { name: 'Corn', share: 0.15 }] }];
  const rows = () => [...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.8]])];
  // As above, with this year on the crop map too.
  const withThisYear = (name) => mainCrops([{ year: 2026, cover: [{ name, share: 0.9 }] }, ...years]);
  test('main class per year from the crop map', () => { assert.deepEqual([...mainCrops(years)], [[2025, 'Corn'], [2024, 'Soybeans']]); });
  test("this year's crop comes from the crop map only; the farm's list never stands in for it", () => {
    assert.deepEqual(cropThisYear(mainCrops(years), 2025), { name: 'Corn', from: 'map' });
    assert.equal(cropThisYear(mainCrops(years), 2026), null);
    assert.equal(cropThisYear(null, 2026), null);
    assert.deepEqual([listedCrop(['corn']), listedCrop(['corn', 'soybean']), listedCrop([]), listedCrop([' '])], ['corn', null, null, null]);
  });
  test('an earlier season with a different crop is marked and named, when this year is on the crop map', () => {
    const g = growth(rows(), { end: END, history: withThisYear('Corn'), farmCrops: ['soybeans'] });
    assert.deepEqual(g.crop, { name: 'Corn', from: 'map' });
    assert.deepEqual(g.seasons.map((s) => [s.year, s.crop, s.differs]), [[2025, 'Corn', false], [2024, 'Soybeans', true]]);
    assert.ok(words(g, { end: END }).notes.includes('In 2024 the crop map shows soybeans, not corn as this year, so that season is a weaker comparison.'));
  });
  test("this year not on the crop map: nothing is marked, even when the farm lists one crop; the farm's crop is only an 'if'", () => {
    // A corn and soybean rotation: the farm says corn, but this zone may be in soybeans this year.
    const g = growth(rows(), { end: END, history: mainCrops(years), farmCrops: ['Corn'] });
    assert.deepEqual([g.crop, g.listed], [null, 'Corn']);
    assert.deepEqual(g.seasons.map((s) => s.differs), [null, null], 'never true or false from a guess');
    const notes = words(g, { end: END }).notes;
    assert.ok(notes.some((x) => /^This year's crop is not on the crop map yet/.test(x)));
    assert.ok(notes.includes("Your farm's details list corn. If this zone grows corn this year, 2024 (soybeans) is a weaker comparison."));
    assert.ok(!notes.some((x) => /not corn as this year/.test(x)), 'never stated as fact');
  });
  test('this year unknown and the farm lists several crops: nothing is marked, and that is said', () => {
    const g = growth(rows(), { end: END, history: mainCrops(years), farmCrops: ['corn', 'soybean'] });
    assert.deepEqual([g.crop, g.listed, ...g.seasons.map((s) => s.differs)], [null, null, null, null]);
    const notes = words(g, { end: END }).notes;
    assert.ok(notes.some((x) => /not on the crop map yet/.test(x)));
    assert.ok(!notes.some((x) => /farm's details/.test(x)));
  });
  test('no crop history: crops are null, never guessed, and the farm list is not used', () => {
    const g = growth(rows(), { end: END, farmCrops: ['corn'] });
    assert.deepEqual(g.seasons.map((s) => [s.crop, s.differs]), [[null, null], [null, null]]);
    assert.deepEqual([g.crop, g.listed], [null, null]);
    assert.deepEqual(words(g, { end: END }).notes, []);
  });
  test("classes that are not a named crop are never called a crop, same or different", () => {
    for (const x of ['Other', 'Grass or pasture', 'Fallow or idle', 'Developed', 'Other hay', 'No data', '']) assert.equal(isNamedCrop(x), false, x);
    for (const x of ['Corn', 'Soybeans', 'Winter Wheat', 'Two crops: winter wheat and soybeans']) assert.equal(isNamedCrop(x), true, x);
    const hist = mainCrops([{ year: 2026, cover: [{ name: 'Wheat', share: 1 }] }, { year: 2025, cover: [{ name: 'Other', share: 1 }] }, { year: 2024, cover: [{ name: 'Grass or pasture', share: 1 }] }]);
    const g = growth(rows(), { end: END, history: hist });
    assert.deepEqual(g.seasons.map((s) => s.differs), [null, null]);
    const notes = words(g, { end: END }).notes;
    assert.ok(notes.includes('In 2025 the crop map shows other rather than a named crop, so we cannot tell whether it grew the same crop as this year.'));
    assert.ok(!notes.some((x) => /not wheat as this year/.test(x)));
    const odd = growth(rows(), { end: END, history: withThisYear('Other') });
    assert.deepEqual(odd.seasons.map((s) => s.differs), [null, null]);
    assert.ok(words(odd, { end: END }).notes.some((x) => /^This year the crop map shows other for this zone rather than a named crop/.test(x)));
  });
  test('names that may be the same crop are not called different', () => {
    assert.equal(sameCrop('Soybeans', 'soybean'), true);
    assert.equal(sameCrop('Corn', 'Soybeans'), false);
    assert.equal(sameCrop('Winter Wheat', 'Spring Wheat'), false);
    assert.equal(sameCrop('wheat', 'Winter Wheat'), null);
    assert.equal(sameCrop('Corn', 'Sweet Corn'), null);
    assert.equal(sameCrop('Soybeans', 'Two crops: winter wheat and soybeans'), null);
    assert.equal(sameCrop('Corn', 'Two crops: winter wheat and soybeans'), false);
    const g = growth(rows(), { end: END, history: mainCrops([{ year: 2026, cover: [{ name: 'Wheat', share: 1 }] }, { year: 2025, cover: [{ name: 'Winter Wheat', share: 1 }] }]) });
    assert.equal(g.seasons[0].differs, null);
    assert.ok(words(g, { end: END }).notes.includes("We cannot tell from the crop map's names whether 2025 (winter wheat) grew the same crop as this year (wheat)."));
  });
});

describe('the words', () => {
  const two = [...around(2024, 0.6), ...around(2025, 0.7)];
  test('above, by how much, with the seasons named', () => {
    const g = growth([...two, ...season(2026, [['07-15', 0.8]])], { end: END });
    assert.equal(words(g, { end: END }).headline, "On Jul 15 greenness was 0.80, above the range of this field's 2 earlier seasons on the same date (2024 and 2025: 0.60 to 0.70), by 0.10.");
  });
  test('below and within', () => {
    assert.match(words(growth([...two, ...season(2026, [['07-15', 0.4]])], { end: END }), { end: END }).headline, /, below the range .* by 0\.20\.$/);
    assert.match(words(growth([...two, ...season(2026, [['07-15', 0.65]])], { end: END }), { end: END }).headline, /, within the range .*: 0\.05 above the lowest and 0\.05 below the highest\.$/);
  });
  test('a tiny difference says it is about as much as passes differ by', () => {
    const w = words(growth([...two, ...season(2026, [['07-15', 0.71]])], { end: END }), { end: END });
    assert.match(w.headline, /by 0\.01\.$/); assert.ok(w.notes.some((x) => /about as much as two passes a day apart/.test(x)));
  });
  test('the method says it is the field\'s own past and never why', () => {
    assert.ok(METHOD.some((m) => /own past, which may itself have had good or bad years/.test(m)));
    assert.ok(METHOD.some((m) => /never why/.test(m)));
    assert.ok(METHOD.some((m) => new RegExp(`fewer than ${MIN_SEASONS} seasons`).test(m)));
  });
});

describe('the stored report', () => {
  const farm = { name: 'Home', crops: ['corn'], acres: 160.4 };
  const z = (id, name, readings) => ({ zone_id: id, name, readings });
  test('no readings at all is nothing to report', () => {
    assert.deepEqual(compose({ farm, zones: [], crop: [z('a', 'A', [])], land: null }, { end: END }), { empty: true });
  });
  test('zones, highlights, missing and sources; no ids inside', () => {
    const crop = [
      z('id-1', 'North', [...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.4]])]),
      z('id-2', 'North', season(2026, [['07-15', 0.5]])),
      z('id-3', 'Bare', []),
    ];
    const land = [{ id: 'id-1', crops: { data: { years: [{ year: 2024, cover: [{ name: 'Soybeans', share: 1 }] }] } } }];
    const out = compose({ farm, zones: [{ id: 'id-1', acres: 40.04 }], crop, land }, { end: END });
    assert.equal(out.title, 'Season growth curve: Home');
    const b = out.body;
    assert.deepEqual(b.zones.map((x) => [x.name, x.position, x.enough, x.acres]), [['North (1)', 'below', true, 40], ['North (2)', null, false, null], ['Bare', null, false, null]]);
    assert.deepEqual(b.highlights, [
      'Against their own earlier seasons on the same date: 1 zone below it.',
      `North (1): ${b.zones[0].headline}`,
      'Not enough history yet to compare: North (2).',
      'No recent clear satellite pass: Bare.',
    ]);
    assert.equal(out.summary, b.highlights.join(' '));
    assert.ok(b.zones[0].notes.includes("Your farm's details list corn. If this zone grows corn this year, 2024 (soybeans) is a weaker comparison."));
    assert.ok(b.missing.some((m) => /not compared/.test(m)));
    assert.ok(b.missing.some((m) => /^Crop history has not been looked up yet for some zones/.test(m)));
    assert.ok(b.sources.some((s) => /Contains modified Copernicus Sentinel data 2024, 2025, 2026\./.test(s)));
    assert.ok(b.sources.some((s) => /Cropland Data Layer/.test(s)));
    assert.ok(!JSON.stringify(b).includes('id-'), 'no ids');
  });
  test('why a zone has no crop history is said as it is: no map there, the lookup failed, or not looked up yet', () => {
    const one = (crops) => compose({ farm, zones: [], crop: [z('id-1', 'A', season(2026, [['07-15', 0.5]]))], land: [{ id: 'id-1', crops }] }, { end: END }).body.missing;
    const noMap = one({ none: 'no_map' });
    assert.ok(noMap.some((m) => /^The crop map does not cover some zones/.test(m)));
    assert.ok(!noMap.some((m) => /looked up/.test(m)));
    const failed = one({ failed: true });
    assert.ok(failed.some((m) => /^The crop map could not be read for some zones\. It will be tried again/.test(m)));
    assert.ok(!failed.some((m) => /looked up/.test(m)));
    assert.ok(one(null).some((m) => /^Crop history has not been looked up yet/.test(m)));
    assert.ok(!one({ data: { years: [] } }).some((m) => /crop map|Crop history/.test(m)));
  });
  test('without crop history in the account, that is said', () => {
    const out = compose({ farm, zones: [], crop: [z('a', 'A', season(2026, [['07-15', 0.5]]))], land: null }, { end: END });
    assert.ok(out.body.missing.some((m) => /Crop history is not part of this account/.test(m)));
    assert.equal(out.summary, 'Not enough history yet to compare: A.');
  });
  test('the same input gives the same report', () => {
    const crop = [z('a', 'A', [...around(2024, 0.6), ...around(2025, 0.7), ...season(2026, [['07-15', 0.8]])])];
    assert.deepEqual(compose({ farm, zones: [], crop, land: [] }, { end: END }), compose({ farm, zones: [], crop, land: [] }, { end: END }));
  });
});
