// The orchard panel's rules: which blocks lag, and which sit lowest.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import {
  LAG_GAP, MIN_BLOCKS, FRESH_DAYS, STALE_DAYS, EARLIER_DAYS, MIN_SPREAD_FT, SETTINGS,
  isBlock, median, newestAndEarlier, vigor, frostHint, panel,
} from '../../api/v1/farm/features/orchard/rules.mjs';

const T0 = Date.parse('2026-07-30T17:00:00Z');
const at = (ago) => new Date(T0 - ago * 86_400_000).toISOString();
const now = at(0);
// [days ago, value], … checked the way the platform checks them
const series = (...p) => checkSeries(p.map(([ago, value]) => ({ date: at(ago), value })));
// name → its readings
const farm = (blocks) => Object.entries(blocks).map(([name, readings], i) => ({ id: `id-${i}`, name, acres: 10, readings }));
const by = (v, name) => v.blocks.find((b) => b.name === name);
const lagging = (v) => v.blocks.filter((b) => b.lagging).map((b) => b.name);

describe('the levels', () => {
  test('are the ones the notes and the screen quote', () => {
    assert.deepEqual([LAG_GAP, MIN_BLOCKS, FRESH_DAYS, STALE_DAYS, EARLIER_DAYS, MIN_SPREAD_FT], [0.15, 3, 10, 21, 60, 10]);
    assert.deepEqual([SETTINGS.lag_gap, SETTINGS.min_blocks, SETTINGS.min_spread_ft], [LAG_GAP, MIN_BLOCKS, MIN_SPREAD_FT]);
  });
});

describe('the middle value', () => {
  test('odd, even, one, none', () => {
    assert.equal(median([0.7, 0.2, 0.5]), 0.5);
    assert.equal(median([0.8, 0.2, 0.4, 0.6]), 0.5);
    assert.equal(median([0.3]), 0.3);
    assert.equal(median([]), null);
  });
  test('ignores what is not a number, and leaves the list alone', () => {
    const list = [0.9, null, 0.1, undefined, NaN, 0.5];
    assert.equal(median(list), 0.5);
    assert.equal(list[0], 0.9);
  });
});

describe('which zones are blocks', () => {
  test('barns and wetlands are not; everything else is', () => {
    assert.deepEqual(['barn', 'Wetland', ' BARN '].map(isBlock), [false, false, false]);
    assert.deepEqual(['field', 'irrigation-zone', 'test-plot', 'orchard-block', '', null, undefined].map(isBlock), Array(7).fill(true));
  });
});

describe('one block', () => {
  test('its newest trusted reading, and the one closest to two months before', () => {
    const b = newestAndEarlier(series([100, 0.5], [70, 0.62], [58, 0.7], [20, 0.66], [2, 0.6]));
    assert.deepEqual([b.reading, b.earlier, b.unconfirmed], [{ date: at(2), value: 0.6 }, { date: at(58), value: 0.7 }, false]);
  });
  test('nothing a month to three months before: no earlier reading, not the nearest one anyway', () => {
    assert.equal(newestAndEarlier(series([20, 0.65], [2, 0.6])).earlier, null);
    assert.equal(newestAndEarlier(series([120, 0.65], [2, 0.6])).earlier, null);
    assert.deepEqual(newestAndEarlier(series([32, 0.65], [2, 0.6])).earlier, { date: at(32), value: 0.65 });
    assert.deepEqual(newestAndEarlier(series([92, 0.65], [2, 0.6])).earlier, { date: at(92), value: 0.65 });
  });
  test('a sharp drop still waiting for a second pass is not its reading', () => {
    const b = newestAndEarlier(series([20, 0.7], [6, 0.71], [1, 0.3]));
    assert.deepEqual([b.reading, b.unconfirmed], [{ date: at(6), value: 0.71 }, true]);
  });
  test('a pass that bounced back (haze) is never used, now or as the earlier reading', () => {
    const b = newestAndEarlier(series([70, 0.72], [60, 0.4], [55, 0.71], [1, 0.7]));
    assert.deepEqual([b.reading.value, b.earlier.value, b.unconfirmed], [0.7, 0.71, false]);
  });
  test('any order in, the same answer out; nothing in, nothing out', () => {
    const s = series([58, 0.7], [20, 0.66], [2, 0.6]);
    assert.deepEqual(newestAndEarlier([...s].reverse()), newestAndEarlier(s));
    assert.deepEqual(newestAndEarlier([]), { reading: null, earlier: null, unconfirmed: false });
  });
});

describe('block vigor', () => {
  test('names the block that lags well behind the others, most behind first', () => {
    const v = vigor(farm({ North: series([2, 0.7]), Creek: series([2, 0.5]), Hill: series([2, 0.68]), Road: series([2, 0.62]) }), now);
    assert.deepEqual([v.status, v.middle, v.compared, v.newest, v.age_days, v.stale], ['ok', 0.65, 4, at(2), 2, false]);
    assert.deepEqual(v.blocks.map((b) => [b.name, b.gap, b.lagging]), [['Creek', -0.15, true], ['Road', -0.03, false], ['Hill', 0.03, false], ['North', 0.05, false]]);
  });
  test('exactly at the limit counts; just inside it does not', () => {
    assert.deepEqual(lagging(vigor(farm({ a: series([1, 0.7]), b: series([1, 0.7]), c: series([1, 0.55]) }), now)), ['c']);
    assert.deepEqual(lagging(vigor(farm({ a: series([1, 0.7]), b: series([1, 0.7]), c: series([1, 0.556]) }), now)), []);
    const edge = vigor(farm({ a: series([1, 0.7]), b: series([1, 0.7]), c: series([1, 0.553]) }), now);
    assert.deepEqual([edge.blocks[0].gap, lagging(edge)], [-0.15, ['c']], 'judged on the two decimals that are shown');
  });
  test('when most blocks are low, the middle is low and nobody is named', () => {
    const v = vigor(farm({ a: series([1, 0.8]), b: series([1, 0.5]), c: series([1, 0.48]) }), now);
    assert.deepEqual([v.middle, lagging(v)], [0.5, []]);
  });
  test('fewer than three blocks: nothing to compare, however far apart they are', () => {
    const v = vigor(farm({ a: series([1, 0.9]), b: series([1, 0.2]) }), now);
    assert.deepEqual([v.status, v.middle, lagging(v), v.blocks.map((b) => b.gap)], ['too_few_blocks', null, [], [null, null]]);
    assert.deepEqual(v.blocks.map((b) => b.reading.value), [0.9, 0.2], 'the readings themselves are still shown');
    assert.equal(vigor([], now).status, 'too_few_blocks');
  });
  test('no clear readings: nothing to compare, and nothing is filled in', () => {
    const v = vigor(farm({ a: [], b: [], c: [] }), now);
    assert.deepEqual([v.status, v.middle, v.newest, v.age_days, v.stale, v.compared], ['no_readings', null, null, null, false, 0]);
    for (const b of v.blocks) assert.deepEqual([b.reading, b.earlier, b.change, b.gap, b.lagging, b.fresh], [null, null, null, null, false, false]);
  });
  test('three blocks but only two with a recent clear reading: nothing to compare', () => {
    const v = vigor(farm({ a: series([1, 0.7]), b: series([1, 0.4]), c: [] }), now);
    assert.deepEqual([v.status, v.compared, v.middle, lagging(v)], ['too_few_readings', 2, null, []]);
  });
  test('a block whose last clear reading is much older than the others is not compared', () => {
    const blocks = { a: series([1, 0.7]), b: series([1, 0.7]), c: series([1, 0.68]), old: series([12, 0.2]), recent: series([11, 0.68]) };
    const v = vigor(farm(blocks), now);
    assert.deepEqual([v.status, v.compared, v.middle], ['ok', 4, 0.69]);
    assert.deepEqual([by(v, 'old').fresh, by(v, 'old').gap, by(v, 'old').lagging, by(v, 'old').reading.value], [false, null, false, 0.2]);
    assert.deepEqual([by(v, 'recent').fresh, by(v, 'recent').gap], [true, -0.01], 'ten days behind the newest still counts');
    assert.equal(v.blocks.at(-1).name, 'old', 'blocks that were not compared come last');
  });
  test('an unconfirmed drop does not get a block named', () => {
    const v = vigor(farm({ a: series([6, 0.7], [1, 0.7]), b: series([6, 0.69], [1, 0.7]), c: series([20, 0.7], [6, 0.71], [1, 0.3]) }), now);
    assert.deepEqual([by(v, 'c').reading.value, by(v, 'c').unconfirmed, by(v, 'c').lagging, lagging(v)], [0.71, true, false, []]);
  });
  test('a confirmed drop does', () => {
    const v = vigor(farm({ a: series([6, 0.7], [1, 0.7]), b: series([6, 0.69], [1, 0.7]), c: series([20, 0.7], [6, 0.32], [1, 0.3]) }), now);
    assert.deepEqual([lagging(v), by(v, 'c').gap, by(v, 'c').unconfirmed], [['c'], -0.4, false]);
  });
  test('each block against itself earlier in the season; unknown stays unknown', () => {
    const v = vigor(farm({ a: series([60, 0.68], [1, 0.6]), b: series([58, 0.5], [1, 0.61]), c: series([10, 0.6], [1, 0.6]) }), now);
    assert.deepEqual([by(v, 'a').change, by(v, 'a').earlier.date, by(v, 'b').change, by(v, 'c').change, by(v, 'c').earlier], [-0.08, at(60), 0.11, null, null]);
  });
  test('says how old the comparison is, and when that is too old to lean on', () => {
    const blocks = (ago) => farm({ a: series([ago, 0.7]), b: series([ago, 0.7]), c: series([ago, 0.5]) });
    assert.deepEqual([vigor(blocks(21), now).age_days, vigor(blocks(21), now).stale], [21, false]);
    assert.deepEqual([vigor(blocks(22), now).age_days, vigor(blocks(22), now).stale, lagging(vigor(blocks(22), now))], [22, true, ['c']]);
  });
  test('a block level with the middle has a gap of zero, not minus zero', () => {
    const v = vigor(farm({ a: series([1, 0.7]), b: series([1, 0.698]), c: series([1, 0.5]) }), now);
    assert.deepEqual([v.middle, by(v, 'b').gap, Object.is(by(v, 'b').gap, 0), by(v, 'a').gap], [0.698, 0, true, 0]);
  });
  test('running it again gives the same answer and leaves its input alone', () => {
    const input = farm({ a: series([1, 0.7]), b: series([1, 0.5]), c: series([1, 0.68]) });
    const copy = JSON.stringify(input);
    assert.deepEqual(vigor(input, now), vigor(input, now));
    assert.equal(JSON.stringify(input), copy);
  });
});

describe('the frost hint', () => {
  const blocks = [{ id: 'a', name: 'North' }, { id: 'b', name: 'Creek' }, { id: 'c', name: 'Hill' }, { id: 'd', name: 'Road' }];
  const land = (heights) => Object.entries(heights).map(([id, terrain]) => ({ id, soil: null, crops: null, terrain }));
  const ft = (low_ft, high_ft) => ({ data: { low_ft, high_ft, slope_mean_pct: 2, slope_shares: [1, 0, 0, 0, 0] }, at: now });

  test('lowest first by the middle of each height range, with how far each sits above the lowest', () => {
    const f = frostHint(blocks, land({ a: ft(1010, 1040), b: ft(984, 990), c: ft(1031, 1100), d: ft(990, 1012) }));
    assert.deepEqual([f.status, f.spread_ft], ['ok', 79]);
    assert.deepEqual(f.blocks.map((b) => [b.name, b.low_ft, b.high_ft, b.mid_ft, b.above_lowest_ft, b.near_lowest]),
      [['Creek', 984, 990, 987, 0, true], ['Road', 990, 1012, 1001, 14, false], ['North', 1010, 1040, 1025, 38, false], ['Hill', 1031, 1100, 1066, 79, false]]);
  });
  test('a long block running down a slope is not taken for the lowest because of one low corner', () => {
    // Review finding: ranked by low points, Slope (900-1100) came first and Hollow (950-955) second.
    const f = frostHint([{ id: 's', name: 'Slope' }, { id: 'h', name: 'Hollow' }, { id: 'u', name: 'Upper' }],
      land({ s: ft(900, 1100), h: ft(950, 955), u: ft(1040, 1060) }));
    assert.deepEqual([f.status, f.blocks.map((b) => [b.name, b.above_lowest_ft])], ['ok', [['Hollow', 0], ['Slope', 48], ['Upper', 98]]]);
  });
  test('blocks closer to the lowest than the map can tell apart are marked as about as low, not ranked above it', () => {
    const f = frostHint(blocks.slice(0, 3), land({ a: ft(1000, 1000), b: ft(1001, 1001), c: ft(1030, 1030) }));
    assert.deepEqual([f.status, f.blocks.map((b) => [b.name, b.above_lowest_ft, b.near_lowest])],
      ['ok', [['North', 0, true], ['Creek', 1, true], ['Hill', 30, false]]]);
    assert.equal(frostHint(blocks.slice(0, 2), land({ a: ft(1000, 1000), b: ft(1010, 1010) })).blocks[1].near_lowest, false, 'exactly the limit is told apart');
  });
  test('a height we do not have is not known, never zero, and goes last', () => {
    const f = frostHint(blocks, land({ a: ft(1010, 1040), b: { none: 'no_map' }, c: { failed: true }, d: ft(990, 1012) }));
    assert.equal(f.status, 'ok');
    assert.deepEqual(f.blocks.map((b) => [b.name, b.low_ft, b.high_ft, b.above_lowest_ft]),
      [['Road', 990, 1012, 0], ['North', 1010, 1040, 24], ['Creek', null, null, null], ['Hill', null, null, null]]);
    assert.deepEqual(f.blocks.slice(2).map((b) => [b.mid_ft, b.near_lowest]), [[null, null], [null, null]]);
  });
  test('blocks at nearly the same height give no hint; the spread is judged as shown', () => {
    const level = frostHint(blocks, land({ a: ft(984, 990), b: ft(992, 1000) }));
    assert.deepEqual([level.status, level.spread_ft], ['level', 9]);
    const ok = frostHint(blocks, land({ a: ft(984, 990), b: ft(993, 1000) }));   // 9.5 shows as 10
    assert.deepEqual([ok.status, ok.spread_ft], ['ok', 10]);
  });
  test('a height range with no top is ranked by its low point; heights that are not numbers are not known', () => {
    const f = frostHint(blocks.slice(0, 3), land({ a: ft(1000, null), b: ft(1020, 1040), c: ft('high', 5) }));
    assert.deepEqual(f.blocks.map((b) => [b.name, b.mid_ft, b.above_lowest_ft]), [['North', 1000, 0], ['Creek', 1030, 30], ['Hill', null, null]]);
  });
  test('one height, no heights, no blocks', () => {
    assert.equal(frostHint(blocks, land({ a: ft(984, 990) })).status, 'too_few');
    assert.deepEqual([frostHint(blocks, []).status, frostHint(blocks, []).spread_ft, frostHint(blocks, []).blocks.length], ['no_heights', null, 4]);
    assert.equal(frostHint(blocks, land({ a: null, b: {} })).status, 'no_heights');
    assert.deepEqual(frostHint([], land({ a: ft(984, 990) })), { status: 'no_heights', spread_ft: null, blocks: [] });
  });
  test('a customer without the land profile gets no heights at all', () => {
    assert.deepEqual(frostHint(blocks, null), { status: 'unavailable', spread_ft: null, blocks: [] });
  });
  test('heights of outlines that are not blocks are ignored', () => {
    const f = frostHint(blocks.slice(0, 2), land({ a: ft(1000, 1010), b: ft(1020, 1030), farm: ft(10, 20) }));
    assert.deepEqual(f.blocks.map((b) => b.low_ft), [1000, 1020]);
  });
});

describe('the whole panel, from what the platform stores', () => {
  // The shapes zonesOf, cropHealthByZone and landOf give (app/api/v1/farm/kit.mjs).
  const zones = [
    { id: 'z1', name: 'North', type: 'field', intent: {}, acres: 12.3456 },
    { id: 'z2', name: 'Creek', type: 'irrigation-zone', intent: {}, acres: 8 },
    { id: 'z3', name: 'Hill', type: 'test-plot', intent: {}, acres: null },
    { id: 'z4', name: 'Machine shed', type: 'barn', intent: {}, acres: 0.4 },
    { id: 'z5', name: 'Slough', type: 'wetland', intent: {}, acres: 3 },
  ];
  const health = [
    { zone_id: 'z1', name: 'North', type: 'field', readings: series([2, 0.7]), latest: null, change: null, since: null, unconfirmed: false },
    { zone_id: 'z2', name: 'Creek', type: 'irrigation-zone', readings: series([62, 0.58], [2, 0.5]) },
    { zone_id: 'z3', name: 'Hill', type: 'test-plot', readings: series([2, 0.68]) },
    { zone_id: 'z4', name: 'Machine shed', type: 'barn', readings: series([2, 0.05]) },
    { zone_id: 'z5', name: 'Slough', type: 'wetland', readings: series([2, 0.9]) },
  ];
  const terrain = (low_ft, high_ft) => ({ data: { low_ft, high_ft, slope_mean_pct: 2, slope_shares: [1, 0, 0, 0, 0] }, at: now });
  const land = [
    { id: 'z1', soil: null, crops: null, terrain: terrain(1010, 1040) }, { id: 'z2', soil: null, crops: null, terrain: terrain(984, 990) },
    { id: 'z3', soil: null, crops: null, terrain: { failed: true } }, { id: 'z4', soil: null, crops: null, terrain: terrain(900, 905) },
    { id: 'z5', soil: null, crops: null, terrain: terrain(880, 882) },
  ];

  test('blocks only: the shed and the slough are in neither list, and are counted as left out', () => {
    const p = panel({ zones, health, land }, now);
    assert.deepEqual([p.vigor.status, p.vigor.middle, p.left_out, p.settings], ['ok', 0.68, 2, SETTINGS]);
    assert.deepEqual(p.vigor.blocks.map((b) => [b.name, b.acres, b.gap, b.lagging, b.change]), [['Creek', 8, -0.18, true, -0.08], ['Hill', null, 0, false, null], ['North', 12.3, 0.02, false, null]]);
    assert.deepEqual([p.frost.status, p.frost.blocks.map((b) => [b.name, b.above_lowest_ft])], ['ok', [['Creek', 0], ['North', 38], ['Hill', null]]]);
    assert.ok(!JSON.stringify(p).includes('shed') && !JSON.stringify(p).includes('Slough'));
  });
  test('a zone with no readings row, and a customer without the land profile', () => {
    const p = panel({ zones: zones.slice(0, 3), health: health.slice(0, 2), land: null }, now);
    assert.deepEqual([p.vigor.status, p.vigor.compared, p.vigor.blocks.find((b) => b.name === 'Hill').reading, p.frost, p.left_out],
      ['too_few_readings', 2, null, { status: 'unavailable', spread_ft: null, blocks: [] }, 0]);
  });
  test('a farm with no zones at all', () => {
    const p = panel({ zones: [], health: [], land: [] }, now);
    assert.deepEqual([p.vigor.status, p.vigor.blocks, p.frost.status, p.frost.blocks, p.left_out], ['too_few_blocks', [], 'no_heights', [], 0]);
  });
  test('the answer holds only what the screen shows: no readings lists, no zone settings', () => {
    const keys = Object.keys(panel({ zones, health, land }, now).vigor.blocks[0]).sort();
    assert.deepEqual(keys, ['acres', 'change', 'earlier', 'fresh', 'gap', 'id', 'lagging', 'name', 'reading', 'unconfirmed']);
  });
});
