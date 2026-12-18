// The vegetation change report: which readings are compared, how sure a change is, the
// order zones are shown in, and the words. Pure rules, no database.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import { compare, words, compose, distinct, METHOD, WEEK, MONTH, STEADY, AGREE_DAYS } from '../../api/v1/farm/features/report-change/compare.mjs';

const T0 = Date.parse('2026-12-18T17:00:00Z');
const at = (ago) => new Date(T0 - ago * 86_400_000).toISOString();
const PERIOD = { start: at(7), end: at(0) };
// zone('North', [days ago, value], …): readings checked the way the platform checks them
const zone = (name, ...p) => ({ name, readings: checkSeries(p.map(([ago, value]) => ({ date: at(ago), value }))) });
const one = (...p) => compare([zone('North', ...p)], PERIOD)[0];
const cell = (c) => c && [c.value, c.change, c.backing];

describe('which readings are compared', () => {
  test('the latest trusted pass, and the trusted passes closest to 7 and 30 days before it', () => {
    const z = one([45, 0.5], [33, 0.7], [29, 0.74], [12, 0.75], [9, 0.72], [8, 0.71], [1, 0.62]);
    assert.deepEqual(z.latest, { date: at(1), value: 0.62 });
    assert.deepEqual([z.week.date, z.week.value, z.week.change], [at(8), 0.71, -0.09]);
    assert.deepEqual([z.month.date, z.month.value, z.month.change], [at(29), 0.74, -0.12]);
    assert.equal(z.seen, true); assert.equal(z.pending, null);
  });
  test('nothing close enough is missing, never zero', () => {
    const z = one([19, 0.7], [12, 0.7], [0, 0.7]);            // 12 and 19 days back: neither a week nor a month
    assert.deepEqual([z.week, z.month], [null, null]); assert.equal(z.latest.value, 0.7);
    assert.deepEqual([one([0, 0.7]).week, one([0, 0.7]).month], [null, null], 'a single pass has nothing to compare with');
  });
  test('the edges: 4 to 10 days is about a week, 20 to 40 about a month', () => {
    assert.deepEqual([WEEK, MONTH], [{ days: 7, within: 3 }, { days: 30, within: 10 }]);
    const week = (ago) => !!one([ago, 0.7], [0, 0.7]).week; const month = (ago) => !!one([ago, 0.7], [0, 0.7]).month;
    assert.deepEqual([3, 4, 10, 11].map(week), [false, true, true, false]);
    assert.deepEqual([19, 20, 40, 41].map(month), [false, true, true, false]);
  });
  test('of two equally close passes the newer one is used', () => assert.equal(one([8, 0.5], [6, 0.6], [0, 0.6]).week.date, at(6)));
  test('a sharp drop that no second pass has confirmed is held back, not compared', () => {
    const z = one([8, 0.75], [5, 0.74], [1, 0.3]);
    assert.deepEqual([z.latest.value, z.pending], [0.74, { date: at(1), value: 0.3 }]);
    assert.equal(z.week, null, 'the latest trusted pass is 5 days old, and the one before it is only 3 days older');
    assert.ok(!JSON.stringify([z.latest, z.week, z.month]).includes('0.3'));
  });
  test('a pass rejected as haze is never the latest and never compared against', () => {
    const z = one([14, 0.7], [7, 0.4], [3, 0.72], [0, 0.71]);  // day 7 bounced straight back
    assert.deepEqual([z.latest.value, z.week], [0.71, null]);
  });
  test('the change is the difference of the two numbers printed', () => {
    const z = one([7, 0.706], [0, 0.644]);
    assert.deepEqual([z.latest.value, z.week.value, z.week.change], [0.64, 0.71, -0.07]);
  });
  test('passes after the end of the period are not used; order of input does not matter', () => {
    const late = { name: 'North', readings: checkSeries([{ date: at(-2), value: 0.9 }, { date: at(1), value: 0.62 }, { date: at(8), value: 0.7 }]) };
    assert.equal(compare([late], PERIOD)[0].latest.value, 0.62);
    const shuffled = { name: 'North', readings: [...zone('North', [8, 0.7], [1, 0.62]).readings].reverse() };
    assert.deepEqual(compare([shuffled], PERIOD), compare([zone('North', [8, 0.7], [1, 0.62])], PERIOD));
  });
});

describe('zones with no clear pass in the period', () => {
  test('are named, with the last pass that counts, and get no change', () => {
    const z = one([40, 0.7], [12, 0.66]);
    assert.deepEqual(z, { name: 'North', seen: false, latest: { date: at(12), value: 0.66 }, week: null, month: null, pending: null });
  });
  test('a zone that was never read has nothing at all', () => {
    assert.deepEqual(one(), { name: 'North', seen: false, latest: null, week: null, month: null, pending: null });
  });
  test('a held-back drop does not make a zone count as seen', () => {
    const z = one([12, 0.7], [2, 0.3]);
    assert.deepEqual([z.seen, z.latest.value, z.pending.value, z.week], [false, 0.7, 0.3, null]);
  });
  test('the first and last moments of the period are inside it', () => {
    assert.equal(one([7, 0.6]).seen, true); assert.equal(one([0, 0.6]).seen, true); assert.equal(one([7.01, 0.6]).seen, false);
  });
});

describe('how sure a change is', () => {
  test('two clear passes: the pass before the latest also shows at least half of it', () => {
    assert.deepEqual(cell(one([8, 0.75], [4, 0.66], [0, 0.6]).week), [0.75, -0.15, 'two']);
    assert.deepEqual(cell(one([8, 0.4], [4, 0.55], [0, 0.7]).week), [0.4, 0.3, 'two'], 'a rise is treated the same way');
    assert.deepEqual(cell(one([7, 0.7], [3, 0.62], [0, 0.54]).week), [0.7, -0.16, 'two'], 'exactly half counts');
    assert.deepEqual(cell(one([7, 0.7], [3, 0.63], [0, 0.54]).week), [0.7, -0.16, 'one'], 'a little under half does not');
  });
  test('one clear pass: only the latest shows it', () => {
    assert.deepEqual(cell(one([8, 0.4], [4, 0.42], [0, 0.7]).week), [0.4, 0.3, 'one']);
    assert.deepEqual(cell(one([8, 0.7], [4, 0.69], [0, 0.61]).week), [0.7, -0.09, 'one']);
    assert.deepEqual(cell(one([8, 0.7], [4, 0.74], [0, 0.65]).week), [0.7, -0.05, 'one'], 'a pass that went the other way does not agree');
  });
  test('the pass compared against cannot back the change up itself', () => {
    assert.equal(one([7, 0.6], [0, 0.68]).week.backing, 'one');
    const z = one([30, 0.5], [6, 0.69], [0, 0.7]);            // a month: two passes show it. a week: nothing changed.
    assert.deepEqual([cell(z.month), cell(z.week)], [[0.5, 0.2, 'two'], [0.69, 0.01, 'steady']]);
  });
  test('passes too far apart do not back each other up', () => {
    assert.equal(AGREE_DAYS, 20);
    assert.equal(one([34, 0.5], [21, 0.68], [0, 0.7]).month.backing, 'one');
    assert.equal(one([34, 0.5], [20, 0.68], [0, 0.7]).month.backing, 'two');
  });
  test('a newer pass that is still held back never counts as the second clear pass', () => {
    const z = one([9, 0.8], [2, 0.62], [0, 0.45]);            // 0.62 was believed because the next pass did not bounce back
    assert.deepEqual([z.latest.value, cell(z.week), z.pending.value], [0.62, [0.8, -0.18, 'one'], 0.45]);
    const rise = one([9, 0.4], [2, 0.7], [0, 0.58]);          // a rise, then a held-back dip that still sits above the start
    assert.deepEqual([rise.pending?.value, cell(rise.week)], [0.58, [0.4, 0.3, 'one']]);
  });
  test('no held-back pass ever makes "two", whatever its value', () => {
    for (const [base, mid, held] of [[0.8, 0.62, 0.45], [0.8, 0.7, 0.3], [0.4, 0.7, 0.55], [0.9, 0.5, 0.2]]) {
      const z = one([9, base], [2, mid], [0, held]);
      if (!z.pending) continue;
      for (const c of [z.week, z.month]) if (c) assert.notEqual(c.backing, 'two', JSON.stringify([base, mid, held]));
    }
    const w = words(compare([zone('North', [9, 0.8], [2, 0.62], [0, 0.45])], PERIOD), { from: at(120) });
    assert.ok(w.highlights.some((h) => /^North: greenness down 0\.18 .* One clear pass shows this so far\.$/.test(h)), w.highlights.join('|'));
    assert.ok(!w.highlights.some((h) => /Two clear passes agree/.test(h)), 'the same report cannot call the held-back pass both agreeing and not counted');
  });
  test('under 0.05 is steady, and exactly 0.05 is a change', () => {
    assert.equal(STEADY, 0.05);
    assert.deepEqual([0.66, 0.65, 0.7, 0.74, 0.75].map((v) => one([7, 0.7], [0, v]).week.backing), ['steady', 'one', 'steady', 'steady', 'one']);
    assert.equal(one([7, 0.7], [0, 0.7]).week.change, 0);
  });
});

describe('the order zones are shown in', () => {
  const list = compare([
    zone('Cloudy', [20, 0.6]),                                  // nothing in the period
    zone('Quiet', [7, 0.7], [0, 0.71]),
    zone('Month only', [30, 0.4], [0, 0.8]),                    // no pass from a week before
    zone('Rose', [7, 0.5], [0, 0.62]),
    zone('Fell', [8, 0.8], [4, 0.71], [0, 0.63]),
    zone('Absent'),
    zone('New', [0, 0.5]),                                      // seen, but nothing to compare with
  ], PERIOD);
  test('biggest change over a week first, up or down; then by the month; then zones with no pass, by name', () => {
    assert.deepEqual(list.map((z) => z.name), ['Fell', 'Rose', 'Quiet', 'Month only', 'New', 'Absent', 'Cloudy']);
    assert.deepEqual(list.map((z) => z.week?.change ?? null), [-0.17, 0.12, 0.01, null, null, null, null]);
  });
  test('the list given is not changed, and what else a zone carries comes back with it', () => {
    const given = [{ ...zone('B', [7, 0.5], [0, 0.5]), acres: 12.5 }, { ...zone('A', [7, 0.5], [0, 0.9]), acres: 40 }]; const copy = structuredClone(given);
    const out = compare(given, PERIOD); assert.deepEqual(given, copy);
    assert.deepEqual(out.map((z) => [z.name, z.acres, 'readings' in z]), [['A', 40, false], ['B', 12.5, false]]);
  });
  test('the words follow the same order', () => {
    const w = words(list, { from: at(120) });
    assert.match(w.highlights[0], /^Fell: greenness down 0\.17 in about a week, from 0\.80 on Dec 10 to 0\.63 on Dec 18\. Two clear passes agree\.$/);
    assert.match(w.highlights[1], /^Rose: greenness up 0\.12 in about a week, from 0\.50 on Dec 11 to 0\.62 on Dec 18\. One clear pass shows this so far\.$/);
    assert.match(w.highlights[2], /^Month only: greenness up 0\.40 in about a month/);
    assert.deepEqual(w.highlights.slice(3), ['Greenness held steady over about a week in 1 zone.',
      'A clear pass, but nothing close enough before it to compare with: New.', 'No clear satellite pass to compare in this period: Absent, Cloudy.']);
    assert.deepEqual(w.missing, [
      'Absent: no clear satellite pass since Aug 20, 2026.',
      'Cloudy: no clear satellite pass in this period. The last one was on Nov 28.',
      'No clear pass from about a week before, so no change over a week: Month only, New.',
      'No clear pass from about a month before, so no change over a month: Fell, Rose, Quiet, New.',
    ]);
  });
});

describe('the words', () => {
  const say = (...z) => words(compare(z, PERIOD), { from: at(120) });
  test('say what was measured and never why', () => {
    const w = say(zone('North', [8, 0.8], [4, 0.7], [0, 0.6]), zone('South', [12, 0.7], [2, 0.3]));
    for (const line of [...w.highlights, ...w.missing]) assert.doesNotMatch(line, /because|due to|caused|stress|drought|disease|pest|harvest|damage|healthy|unhealthy/i, line);
    assert.ok(METHOD.some((m) => /cannot say why/.test(m)));
  });
  test('a held-back drop is said to be held back, with its date, in both kinds of zone', () => {
    const w = say(zone('Seen', [9, 0.75], [5, 0.74], [1, 0.3]), zone('Unseen', [12, 0.7], [2, 0.3]));
    assert.ok(w.highlights.includes('The newest pass shows a sharp drop that is not counted until a second clear pass agrees: Seen.'));
    assert.ok(w.missing.includes('Unseen: nothing to compare in this period. Its newest pass, on Dec 16, shows a sharp drop, which is held back until a second clear pass agrees. The last pass that counts was on Dec 6.'));
  });
  test('more than five changed zones are counted, not listed', () => {
    const w = say(...[1, 2, 3, 4, 5, 6, 7].map((i) => zone(`Z${i}`, [7, 0.5], [0, 0.5 + 0.06 * i])));
    assert.equal(w.highlights.filter((h) => /^Z\d: /.test(h)).length, 5);
    assert.ok(w.highlights.includes('2 more zones changed. The report lists them.'));
    assert.match(w.highlights[0], /^Z7: /);
  });
  test('a change over about a month behind a steady week reaches the summary', () => {
    const w = say(zone('North', [30, 0.8], [20, 0.6], [7, 0.5], [0, 0.5]));
    assert.deepEqual(w.highlights, ['North: greenness down 0.30 in about a month, from 0.80 on Nov 18 to 0.50 on Dec 18. Two clear passes agree. Over about a week it held steady.']);
    const both = say(zone('North', [30, 0.71], [7, 0.7], [0, 0.71]));
    assert.deepEqual(both.highlights, ['Greenness held steady over about a week in 1 zone.'], 'steady over both is said once');
  });
  test('the "no pass from before" lines name at most five zones', () => {
    const w = say(...Array.from({ length: 60 }, (_, i) => zone(`Zone number ${i + 1}`, [0, 0.5])));
    assert.deepEqual(w.missing, ['No clear pass from about a week before, so no change over a week: 60 zones.',
      'No clear pass from about a month before, so no change over a month: 60 zones.']);
    assert.ok(say(zone('A', [0, 0.5]), zone('B', [0, 0.5])).missing.includes('No clear pass from about a week before, so no change over a week: A, B.'));
  });
  test('nothing changed and nothing to say are both possible', () => {
    assert.deepEqual(say(zone('North', [7, 0.7], [0, 0.71])).highlights, ['Greenness held steady over about a week in 1 zone.']);
    assert.deepEqual(say(), { highlights: [], missing: [] });
  });
  test('the method names the numbers it used', () => {
    const text = METHOD.join(' ');
    for (const part of ['4 to 10 days', '20 to 40 days', 'under 0.05', 'within 20 days', 'held back']) assert.ok(text.includes(part), part);
  });
});

describe('the report as it is stored', () => {
  // The shapes the kit gives: farmOf(), zonesOf(), cropHealthByZone().
  const FARM = { id: 'farm-id-1', name: 'Home Farm', crops: ['corn'], status: 'active', acres: 318.62, lat: 42.01, lon: -93.68 };
  const crop = (id, name, ...p) => ({ zone_id: id, name, type: 'field', latest: null, change: null, since: null, unconfirmed: false,
    readings: checkSeries(p.map(([ago, value]) => ({ date: at(ago), value, low: 0.1, high: 0.9, cloud_pct: 3 }))) });
  const g = {
    farm: FARM, zones: [{ id: 'zone-id-1', name: 'North', type: 'field', intent: { note: 'SECRET NOTE' }, acres: 41.26 }],
    crop: [crop('zone-id-2', 'Unmapped', [1, 0.5]), crop('zone-id-1', 'North', [380, 0.31234], [8, 0.8], [4, 0.71], [0, 0.63])],
  };
  const when = { ...PERIOD, from: at(400) };
  const made = compose(g, when);

  test('a title, a summary, and a body of names and numbers', () => {
    assert.equal(made.title, 'Vegetation change: Home Farm'); assert.equal(made.summary, made.body.highlights.join(' '));
    assert.deepEqual(Object.keys(made.body).sort(), ['farm', 'highlights', 'method', 'missing', 'sources', 'zones']);
    assert.deepEqual(made.body.farm, { name: 'Home Farm', crops: ['corn'], acres: 319 });
    const [north, unmapped] = made.body.zones;
    assert.deepEqual(Object.keys(north).sort(), ['acres', 'latest', 'month', 'name', 'pending', 'seen', 'series', 'week']);
    assert.deepEqual([north.name, north.acres, north.week.change, north.week.backing, unmapped.name, unmapped.acres], ['North', 41.3, -0.17, 'two', 'Unmapped', null]);
    assert.deepEqual(north.series, [[380, 0.312], [8, 0.8], [4, 0.71], [0, 0.63]].map(([ago, value]) => ({ date: at(ago), value, status: 'ok' })));
    assert.equal(made.body.method, METHOD);
    assert.deepEqual(JSON.parse(JSON.stringify(made.body)), made.body, 'plain JSON: what is stored is what was made');
  });
  test('no ids, places or notes: outsiders read it by link', () => {
    const text = JSON.stringify(made);
    for (const no of ['zone-id', 'farm-id', 'SECRET NOTE', '42.01', '-93.68', 'intent', 'cloud_pct']) assert.ok(!text.includes(no), no);
  });
  test('the source line says what it cannot tell and carries the Copernicus notice with the years used', () => {
    assert.equal(made.body.sources.length, 1);
    assert.match(made.body.sources[0], /Sentinel-2.*not its cause.*not been checked against measurements on this farm\. Contains modified Copernicus Sentinel data 2025, 2026\.$/);
  });
  test('with no readings at all there is no report', () => {
    assert.deepEqual(compose({ ...g, crop: [crop('zone-id-1', 'North'), crop('zone-id-2', 'Unmapped')] }, when), { empty: true });
    assert.deepEqual(compose({ farm: FARM, zones: [], crop: [] }, when), { empty: true });
  });
  test('zones with the same name are told apart by a number, never by id', () => {
    assert.deepEqual(distinct(['North', 'South', 'North', 'North (2)', 'North']), ['North (1)', 'South', 'North (3)', 'North (2)', 'North (4)']);
    assert.deepEqual(distinct(['A', 'B']), ['A', 'B']);
    const b = compose({ farm: FARM, zones: [], crop: [crop('zone-id-1', 'North', [7, 0.4], [0, 0.7]), crop('zone-id-2', 'North', [0, 0.5])] }, when).body;
    assert.deepEqual(b.zones.map((z) => z.name), ['North (1)', 'North (2)']);
    assert.ok(b.highlights.some((h) => h.startsWith('North (1): greenness up 0.30')));
    assert.ok(b.highlights.includes('A clear pass, but nothing close enough before it to compare with: North (2).'));
  });
  test('a zone nobody could see still makes a report, and unknown facts about the farm stay unknown', () => {
    const b = compose({ farm: { ...FARM, crops: null, acres: null }, zones: [], crop: [crop('zone-id-1', 'North', [20, 0.66])] }, when).body;
    assert.deepEqual([b.farm, b.zones[0].seen, b.zones[0].week], [{ name: 'Home Farm', crops: [], acres: null }, false, null]);
    assert.deepEqual(b.highlights, ['No clear satellite pass to compare in this period: North.']);
  });
});
