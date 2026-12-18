// Regional outlook: the rules that turn county numbers into a region's picture.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  boxFor, cleanCounties, saysUS, usDate, summarize, droughtStatus, outlookMonth, readOutlook, joinOutlook, outlookStatus, view,
} from '../../api/v1/farm/features/regional-outlook/rules.mjs';
import {
  headline, compareLine, missingNote, outsideNote, oldMapNote, countiesLine, measuredPart, partial,
} from '../../src/crm/features/regional-outlook/words.ts';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-18T15:00:00Z');
// One county in one week, the way the Drought Monitor sends it. `p` is [none, d0, d1, d2, d3, d4].
const row = (fips, date, p, more = {}) => ({
  mapDate: `${date}T00:00:00`, fips, county: 'X County', state: 'IA', none: p[0], d0: p[1], d1: p[2], d2: p[3], d3: p[4], d4: p[5], statisticFormatID: 2, ...more });
const WET = [100, 0, 0, 0, 0, 0]; const DRY = [0, 20, 40, 30, 10, 0];
const TWO = [{ fips: '19015', share: 0.25 }, { fips: '19169', share: 0.75 }];

describe('what leaves us to find the counties', () => {
  test('the bounds are pushed outward to two decimals, never inward', () => {
    assert.deepEqual(boxFor({ west: -93.754, south: 41.951, east: -93.551, north: 42.099 }), [-93.76, 41.95, -93.55, 42.1]);
    assert.deepEqual(boxFor({ west: -93.75, south: 41.95, east: -93.55, north: 42.1 }), [-93.75, 41.95, -93.55, 42.1]);
  });
  test('bounds that make no sense give no box', () => {
    for (const b of [null, {}, { west: 1, south: 1, east: 0, north: 2 }, { west: -181, south: 0, east: 0, north: 1 }, { west: 0, south: 0, east: 1, north: 91 },
      { west: '0', south: 0, east: 1, north: 1 }, { west: NaN, south: 0, east: 1, north: 1 }]) assert.equal(boxFor(b), null, JSON.stringify(b));
  });
  test('dates go out as M/D/YYYY', () => { assert.equal(usDate(Date.parse('2026-01-05T23:00:00Z')), '1/5/2026'); });
});

describe('what comes back as counties', () => {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 0]];
  const poly = { type: 'Polygon', coordinates: [ring] };
  const county = (fips, more = {}) => ({ properties: { fips, countyname: ' Story ', state: 'IA', extra: 'x', ...more }, geometry: poly });
  const shaped = (coordinates, type = 'Polygon') => ({ ...county('19169'), geometry: { type, coordinates } });
  test('counties are kept with their code, name and outline, and nothing else', () => {
    const got = cleanCounties([county('19169'), county('19015', { countyname: 7, state: 'Iowa' }), shaped([[ring], [ring]], 'MultiPolygon')]);
    assert.deepEqual(got.map((c) => [c.fips, c.name, c.state, c.geometry.type, c.geometry.coordinates.length]),
      [['19169', 'Story', 'IA', 'MultiPolygon', 1], ['19015', null, null, 'MultiPolygon', 1], ['19169', 'Story', 'IA', 'MultiPolygon', 2]]);
    assert.deepEqual(Object.keys(got[0]), ['fips', 'name', 'state', 'geometry']);
    assert.deepEqual(got[0].geometry.coordinates, [[ring]]);
  });
  test('outlines are tidied: heights dropped, open rings closed, rings with no area left out', () => {
    const [c] = cleanCounties([shaped([[[0, 0, 9], [1, 0, 9], [1, 1, 9]], [[0.1, 0.1], [0.2, 0.2]]])]);
    assert.deepEqual(c.geometry.coordinates, [[[[0, 0], [1, 0], [1, 1], [0, 0]]]]);
  });
  test('a county with no outline left is skipped', () => {
    const got = cleanCounties([county('19169'), { ...county('19015'), geometry: null }, { ...county('19127'), geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 1]], ring] } },
      { ...county('19079'), geometry: { type: 'MultiPolygon', coordinates: [] } }]);
    assert.deepEqual(got.map((c) => c.fips), ['19169']);
  });
  test('no counties is an answer; something that is not a list of counties is not', () => {
    assert.deepEqual(cleanCounties([]), []);
    for (const x of [null, undefined, 'x', {}, 5, [null], [{}], [county('1916')], [county(19015)], [county('19169'), county('nope')],
      [{ ...county('19169'), geometry: null }]]) assert.equal(cleanCounties(x), null, JSON.stringify(x));
  });
  test('an outline that is not made of positions on the globe is never passed on', () => {
    for (const bad of [shaped('not a shape'), shaped([[['a', 'b'], [1, 0], [1, 1], [0, 0]]]), shaped([[[0, 0], [1, 0], [1, 91], [0, 0]]]), shaped([[[0, 0], [181, 0], [1, 1], [0, 0]]]),
      shaped([[[0, 0], [1, NaN], [1, 1], [0, 0]]]), shaped([[0, 0], [1, 0]]), shaped([ring], 'MultiPolygon'), shaped([ring], 'Point'), shaped([[[0], [1, 0], [1, 1], [0, 0]]]),
      shaped([[null, [1, 0], [1, 1], [0, 0]]]), shaped(['x'])]) {
      assert.equal(cleanCounties([county('19015'), bad]), null, JSON.stringify(bad.geometry));
    }
  });
});

describe('the share of a region in each drought class', () => {
  test('each county counts for as much of the region as lies in it', () => {
    const s = summarize(TWO, [row('19015', '2026-12-15', DRY), row('19169', '2026-12-15', WET)]);
    assert.deepEqual(s.shares, { none: 75, d0: 5, d1: 10, d2: 7.5, d3: 2.5, d4: 0 });
    assert.deepEqual([s.map_date, s.in_drought, s.measured], ['2026-12-15', 20, 1]);
  });
  test('abnormally dry is not counted as drought', () => {
    assert.equal(summarize([{ fips: '19169', share: 1 }], [row('19169', '2026-12-15', [40, 60, 0, 0, 0, 0])]).in_drought, 0);
  });
  test('the newest map is used, and the change is against the map four weeks before it', () => {
    const s = summarize(TWO, [
      row('19015', '2026-12-15', DRY), row('19169', '2026-12-15', WET), row('19015', '2026-12-08', WET), row('19169', '2026-12-08', WET),
      row('19015', '2026-11-17', WET), row('19169', '2026-11-17', [60, 20, 20, 0, 0, 0])]);
    assert.deepEqual([s.map_date, s.in_drought, s.before.map_date, s.before.in_drought, s.change], ['2026-12-15', 20, '2026-11-17', 15, 5]);
    assert.deepEqual(s.before.shares, { none: 70, d0: 15, d1: 15, d2: 0, d3: 0, d4: 0 });
  });
  test('less drought than a month ago is a negative change', () => {
    const s = summarize([{ fips: '19169', share: 1 }], [row('19169', '2026-12-15', WET), row('19169', '2026-11-17', DRY)]);
    assert.equal(s.change, -80);
  });
  test('no map four weeks back: no comparison, and no other week stands in for it', () => {
    const s = summarize(TWO, [row('19015', '2026-12-15', DRY), row('19169', '2026-12-15', WET), row('19015', '2026-11-24', WET), row('19169', '2026-11-24', WET)]);
    assert.deepEqual([s.before, s.change, s.no_compare], [null, null, 'no_map']);
  });
  test('a comparison there is says why there is none, and none is given when there is one', () => {
    const missingNow = summarize(TWO, [row('19015', '2026-12-15', DRY), row('19015', '2026-11-17', WET), row('19169', '2026-11-17', WET)]);
    assert.deepEqual([missingNow.before, missingNow.no_compare], [null, 'part_missing']);
    const both = summarize(TWO, [row('19015', '2026-12-15', DRY), row('19169', '2026-12-15', WET), row('19015', '2026-11-17', WET), row('19169', '2026-11-17', WET)]);
    assert.equal(both.no_compare, null);
  });
  test('a county with no numbers is left out and reported, never read as no drought', () => {
    const s = summarize(TWO, [row('19015', '2026-12-15', DRY)]);
    assert.deepEqual([s.shares.none, s.in_drought, s.measured], [0, 80, 0.25]);
  });
  test('a county missing only in the earlier week: no comparison of two different areas', () => {
    const s = summarize(TWO, [row('19015', '2026-12-15', DRY), row('19169', '2026-12-15', WET), row('19169', '2026-11-17', WET)]);
    assert.deepEqual([s.measured, s.before, s.change, s.no_compare], [1, null, null, 'part_missing']);
  });
  test('rows that cannot be trusted are not used', () => {
    const bad = [
      row('19169', '2026-12-15', [100, 60, 40, 30, 10, 0], { statisticFormatID: 1 }),   // the cumulative kind
      row('19169', '2026-12-15', [100, 60, 40, 30, 10, 0]),                               // does not add up to the county
      row('19169', '2026-12-15', [50, 0, 0, 0, 0, 0]),
      row('19169', '2026-12-15', ['100', 0, 0, 0, 0, 0]),
      row('19169', '2026-12-15', [110, -10, 0, 0, 0, 0]),
      row('19169', '2026-12-15', [100, 0, 0, 0, 0, null]),
      row('19169', 'yesterday', WET), row(19169, '2026-12-15', WET), row('1916', '2026-12-15', WET), null, 'x',
    ];
    for (const b of bad) assert.equal(summarize([{ fips: '19169', share: 1 }], [b]), null, JSON.stringify(b));
    assert.equal(summarize([{ fips: '19169', share: 1 }], [...bad, row('19169', '2026-12-08', DRY)]).map_date, '2026-12-08');
  });
  test('small rounding in the source is tolerated', () => {
    assert.equal(summarize([{ fips: '19169', share: 1 }], [row('19169', '2026-12-15', [97.76, 2.23, 0, 0, 0, 0])]).shares.d0, 2.2);
  });
  test('nothing in, nothing out', () => {
    assert.equal(summarize([], [row('19169', '2026-12-15', WET)]), null);
    assert.equal(summarize(TWO, []), null); assert.equal(summarize(TWO, null), null); assert.equal(summarize(null, null), null);
    assert.equal(summarize(TWO, [row('06019', '2026-12-15', WET)]), null, 'numbers for other counties are not ours');
    assert.equal(summarize([{ fips: '19169', share: 0 }], [row('19169', '2026-12-15', WET)]), null);
  });
  test('a map is old after two weeks, and none is none', () => {
    assert.equal(droughtStatus({ map_date: '2026-12-15' }, NOW), 'ok');
    assert.equal(droughtStatus({ map_date: '2026-12-04' }, NOW), 'ok');
    assert.equal(droughtStatus({ map_date: '2026-12-03' }, NOW), 'old');
    assert.equal(droughtStatus(null, NOW), 'unavailable'); assert.equal(droughtStatus({}, NOW), 'unavailable');
  });
});

describe('an empty county answer', () => {
  test('a region the customer says is in the United States', () => {
    for (const c of ['US', 'us', ' USA ', 'U.S.', 'U.S.A.', 'United States', 'united states of america']) assert.equal(saysUS(c), true, c);
  });
  test('anything else, including nothing, is not', () => {
    for (const c of [null, undefined, '', 'FR', 'Canada', 'USSR', 'Mexico', 'US Virgin', 5]) assert.equal(saysUS(c), false, String(c));
  });
});

describe("NOAA's one-month outlook", () => {
  const area = (cat, prob, more = {}) => ({ attributes: { fcst_date: Date.parse('2026-12-17T00:00:00Z'), valid_seas: 'Jan 2027', prob, cat, ...more } });
  test('the month it is for', () => {
    assert.equal(outlookMonth('Jan 2027'), '2027-01'); assert.equal(outlookMonth(' dec 2026 '), '2026-12');
    for (const x of ['JFM 2027', 'January 2027', '2027', '', null, 'Jan 27']) assert.equal(outlookMonth(x), null, String(x));
  });
  test('a lean, with the edge of its band', () => {
    assert.deepEqual(readOutlook([area('Above', 40)]), { month: '2027-01', issued: '2026-12-17', lean: 'above', prob: 40 });
    assert.deepEqual(readOutlook([area('Below', 33)]), { month: '2027-01', issued: '2026-12-17', lean: 'below', prob: 33 });
    assert.equal(readOutlook([area('Normal', 40)]).lean, 'near');
  });
  test('equal chances has no number of its own', () => {
    assert.deepEqual(readOutlook([area('EC', 33)]), { month: '2027-01', issued: '2026-12-17', lean: 'equal', prob: null });
  });
  test('nothing under the point means the outlook does not reach there', () => { assert.deepEqual(readOutlook([]), { outside: true }); });
  test('on the edge of two bands: the stronger one wins, and a lean wins over equal chances', () => {
    assert.equal(readOutlook([area('Above', 40), area('Above', 50)]).prob, 50); assert.equal(readOutlook([area('Above', 50), area('Above', 40)]).prob, 50);
    assert.deepEqual([readOutlook([area('EC', 33), area('Below', 40)]).lean, readOutlook([area('Below', 40), area('EC', 33)]).lean], ['below', 'below']);
  });
  test('what cannot be read is not guessed', () => {
    assert.equal(readOutlook([area('Above', 33), area('Above', 40), area('Above', 50)]), null, 'an answer for the whole country is not an answer for this point');
    for (const f of [[area('Above', 40), area('Below', 40)], [area('Warm', 40)], [area('Above', 12)], [area('Above', '40')], [area('Above', 40, { valid_seas: 'JFM 2027' })],
      [area('Above', 40), area('Above', 50, { valid_seas: 'Feb 2027' })], [{}], [null], null, 'x', {}]) assert.equal(readOutlook(f), null, JSON.stringify(f));
    assert.equal(readOutlook([area('Above', 40, { fcst_date: 'soon' })]).issued, null);
  });
  test('temperature and precipitation are one outlook only when both were read, for the same month', () => {
    const t = readOutlook([area('Above', 40)]); const r = readOutlook([area('EC', 33)]);
    assert.deepEqual(joinOutlook(t, r), { month: '2027-01', issued: '2026-12-17', temp: { lean: 'above', prob: 40 }, rain: { lean: 'equal', prob: null } });
    assert.equal(joinOutlook(t, null), null); assert.equal(joinOutlook(null, r), null);
    assert.equal(joinOutlook(t, { ...r, month: '2027-02' }), null);
    assert.deepEqual(joinOutlook({ outside: true }, { outside: true }), { outside: true });
    assert.deepEqual(joinOutlook({ outside: true }, r), { month: '2027-01', issued: '2026-12-17', temp: null, rain: { lean: 'equal', prob: null } });
    assert.equal(joinOutlook(t, { ...r, issued: '2026-12-31' }).issued, '2026-12-31');
  });
  test('an outlook is old once its month is over', () => {
    const o = { month: '2027-01', issued: '2026-12-17', temp: null, rain: null };
    assert.equal(outlookStatus(o, NOW), 'ok'); assert.equal(outlookStatus(o, Date.parse('2027-01-31T23:00:00Z')), 'ok');
    assert.equal(outlookStatus(o, Date.parse('2027-02-01T00:00:00Z')), 'old');
    assert.equal(outlookStatus({ month: '2026-12' }, Date.parse('2027-01-01T00:00:00Z')), 'old');
    assert.equal(outlookStatus({ outside: true }, NOW), 'unsupported'); assert.equal(outlookStatus(null, NOW), 'unavailable'); assert.equal(outlookStatus({ month: 'x' }, NOW), 'unavailable');
  });
});

describe('what the customer sees for a region', () => {
  const region = { id: 'r1', name: 'Central Iowa', area: 'Iowa', shape: 'abc' };
  const counties = [{ fips: '19015', name: 'Boone', state: 'IA', share: 0.2 }, { fips: '19169', name: 'Story', state: 'IA', share: 0.7 },
    { fips: '19127', name: 'Marshall', state: 'IA', share: 0.04 }, { fips: '19079', name: 'Hamilton', state: 'IA', share: 0.05 }];
  const drought = { map_date: '2026-12-15', shares: { none: 75, d0: 5, d1: 10, d2: 7.5, d3: 2.5, d4: 0 }, in_drought: 20, measured: 1, before: null, change: null };
  const outlook = { month: '2027-01', issued: '2026-12-17', temp: { lean: 'above', prob: 40 }, rain: null };
  const row = { shape: 'abc', counties, covered: 0.99, drought, outlook, error: null };

  test('everything known', () => {
    const v = view(region, row, NOW);
    assert.deepEqual([v.status, v.covered, v.counties.count, v.drought.status, v.drought.in_drought, v.outlook.status, v.outlook.temp.lean], ['ok', 0.99, 4, 'ok', 20, 'ok', 'above']);
    assert.deepEqual(v.counties.main, [{ name: 'Story', state: 'IA' }, { name: 'Boone', state: 'IA' }, { name: 'Hamilton', state: 'IA' }]);
    assert.equal(JSON.stringify(v).includes('19169'), false, 'county codes stay inside');
  });
  test('no outline, not looked up yet, lookup failed, outside the United States', () => {
    const nothing = { covered: null, counties: null, drought: null, outlook: null };
    assert.deepEqual(view({ ...region, shape: null }, row, NOW), { id: 'r1', name: 'Central Iowa', area: 'Iowa', ...nothing, status: 'no_outline' });
    assert.equal(view(region, null, NOW).status, 'pending');
    assert.equal(view(region, { shape: 'abc', counties: null, error: null }, NOW).status, 'pending');
    assert.equal(view(region, { shape: 'abc', counties: null, error: 'down' }, NOW).status, 'unavailable');
    assert.deepEqual(view(region, { ...row, counties: [], covered: 0 }, NOW), { id: 'r1', name: 'Central Iowa', area: 'Iowa', ...nothing, status: 'unsupported' });
  });
  test('counties found, drought and outlook still on their way: looking it up, not failed', () => {
    const v = view(region, { ...row, drought: null, outlook: null, error: null }, NOW);
    assert.deepEqual([v.status, v.drought, v.outlook], ['pending', null, null]);
    const failed = view(region, { ...row, drought: null, outlook: null, error: 'drought: down; outlook: down' }, NOW);
    assert.deepEqual([failed.status, failed.drought, failed.outlook], ['ok', { status: 'unavailable' }, { status: 'unavailable' }]);
  });
  test("a changed outline never shows the old outline's numbers", () => {
    const v = view({ ...region, shape: 'new' }, row, NOW);
    assert.deepEqual([v.status, v.drought, v.outlook, v.counties], ['pending', null, null, null]);
  });
  test('each part is missing, old or uncovered on its own', () => {
    const v = view(region, { ...row, drought: null, outlook: { outside: true } }, NOW);
    assert.deepEqual([v.status, v.drought, v.outlook], ['ok', { status: 'unavailable' }, { status: 'unsupported' }]);
    const later = view(region, row, NOW + 60 * DAY);
    assert.deepEqual([later.drought.status, later.drought.map_date, later.outlook.status, later.outlook.month], ['old', '2026-12-15', 'old', '2027-01']);
    assert.deepEqual(view(region, { ...row, outlook: null }, NOW).outlook, { status: 'unavailable' });
  });
});

describe('what the panel says', () => {
  const shares = (d1, d0 = 0) => ({ none: 100 - d1 - d0, d0, d1, d2: 0, d3: 0, d4: 0 });
  const d = (more = {}) => ({ status: 'ok', map_date: '2026-12-15', shares: shares(20), in_drought: 20, measured: 1, before: null, change: null, no_compare: 'no_map', ...more });
  test('the whole region measured: the headline is about the region', () => {
    assert.equal(headline(d(), 0.99), '20% of this region is in drought.');
    assert.equal(headline(d({ in_drought: 0, shares: shares(0, 12.5) }), 1), 'No drought. 12.5% of this region is abnormally dry.');
    assert.equal(headline(d({ in_drought: 0, shares: shares(0) }), null), 'No drought or dryness on the map.');
    assert.equal(partial(d(), 0.99), false);
  });
  test('part of the outline outside US counties: the headline says it is about the measured part', () => {
    const h = headline(d({ in_drought: 100, shares: shares(100) }), 0.562);
    assert.equal(h, 'Of the part of this region we have numbers for (56%), 100% is in drought.');
    assert.doesNotMatch(h, /^100% of this region/);
    assert.equal(outsideNote(0.562), "44% of this region's outline lies outside US counties and is not counted.");
    assert.equal(outsideNote(0.99), null); assert.equal(outsideNote(null), null);
  });
  test('a county with no numbers: the headline and the note give the part of the whole region measured', () => {
    const x = d({ in_drought: 80, shares: shares(80), measured: 0.25 });
    assert.equal(headline(x, 1), 'Of the part of this region we have numbers for (25%), 80% is in drought.');
    assert.equal(missingNote(x, 1), 'County numbers were missing for part of this region. The numbers above cover 25% of it.');
    assert.equal(missingNote(d(), 1), null);
  });
  test('both at once: what is measured is the measured share of the covered part', () => {
    const x = d({ measured: 0.5 });
    assert.equal(measuredPart(x, 0.8), 0.4);
    assert.equal(headline(x, 0.8), 'Of the part of this region we have numbers for (40%), 20% is in drought.');
    assert.equal(missingNote(x, 0.8), 'County numbers were missing for part of this region. The numbers above cover 40% of it.');
    assert.equal(headline(d({ in_drought: 0, shares: shares(0, 5), measured: 0.5 }), 1), 'No drought in the part of this region we have numbers for (50%). 5% of that part is abnormally dry.');
    assert.equal(headline(d({ in_drought: 0, shares: shares(0), measured: 0.5 }), 1), 'No drought or dryness on the map in the part of this region we have numbers for (50%).');
  });
  test('the comparison, or why there is none', () => {
    assert.equal(compareLine(d()), 'There is no map from four weeks earlier to compare with.');
    assert.equal(compareLine(d({ no_compare: 'part_missing' })), "We can't compare with four weeks earlier, because numbers for part of this region are missing in one of the two weeks.");
    assert.equal(compareLine(d({ no_compare: undefined })), "We can't compare with four weeks earlier.", 'numbers stored before the reason was kept claim nothing');
    const before = { map_date: '2026-11-17', shares: shares(15), in_drought: 15 };
    assert.equal(compareLine(d({ before, change: 5, no_compare: null })), 'Four weeks earlier (Nov 17) it was 15%.');
    assert.equal(compareLine(d({ before: { ...before, in_drought: 20 }, change: 0, no_compare: null })), 'The same as four weeks earlier (Nov 17).');
  });
  test('an old map carries its date', () => {
    assert.equal(oldMapNote(d({ status: 'old', map_date: '2026-11-24' })), "This is the drought map of Nov 24. We couldn't get a newer one, so it may have changed.");
  });
  test('which counties', () => {
    assert.equal(countiesLine({ count: 1, main: [{ name: 'Story', state: 'IA' }] }), 'Counted from one county: Story, IA.');
    assert.equal(countiesLine({ count: 4, main: [{ name: 'Story', state: 'IA' }, { name: 'Boone', state: null }] }), 'Counted across 4 counties, mostly Story, IA; Boone.');
    assert.equal(countiesLine({ count: 2, main: [{ name: null, state: 'IA' }] }), 'Counted across 2 counties.');
  });
});
