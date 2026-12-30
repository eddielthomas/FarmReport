// structures: the rules that check what the maps sent and word what we keep.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  inUS, boxAround, cleanBuilding, cleanBuildings, summarizeBuildings, isPond, cleanPonds, summarizePonds,
  partView, view, MAX_ACRES, LISTED, OLD_DAYS, MISSING, polygonSize, cleanPlaces, usShare, MAX_POSITIONS, SPAN_MILES,
  placeState, outlineStates, PONDS_MAX_ACRES, STATE_NAMES,
} from '../../api/v1/farm/features/structures/rules.mjs';
import { readCapped, NotLoaded, MAX_BUILDINGS } from '../../api/v1/farm/features/structures/sources.mjs';
import { STATES } from '../../scripts/data/fema-structures.mjs';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-20T12:00:00Z');

describe('where it works', () => {
  test('the United States and its territories, nowhere else', () => {
    assert.equal(inUS(42.03, -93.65), true);       // Iowa
    assert.equal(inUS(61.2, -149.9), true);        // Alaska
    assert.equal(inUS(18.4, -66.1), true);         // Puerto Rico
    assert.equal(inUS(48.85, 2.35), false);        // Paris
    assert.equal(inUS(-33.9, 151.2), false);       // Sydney
    assert.equal(inUS(null, -93.6), false);
    assert.equal(inUS(Number.NaN, -93.6), false);
  });
  test('the box is rounded outward to about 100 m', () => {
    assert.deepEqual(boxAround({ west: -93.7012, south: 41.9901, east: -93.6601, north: 42.0199 }), [-93.702, 41.99, -93.66, 42.02]);
    assert.deepEqual(boxAround({ west: -93.7, south: 41.99, east: -93.66, north: 42.02 }), [-93.701, 41.989, -93.659, 42.021]);
  });
  test('a box that is not one, or too wide, is refused', () => {
    assert.equal(boxAround({ west: -93, south: 42, east: -94, north: 43 }), null);
    assert.equal(boxAround({ west: -94, south: 42, east: -93.5, north: 42.1 }), null);
    assert.equal(boxAround({ west: 'x', south: 42, east: -93.5, north: 42.1 }), null);
    assert.equal(boxAround(), null);
  });
});

describe('buildings', () => {
  const row = (o = {}) => ({ OCC_CLS: 'Agriculture', PRIM_OCC: 'Barn', SQFEET: 5200.6, IMAGE_DATE: Date.parse('2025-07-14'), LATITUDE: 42.0, LONGITUDE: -93.68, ...o });
  test('a row is cut down to what we keep, with FEMA\'s own size', () => {
    assert.deepEqual(cleanBuilding(row()), { kind: 'Agriculture', use: 'Barn', sqft: 5201, imaged: '2025-07-14', lat: 42.0, lon: -93.68 });
  });
  test('a missing or nonsense size stays missing, never zero', () => {
    for (const SQFEET of [null, undefined, 0, -4, 'big', Number.NaN, Infinity, 1e308, 5_000_001]) assert.equal(cleanBuilding(row({ SQFEET })).sqft, null, String(SQFEET));
    assert.equal(cleanBuilding(row({ SQFEET: 5_000_000 })).sqft, 5_000_000);
  });
  test('an image date before 1990 or in the future is not believed', () => {
    for (const IMAGE_DATE of [1, 0, -5, Date.parse('1989-12-31'), Date.now() + 3 * DAY]) assert.equal(cleanBuilding(row({ IMAGE_DATE })).imaged, null, String(IMAGE_DATE));
    assert.equal(cleanBuilding(row({ IMAGE_DATE: Date.parse('1990-01-01') })).imaged, '1990-01-01');
  });
  test('"Unclassified" is no kind, and long text is cut', () => {
    assert.equal(cleanBuilding(row({ OCC_CLS: 'Unclassified' })).kind, null);
    assert.equal(cleanBuilding(row({ OCC_CLS: '  ' })).kind, null);
    assert.equal(cleanBuilding(row({ PRIM_OCC: 'x'.repeat(500) })).use.length, 60);
    assert.equal(cleanBuilding(row({ IMAGE_DATE: 'yesterday' })).imaged, null);
  });
  test('a row with no position is not placed, but counted', () => {
    const got = cleanBuildings([{ attributes: row() }, { attributes: row({ LATITUDE: null }) }, { attributes: row({ LONGITUDE: 500 }) }, null]);
    assert.deepEqual([got.placed.length, got.unplaced], [1, 3]);
    assert.equal(cleanBuildings({ features: [] }), null);
  });
  test('the summary counts every building and adds only known sizes', () => {
    const inside = [
      cleanBuilding(row({ SQFEET: 1000 })), cleanBuilding(row({ SQFEET: 3000 })),
      cleanBuilding(row({ OCC_CLS: 'Residential', PRIM_OCC: 'Single Family Dwelling', SQFEET: 2000, IMAGE_DATE: Date.parse('2024-06-01') })),
      cleanBuilding(row({ OCC_CLS: 'Unclassified', SQFEET: null })),
    ];
    const s = summarizeBuildings(inside, 2);
    assert.deepEqual([s.count, s.total_sqft, s.unsized, s.unplaced], [4, 6000, 1, 2]);
    assert.deepEqual(s.by_kind, [
      { kind: 'Agriculture', count: 2, sqft: 4000, unsized: 0 },
      { kind: 'Residential', count: 1, sqft: 2000, unsized: 0 },
      { kind: null, count: 1, sqft: null, unsized: 1 },
    ]);
    assert.deepEqual(s.largest.map((b) => b.sqft), [3000, 2000, 1000, null]);
    assert.equal('lat' in s.largest[0], false, 'positions are not kept');
    assert.deepEqual([s.imaged_from, s.imaged_to], ['2024-06-01', '2025-07-14']);
  });
  test('no building with a size: the total is unknown, not zero', () => {
    const s = summarizeBuildings([cleanBuilding(row({ SQFEET: null }))]);
    assert.deepEqual([s.count, s.total_sqft, s.unsized], [1, null, 1]);
  });
  test('none at all is a real zero: the map was read', () => {
    const s = summarizeBuildings([]);
    assert.deepEqual([s.count, s.total_sqft, s.largest, s.imaged_from], [0, null, [], null]);
  });
  test('only the largest are listed, all are counted', () => {
    const many = Array.from({ length: LISTED + 20 }, (_, i) => cleanBuilding(row({ SQFEET: 500 + i })));
    const s = summarizeBuildings(many);
    assert.deepEqual([s.count, s.largest.length, s.largest[0].sqft], [LISTED + 20, LISTED, 500 + LISTED + 19]);
  });
});

describe('ponds', () => {
  const poly = { type: 'Polygon', coordinates: [[[-93.7, 42], [-93.69, 42], [-93.69, 42.01], [-93.7, 42]]] };
  const f = (label, o = {}) => ({ type: 'Feature', geometry: poly, properties: { featuretypelabel: label, gnisidlabel: null, featuredate: Date.parse('2023-09-14'), ...o } });
  test('lakes and reservoirs are ponds; rivers, canals and the sea are not', () => {
    for (const l of ['Lake', 'lake', 'Reservoir', 'Pond']) assert.equal(isPond(l), true, l);
    for (const l of ['River', 'Canal', 'Ocean or Great Lake', 'Swamp or Marsh', '', null]) assert.equal(isPond(l), false, String(l));
  });
  test('only ponds with an outline are kept, with their name and map date; a broken one is counted as unreadable', () => {
    const got = cleanPonds([f('Lake', { gnisidlabel: 'Mill Pond' }), f('River'), { ...f('Lake'), geometry: { type: 'Point', coordinates: [0, 0] } }, f('Lake', { featuredate: null })]);
    assert.deepEqual(got.ponds.map((p) => [p.name, p.mapped]), [['Mill Pond', '2023-09-14'], [null, null]]);
    assert.equal(got.unreadable, 1, 'the pond with a point for an outline');
    assert.equal(cleanPonds(null), null);
    const broken = [[['a', 'b'], [1, 2]]];
    assert.equal(cleanPonds([{ ...f('Lake'), geometry: { type: 'Polygon', coordinates: broken } }, f('River', { geometry: null })]).unreadable, 1, 'a broken river is not our concern');
  });
  test('an outline is measured only when every position is a real place and every ring has four', () => {
    const ring = [[-93.7, 42], [-93.69, 42], [-93.69, 42.01], [-93.7, 42]];
    assert.equal(polygonSize({ type: 'Polygon', coordinates: [ring] }), 4);
    assert.equal(polygonSize({ type: 'MultiPolygon', coordinates: [[ring], [ring, ring]] }), 12);
    for (const bad of [
      null, {}, { type: 'Polygon' }, { type: 'Polygon', coordinates: [] }, { type: 'Polygon', coordinates: [ring.slice(0, 3)] },
      { type: 'Polygon', coordinates: [[['a', 'b'], [1, 2], [1, 2], [1, 2]]] }, { type: 'Polygon', coordinates: [[[200, 0], [1, 2], [1, 2], [1, 2]]] },
      { type: 'Polygon', coordinates: [[[Infinity, 0], [1, 2], [1, 2], [1, 2]]] }, { type: 'MultiPolygon', coordinates: [] },
      { type: 'MultiPolygon', coordinates: [[ring], [[[1, 'x'], [1, 2], [1, 2], [1, 2]]]] }, { type: 'Point', coordinates: [1, 2] },
    ]) assert.equal(polygonSize(bad), null, JSON.stringify(bad));
  });
  test('an answer too large to measure is refused as a whole', () => {
    const big = Array.from({ length: MAX_POSITIONS }, () => [0, 0]);   // with the first pond's four, one ring too many
    assert.ok(cleanPonds([f('Lake', {}), { ...f('Lake'), geometry: { type: 'Polygon', coordinates: [big] } }]) === null);
    assert.ok(cleanPonds([{ ...f('Lake'), geometry: { type: 'Polygon', coordinates: [big] } }]) !== null, 'exactly the limit is read');
    assert.ok(cleanPlaces([{ geometry: { type: 'Polygon', coordinates: [[[0, 0], [0, 0], [0, 0], [0, 0]]] } }, { geometry: { type: 'Polygon', coordinates: [big] } }]) === null);
  });
  test('only the part inside the farm counts, and one crossing the edge is marked', () => {
    const s = summarizePonds([
      { name: null, mapped: '2023-09-14', acres: 1.234, acres_inside: 1.234 },
      { name: 'Big Lake', mapped: null, acres: 40, acres_inside: 3.5 },
      { name: 'Outside', mapped: null, acres: 2, acres_inside: 0 },
    ]);
    assert.deepEqual([s.count, s.acres_inside], [2, 4.73]);
    assert.deepEqual(s.largest.map((p) => [p.name, p.acres_inside, p.crosses_edge]), [['Big Lake', 3.5, true], [null, 1.23, false]]);
  });
  test('no ponds is zero acres, because the map was read; unreadable ones are carried', () => {
    assert.deepEqual(summarizePonds([]), { count: 0, acres_inside: 0, largest: [], unreadable: 0 });
    assert.equal(summarizePonds([], 3).unreadable, 3);
  });
});

describe('US land', () => {
  const ring = [[-93.7, 42], [-93.69, 42], [-93.69, 42.01], [-93.7, 42]];
  test('county outlines are kept only when every one can be measured', () => {
    assert.deepEqual(cleanPlaces([{ geometry: { type: 'Polygon', coordinates: [ring] } }]), [{ type: 'Polygon', coordinates: [ring] }]);
    assert.deepEqual(cleanPlaces([]), []);
    assert.equal(cleanPlaces([{ geometry: { type: 'Polygon', coordinates: [ring] } }, { geometry: null }]), null);
    assert.equal(cleanPlaces({ features: [] }), null);
  });
  test('a share is a number from 0 to 1, or unknown', () => {
    assert.deepEqual([usShare(0.4), usShare(1.02), usShare(-0.1), usShare(null), usShare('0.5'), usShare(Number.NaN)], [0.4, 1, 0, null, null, null]);
  });
  test('the rough boxes take in places across the borders: that is why the county map is asked', () => {
    for (const [lat, lon] of [[43.005, -80.51], [25.705, -100.31], [32.0, -115.5], [49.2, -97.5]]) assert.equal(inUS(lat, lon), true, `${lat},${lon}`);
  });
});

describe('reading an outside answer', () => {
  test('a body within the limit is read; a larger one is refused, whether it says its size or not', async () => {
    assert.deepEqual(await readCapped(new Response('{"features":[]}'), 100), { features: [] });
    await assert.rejects(readCapped(new Response('x'.repeat(200)), 100), /sent too much/);
    await assert.rejects(readCapped(new Response('{}', { headers: { 'content-length': '5000' } }), 100), /sent too much/);
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(64)); } });   // never ends
    await assert.rejects(readCapped(new Response(stream), 1000), /sent too much/);
    await assert.rejects(readCapped(new Response('<html>'), 100), /not JSON/);
  });
});

describe('the page', () => {
  const farm = { lat: 42.0, lon: -93.68, acres: 640, shape: 'abc' };
  const at = new Date(NOW - 3 * DAY).toISOString();
  const stored = { shape: 'abc', buildings: { data: { count: 2 }, at }, ponds: { data: { count: 0 }, at }, us_share: 1, error: null };
  test('outside the United States, without an outline, or too large: said, and nothing else', () => {
    assert.equal(view({ ...farm, lat: 48.85, lon: 2.35 }, stored, NOW).status, 'outside_us');
    assert.equal(view({ ...farm, shape: null }, stored, NOW).status, 'no_outline');
    assert.equal(view({ lat: null, lon: null, acres: null, shape: null }, null, NOW).status, 'no_outline', 'no outline is not "outside the US"');
    const big = view({ ...farm, acres: MAX_ACRES + 1 }, stored, NOW);
    assert.deepEqual([big.status, big.max_acres, big.buildings], ['too_large', MAX_ACRES, undefined]);
  });
  test('an outline wider than one box under the acre limit: said, never left waiting', () => {
    const v = view({ ...farm, fits: false }, stored, NOW);
    assert.deepEqual([v.status, v.max_miles, v.buildings], ['too_spread_out', SPAN_MILES, undefined]);
    assert.equal(view({ ...farm, fits: true }, stored, NOW).status, 'ok');
  });
  test('US land is known before anything is shown', () => {
    assert.equal(view(farm, { ...stored, us_share: 0 }, NOW).status, 'outside_us');
    assert.equal(view(farm, { ...stored, us_share: 0.49 }, NOW).status, 'outside_us');
    const part = view(farm, { ...stored, us_share: 0.754 }, NOW);
    assert.deepEqual([part.status, part.us_share, part.buildings.count], ['ok', 0.75, 2]);
    assert.equal(view(farm, { ...stored, us_share: 0.95 }, NOW).us_share, null, 'nearly all: no note');
    const unknown = view(farm, { ...stored, us_share: null }, NOW);
    assert.deepEqual([unknown.status, unknown.buildings.status], ['pending', 'pending'], 'kept facts with no check are not shown');
    assert.equal(view(farm, { ...stored, us_share: null, error: 'place: the NOAA county map answered 503' }, NOW).status, 'place_failed');
    assert.equal(view({ ...farm, shape: 'new' }, { ...stored, us_share: null, error: 'place: x' }, NOW).status, 'pending', 'a failure about another outline says nothing');
  });
  test('what is kept is shown with its date', () => {
    const v = view(farm, stored, NOW);
    assert.deepEqual([v.status, v.acres, v.us_share, v.buildings.status, v.buildings.count, v.buildings.at, v.ponds.status], ['ok', 640, null, 'ok', 2, at, 'ok']);
    assert.deepEqual(v.missing.map((m) => m.what), MISSING.map((m) => m.what));
    assert.ok(v.missing.some((m) => m.what === 'field_edges') && v.missing.some((m) => m.what === 'tunnels'));
    assert.deepEqual(v.sources.map((x) => x.part), ['buildings', 'ponds', 'place']);
  });
  test('the buildings credit is the dataset\'s own Credits field, with its CC BY 4.0 licence linked and FEMA\'s download page', () => {
    const b = view(farm, stored, NOW).sources.find((x) => x.part === 'buildings');
    assert.ok(b.name.includes('Oak Ridge National Laboratory (ORNL); Federal Emergency Management Agency (FEMA) Geospatial Response Office'));
    assert.deepEqual([b.licence, b.licence_url, b.url], ['CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/', 'https://gis-fema.hub.arcgis.com/pages/usa-structures-data']);
  });
  test('no Esri service is asked for buildings any more', async () => {
    const { readFile } = await import('node:fs/promises');
    const src = await readFile(new URL('../../api/v1/farm/features/structures/sources.mjs', import.meta.url), 'utf8');
    assert.equal(/services\d*\.arcgis\.com|FiaPA4ga0iQKduv3|USA_Structures_View/.test(src), false);
  });
  test('the states an outline lies in: sorted, and unknown when any county has none', () => {
    assert.deepEqual(outlineStates(['NE', 'IA', 'IA']), ['IA', 'NE']);
    assert.deepEqual(outlineStates([]), []);
    assert.equal(outlineStates(['IA', '?']), null);
    assert.equal(outlineStates(['IA', null]), null);
    assert.equal(outlineStates(null), null);
    assert.deepEqual([placeState({ properties: { state: 'IA' } }), placeState({ properties: { state: ' ia' } }), placeState({ properties: {} }), placeState(null)], ['IA', null, null, null]);
  });
  test('nothing kept yet: pending', () => {
    assert.equal(view(farm, null, NOW).status, 'pending');
  });
  test('a changed outline never shows the old one\'s facts', () => {
    const v = view({ ...farm, shape: 'new' }, stored, NOW);
    assert.deepEqual([v.status, v.buildings.status, v.ponds.status], ['pending', 'pending', 'pending']);
  });
  test('a failed look keeps the old answer and says it is being retried', () => {
    const v = view(farm, { ...stored, error: 'ponds: the USGS water body map answered 503' }, NOW);
    assert.deepEqual([v.buildings.retrying, v.ponds.retrying, v.ponds.count], [false, true, 0]);
  });
  test('an answer older than we look again is called old', () => {
    const p = { data: { count: 1 }, at: new Date(NOW - (OLD_DAYS + 1) * DAY).toISOString() };
    assert.equal(partView(p, false, NOW).status, 'old');
    assert.equal(partView({ failed: true }, true, NOW).status, 'failed');
    assert.deepEqual(partView({ none: 'too_many', at }, false, NOW), { status: 'none', why: 'too_many' });
  });
  test('a state not loaded yet is its own answer, naming the states, never a count', () => {
    assert.deepEqual(partView({ none: 'not_loaded', missing: ['NE'], loaded: ['IA'], at }, false, NOW),
      { status: 'not_loaded', missing: [{ state: 'NE', name: 'Nebraska' }], loaded: [{ state: 'IA', name: 'Iowa' }] });
    assert.deepEqual(partView({ none: 'not_loaded', missing: ['TX'], at }, false, NOW), { status: 'not_loaded', missing: [{ state: 'TX', name: 'Texas' }], loaded: [] });
    const v = view(farm, { ...stored, buildings: { none: 'not_loaded', missing: ['IA'], loaded: [], at } }, NOW);
    assert.deepEqual([v.status, v.buildings.status, v.buildings.count, v.ponds.status], ['ok', 'not_loaded', undefined, 'ok']);
  });
  test('a big farm: buildings up to MAX_ACRES, ponds only up to PONDS_MAX_ACRES', () => {
    assert.deepEqual([MAX_ACRES, PONDS_MAX_ACRES, MAX_BUILDINGS], [250_000, 20_000, 50_000]);
    const v = view({ ...farm, acres: 68_193 }, { ...stored, ponds: { none: 'too_large', at } }, NOW);
    assert.deepEqual([v.status, v.buildings.status, v.ponds], ['ok', 'ok', { status: 'none', why: 'too_large', max_acres: PONDS_MAX_ACRES }]);
    assert.equal(view({ ...farm, acres: MAX_ACRES }, stored, NOW).status, 'ok');
  });
  test('the state names are the loader\'s', () => {
    assert.deepEqual({ ...STATE_NAMES }, { ...STATES });
  });
  test('"not loaded" says which states are missing and which are loaded', () => {
    const e = new NotLoaded('x', ['NE'], ['IA']);
    assert.deepEqual([e.message, e.missing, e.loaded, e instanceof Error], ['x', ['NE'], ['IA'], true]);
    assert.deepEqual([new NotLoaded('y').missing, new NotLoaded('y').loaded], [[], []]);
  });
});
