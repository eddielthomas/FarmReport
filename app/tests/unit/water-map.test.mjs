// The water map's rules: what FEMA, the soil survey and USGS say, and how it is said.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import * as r from '../../api/v1/farm/features/water-map/rules.mjs';

describe('where it works', () => {
  test('United States only', () => {
    assert.equal(r.inUS(42.03, -93.63), true);
    assert.equal(r.inUS(21.3, -157.8), true);       // Hawaii
    assert.equal(r.inUS(52.2, 0.12), false);        // England
    assert.equal(r.inUS(-33.9, 151.2), false);
    assert.equal(r.inUS(null, -93), false);
  });

  // The review found one rectangle for the lower 48 took in Canada, Mexico and the Bahamas.
  test('towns just over the border are not in the United States; towns just inside are', () => {
    const outside = { Toronto: [43.65, -79.38], Guelph: [43.55, -80.25], 'Windsor, Ont.': [42.30, -83.03], Sarnia: [42.97, -82.38],
      'Fort Erie': [42.91, -78.93], Kingston: [44.23, -76.48], Montreal: [45.5, -73.57], Sherbrooke: [45.4, -71.9], Edmundston: [47.37, -68.33],
      'Thunder Bay': [48.38, -89.25], 'Sault Ste. Marie, Ont.': [46.53, -84.33], Winnipeg: [49.9, -97.14], Vancouver: [49.28, -123.12], Victoria: [48.43, -123.37],
      Whitehorse: [60.72, -135.06], 'Prince Rupert': [54.31, -130.32], Monterrey: [25.67, -100.31], Hermosillo: [29.07, -110.96], Tijuana: [32.52, -117.03],
      Mexicali: [32.62, -115.45], 'Ciudad Juarez': [31.69, -106.42], Reynosa: [26.08, -98.3], Ojinaga: [29.55, -104.42], Nassau: [25.05, -77.35],
      Bimini: [25.73, -79.28], Havana: [23.13, -82.38], Tortola: [18.43, -64.62], Chukotka: [64.4, -173.2] };
    const inside = { Detroit: [42.33, -83.05], Buffalo: [42.89, -78.85], 'Port Huron': [43.0, -82.45], Lynden: [48.95, -122.45], Pembina: [48.97, -97.24],
      'Presque Isle': [46.68, -68.02], McAllen: [26.2, -98.23], 'El Paso': [31.8, -106.42], Calexico: [32.68, -115.5], 'San Diego': [32.72, -117.16],
      Nogales: [31.35, -110.94], Miami: [25.77, -80.19], 'Key West': [24.56, -81.78], Juneau: [58.3, -134.42], Anchorage: [61.22, -149.9],
      'San Juan': [18.47, -66.1], 'St. Croix': [17.73, -64.75], Guam: [13.47, 144.75] };
    for (const [name, [lat, lon]] of Object.entries(outside)) assert.equal(r.inUS(lat, lon), false, name);
    for (const [name, [lat, lon]] of Object.entries(inside)) assert.equal(r.inUS(lat, lon), true, name);
  });

  test('the box sent out is wider than the field and rounded outward', () => {
    const box = r.boxAround({ west: -93.70012, south: 41.99, east: -93.66, north: 42.02034 });
    assert.deepEqual(box, [-93.701, 41.989, -93.659, 42.021]);
    assert.ok(box.every((v) => Number(v.toFixed(3)) === v));
    assert.equal(r.boxAround({ west: 1, south: 2, east: 0, north: 3 }), null);
    assert.equal(r.boxAround({ west: 'x', south: 2, east: 3, north: 4 }), null);
    assert.equal(r.tooWide([-94, 41, -93.5, 41.2]), true);
    assert.equal(r.tooWide([-94, 41, -93.8, 41.2]), false);
    assert.equal(r.tooWide(null), true);
  });
});

describe('FEMA flood zones', () => {
  test('classes follow FEMA', () => {
    assert.equal(r.floodClass('AE', null, 'T'), 'high');
    assert.equal(r.floodClass('AE', 'FLOODWAY', 'T'), 'high');
    assert.equal(r.floodClass('A', null, null), 'high', 'a high-risk zone without its flag');
    assert.equal(r.floodClass('X', '0.2 PCT ANNUAL CHANCE FLOOD HAZARD', 'F'), 'moderate');
    assert.equal(r.floodClass('X', 'AREA OF MINIMAL FLOOD HAZARD', 'F'), 'minimal');
    assert.equal(r.floodClass('D', null, 'F'), 'undetermined');
    assert.equal(r.floodClass('OPEN WATER', null, 'F'), 'water');
    assert.equal(r.floodClass('AREA NOT INCLUDED', null, 'F'), 'other');
  });

  test('shares add up per class and per zone; the dates of the panels are kept', () => {
    const got = r.summarizeFlood([
      { zone: 'AE', subtype: null, sfha: true, share: 0.2 },
      { zone: 'AE', subtype: 'FLOODWAY', sfha: true, share: 0.05 },
      { zone: 'X', subtype: '0.2 PCT ANNUAL CHANCE FLOOD HAZARD', sfha: false, share: 0.1 },
      { zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', sfha: false, share: 0.6 },
      { zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', sfha: false, share: 0.0001 },   // a sliver
    ], [Date.UTC(2021, 9, 21), Date.UTC(2021, 0, 15)]);
    assert.deepEqual([got.data.high, got.data.moderate, got.data.minimal, got.data.mapped], [0.25, 0.1, 0.6, 0.95]);
    assert.deepEqual(got.data.zones.map((z) => [z.zone, z.kind, z.share]), [['X', 'minimal', 0.6], ['AE', 'high', 0.2], ['X', 'moderate', 0.1], ['AE', 'high', 0.05]]);
    assert.deepEqual([got.data.effective_from, got.data.effective_to], ['2021-01-15', '2021-10-21']);
  });

  test('no FEMA area under the field means no map, not no risk', () => {
    assert.deepEqual(r.summarizeFlood([]), { none: 'no_map' });
    assert.deepEqual(r.summarizeFlood([{ zone: 'AE', sfha: true, share: 0.0001 }]), { none: 'no_map' });
    assert.equal(r.summarizeFlood([{ zone: 'X', sfha: false, share: 1 }]).data.effective_from, null, 'no panel dates: no date, not a made-up one');
  });
});

describe('wet soils', () => {
  test('each reason is the survey\'s own rating', () => {
    assert.deepEqual(r.wetReasons({ drainage: 'Poorly drained', hydgroup: 'C/D', ponding_pct: 0, water_table_cm: 0, flooding: 'Occasional' }),
      ['drainage', 'water_table', 'runoff', 'flooding']);
    assert.deepEqual(r.wetReasons({ drainage: 'Well drained', hydgroup: 'B', ponding_pct: 0, water_table_cm: 150, flooding: 'None' }), []);
    assert.deepEqual(r.wetReasons({ drainage: 'Moderately well drained', hydgroup: 'D', ponding_pct: 15, water_table_cm: 31 }), ['ponding', 'runoff']);
    assert.deepEqual(r.wetReasons({ water_table_cm: 30 }), ['water_table'], '30 cm counts');
    assert.deepEqual(r.wetReasons({ hydgroup: 'A' }), []);
    assert.deepEqual(r.wetReasons({}), [], 'nothing known: no reason, not a guess');
  });

  test('units of the same soil are joined; wet ones come first; unknown stays unknown', () => {
    const got = r.summarizeSoil([
      { name: 'Clarion loam', share: 0.5, drainage: 'Well drained', hydgroup: 'B', ponding_pct: '0', water_table_cm: '150', flooding: 'None' },
      { name: 'Okoboji silty clay loam', share: 0.1, drainage: 'Very poorly drained', hydgroup: 'C/D', ponding_pct: '100', water_table_cm: '0', flooding: 'None' },
      { name: 'Clarion loam', share: 0.2, drainage: 'Well drained', hydgroup: 'B', ponding_pct: '0', water_table_cm: '150', flooding: 'None' },
      { name: 'Unrated land', share: 0.15, drainage: null, hydgroup: null, ponding_pct: null, water_table_cm: null, flooding: null },
      { name: 'A sliver', share: 0.0001, drainage: 'Poorly drained' },
    ], '2026-09-08');
    const d = got.data;
    assert.deepEqual([d.mapped, d.wet, d.version, d.others], [0.95, 0.1, '2026-09-08', 0]);
    assert.deepEqual(d.units.map((u) => [u.name, u.share, u.wet]), [
      ['Okoboji silty clay loam', 0.1, ['drainage', 'ponding', 'water_table', 'runoff']], ['Clarion loam', 0.7, []], ['Unrated land', 0.15, []]]);
    assert.deepEqual([d.units[0].water_table_in, d.units[1].water_table_in, d.units[2].water_table_in, d.units[2].ponding_pct], [0, 59, null, null]);
    assert.deepEqual(d.by_reason, { drainage: 0.1, ponding: 0.1, water_table: 0.1, runoff: 0.1, flooding: 0 });
    assert.equal(Object.hasOwn(d.units[0], 'water_table_cm'), false, 'stored in inches only');
  });

  test('no soil under the field is no map', () => {
    assert.deepEqual(r.summarizeSoil([]), { none: 'no_map' });
  });
});

describe('streams and ponds', () => {
  test('connectors are left out, names and kinds are grouped, edges are told apart', () => {
    const got = r.summarizeWater([
      { label: 'Channel Line', name: 'Worrell Creek', inside_ft: 1200.4, near: true },
      { label: 'Channel Line', name: 'Worrell Creek', inside_ft: 300, near: true },
      { label: 'Drainageway', name: null, inside_ft: 640, near: true },
      { label: 'Waterbody Connector', name: null, inside_ft: 900, near: true },
      { label: 'Surface Connector', name: null, inside_ft: 50, near: true },
      { label: 'Channel Line', name: 'Squaw Creek', inside_ft: 0, near: true },
    ], [
      { label: 'Lake', name: null, inside_acres: 1.24, near: true },
      { label: 'River', name: 'Skunk River', inside_acres: 0, near: true },
    ], [Date.UTC(2023, 8, 14), Date.UTC(2024, 0, 2)]);
    assert.deepEqual(got.data.lines, [
      { kind: 'stream', name: 'Worrell Creek', inside_ft: 1500, along_edge_only: false },
      { kind: 'drainageway', name: null, inside_ft: 640, along_edge_only: false },
      { kind: 'stream', name: 'Squaw Creek', inside_ft: 0, along_edge_only: true },
    ]);
    assert.deepEqual(got.data.bodies, [
      { kind: 'lake or pond', name: null, inside_acres: 1.2, along_edge_only: false },
      { kind: 'river', name: 'Skunk River', inside_acres: 0, along_edge_only: true },
    ]);
    assert.equal(got.data.mapped_to, '2024-01-02');
  });

  test('kinds', () => {
    assert.equal(r.lineKind('Drainageway'), 'drainageway');
    assert.equal(r.lineKind('Canal'), 'canal or ditch');
    assert.equal(r.lineKind('Hydro Unenforced Connector'), null);
    assert.equal(r.lineKind('Something new'), 'other channel');
    assert.equal(r.bodyKind('Lake'), 'lake or pond');
    assert.equal(r.bodyKind('__proto__'), 'other water');
  });

  test('nothing mapped is an answer: an empty list', () => {
    assert.deepEqual(r.summarizeWater([], [], []), { data: { lines: [], bodies: [], mapped_to: null } });
  });
});

describe('findings', () => {
  const flood = r.summarizeFlood([{ zone: 'AE', sfha: true, share: 0.25 }, { zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', share: 0.75 }]);
  const soil = r.summarizeSoil([{ name: 'Okoboji', share: 0.3, drainage: 'Very poorly drained' }, { name: 'Clarion', share: 0.7, drainage: 'Well drained' }]);
  const water = r.summarizeWater([{ label: 'Drainageway', inside_ft: 640 }, { label: 'Channel Line', name: 'A Creek', inside_ft: 1500 }], [{ label: 'Lake', inside_acres: 1 }]);
  test('plain sentences, only from what was read', () => {
    assert.deepEqual(r.findings({ flood, soil, water }), [
      "25% of this field is in FEMA's high-risk flood zone.",
      'The soil survey describes 30% of this field as wet-prone.',
      'USGS maps 1,500 ft of stream or ditch inside it.',
      'USGS maps 640 ft of drainageway inside it, where water runs after rain.',
      '1 pond, lake or other water body lies at least partly inside it.',
    ]);
    assert.deepEqual(r.findings({ flood: { failed: true }, soil: null, water: { none: 'no_map' } }), []);
    assert.deepEqual(r.findings({ water: r.summarizeWater([], []) }), ['USGS maps no stream, drainageway or pond in or along this field.']);
  });
  test('"none" only where the map covers the whole field; otherwise the share it covers is said', () => {
    const partFlood = r.summarizeFlood([{ zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', share: 0.1 }]);
    const partSoil = r.summarizeSoil([{ name: 'Clarion', share: 0.05, drainage: 'Well drained' }]);
    assert.deepEqual(r.findings({ flood: partFlood, soil: partSoil }), [
      "FEMA's digital map covers 10% of this field and shows no high- or moderate-risk flood zone in that part.",
      'The soil survey covers 5% of this field and describes none of that part as wet-prone.',
    ]);
    const partHigh = r.summarizeFlood([{ zone: 'AE', subtype: 'FLOODWAY', sfha: true, share: 0.05 }, { zone: 'AE', sfha: true, share: 0.15 }]);
    assert.deepEqual(r.findings({ flood: partHigh }), ["20% of this field is in FEMA's high-risk flood zone.", "5% is in FEMA's regulatory floodway, the channel kept clear to carry a flood.", "FEMA's digital map covers only 20% of this field."]);
    assert.deepEqual(r.findings({ soil: r.summarizeSoil([{ name: 'Okoboji', share: 0.5, drainage: 'Poorly drained' }]) }), ['The soil survey describes 50% of this field as wet-prone. It covers 50% of the field.']);
  });
  test('no FEMA map and no soil survey: an empty stream map is not said as "no stream here"', () => {
    const got = r.findings({ flood: { none: 'no_map' }, soil: { none: 'no_map' }, water: r.summarizeWater([], []) });
    assert.equal(got.length, 1);
    assert.match(got[0], /neither FEMA nor the soil survey has a map of this field/);
    assert.ok(!got.some((x) => x.startsWith('USGS maps no stream')));
  });
  test('the page view keeps what we had and says when a refresh failed', () => {
    assert.deepEqual(r.partView({ ...soil, at: '2026-12-01T00:00:00Z', stale: true }), { data: soil.data, at: '2026-12-01T00:00:00Z', stale: true });
    assert.deepEqual(r.partView({ none: 'no_map', at: 'x' }), { none: 'no_map', at: 'x' });
    assert.deepEqual(r.partView({ failed: true }), { failed: true });
    assert.equal(r.partView(null), null);
    assert.deepEqual(r.partView({ ...soil, at: 'x', fails: 2, due_at: 'y' }), { data: soil.data, at: 'x', stale: false }, 'no bookkeeping on the page');
  });
});

describe('asking again', () => {
  const now = Date.UTC(2026, 11, 20, 12); const H = 3_600_000;
  test('an answer is kept 90 days; a failure is tried again after 1, 6 and 24 hours, then weekly', () => {
    const good = r.settlePart(null, { data: { x: 1 } }, now);
    assert.deepEqual(good, { data: { x: 1 }, at: new Date(now).toISOString(), due_at: new Date(now + 90 * 24 * H).toISOString() });
    let p = good; const waits = [];
    for (let i = 0; i < 6; i++) { p = r.settlePart(p, null, now); waits.push((Date.parse(p.due_at) - now) / H); }
    assert.deepEqual(waits, [1, 6, 24, 168, 168, 168]);
    assert.deepEqual([p.data, p.at, p.stale, p.fails], [{ x: 1 }, new Date(now).toISOString(), true, 6], 'what we had, still dated when it was read');
    assert.deepEqual(r.settlePart(null, null, now), { failed: true, fails: 1, due_at: new Date(now + H).toISOString() });
    assert.deepEqual(r.settlePart({ none: 'no_map', at: 'a', due_at: 'b' }, null, now).none, 'no_map');
    assert.equal(r.settlePart(p, { data: { x: 2 } }, now).stale, undefined, 'a fresh answer is not old');
    assert.equal(r.settlePart(p, { data: { x: 2 } }, now).fails, undefined, 'and starts the count again');
  });
  test('only the parts that are due are asked; the row is due at its soonest part', () => {
    assert.equal(r.partDue(null, now), true);
    assert.equal(r.partDue({ data: {}, at: 'x' }, now), true, 'stored before parts had their own time');
    assert.equal(r.partDue({ due_at: new Date(now + 1).toISOString() }, now), false);
    assert.equal(r.partDue({ due_at: new Date(now).toISOString() }, now), true);
    assert.equal(r.nextTryOf([{ due_at: new Date(now + 5 * H).toISOString() }, { due_at: new Date(now + H).toISOString() }]), new Date(now + H).toISOString());
  });
});

describe('coming rain', () => {
  const now = Date.UTC(2026, 11, 20, 12);
  const hours = (n, f = () => ({})) => Array.from({ length: n }, (_, i) => ({ t: new Date(now + i * 3_600_000).toISOString(), rain_mm: 0, pop: 10, ...f(i) }));
  test('totals over three and seven days, in inches', () => {
    const got = r.rainAhead({ issued_at: new Date(now).toISOString(), hours: hours(170, (i) => (i < 10 ? { rain_mm: 2.54, pop: 80 } : i === 100 ? { rain_mm: 25.4 } : {})) }, now);
    assert.deepEqual(got.next3, { inches: 1, hours_without_amount: 0, complete: true });
    assert.deepEqual(got.next7, { inches: 2, hours_without_amount: 0, complete: true });
    assert.equal(got.top_chance, 80);
  });
  test('hours without an amount and a short forecast are said, not filled', () => {
    const got = r.rainAhead({ hours: hours(48, (i) => (i === 5 ? { rain_mm: null } : {})) }, now);
    assert.deepEqual(got.next3, { inches: 0, hours_without_amount: 1, complete: false });
    assert.equal(got.issued_at, null);
    assert.equal(r.rainAhead({ hours: hours(5, () => ({ rain_mm: null })) }, now).next3.inches, null);
    assert.equal(r.rainAhead(null, now), null);
    assert.equal(r.rainAhead({ hours: [] }, now), null);
  });
  test('the report\'s rain sentence says "at least" when hours lack an amount or the forecast ends early', () => {
    const farm = { name: 'F' }; const fields = [{ name: 'N', flood: r.summarizeFlood([{ zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', share: 1 }]), soil: null, water: null }];
    const short = r.rainAhead({ hours: hours(48, (i) => (i === 5 ? { rain_mm: null } : { rain_mm: 2.5 })) }, now);
    const b = r.composeReport({ farm, fields, rain: short, has: { weather: true } });
    assert.equal(b.highlights.at(-1), 'Forecast: at least 4.63 in of rain over the next 3 days, at least 4.63 in over 7.');
    const noSeven = { ...short, next3: { inches: 1, hours_without_amount: 0, complete: true }, next7: { inches: null, hours_without_amount: 100, complete: false } };
    assert.equal(r.composeReport({ farm, fields, rain: noSeven, has: { weather: true } }).highlights.at(-1), 'Forecast: 1.00 in of rain over the next 3 days; the forecast gives no 7-day amount.');
  });
});

describe('the drainage report', () => {
  const at = '2026-12-18T10:00:00Z';
  const flood = { ...r.summarizeFlood([{ zone: 'AE', sfha: true, share: 0.25 }, { zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', share: 0.75 }], [Date.UTC(2021, 0, 15)]), at };
  const soil = { ...r.summarizeSoil([{ name: 'Okoboji', share: 0.3, drainage: 'Very poorly drained' }, { name: 'Clarion', share: 0.7, drainage: 'Well drained' }], '2026-09-08'), at };
  const water = { ...r.summarizeWater([], []), at };
  const terrain = { data: { slope_mean_pct: 1.4, slope_shares: [0.7, 0.2, 0.1, 0, 0] } };
  const farm = { name: 'Home farm', acres: 2689.6 };

  test('the measured section is stored as its own part, beside the map findings, never merged', () => {
    const fields = [{ name: 'North', acres: 123.456, flood, soil, water, terrain }];
    const plain = r.composeReport({ farm, fields, has: { land: true } });
    assert.equal('measured' in plain, false, 'none when drainage watch is not usable');
    const measured = { title: 'Measured on your farm', apart: 'kept apart', source: 'Measured: probes.', state: 'shown', zones: [{ rank: 1, zone: 'North' }], steady: 2, not_judged: 0, said: 'One zone to check in person.' };
    const b = r.composeReport({ farm, fields, has: { land: true }, measured });
    assert.deepEqual(b.measured, measured);
    assert.deepEqual([b.highlights, b.fields, b.missing], [plain.highlights, plain.fields, plain.missing], 'the map part is unchanged');
    assert.deepEqual(b.sources, [...plain.sources, 'Measured: probes.']);
  });

  test('nothing from any map: no report, so nobody is charged', () => {
    assert.equal(r.composeReport({ farm, fields: [{ name: 'North', acres: 10, flood: { failed: true }, soil: null, water: { none: 'no_map' } }], has: {} }), null);
    assert.equal(r.composeReport({ farm, fields: [], has: {} }), null);
  });

  test('everything there: findings, slope, rain and every source', () => {
    const rain = r.rainAhead({ issued_at: at, hours: Array.from({ length: 170 }, (_, i) => ({ t: new Date(Date.parse(at) + i * 3_600_000).toISOString(), rain_mm: i < 10 ? 2.54 : 0, pop: 70 })) }, Date.parse(at));
    const b = r.composeReport({ farm, fields: [{ name: 'North', acres: 123.456, flood, soil, water, terrain }], rain, has: { land: true, weather: true } });
    assert.deepEqual(b.farm, { name: 'Home farm', acres: 2690 });
    const [f] = b.fields;
    assert.deepEqual([f.name, f.acres, f.slope], ['North', 123.5, { mean_pct: 1.4, level_share: 0.7 }]);
    assert.equal(f.soil.wet, 0.3); assert.equal(f.flood.high, 0.25); assert.deepEqual(f.water.lines, []);
    assert.deepEqual(b.highlights, ['North: 30% wet-prone soil, as the survey describes it.', "North: 25% in FEMA's high-risk flood zone.", 'Forecast: 1.00 in of rain over the next 3 days, 1.00 in over 7.']);
    assert.equal(b.sources.length, 5);
    assert.ok(b.sources.some((s) => s.includes('Jan 15, 2021') && s.startsWith('FEMA')));
    assert.ok(b.sources.some((s) => s.includes('version of Sep 8, 2026')));
    assert.deepEqual(b.missing, ['Where water is now, and how long it stays after rain: that needs radar images, which are not included.']);
    assert.ok(!JSON.stringify(b).match(/[0-9a-f]{8}-[0-9a-f]{4}-/), 'no ids');
  });

  test('what is missing is listed, and nothing the account lacks is put in', () => {
    const b = r.composeReport({ farm, fields: [{ name: 'North', acres: 10, flood: { ...flood, stale: true }, soil: { failed: true }, water: { none: 'no_map' }, terrain }], rain: null, has: { land: false, weather: false } });
    assert.equal(b.fields[0].slope, null, 'no land profile in the plan: no slope, even though one is stored');
    assert.equal(b.rain, null);
    assert.deepEqual(b.missing, [
      'North: FEMA flood zones could not be refreshed, so this is what the map said, read Dec 18, 2026.',
      'North: no wet soils from the soil survey. The map could not be reached.',
      'North: no USGS streams and ponds. The map does not cover it.',
      'Coming rain: weather warnings are not part of this account, so the forecast is not included.',
      'Slope: the soil and land profile is not part of this account.',
      'Where water is now, and how long it stays after rain: that needs radar images, which are not included.',
    ]);
    const c = r.composeReport({ farm, fields: [{ name: 'North', flood, soil: null, water: null, terrain: null }], rain: null, has: { land: true, weather: true } });
    assert.ok(c.missing.includes('North: no slope yet. Open the land tab to look it up.'));
    assert.ok(c.missing.includes('Coming rain: no current forecast for this farm.'));
    assert.equal(c.fields[0].acres, null, 'unknown acres stay unknown');
  });

  // The review found an all-clear given when the soil survey was never read, or covered 5%.
  test('an all-clear only for what was read over the whole of every field', () => {
    const minimal = (share) => ({ ...r.summarizeFlood([{ zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD', share }]), at });
    const dry = (share) => ({ ...r.summarizeSoil([{ name: 'Clarion', share, drainage: 'Well drained' }]), at });
    const all = r.composeReport({ farm, fields: [{ name: 'N', flood: minimal(1), soil: dry(1), water }], has: {} });
    assert.deepEqual(all.highlights, ['The public maps show no wet-prone soil and no high-risk flood zone in these fields.']);

    const noSoil = r.composeReport({ farm, fields: [{ name: 'N', flood: minimal(1), soil: { failed: true }, water }], has: {} });
    assert.deepEqual(noSoil.highlights, ['Wet soils are not in this report: see what is missing.', "FEMA's map shows no high-risk flood zone in these fields."]);

    const partly = r.composeReport({ farm, fields: [{ name: 'N', flood: minimal(0.1), soil: dry(0.05), water }], has: {} });
    assert.deepEqual(partly.highlights, [
      'The soil survey shows no wet-prone soil in the parts of these fields it covers, but it does not cover all of them.',
      "FEMA's map shows no high-risk flood zone in the parts of these fields it covers, but it does not cover all of them.",
    ]);
    assert.ok(partly.missing.includes("N: FEMA's digital map covers only 10% of it; the rest has no flood zone on the map, which is not the same as no risk."));
    assert.ok(partly.missing.includes('N: the soil survey covers only 5% of it.'));
    assert.ok(!JSON.stringify(partly.highlights).includes('The public maps show no'));
  });

  test('no FEMA map, no soil survey and an empty stream map: nothing to report', () => {
    const blank = [{ name: 'N', flood: { none: 'no_map', at }, soil: { none: 'no_map', at }, water }];
    assert.equal(r.composeReport({ farm, fields: blank, has: {} }), null);
    // With another field that has something, the blank one's stream map is left out and said why.
    const b = r.composeReport({ farm, fields: [...blank, { name: 'S', flood, soil, water }], has: {} });
    assert.equal(b.fields[0].water, null);
    assert.ok(b.missing.some((m) => m.startsWith('N: USGS shows no stream or pond, but neither FEMA nor the soil survey has a map here')));
    assert.deepEqual(b.fields[1].water, water.data);
  });

  test('more outlines than the report takes is said', () => {
    assert.ok(r.composeReport({ farm, fields: [{ name: 'N', flood, soil, water }], has: {}, more: true }).missing.includes('Only the first 1 fields are in this report.'));
  });
});

// The screens' words: FEMA's zones by the names lenders and insurers use.
describe('screen words', () => {
  test('FEMA zones in plain words', async () => {
    const w = await import('../../src/crm/features/water-map/words.ts');
    assert.equal(w.zoneLabel({ zone: 'AE', subtype: 'FLOODWAY' }), 'Zone AE (regulatory floodway)');
    assert.equal(w.zoneLabel({ zone: 'X', subtype: '0.2 PCT ANNUAL CHANCE FLOOD HAZARD' }), 'Zone X (0.2% annual chance)');
    assert.equal(w.zoneLabel({ zone: 'X', subtype: 'AREA OF MINIMAL FLOOD HAZARD' }), 'Zone X (minimal hazard)');
    assert.equal(w.zoneLabel({ zone: 'AE', subtype: null }), 'Zone AE');
    assert.equal(w.zoneLabel({ zone: 'OPEN WATER', subtype: null }), 'Open water');
    assert.equal(w.WET_WORDS.drainage, 'somewhat poorly drained or wetter');
    assert.equal(w.FULL, r.FULL, 'one coverage threshold on the page, in the report and in the rules');
    assert.match(w.NONE_WORDS.outline_too_large, /Split it into smaller zones/);
  });
});
