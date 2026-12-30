// Supplier import: reading the file and deciding, row by row. No database here.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  LIMITS, nameKey, parseCsv, readAcres, readCrops, readOutline, readFile, plan, toCreate, report, looksLikeFormula,
} from '../../api/v1/farm/features/supplier-import/rules.mjs';

const codes = (row) => row.problems.map((p) => p.code);
const csv = (...lines) => lines.join('\n');
const HEAD = 'supplier,farm name,crops,acres,region';
const ring = (lon, lat, d = 0.01) => [[lon, lat], [lon + d, lat], [lon + d, lat + d], [lon, lat + d], [lon, lat]];
const feature = (properties, geometry = { type: 'Polygon', coordinates: [ring(-93.5, 41.9)] }) => ({ type: 'Feature', properties, geometry });
const collection = (...features) => JSON.stringify({ type: 'FeatureCollection', features });
const NOTHING = { suppliers: [], regions: [], farms: [] };
const ACCOUNT = {
  suppliers: [{ id: 's1', name: 'Prairie Grain Cooperative', region_id: 'r1' }, { id: 's2', name: 'River Bend Growers', region_id: null }],
  regions: [{ id: 'r1', name: 'Central Iowa' }],
  farms: [{ name: 'Demo Corn Farm', supplier_id: 's1', supplier: 'Prairie Grain Cooperative' }, { name: 'Own Farm', supplier_id: null, supplier: null }],
};
const planOf = (text, existing = NOTHING) => { const file = readFile(text); assert.equal(file.error, undefined, file.error); return { file, planned: plan(file.rows, existing) }; };

describe('reading a CSV', () => {
  test('quotes hold commas, line breaks and doubled quotes; any kind of line ending works', () => {
    const { records } = parseCsv('a,"b, c","say ""hi"""\r\n"two\nlines",x,\ry,z');
    assert.deepEqual(records.map((r) => r.cells), [['a', 'b, c', 'say "hi"'], ['two\nlines', 'x', ''], ['y', 'z']]);
  });
  test('empty lines are skipped, and row numbers stay the ones a spreadsheet shows', () => {
    const { records } = parseCsv('h1,h2\n\n,,\nA,B\n \nC,D\n');
    assert.deepEqual(records.map((r) => [r.line, r.cells[0]]), [[1, 'h1'], [4, 'A'], [6, 'C']]);
  });
  test('a quote that never closes is refused, not guessed at', () => {
    assert.deepEqual(parseCsv('a,b\n"open,c\nd,e'), { error: 'invalid_csv' });
    assert.equal(readFile(csv(HEAD, '"Acme,Farm')).error, 'invalid_csv');
  });
  test('a complete row is read and tidied', () => {
    const f = readFile(csv('\ufeff' + HEAD, '  Prairie   Grain ,North Farm,"corn; Soybeans, corn","1,250.5",Central Iowa'));
    assert.equal(f.format, 'csv');
    assert.deepEqual(f.rows, [{ line: 2, supplier: 'Prairie Grain', farm: 'North Farm', region: 'Central Iowa', crops: ['corn', 'Soybeans'], acres: 1250.5, outline: null, problems: [] }]);
    assert.deepEqual(f.ignored, []);
  });
  test('columns are found by name in any order, whatever the capitals; the rest are named as not used', () => {
    const f = readFile(csv('Notes,ACRES,Farm_Name,Supplier-Name,,Sourcing Region,Notes', 'x,40,Hill Farm,Acme,y,West,z'));
    assert.deepEqual([f.rows[0].supplier, f.rows[0].farm, f.rows[0].acres, f.rows[0].region, f.rows[0].crops], ['Acme', 'Hill Farm', 40, 'West', []]);
    assert.deepEqual(f.ignored, ['Notes']);
    assert.equal(readFile(csv('supplier,name', 'Acme,Hill Farm')).rows[0].farm, 'Hill Farm', '"name" is the farm');
  });
  test('without the supplier and farm name columns the file is refused, saying which', () => {
    assert.deepEqual(readFile(csv('farm,acres', 'Hill Farm,40')), { error: 'missing_columns', detail: 'supplier' });
    assert.deepEqual(readFile(csv('Acme,Hill Farm,corn,40', 'Acme,Low Farm,corn,50')), { error: 'missing_columns', detail: 'supplier, farm name' }, 'a file with no header line');
    assert.deepEqual(readFile(csv('supplier;farm;acres', 'Acme;Hill Farm;40')), { error: 'missing_columns', detail: 'supplier, farm name' }, 'semicolons are not commas');
  });
  test('two columns that could be the same thing are refused', () => {
    assert.deepEqual(readFile(csv('supplier,farm,farm name', 'Acme,Hill Farm,Hill')), { error: 'ambiguous_columns', detail: 'farm name' });
    assert.deepEqual(readFile(csv('supplier,farm,Supplier', 'Acme,Hill Farm,Acme')), { error: 'ambiguous_columns', detail: 'supplier' });
    assert.deepEqual(readFile(csv('supplier,name,Name', 'Acme,Hill,Hill')), { error: 'ambiguous_columns', detail: 'farm name' });
  });
  test('a generic "name" column gives way to "farm name" or "farm", and is named as not used', () => {
    const f = readFile(csv('Name,supplier,farm name', 'Plot 1,Acme,Hill Farm'));
    assert.deepEqual([f.rows[0].farm, f.ignored], ['Hill Farm', ['Name']]);
    assert.equal(readFile(csv('supplier,farm,name', 'Acme,Hill Farm,Hill')).rows[0].farm, 'Hill Farm');
  });
  test('nothing to read', () => {
    for (const empty of ['', '   \n\n', '\ufeff', ',,,\n,,']) assert.equal(readFile(empty).error, 'file_empty', JSON.stringify(empty));
    assert.equal(readFile(HEAD).error, 'no_rows');
    assert.equal(readFile(csv(HEAD, '', ',,,,')).error, 'no_rows');
    for (const bad of [null, undefined, 7, {}, ['a,b']]) assert.equal(readFile(bad).error, 'file_required');
  });
  test('500 rows are read; 501 are refused; so is a file over 2 MB', () => {
    const lines = (n) => csv(HEAD, ...Array.from({ length: n }, (_, i) => `Acme,Farm ${i},corn,10,`));
    assert.equal(readFile(lines(LIMITS.rows)).rows.length, 500);
    assert.equal(readFile(lines(LIMITS.rows + 1)).error, 'too_many_rows');
    assert.equal(readFile(csv(HEAD, `Acme,${'x'.repeat(LIMITS.bytes)}`)).error, 'file_too_large');
    assert.equal(readFile(csv(HEAD, `Acme,${'é'.repeat(LIMITS.bytes / 2)}`)).error, 'file_too_large', 'counted in bytes, not letters');
    assert.equal(readFile('\n'.repeat(LIMITS.bytes - 100) + csv(HEAD, 'Acme,Hill Farm')).rows.length, 1, 'many empty lines are not many rows');
  });
});

describe('what is wrong with a row by itself', () => {
  const row = (line) => readFile(csv(HEAD, line)).rows[0];
  test('a missing farm name or supplier', () => {
    assert.deepEqual(codes(row('Acme,,corn,10,')), ['farm_missing']);
    assert.deepEqual(codes(row(',Hill Farm,corn,10,')), ['supplier_missing']);
    assert.deepEqual(codes(row('"  ","\u200b",,,West')), ['farm_missing', 'supplier_missing'], 'spaces and invisible marks are not a name');
  });
  test('names that are too long are refused, not cut', () => {
    const long = 'x'.repeat(LIMITS.name + 1);
    assert.deepEqual(codes(row(`${long},${long},,,${long}`)), ['farm_too_long', 'supplier_too_long', 'region_too_long']);
    assert.deepEqual(codes(row(`${'x'.repeat(LIMITS.name)},${'y'.repeat(LIMITS.name)},,,`)), []);
  });
  test('acres: a number above zero, or left empty', () => {
    for (const [given, want] of [['120', 120], ['120.5', 120.5], ['1,250', 1250], ['12,345,678.25', null], ['0.4', 0.4], [' 40 ', 40], [40, 40], ['', null], [null, null], [undefined, null]]) {
      if (given === '12,345,678.25') { assert.deepEqual(readAcres(given), { bad: true }, 'over the sanity limit'); continue; }
      assert.deepEqual(readAcres(given), { acres: want }, String(given));
    }
    for (const bad of ['abc', '-5', '0', 0, -1, '1,5', '12,34', '1.2.3', '120 acres', '1e3', '0x10', NaN, Infinity, true, {}, [40], String(LIMITS.acres + 1)]) {
      assert.deepEqual(readAcres(bad), { bad: true }, String(bad));
    }
    assert.deepEqual(codes(row('Acme,Hill Farm,corn,lots,')), ['acres_invalid']);
    assert.equal(row('Acme,Hill Farm,corn,,').acres, null, 'not said stays unknown, never zero');
  });
  test('crops: one cell or a list, without repeats', () => {
    assert.deepEqual(readCrops('Corn; soybeans | corn ,, Wheat'), { crops: ['Corn', 'soybeans', 'Wheat'] });
    assert.deepEqual(readCrops(['corn', ' corn ', 'oats']), { crops: ['corn', 'oats'] });
    assert.deepEqual(readCrops(''), { crops: [] });
    assert.deepEqual(readCrops(undefined), { crops: [] });
    for (const bad of [7, {}, ['corn', 7], 'x'.repeat(LIMITS.crop + 1), Array.from({ length: LIMITS.crops + 1 }, (_, i) => `crop${i}`).join(';')]) assert.deepEqual(readCrops(bad), { bad: true });
  });
  test('letters lost to another encoding are caught', () => {
    assert.deepEqual(codes(row('Acme,Caf\ufffd Farm,corn,10,')), ['unreadable_text']);
  });
  test('a name or crop a spreadsheet would run as a formula is refused', () => {
    for (const bad of ['=HYPERLINK("http://x.example","click")', '+1 Farm', '-Farm', '@SUM(A1)', '\uFF1D1+1', '\u200b=1+1']) assert.ok(looksLikeFormula(bad), bad);
    for (const fine of ['Farm = good', 'Hill-Farm', 'A+B Growers', 'x@y', '', 7]) assert.ok(!looksLikeFormula(fine), String(fine));
    assert.deepEqual(codes(row('"=HYPERLINK(""http://x.example"",""click"")",Hill Farm,,,')), ['looks_like_formula']);
    assert.deepEqual(codes(row('Acme,@Hill,,,')), ['looks_like_formula']);
    assert.deepEqual(codes(row('Acme,Hill,corn; +cmd,,')), ['looks_like_formula']);
    assert.deepEqual(codes(row('Acme,Hill,,,-West')), ['looks_like_formula']);
  });
  test('more values than columns: usually a name with a comma and no quotes', () => {
    assert.deepEqual(codes(row('Smith, John,Hill Farm,corn,10,West')), ['acres_invalid', 'too_many_cells']);
    assert.deepEqual(codes(row('Acme,Hill Farm,corn,10,West,,,')), [], 'empty values at the end are fine');
  });
  test('text from the file stays text: nothing is run, cut or reinterpreted', () => {
    const evil = `Robert'); DROP TABLE farm.farm_profile;--`;
    const r = row(`"${evil}","<script>alert(1)</script>","cmd|' /C calc'!A0",10,"$1 \${x} %s"`);
    assert.deepEqual([r.supplier, r.farm, r.crops, r.region, codes(r)], [evil, '<script>alert(1)</script>', ["cmd", "' /C calc'!A0"], '$1 ${x} %s', []]);
    assert.equal(row('Acme,"Hill\u0000\nFarm\t2",,,').farm, 'Hill Farm 2', 'control characters become spaces');
  });
});

describe('reading outlines', () => {
  test('an area or several, in degrees; a height is dropped', () => {
    assert.deepEqual(readOutline({ type: 'Polygon', coordinates: [[[-93.5, 41.9, 300], [-93.4, 41.9, 300], [-93.4, 42, 300], [-93.5, 41.9, 300]]] }),
      { outline: { type: 'Polygon', coordinates: [[[-93.5, 41.9], [-93.4, 41.9], [-93.4, 42], [-93.5, 41.9]]] }, corners: 4 });
    const two = { type: 'MultiPolygon', coordinates: [[ring(-93.5, 41.9)], [ring(-93.3, 41.9), ring(-93.298, 41.902, 0.001)]] };
    assert.deepEqual(readOutline(two), { outline: two, corners: 15 });
  });
  test('an outline with too many corners is refused, and counting stops at the limit', () => {
    const many = (n) => { const pts = Array.from({ length: n - 1 }, (_, i) => [-93.5 + 0.01 * Math.cos((2 * Math.PI * i) / (n - 1)), 41.9 + 0.01 * Math.sin((2 * Math.PI * i) / (n - 1))]); return [...pts, pts[0]]; };
    assert.equal(readOutline({ type: 'Polygon', coordinates: [many(LIMITS.corners)] }).corners, LIMITS.corners);
    assert.deepEqual(readOutline({ type: 'Polygon', coordinates: [many(LIMITS.corners + 1)] }), { problem: 'outline_too_detailed' });
    assert.deepEqual(readOutline({ type: 'MultiPolygon', coordinates: [[many(3000)], [many(3000)]] }), { problem: 'outline_too_detailed' }, 'all parts count');
  });
  test('a coordinate system named on the shape itself is checked too', () => {
    const named = (name) => ({ type: 'Polygon', crs: { type: 'name', properties: { name } }, coordinates: [ring(-93.2, 42.2)] });
    assert.deepEqual(readOutline(named('EPSG:3857')), { problem: 'outline_not_lonlat' });
    assert.deepEqual(readOutline({ ...named('x'), crs: 'EPSG:3857' }), { problem: 'outline_not_lonlat' });
    assert.ok(readOutline(named('urn:ogc:def:crs:OGC:1.3:CRS84')).outline);
    assert.ok(readOutline(named('EPSG:4326')).outline);
  });
  test('what is not an outline', () => {
    const is = (g, problem) => assert.deepEqual(readOutline(g), { problem }, JSON.stringify(g));
    is(null, 'outline_missing'); is(undefined, 'outline_missing');
    for (const g of [{ type: 'Point', coordinates: [-93.5, 41.9] }, { type: 'LineString', coordinates: ring(-93.5, 41.9) }, { type: 'GeometryCollection', geometries: [] }, 'Polygon', [], {}]) is(g, 'outline_not_polygon');
    // metres from a projected map, and latitude first
    is({ type: 'Polygon', coordinates: [ring(443000, 4640000, 100)] }, 'outline_not_lonlat');
    is({ type: 'Polygon', coordinates: [ring(41.9, -93.5)] }, 'outline_not_lonlat');
    for (const coordinates of [undefined, [], [[]], 'x', [ring(-93.5, 41.9).slice(0, 4)], [[[-93.5, 41.9], [-93.4, 41.9], [-93.5, 41.9]]], [[[-93.5, 41.9], ['a', 41.9], [-93.4, 42], [-93.5, 41.9]]],
      [[[-93.5, 41.9], [NaN, 41.9], [-93.4, 42], [-93.5, 41.9]]], [[[-93.5], [-93.4, 41.9], [-93.4, 42], [-93.5]]], [ring(-93.5, 41.9), 7]]) is({ type: 'Polygon', coordinates }, 'outline_invalid');
    is({ type: 'MultiPolygon', coordinates: [] }, 'outline_invalid');
    is({ type: 'MultiPolygon', coordinates: [[ring(-93.5, 41.9)], [ring(-193.5, 41.9)]] }, 'outline_not_lonlat');
  });
});

describe('reading a GeoJSON file', () => {
  test('each feature is a farm with the same properties as the CSV columns', () => {
    const f = readFile(collection(
      feature({ Supplier: 'Acme', farm_name: 'Hill Farm', crops: ['corn', 'oats'], acres: 120, region: 'West', OBJECTID: 7 }),
      feature({ supplier: 'Acme', farm_name: 'Low Farm', crops: 'corn; rye', acres: '80' }, null)));
    assert.equal(f.format, 'geojson');
    assert.deepEqual(f.rows.map((r) => [r.line, r.supplier, r.farm, r.crops, r.acres, r.region, codes(r)]),
      [[1, 'Acme', 'Hill Farm', ['corn', 'oats'], 120, 'West', []], [2, 'Acme', 'Low Farm', ['corn', 'rye'], 80, null, ['outline_missing']]]);
    assert.deepEqual(f.rows[0].outline, { type: 'Polygon', coordinates: [ring(-93.5, 41.9)] });
    assert.deepEqual(f.ignored, ['OBJECTID']);
  });
  test('what is not a list of outlines is refused whole', () => {
    assert.equal(readFile('{"type": "FeatureCollection", "features": [').error, 'invalid_geojson');
    assert.equal(readFile('['.repeat(200_000)).error, 'invalid_geojson');
    for (const doc of [feature({ supplier: 'Acme', farm: 'Hill' }), { type: 'Polygon', coordinates: [ring(0, 0)] }, [feature({})], { type: 'FeatureCollection' }, { type: 'FeatureCollection', features: {} }]) {
      assert.equal(readFile(JSON.stringify(doc)).error, 'not_a_feature_collection');
    }
    assert.equal(readFile(collection()).error, 'no_rows');
    assert.equal(readFile(collection(...Array.from({ length: LIMITS.rows + 1 }, (_, i) => feature({ supplier: 'Acme', farm: `F${i}` }, null)))).error, 'too_many_rows');
    assert.deepEqual(readFile(collection(feature({ farm: 'Hill' }))), { error: 'missing_columns', detail: 'supplier' });
    assert.deepEqual(readFile(collection(feature({ supplier: 'Acme', farm: 'Hill', Farm: 'Hill 2' }))), { error: 'ambiguous_columns', detail: 'farm name' });
    const f = readFile(collection(feature({ supplier: 'Acme', farm: 'Hill' }), feature({ supplier: 'Acme', name: 'Low' })));
    assert.deepEqual([f.rows.map(codes), f.ignored], [[[], ['farm_missing']], ['name']], '"farm" is the farm; a generic "name" is not used');
    const gis = readFile(collection(feature({ Name: 'Plot 1', farm_name: 'Hill', supplier: 'S' })));
    assert.deepEqual([gis.rows[0].farm, gis.ignored], ['Hill', ['Name']]);
  });
  test('a file whose outlines have too many corners in all is refused whole', () => {
    const big = Array.from({ length: 1000 }, (_, i) => [-93.5 + 0.0001 * i, 41.9]);
    const shape = { type: 'Polygon', coordinates: [[...big, [-93.5, 41.95], big[0]]] };   // 1,002 corners
    const fs = (n) => collection(...Array.from({ length: n }, (_, i) => feature({ supplier: 'S', farm: `F${i}` }, shape)));
    assert.equal(readFile(fs(99)).rows.length, 99);
    assert.equal(readFile(fs(100)).error, 'too_many_corners');
  });
  test('a file that names another coordinate system is refused', () => {
    const withCrs = (name) => JSON.stringify({ type: 'FeatureCollection', crs: { type: 'name', properties: { name } }, features: [feature({ supplier: 'Acme', farm: 'Hill' })] });
    for (const name of ['urn:ogc:def:crs:EPSG::3857', 'EPSG:26915', 7]) assert.equal(readFile(withCrs(name)).error, 'not_lonlat', String(name));
    for (const name of ['urn:ogc:def:crs:OGC:1.3:CRS84', 'urn:ogc:def:crs:EPSG::4326', 'EPSG:4326']) assert.equal(readFile(withCrs(name)).rows.length, 1, name);
  });
  test('odd features become rows with problems, and odd property names do no harm', () => {
    const f = readFile(`{"type":"FeatureCollection","features":[7, null, {"type":"Feature","properties":{"__proto__":{"supplier":"x"},"constructor":"c","supplier":{"a":1},"farm":true},"geometry":{"type":"Point","coordinates":[0,0]}},
      {"type":"Feature","properties":{"supplier":"Acme","farm":12},"geometry":${JSON.stringify({ type: 'Polygon', coordinates: [ring(-93.5, 41.9)] })}}]}`);
    assert.deepEqual(f.rows.map(codes), [['farm_missing', 'supplier_missing', 'outline_missing'], ['farm_missing', 'supplier_missing', 'outline_missing'],
      ['farm_missing', 'supplier_missing', 'outline_not_polygon'], []]);
    assert.equal(f.rows[3].farm, '12');
    assert.deepEqual(f.ignored, ['__proto__', 'constructor']);
    assert.equal({}.supplier, undefined, 'nothing leaked onto every object');
  });
});

describe('against the account and the other rows', () => {
  test('names are the same whatever the capitals, spacing or letter forms', () => {
    assert.equal(nameKey('  Prairie   GRAIN\tCooperative '), nameKey('prairie grain cooperative'));
    assert.equal(nameKey('Cafe\u0301 Farm'), nameKey('Café Farm'));
    assert.equal(nameKey('Ｈill Farm'), nameKey('Hill Farm'), 'full-width letters');
    assert.notEqual(nameKey('Hill Farm'), nameKey('Hill Farms'));
  });
  test('a farm already in the account: under that supplier a duplicate, with no supplier a problem, under another a warning', () => {
    const { planned } = planOf(csv(HEAD, 'PRAIRIE grain cooperative,demo  corn farm,,,', 'River Bend Growers,Demo Corn Farm,,,', 'Someone New,Demo Corn Farm,,,',
      'Prairie Grain Cooperative,Own Farm,,,', 'Someone New,OWN farm,,,', 'Someone New,Fresh Farm,,,'), ACCOUNT);
    assert.deepEqual(planned.rows.map((r) => r.problems), [[{ code: 'duplicate_farm' }], [], [],
      [{ code: 'same_name_as_farm', farm: 'Own Farm' }], [{ code: 'same_name_as_farm', farm: 'Own Farm' }], []]);
    const other = { code: 'same_name_other_supplier', farm: 'Demo Corn Farm', supplier: 'Prairie Grain Cooperative' };
    assert.deepEqual(planned.rows.map((r) => r.warnings), [[], [other], [other], [], [], []]);
    assert.deepEqual(planned.rows.map((r) => r.supplierId), ['s1', 's2', null, 's1', null, null]);
    assert.deepEqual(toCreate(planned).farms.map((r) => r.farm), ['Demo Corn Farm', 'Demo Corn Farm', 'Fresh Farm'], 'a warning does not stop a row');
  });
  test('the same supplier and farm twice in the file: the later row is the duplicate, and says of which', () => {
    const { planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,,', 'Other,Hill Farm,,,', '', 'ACME , hill farm,,bad,', 'acme,HILL FARM,,,'));
    assert.deepEqual(planned.rows.map((r) => r.problems), [[], [], [{ code: 'acres_invalid' }, { code: 'duplicate_row', line: 2 }], [{ code: 'duplicate_row', line: 2 }]]);
  });
  test('a new supplier is made once, with the first spelling, in the region its rows name', () => {
    const { planned } = planOf(csv(HEAD, 'Acme Growers,Hill Farm,,,', 'ACME GROWERS,Low Farm,,,central iowa', 'Acme Growers,Top Farm,,,Central Iowa', 'Zed,Far Farm,,,Northern Plains'), ACCOUNT);
    assert.deepEqual(planned.rows.map(codes), [[], [], [], []]);
    const make = toCreate(planned);
    assert.deepEqual(make.suppliers, [{ key: 'acme growers', name: 'Acme Growers', regionKey: 'central iowa' }, { key: 'zed', name: 'Zed', regionKey: 'northern plains' }]);
    assert.deepEqual(make.regions, [{ key: 'northern plains', name: 'Northern Plains' }], 'Central Iowa is already there');
    assert.equal(planned.regions.get('central iowa').id, 'r1');
    assert.equal(make.farms.length, 4);
  });
  test('a new supplier cannot be in two regions', () => {
    const { planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,,West', 'Acme,Low Farm,,,', 'Acme,Top Farm,,,East', 'Acme,Far Farm,,,west'));
    assert.deepEqual(planned.rows.map((r) => r.problems), [[], [], [{ code: 'region_conflict', line: 2, region: 'West' }], []]);
  });
  test('a supplier already in the account is never changed: a region that disagrees is a problem', () => {
    const { planned } = planOf(csv(HEAD, 'Prairie Grain Cooperative,A,,,', 'Prairie Grain Cooperative,B,,,CENTRAL IOWA', 'Prairie Grain Cooperative,C,,,Kansas', 'River Bend Growers,D,,,Central Iowa', 'River Bend Growers,E,,,'), ACCOUNT);
    assert.deepEqual(planned.rows.map((r) => r.problems), [[], [], [{ code: 'region_differs', region: 'Kansas', existing: 'Central Iowa' }],
      [{ code: 'region_differs', region: 'Central Iowa', existing: null }], []]);
    assert.deepEqual(toCreate(planned), { farms: planned.rows.filter((r) => !r.problems.length), suppliers: [], regions: [] }, 'and no region is made for a row that is refused');
  });
  test('two suppliers or regions with one name in the account: we do not guess which', () => {
    const twins = { suppliers: [{ id: 's1', name: 'Acme', region_id: null }, { id: 's2', name: 'ACME', region_id: null }], regions: [{ id: 'r1', name: 'West' }, { id: 'r2', name: 'west ' }], farms: [] };
    const { planned } = planOf(csv(HEAD, 'acme,Hill Farm,,,', 'New Co,Low Farm,,,West'), twins);
    assert.deepEqual(planned.rows.map(codes), [['supplier_ambiguous'], ['region_ambiguous']]);
  });
  test('only what the good rows need would be made', () => {
    const { planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,nope,West', 'Zed,Low Farm,,,East', 'Zed,,,,'));
    const make = toCreate(planned);
    assert.deepEqual([make.farms.map((r) => r.farm), make.suppliers.map((s) => s.name), make.regions.map((r) => r.name)], [['Low Farm'], ['Zed'], ['East']]);
  });
});

describe('what the caller is told', () => {
  test('each row, what it would add, and whether the file is ready', () => {
    const { file, planned } = planOf(csv(HEAD + ',notes', 'Acme,Hill Farm,corn,120,West,x', 'Prairie Grain Cooperative,North Farm,,,,y'), ACCOUNT);
    assert.deepEqual(report(file, planned), {
      format: 'csv', total: 2, problems: 0, warnings: 0, ready: true,
      create: { farms: 2, suppliers: ['Acme'], regions: ['West'] }, ignored: ['notes'],
      rows: [
        { line: 2, supplier: 'Acme', new_supplier: true, farm: 'Hill Farm', crops: ['corn'], region: 'West', new_region: true, acres: null, acres_from: null, file_acres: 120, problems: [], warnings: [] },
        { line: 3, supplier: 'Prairie Grain Cooperative', new_supplier: false, farm: 'North Farm', crops: [], region: 'Central Iowa', new_region: false, acres: null, acres_from: null, file_acres: null, problems: [], warnings: [] },
      ],
    });
  });
  test('acres typed in a file are never told as the farm\'s size', () => {
    const { file, planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,"10,000,000",'));
    assert.deepEqual(report(file, planned).rows.map((r) => [r.acres, r.acres_from, r.file_acres]), [[null, null, 10_000_000]]);
  });
  test('warnings are counted apart and leave the file ready', () => {
    const { file, planned } = planOf(csv(HEAD, 'New Co,Demo Corn Farm,,,'), ACCOUNT);
    const r = report(file, planned);
    assert.deepEqual([r.ready, r.problems, r.warnings, r.rows[0].warnings.map((w) => w.code)], [true, 0, 1, ['same_name_other_supplier']]);
  });
  test('one bad row and the file is not ready; the good rows are still counted', () => {
    const { file, planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,,', 'Acme,,,,'));
    const r = report(file, planned);
    assert.deepEqual([r.ready, r.problems, r.total, r.create], [false, 1, 2, { farms: 1, suppliers: ['Acme'], regions: [] }]);
  });
  test('acres measured from an outline win over the number in the file, and both are told', () => {
    const { file, planned } = planOf(collection(feature({ supplier: 'Acme', farm: 'Hill Farm', acres: 100 }), feature({ supplier: 'Acme', farm: 'Low Farm' })));
    planned.rows[0].measured = 212.4; planned.rows[1].measured = 80;
    assert.deepEqual(report(file, planned).rows.map((r) => [r.acres, r.acres_from, r.file_acres]), [[212.4, 'outline', 100], [80, 'outline', null]]);
  });
  test('a problem found later (a bad shape, a plan limit) takes the row out of what would be made', () => {
    const { file, planned } = planOf(csv(HEAD, 'Acme,Hill Farm,,,West', 'Zed,Low Farm,,,'));
    planned.rows[0].problems.push({ code: 'over_limit', limit: 'farms', allowed: 3 });
    const r = report(file, planned);
    assert.deepEqual([r.ready, r.create], [false, { farms: 1, suppliers: ['Zed'], regions: [] }]);
    assert.deepEqual([r.rows[0].new_supplier, r.rows[0].new_region], [true, true], '"new" still means: not in the account yet');
  });
});
