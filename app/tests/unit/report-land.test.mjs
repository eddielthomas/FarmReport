// The land report's rules: what an outline must be, and what the report says and leaves out.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkName, checkOutline, checkSize, isFresh, within, gather, due, compose, unreached, MAX_POINTS, MAX_SPAN_DEG, NAME_MAX, SLOPE_CLASSES } from '../../api/v1/farm/features/report-land/rules.mjs';

const ring = (lon = -93.5, lat = 42, d = 0.01) => [[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]];
const square = (...a) => ({ type: 'Polygon', coordinates: [ring(...a)] });
const why = (v) => checkOutline(v).error;

describe('the name', () => {
  test('is tidied, and must be there and short', () => {
    assert.deepEqual(checkName('  North\tquarter \n of  Sec. 12 '), { name: 'North quarter of Sec. 12' });
    for (const v of [undefined, null, 7, ['x'], { a: 1 }, '', '   ', '\n\u0000']) assert.deepEqual(checkName(v), { error: 'name_required' }, JSON.stringify(v));
    assert.deepEqual(checkName('x'.repeat(NAME_MAX)), { name: 'x'.repeat(NAME_MAX) });
    assert.deepEqual(checkName('x'.repeat(NAME_MAX + 1)), { error: 'name_too_long' });
  });
  test('invisible characters are taken out, and a name needs a letter or a number', () => {
    for (const v of ['\u200b', '\u202e', '\u200b\u200c\u200d\ufeff', '\u2028\u2029', '\u2066\u2069', ' - . - ', '\u00ad']) assert.deepEqual(checkName(v), { error: 'name_required' }, JSON.stringify(v));
    assert.deepEqual(checkName('\u202eMiller\u200b place'), { name: 'Miller place' }, 'a direction override cannot flip the title');
    assert.deepEqual(checkName('Sec. 12'), { name: 'Sec. 12' });
    assert.deepEqual(checkName('Ferme Côté'), { name: 'Ferme Côté' });
    assert.deepEqual(checkName('12'), { name: '12' });
  });
});

describe('the outline', () => {
  test('a polygon or several, with only longitude and latitude kept', () => {
    assert.deepEqual(checkOutline(square()), { points: 5, geometry: square() });
    const tall = { type: 'Polygon', coordinates: [ring().map(([x, y]) => [x, y, 312.5])], bbox: [0, 0, 1, 1], extra: 'ignored' };
    assert.deepEqual(checkOutline(tall), { points: 5, geometry: square() });
    const two = { type: 'MultiPolygon', coordinates: [[ring()], [ring(-93.4, 42.1), ring(-93.398, 42.102, 0.002)]] };
    assert.deepEqual(checkOutline(two), { points: 15, geometry: two });
  });
  test('anything that is not one is refused, and says why', () => {
    for (const v of [undefined, null, 'POLYGON((0 0,1 0,1 1,0 0))', 5, [square()]]) assert.equal(why(v), 'outline_required', JSON.stringify(v));
    for (const type of ['Point', 'LineString', 'Feature', 'FeatureCollection', 'GeometryCollection', 'polygon', undefined]) assert.equal(why({ type, coordinates: [ring()] }), 'outline_not_polygon', String(type));
    const bad = [undefined, null, 'x', [], [ring(), 'x'], [[[1, 2], 'x', [1, 2], [1, 2]]], [[[1], [1, 2], [2, 2], [1]]], [[[1, 2, 3, 4], [2, 2], [2, 3], [1, 2, 3, 4]]],
      [[['1', '2'], [2, 2], [2, 3], ['1', '2']]], [[[NaN, 2], [2, 2], [2, 3], [NaN, 2]]], [[[Infinity, 2], [2, 2], [2, 3], [Infinity, 2]]], [[[null, 2], [2, 2], [2, 3], [null, 2]]]];
    for (const coordinates of bad) assert.equal(why({ type: 'Polygon', coordinates }), 'outline_bad_coordinates', JSON.stringify(coordinates));
    for (const coordinates of [undefined, [], [ring()], [[ring()], []], [[ring()], 'x']]) assert.equal(why({ type: 'MultiPolygon', coordinates }), 'outline_bad_coordinates', JSON.stringify(coordinates));
  });
  test('a ring must have three corners and end where it starts', () => {
    assert.equal(why({ type: 'Polygon', coordinates: [ring().slice(0, 4)] }), 'outline_ring_open');
    assert.equal(why({ type: 'Polygon', coordinates: [[[0, 0], [1, 1], [0, 0]]] }), 'outline_ring_open');
    assert.equal(why({ type: 'Polygon', coordinates: [[]] }), 'outline_ring_open');
    assert.equal(why({ type: 'Polygon', coordinates: [ring(), ring().slice(1)] }), 'outline_ring_open', 'holes too');
  });
  test('it must be on the earth, longitude first', () => {
    assert.equal(why(square(-181, 42)), 'outline_off_the_map');
    assert.equal(why(square(179.995, 42)), 'outline_off_the_map');
    assert.equal(why(square(-93.5, 89.995)), 'outline_off_the_map');
    assert.equal(why({ type: 'Polygon', coordinates: [ring().map(([x, y]) => [y, x])] }), 'outline_off_the_map', 'latitude and longitude swapped');
    assert.equal(why({ type: 'Polygon', coordinates: [[[443000, 4650000], [443400, 4650000], [443400, 4650400], [443000, 4650000]]] }), 'outline_off_the_map', 'metres, not degrees');
    assert.equal(why(square(179.98, -89.99)), 'outline_outside_us', 'on the earth, but nowhere the maps cover');
  });
  test('it must be somewhere the maps could cover: the United States and its islands', () => {
    for (const [lon, lat, where] of [[2.35, 48.85, 'France'], [-97, 49.6, 'Manitoba'], [-58.4, -34.6, 'Argentina'], [0, 0, 'the sea off Africa'], [-100, 20, 'Mexico']]) {
      assert.equal(why(square(lon, lat)), 'outline_outside_us', where);
    }
    for (const [lon, lat, where] of [[-93.5, 42, 'Iowa'], [-124.3, 40.5, 'the California coast'], [-147.7, 64.8, 'Alaska'], [-155.5, 19.6, 'Hawaii'],
      [-66.5, 18.2, 'Puerto Rico'], [144.8, 13.45, 'Guam'], [-170.7, -14.3, 'American Samoa'], [178, 52, 'the western Aleutians'], [-97, 49.49, 'just south of Canada']]) {
      assert.equal(why(square(lon, lat)), undefined, where);
    }
  });
  test('it may not be spread wider or taller than the limit', () => {
    assert.equal(MAX_SPAN_DEG <= 4000 / 10800, true, 'no wider than the slope reader reads (MAX_SIDE in land_reader.py)');
    assert.equal(why(square(-93.5, 42, MAX_SPAN_DEG)), undefined);
    assert.equal(why(square(-93.5, 42, MAX_SPAN_DEG + 0.01)), 'outline_too_spread_out');
    assert.equal(why({ type: 'MultiPolygon', coordinates: [[ring()], [ring(-93.5, 43)]] }), 'outline_too_spread_out', 'two pieces far apart');
    assert.equal(why({ type: 'Polygon', coordinates: [[[-120, 40], [-80, 40], [-80, 40.00001], [-120, 40]]] }), 'outline_too_spread_out', 'a sliver across the country');
  });
  test('it may not have more corners than the limit, however they are split up', () => {
    const many = (n) => { const around = Array.from({ length: n - 1 }, (_, i) => [-93.5 + 0.1 * Math.cos((2 * Math.PI * i) / n), 42 + 0.1 * Math.sin((2 * Math.PI * i) / n)]); return [...around, around[0]]; };
    assert.equal(checkOutline({ type: 'Polygon', coordinates: [many(MAX_POINTS)] }).points, MAX_POINTS);
    assert.equal(why({ type: 'Polygon', coordinates: [many(MAX_POINTS + 1)] }), 'outline_too_many_points');
    assert.equal(why({ type: 'MultiPolygon', coordinates: Array.from({ length: MAX_POINTS / 5 + 1 }, () => [ring()]) }), 'outline_too_many_points');
    assert.equal(why({ type: 'Polygon', coordinates: [Array(MAX_POINTS + 1).fill('junk')] }), 'outline_too_many_points', 'counted before it is read');
  });
});

describe('the size', () => {
  test('between a tenth of an acre and 60,000 acres', () => {
    assert.deepEqual([0.1, 160, 60_000].map(checkSize), [null, null, null]);
    assert.deepEqual([0, 0.09, -5, NaN, undefined, null].map(checkSize), Array(6).fill('outline_too_small'));
    assert.equal(checkSize(60_000.1), 'outline_too_large');
  });
});

describe('answers we kept', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  test('are used for 180 days, then asked for again', () => {
    assert.equal(isFresh('2026-12-18T11:00:00Z', now), true);
    assert.equal(isFresh('2026-06-22T12:00:00Z', now), true);
    assert.equal(isFresh('2026-06-21T12:00:00Z', now), false);
    assert.equal(isFresh(undefined, now), false);
    assert.equal(isFresh('not a date', now), false);
  });
});

describe('waiting for a map', () => {
  test('its answer or its failure, if it comes in time', async () => {
    assert.equal(await within(Promise.resolve(7), 50), 7);
    await assert.rejects(within(Promise.reject(new Error('down')), 50), /down/);
  });
  test('otherwise we stop waiting, and a late failure harms nothing', async () => {
    const started = Date.now();
    const late = new Promise((_, reject) => { setTimeout(() => reject(new Error('late')), 250); });
    await assert.rejects(within(late, 20), /no answer within/);
    assert.ok(Date.now() - started < 200, 'did not wait for it');
    await new Promise((r) => { setTimeout(r, 300); });   // the late failure arrives: no unhandled rejection
  });
});

describe('asking the maps', () => {
  const NOW = Date.parse('2026-12-18T15:00:00Z'); const AT_NOW = '2026-12-18T15:00:00.000Z';
  const RECENT = '2026-09-01T00:00:00.000Z'; const LONG_AGO = '2026-03-02T09:00:00.000Z';
  // Stand-ins: `says` is each map's answer, an Error to fail, or a number of ms to be slow.
  const maps = (says = {}) => {
    const asked = []; const stored = [];
    const ask = Object.fromEntries(['soil', 'crops', 'terrain'].map((part) => [part, async () => {
      asked.push(part);
      if (says[part] instanceof Error) throw says[part];
      if (typeof says[part] === 'number') await new Promise((r) => { setTimeout(r, says[part]); });
      return typeof says[part] === 'object' ? says[part] : { data: { from: part } };
    }]));
    return { asked, stored, ask, keep: async (part, got) => { stored.push([part, got]); } };
  };
  const run = (m, kept, waitMs = 1000) => gather({ kept, ask: m.ask, keep: m.keep, waitMs, now: NOW });

  test('each map is asked once, and its answer is kept with the time it was read', async () => {
    const m = maps();
    const parts = await run(m, undefined);
    assert.deepEqual(parts, { soil: { data: { from: 'soil' }, at: AT_NOW }, crops: { data: { from: 'crops' }, at: AT_NOW }, terrain: { data: { from: 'terrain' }, at: AT_NOW } });
    assert.deepEqual([m.asked.sort(), m.stored.map(([part]) => part).sort()], [['crops', 'soil', 'terrain'], ['crops', 'soil', 'terrain']]);
    assert.deepEqual(m.stored.find(([part]) => part === 'soil')[1], parts.soil);
  });
  test('an answer newer than 180 days is used as it is and not asked for again', async () => {
    const m = maps();
    const kept = { soil: { data: { from: 'before' }, at: RECENT }, crops: { none: 'no_map', at: RECENT }, terrain: null };
    const parts = await run(m, kept);
    assert.deepEqual([parts.soil, parts.crops, parts.terrain.data], [kept.soil, kept.crops, { from: 'terrain' }]);
    assert.deepEqual([m.asked, m.stored.length], [['terrain'], 1]);
  });
  test('"the map does not cover this" is an answer too, and is kept', async () => {
    const m = maps({ crops: { none: 'no_map' } });
    assert.deepEqual((await run(m)).crops, { none: 'no_map', at: AT_NOW });
    assert.deepEqual(m.stored.find(([part]) => part === 'crops')[1], { none: 'no_map', at: AT_NOW });
  });
  test('a map that fails keeps nothing; the others still answer', async () => {
    const m = maps({ soil: new Error('maintenance') }); const noted = [];
    const parts = await gather({ kept: undefined, ask: m.ask, keep: m.keep, waitMs: 1000, now: NOW, note: (part, e) => noted.push([part, e.message]) });
    assert.deepEqual([parts.soil, parts.crops.data, parts.terrain.data], [{ failed: true }, { from: 'crops' }, { from: 'terrain' }]);
    assert.deepEqual([m.stored.map(([part]) => part).sort(), noted], [['crops', 'terrain'], [['soil', 'maintenance']]]);
  });
  test('after 180 days it is asked again; if the map is down then, the old answer is used and marked old', async () => {
    const kept = { soil: { data: { from: 'before' }, at: LONG_AGO }, crops: { data: { from: 'before' }, at: LONG_AGO }, terrain: { none: 'no_map', at: LONG_AGO } };
    const m = maps({ soil: new Error('down'), terrain: new Error('down') });
    const parts = await run(m, kept);
    assert.deepEqual(parts.soil, { data: { from: 'before' }, at: LONG_AGO, old: true });
    assert.deepEqual(parts.crops, { data: { from: 'crops' }, at: AT_NOW }, 'read again, and newer');
    assert.deepEqual(parts.terrain, { none: 'no_map', at: LONG_AGO, old: true }, 'an old "not covered" is still what we knew, and dated');
    assert.deepEqual([m.asked.sort(), m.stored.map(([part]) => part)], [['crops', 'soil', 'terrain'], ['crops']]);
  });
  test('a part never answered that fails now is not reached, not "not covered"', async () => {
    const m = maps({ terrain: new Error('down') });
    assert.deepEqual((await run(m, { soil: null, crops: null, terrain: null })).terrain, { failed: true });
  });
  test('says when every question has ended, late ones too, so the outline can be asked about again', async () => {
    const m = maps({ soil: 200 }); let done = 0; const started = Date.now();
    await gather({ kept: undefined, ask: m.ask, keep: m.keep, waitMs: 20, now: NOW, finished: () => { done = Date.now() - started; } });
    assert.equal(done, 0, 'not while the soil survey is still answering');
    await new Promise((r) => { setTimeout(r, 300); });
    assert.ok(done >= 190, `after the late answer (${done} ms)`);
    let quick = false;
    await gather({ kept: { soil: { data: {}, at: AT_NOW }, crops: { data: {}, at: AT_NOW }, terrain: { none: 'no_map', at: AT_NOW } }, ask: m.ask, keep: m.keep, waitMs: 20, now: NOW, finished: () => { quick = true; } });
    await new Promise((r) => { setImmediate(r); });
    assert.equal(quick, true, 'nothing asked: finished at once');
  });
  test('only parts never answered, or answered over 180 days ago, are due', () => {
    assert.deepEqual(due(undefined, NOW), ['soil', 'crops', 'terrain']);
    assert.deepEqual(due({ soil: { data: {}, at: RECENT }, crops: { none: 'no_map', at: LONG_AGO }, terrain: null }, NOW), ['crops', 'terrain']);
    assert.deepEqual(due({ soil: { data: {}, at: RECENT }, crops: { none: 'no_map', at: RECENT }, terrain: { data: {}, at: AT_NOW } }, NOW), []);
  });
  test('a slow map is not waited for, and its late answer is still kept for next time', async () => {
    const m = maps({ soil: 300 });
    const started = Date.now();
    const parts = await run(m, undefined, 40);
    assert.ok(Date.now() - started < 250, 'did not wait for it');
    assert.deepEqual([parts.soil, parts.crops.data, m.stored.map(([part]) => part).sort()], [{ failed: true }, { from: 'crops' }, ['crops', 'terrain']]);
    await new Promise((r) => { setTimeout(r, 350); });
    assert.deepEqual(m.stored.find(([part]) => part === 'soil')[1], { data: { from: 'soil' }, at: AT_NOW });
  });
  test('an answer that could not be stored fails that part and no other', async () => {
    const m = maps();
    const parts = await gather({ kept: undefined, ask: m.ask, waitMs: 1000, now: NOW, keep: async (part) => { if (part === 'crops') throw new Error('disk'); } });
    assert.deepEqual([parts.soil.data, parts.crops, parts.terrain.data], [{ from: 'soil' }, { failed: true }, { from: 'terrain' }]);
  });
});

const AT = '2026-12-18T15:00:00.000Z';
const SOIL = { soils: [{ name: 'Clarion loam', share: 0.65, drainage: 'Well drained', water_in: 7.1, flooding: null, organic_pct: 3, ph: 6.2, sand_pct: 45, clay_pct: 21 },
  { name: 'Coland clay loam', share: 0.3, drainage: 'Poorly drained', water_in: 8, flooding: 'Occasional', organic_pct: 7, ph: 6.7, sand_pct: 22, clay_pct: null }],
others: 0, drainage: [{ name: 'Well drained', share: 0.65 }, { name: 'Poorly drained', share: 0.3 }], mapped: 0.95 };
const years = (n) => Array.from({ length: n }, (_, i) => ({ year: 2025 - i, cover: i % 2 ? [{ name: 'Soybeans', share: 0.9 }] : [{ name: 'Corn', share: 0.88 }, { name: 'Grass/Pasture', share: 0.1 }] }));
const TERRAIN = { low_ft: 984, high_ft: 1017, slope_mean_pct: 3.1, slope_shares: [0.4, 0.4, 0.2, 0, 0] };
const ALL = { soil: { data: SOIL, at: AT }, crops: { data: { years: years(10) }, at: AT }, terrain: { data: TERRAIN, at: AT } };
const SHAPE = { type: 'MultiPolygon', coordinates: [[ring()]] };
const make = (parts, more = {}) => compose({ name: 'North quarter', acres: 158.2491, near: { lat: 42, lon: -93.5 }, shape: SHAPE, parts, ...more });

describe('the report', () => {
  test('holds the outline, every part, and each source with what it cannot tell', () => {
    const b = make(ALL);
    assert.deepEqual([b.name, b.acres, b.near, b.shape], ['North quarter', 158.2, { lat: 42, lon: -93.5 }, SHAPE]);
    assert.deepEqual([b.soil, b.crops.years.length], [SOIL, 10]);
    assert.deepEqual(b.terrain, { low_ft: 984, high_ft: 1017, slope_mean_pct: 3.1, slopes: SLOPE_CLASSES.map((label, i) => ({ label, share: TERRAIN.slope_shares[i] })) });
    assert.deepEqual(b.highlights, ['Main soil: Clarion loam, 65% of the outline.', 'Most common drainage class: well drained, 65% of the outline.',
      '2025, the newest year mapped: Corn 88%, Grass/Pasture 10%.', 'Average slope 3.1%, from 984 to 1,017 ft above sea level.']);
    assert.equal(b.sources.length, 3);
    assert.match(b.sources[0], /Natural Resources Conservation Service.*SSURGO.*read Dec 18, 2026.*does not replace a soil test.*does not show tile drains/);
    assert.match(b.sources[1], /National Agricultural Statistics Service, Cropland Data Layer.*read Dec 18, 2026.*85 to 95%.*does not show yields/);
    assert.match(b.sources[2], /U\.S\. Geological Survey, National Geospatial Program.*read Dec 18, 2026.*do not show/);
    assert.deepEqual(b.missing, ['Soil: the survey covers 95% of this outline. The rest is not mapped.']);
  });
  test('a part the map does not cover, or that could not be reached, is missing and says which', () => {
    const b = make({ soil: { failed: true }, crops: { data: { years: years(4) }, at: AT }, terrain: { none: 'no_map', at: AT } });
    assert.deepEqual([b.soil, b.terrain, b.crops.years.length], [null, null, 4]);
    assert.deepEqual(b.missing, ['No soil and drainage: the USDA soil survey could not be reached when this report was made.',
      'No slope and height: the USGS elevation map does not cover this place.', 'Crop history: 4 of the last 10 mapped years could be read for this outline.']);
    assert.equal(b.sources.length, 1, 'only the sources that gave something');
    assert.equal(b.highlights.at(-2), 'Not in this report: soil and drainage; slope and height. The reason is under "What is missing".');
    assert.ok(!b.highlights.some((h) => /soil:|slope \d/i.test(h)));
  });
  test('a full report is charged', () => {
    assert.equal(make(ALL).charged, true);
    assert.ok(!make(ALL).highlights.some((h) => /charged/i.test(h)));
  });
  test('a part that could not be reached makes the report free, and it says which part', () => {
    const b = make({ ...ALL, soil: { failed: true } });
    assert.equal(b.charged, false);
    assert.equal(b.highlights.at(-1), 'Not charged: soil and drainage could not be reached, so this report cost no credits. Make it again later for the whole report.');
    assert.ok(b.missing.includes('No soil and drainage: the USDA soil survey could not be reached when this report was made.'));
    const two = make({ soil: null, crops: { data: { years: years(10) }, at: AT }, terrain: { failed: true } });
    assert.equal(two.charged, false);
    assert.equal(two.highlights.at(-1), 'Not charged: soil and drainage; slope and height could not be reached, so this report cost no credits. Make it again later for the whole report.');
  });
  test('an answer the map gave, or an older answer used, is a part that came back: charged', () => {
    assert.equal(make({ ...ALL, terrain: { none: 'no_map', at: AT } }).charged, true, 'the map said it does not cover this place');
    assert.equal(make({ ...ALL, crops: { none: 'outline_too_small', at: AT } }).charged, true, 'our reader limit');
    assert.equal(make({ ...ALL, soil: { data: SOIL, at: '2026-03-02T09:00:00Z', old: true } }).charged, true, 'an earlier answer, dated');
    assert.equal(make({ ...ALL, terrain: { none: 'no_map', at: '2026-03-02T09:00:00Z', old: true } }).charged, true, 'an earlier "does not cover"');
    assert.deepEqual(unreached({ ...ALL, crops: { failed: true }, terrain: undefined }), ['crops', 'terrain']);
    assert.deepEqual(unreached(ALL), []);
  });
  test('each reason a map gives has its own words, and an unknown one is not guessed at', () => {
    const said = (none) => make({ ...ALL, crops: { none, at: AT } }).missing[0];
    assert.equal(said('no_map'), "No crop history: USDA's Cropland Data Layer does not cover this place.");
    assert.equal(said('outline_too_small'), 'No crop history: we do not read it for an outline this small.', 'our limit, not the map\'s');
    assert.equal(said('outline_too_large'), 'No crop history: we do not read it for an outline this large.');
    assert.equal(said('something_new'), "No crop history: USDA's Cropland Data Layer has nothing for this outline.");
    assert.equal(said('__proto__'), "No crop history: USDA's Cropland Data Layer has nothing for this outline.");
  });
  test('an older answer used because the map was down says how old it is', () => {
    const b = make({ ...ALL, soil: { data: SOIL, at: '2026-03-02T09:00:00Z', old: true } });
    assert.ok(b.soil);
    assert.match(b.sources[0], /read Mar 2, 2026/);
    assert.equal(b.missing[0], 'Soil and drainage: the USDA soil survey could not be reached for this report, so this is what it said on Mar 2, 2026.');
  });
  test('an older "does not cover this place" used because the map was down says so, with its date', () => {
    const b = make({ ...ALL, terrain: { none: 'no_map', at: '2026-03-02T09:00:00Z', old: true } });
    assert.equal(b.terrain, null);
    assert.ok(b.missing.includes('No slope and height: the USGS elevation map could not be reached for this report. When we last asked, on Mar 2, 2026, it did not cover this place.'), b.missing.join(' / '));
  });
  test('nothing at all is no report', () => {
    assert.equal(make({ soil: { none: 'no_map', at: AT }, crops: { none: 'no_map', at: AT }, terrain: { failed: true } }), null);
    assert.equal(make({ soil: null, crops: undefined }), null);
    assert.equal(make(undefined), null);
  });
  test('what the maps left blank stays blank', () => {
    const bare = { soils: [{ name: 'Water', share: 1, drainage: null, water_in: null, flooding: null, organic_pct: null, ph: null, sand_pct: null, clay_pct: null }], others: 0, drainage: [{ name: 'Not rated', share: 1 }], mapped: 1 };
    const b = make({ soil: { data: bare, at: AT }, crops: null, terrain: { data: { ...TERRAIN, slope_shares: [1] }, at: AT } });
    assert.deepEqual(b.soil.soils[0], bare.soils[0]);
    assert.deepEqual(b.terrain.slopes.map((s) => s.share), [1, null, null, null, null]);
    assert.deepEqual(b.highlights.slice(0, 2), ['Main soil: Water, 100% of the outline.', 'Average slope 3.1%, from 984 to 1,017 ft above sea level.'], 'no drainage line when the survey did not rate it');
    assert.ok(!JSON.stringify(b).includes('undefined'));
  });
  test('holds nothing but what it was given: no ids, no people', () => {
    assert.deepEqual(Object.keys(make(ALL)).sort(), ['acres', 'charged', 'crops', 'highlights', 'missing', 'name', 'near', 'shape', 'soil', 'sources', 'terrain']);
  });
});
