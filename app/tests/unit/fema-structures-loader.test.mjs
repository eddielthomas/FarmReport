// The FEMA USA Structures loader's rules: its command line, where it may write, file names,
// the bucket listing, and how one feature becomes one row. No database, no network.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATES, FIELDS, loaderArgs, loaderTarget, editionFromName, stateFromName, parseListing, newestFor,
  imageDay, footprint, featureRow, missingFields, lineFeature, ogrArgs, partitionOf, mb,
  bucketUrl, sourceUrlFor, sourceOf, sizeLine, refreshArgs, refreshPlan, planTable, wantsRefresh, refreshSteps, shellLine,
} from '../../scripts/data/fema-structures.mjs';

const refused = (fn, re) => assert.throws(fn, (e) => /^refusing: /.test(e.message) && (!re || re.test(e.message)));
const square = (lon, lat, d = 0.0001) => ({ type: 'Polygon', coordinates: [[[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]] });
const feature = (props, geometry = square(-93.68, 42)) => ({ type: 'Feature', properties: props, geometry });
const ENV = { PGHOST: 'localhost', PGPORT: '5444', PGUSER: 'farm', PGPASSWORD: 'x' };

describe('the command line', () => {
  test('one file per state, in order, and codes in any case', () => {
    const a = loaderArgs(['--state', 'ia', '--file', 'a.zip', '--state', 'NE', '--file', 'b.geojsonl']);
    assert.deepEqual([a.states, a.files, a.download, a.yes, a.dryRun], [['IA', 'NE'], ['a.zip', 'b.geojsonl'], false, false, false]);
  });
  test('download lists only, unless --yes', () => {
    const a = loaderArgs(['--state', 'IA', '--download']);
    assert.deepEqual([a.download, a.yes], [true, false]);
    assert.equal(loaderArgs(['--state', 'IA', '--download', '--yes', '--dir', 'D:/x']).dir, 'D:/x');
  });
  test('unclear asks are refused', () => {
    refused(() => loaderArgs([]), /--state/);
    refused(() => loaderArgs(['--state', 'XX', '--file', 'a']), /not a state/);
    refused(() => loaderArgs(['--state', 'IA', '--state', 'ia', '--file', 'a', '--file', 'b']), /twice/);
    refused(() => loaderArgs(['--state', 'IA']), /one --file for each/);
    refused(() => loaderArgs(['--state', 'IA', '--state', 'NE', '--file', 'a']), /one --file for each/);
    refused(() => loaderArgs(['--state', 'IA', '--file', 'a', '--download']), /not both/);
    refused(() => loaderArgs(['--state', 'IA', '--file', 'a', '--yes']), /--yes only goes with --download/);
    refused(() => loaderArgs(['--state', 'IA', '--file']), /needs a value/);
    refused(() => loaderArgs(['--state', 'IA', '--file', 'a', '--edition', '2026-02-30']), /not a date/);
    refused(() => loaderArgs(['--state', 'IA', '--file', 'a', '--state', 'NE', '--file', 'b', '--edition', '2026-09-13']), /one state only/);
    refused(() => loaderArgs(['--state', 'IA', '--file', 'a', '--force']), /unknown argument/);
  });
  test('an edition given by hand', () => {
    assert.equal(loaderArgs(['--state', 'AL', '--file', 'Deliverable202496AL.zip', '--edition', '2024-09-06']).edition, '2024-09-06');
  });
  test('every state and territory FEMA has a folder for, and nothing else', () => {
    assert.equal(Object.keys(STATES).length, 56);
    assert.equal(STATES.IA, 'Iowa');
    assert.equal(STATES.MP, 'Northern Mariana Islands');
  });
});

describe('where it may write', () => {
  test('a test or demo database on this computer', () => {
    assert.equal(loaderTarget({ ...ENV, PGDATABASE: 'farm_demo_test' }).database, 'farm_demo_test');
  });
  test('the development database only with --allow-dev-db', () => {
    refused(() => loaderTarget({ ...ENV, PGDATABASE: 'farm' }), /--allow-dev-db/);
    refused(() => loaderTarget({ ...ENV, PGHOST: '127.0.0.1', PGDATABASE: 'farm' }), /--allow-dev-db/);
    assert.equal(loaderTarget({ ...ENV, PGDATABASE: 'farm' }, { allowDevDb: true }).database, 'farm');
  });
  test('production ("farm" on the server) only on purpose, with FARM_SCRIPT_ALLOW_REMOTE_DB=1', () => {
    refused(() => loaderTarget({ ...ENV, PGHOST: 'db', PGDATABASE: 'farm' }), /not this machine/);
    assert.equal(loaderTarget({ ...ENV, PGHOST: 'db', PGDATABASE: 'farm', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' }).database, 'farm');
  });
  test('never another product\'s database or port', () => {
    refused(() => loaderTarget({ ...ENV, PGDATABASE: 'rwr' }), /not a Report.Farm database/);
    refused(() => loaderTarget({ ...ENV, PGPORT: '5434', PGDATABASE: 'farm_demo_test' }), /5434/);
  });
});

describe('FEMA\'s file names', () => {
  test('the edition', () => {
    assert.equal(editionFromName('IA_Structures_20260913.zip'), '2026-09-13');
    assert.equal(editionFromName('D:\\data\\IA_Structures_20260913.geojsonl'), '2026-09-13');
    assert.equal(editionFromName('Partners/ORNL/USA_Structures/Iowa/Deliverable20250606IA.zip'), '2025-06-06');
    assert.equal(editionFromName('Deliverable20211229TXv2_OCC.zip'), '2021-12-29');
    assert.equal(editionFromName('Deliverable202496AL.zip'), null, 'six digits cannot be read');
    assert.equal(editionFromName('IA_Structures_20261313.zip'), null);
    assert.equal(editionFromName('buildings.geojson'), null);
  });
  test('the state', () => {
    assert.equal(stateFromName('IA_Structures_20260913.zip'), 'IA');
    assert.equal(stateFromName('Deliverable20250606IA.zip'), 'IA');
    assert.equal(stateFromName('Deliverable20211229LAv2_OCC.zip'), 'LA');
    assert.equal(stateFromName('Deliverable20230112CA_OCC.zip'), 'CA');
    assert.equal(stateFromName('mine.geojson'), null);
    assert.equal(stateFromName('XX_Structures_20260913.zip'), null);
  });
});

describe('the bucket listing', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/</Key><LastModified>2022-02-15T00:00:00.000Z</LastModified><Size>0</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/Deliverable20230502IA.zip</Key><LastModified>2023-06-06T00:00:00.000Z</LastModified><Size>1067756000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/IA_Structures_20260913.zip</Key><LastModified>2026-09-22T00:00:00.000Z</LastModified><Size>428770000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/Deliverable20250606IA.zip</Key><LastModified>2025-06-12T00:00:00.000Z</LastModified><Size>314500000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/New York/NY_Structures_20260913.zip</Key><LastModified>2026-09-22T00:00:00.000Z</LastModified><Size>1004400000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Alabama/Deliverable202496AL.zip</Key><LastModified>2024-09-27T00:00:00.000Z</LastModified><Size>1</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Alabama/Deliverable20230526AL.zip</Key><LastModified>2023-06-06T00:00:00.000Z</LastModified><Size>2</Size></Contents>
    </ListBucketResult>`;
  test('read, with sizes', () => {
    const { items, truncated, next } = parseListing(xml);
    assert.equal(items.length, 7);
    assert.deepEqual([truncated, next], [false, null]);
    assert.deepEqual(items[2], { key: 'Partners/ORNL/USA_Structures/Iowa/IA_Structures_20260913.zip', size: 428770000, modified: '2026-09-22T00:00:00.000Z' });
    assert.deepEqual(parseListing('<IsTruncated>true</IsTruncated><NextContinuationToken>abc</NextContinuationToken>'), { items: [], truncated: true, next: 'abc' });
  });
  test('each state\'s newest file, by its edition, with an address that works', () => {
    const { items } = parseListing(xml);
    const ia = newestFor(items, 'IA');
    assert.deepEqual([ia.name, ia.size, ia.edition], ['IA_Structures_20260913.zip', 428770000, '2026-09-13']);
    assert.equal(newestFor(items, 'NY').url, 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/New%20York/NY_Structures_20260913.zip');
    assert.equal(newestFor(items, 'AL').name, 'Deliverable20230526AL.zip', 'a name that does not say its edition loses');
    assert.equal(newestFor(items, 'NE'), null);
    assert.equal(mb(428770000), '428.8 MB');
  });
});

describe('one feature, one row', () => {
  const props = { OCC_CLS: 'Agriculture', PRIM_OCC: 'Agriculture', SQFEET: 5200.4, IMAGE_DATE: '2025-07-14T00:00:00', LATITUDE: 42, LONGITUDE: -93.68, PROP_ADDR: '1 Made Up Road', HEIGHT: 4 };
  test('only the six fields and the footprint are kept', () => {
    const r = featureRow(feature(props));
    assert.deepEqual(Object.keys(r).sort(), ['geometry', 'image_date', 'latitude', 'longitude', 'middle', 'occ_cls', 'prim_occ', 'sqfeet']);
    assert.deepEqual([r.occ_cls, r.prim_occ, r.sqfeet, r.image_date, r.latitude, r.longitude, r.middle], ['Agriculture', 'Agriculture', 5200.4, '2025-07-14', 42, -93.68, true]);
    assert.equal(JSON.stringify(r).includes('Made Up'), false, 'no address');
    assert.deepEqual(FIELDS, ['OCC_CLS', 'PRIM_OCC', 'SQFEET', 'IMAGE_DATE', 'LATITUDE', 'LONGITUDE']);
  });
  test('field names in any case, numbers given as text', () => {
    const r = featureRow(feature({ occ_cls: 'Residential', Prim_Occ: 'Single Family Dwelling', sqfeet: '2397.6', image_date: '2025/07/14', latitude: '42.005', longitude: '-93.675' }));
    assert.deepEqual([r.occ_cls, r.prim_occ, r.sqfeet, r.image_date, r.latitude, r.longitude], ['Residential', 'Single Family Dwelling', 2397.6, '2025-07-14', 42.005, -93.675]);
  });
  test('what the file does not say stays unsaid', () => {
    const r = featureRow(feature({ ...props, SQFEET: null, IMAGE_DATE: null, OCC_CLS: '  ', LATITUDE: null }));
    assert.deepEqual([r.sqfeet, r.image_date, r.occ_cls, r.latitude, r.longitude, r.middle], [null, null, null, null, null, true], 'no middle: counted as unplaced, never guessed');
    assert.equal(featureRow(feature({ ...props, SQFEET: -5 })).sqfeet, null);
    assert.equal(featureRow(feature({ ...props, LATITUDE: 95 })).latitude, null);
  });
  test('a file with no middle fields at all: the loader takes the footprint\'s middle', () => {
    const { LATITUDE, LONGITUDE, ...rest } = props;
    const r = featureRow(feature(rest));
    assert.deepEqual([r.latitude, r.longitude, r.middle], [null, null, false]);
  });
  test('image dates', () => {
    assert.equal(imageDay(Date.parse('2025-07-14T00:00:00Z')), '2025-07-14');
    assert.equal(imageDay('2019-05-12'), '2019-05-12');
    assert.equal(imageDay('1995-01-02T00:00:00Z'), '1995-01-02');
    assert.equal(imageDay('1899-12-30'), null);
    assert.equal(imageDay('2025-02-30'), null);
    assert.equal(imageDay('soon'), null);
    assert.equal(imageDay(null), null);
  });
  test('no footprint, no row', () => {
    assert.equal(featureRow(feature(props, null)), null);
    assert.equal(featureRow(feature(props, { type: 'Point', coordinates: [-93.68, 42] })), null);
    assert.equal(featureRow(feature(props, { type: 'Polygon', coordinates: [[[-93.68, 42], [-93.67, 42]]] })), null);
    assert.equal(featureRow(feature(props, { type: 'Polygon', coordinates: [[[500, 42], [-93.67, 42], [-93.67, 43], [500, 42]]] })), null);
    assert.equal(featureRow({ type: 'Nope' }), null);
    assert.ok(footprint({ type: 'MultiPolygon', coordinates: [square(-93.68, 42).coordinates] }));
  });
  test('a file that is not FEMA\'s is noticed before anything is loaded', () => {
    assert.equal(missingFields(feature(props)), null);
    assert.deepEqual(missingFields(feature({ name: 'x' })), ['OCC_CLS', 'PRIM_OCC', 'SQFEET']);
  });
});

describe('reading lines', () => {
  test('GeoJSONSeq and ogr2ogr\'s one-feature-a-line collections', () => {
    const f = JSON.stringify(feature({ OCC_CLS: 'A' }));
    assert.equal(lineFeature(f, 1).properties.OCC_CLS, 'A');
    assert.equal(lineFeature(`\u001e${f}`, 1).properties.OCC_CLS, 'A', 'record separator');
    assert.equal(lineFeature(`${f},`, 9).properties.OCC_CLS, 'A', 'inside a collection');
    for (const frame of ['{', '"type": "FeatureCollection",', '"name": "IA_Structures",', '"features": [', ']', '}', '', '"crs": { "type": "name", "properties": { "name": "urn:ogc:def:crs:OGC:1.3:CRS84" } },']) {
      assert.equal(lineFeature(frame, 1), null, frame);
    }
  });
  test('anything else stops the load', () => {
    refused(() => lineFeature('{"type": "Feature", "prop', 7), /line 7/);
    refused(() => lineFeature('"crs": { "type": "name", "properties": { "name": "urn:ogc:def:crs:EPSG::3857" } },', 3), /longitude\/latitude/);
    refused(() => lineFeature('{"type":"FeatureCollection","features":[]}', 1), /one feature a line/);
    refused(() => lineFeature('[1,2]', 1), /not a GeoJSON feature/);
  });
});

describe('GDAL and tables', () => {
  test('ogr2ogr reads the zip in place and keeps the six fields, in longitude/latitude', () => {
    assert.deepEqual(ogrArgs('D:\\data\\IA_Structures_20260913.zip'),
      ['-f', 'GeoJSONSeq', '/vsistdout/', '/vsizip/D:/data/IA_Structures_20260913.zip', '-t_srs', 'EPSG:4326', '-dim', 'XY', '-select', 'OCC_CLS,PRIM_OCC,SQFEET,IMAGE_DATE,LATITUDE,LONGITUDE', '-lco', 'RS=NO']);
    assert.equal(ogrArgs('/srv/IA.gdb', 'IA_Structures')[4], 'IA_Structures');
  });
  test('one partition per state, named from the code only', () => {
    assert.deepEqual(partitionOf('IA'), { part: 'fema_structure_ia', load: 'fema_structure_ia_load' });
    refused(() => partitionOf("IA'; DROP TABLE x; --"));
  });
});

describe('where a state\'s buildings came from', () => {
  test('--source-name and --source-url, one state, with --file only', () => {
    const a = loaderArgs(['--state', 'VA', '--file', 'VA.geojsonl', '--source-name', 'Deliverable20250606VA.zip']);
    assert.deepEqual([a.sourceName, a.sourceUrl], ['Deliverable20250606VA.zip', null]);
    assert.equal(loaderArgs(['--state', 'VA', '--file', 'x', '--source-url', 'https://example.org/a/VA.zip']).sourceUrl, 'https://example.org/a/VA.zip');
    refused(() => loaderArgs(['--state', 'VA', '--file', 'x', '--source-name', 'D:/zips/Deliverable20250606VA.zip']), /name only/);
    refused(() => loaderArgs(['--state', 'VA', '--file', 'x', '--source-name', 'VA.geojsonl']), /name only/);
    refused(() => loaderArgs(['--state', 'VA', '--file', 'x', '--source-url', 'http://fema-femadata.s3.amazonaws.com/a.zip']), /not an https/);
    refused(() => loaderArgs(['--state', 'VA', '--file', 'x', '--source-url', 'nope']), /not an https/);
    refused(() => loaderArgs(['--state', 'VA', '--state', 'IA', '--file', 'x', '--file', 'y', '--source-name', 'Deliverable20250606VA.zip']), /one state only/);
    refused(() => loaderArgs(['--state', 'VA', '--download', '--source-name', 'Deliverable20250606VA.zip']), /go with --file/);
  });
  test('FEMA\'s address of a state\'s zip, escaped as the bucket wants', () => {
    assert.equal(sourceUrlFor('VA', 'Deliverable20250606VA.zip'), 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Virginia/Deliverable20250606VA.zip');
    assert.equal(sourceUrlFor('NC', 'Deliverable20250606NC.zip'), 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/North%20Carolina/Deliverable20250606NC.zip');
    assert.equal(bucketUrl('Partners/ORNL/USA_Structures/New York/NY_Structures_20260913.zip'), newestFor(parseListing(
      '<Contents><Key>Partners/ORNL/USA_Structures/New York/NY_Structures_20260913.zip</Key><Size>1</Size></Contents>').items, 'NY').url);
  });
  test('a converted file records the zip it came from, and its address', () => {
    assert.deepEqual(sourceOf({ state: 'VA', file: 'D:\\tmp\\Deliverable20250606VA.geojsonl', sourceName: 'Deliverable20250606VA.zip' }),
      { name: 'Deliverable20250606VA.zip', url: 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Virginia/Deliverable20250606VA.zip' });
    assert.deepEqual(sourceOf({ state: 'NY', file: 'NY.geojsonl', sourceUrl: 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/New%20York/NY_Structures_20260913.zip' }),
      { name: 'NY_Structures_20260913.zip', url: 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/New%20York/NY_Structures_20260913.zip' });
  });
  test('FEMA\'s own zip given straight: its address is worked out; a file of our making has none', () => {
    assert.equal(sourceOf({ state: 'IA', file: '/srv/IA_Structures_20260913.zip' }).url, 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Iowa/IA_Structures_20260913.zip');
    assert.deepEqual(sourceOf({ state: 'IA', file: '/srv/IA_Structures_20260913.geojsonl' }), { name: 'IA_Structures_20260913.geojsonl', url: null });
    assert.deepEqual(sourceOf({ state: 'IA', file: 'mine.zip' }), { name: 'mine.zip', url: null });
  });
  test('a name and address that disagree, or another state\'s zip, are refused', () => {
    refused(() => sourceOf({ state: 'VA', file: 'x', sourceName: 'Deliverable20250606VA.zip', sourceUrl: 'https://h/Virginia/Deliverable20250913VA.zip' }), /different files/);
    refused(() => sourceOf({ state: 'VA', file: 'x', sourceName: 'Deliverable20250606NC.zip' }), /NC's file, not VA's/);
  });
  test('the size line adds the partitions up, never the empty parent', () => {
    assert.equal(sizeLine('VT', { before: null, after: 250_000_000, total: 9_400_000_000 }), 'VT: size new, 250.0 MB; all states 9400.0 MB');
    assert.equal(sizeLine('IA', { before: 1_300_000_000, after: 1_250_000_000, total: 5e9 }), 'IA: size 1250.0 MB, was 1300.0 MB (-50.0 MB); all states 5000.0 MB');
    assert.equal(sizeLine('IA', { before: 40_960, after: 49_152, total: 49_152 }), 'IA: size 49 kB, was 41 kB (+8 kB); all states 49 kB');
  });
});

describe('the yearly refresh', () => {
  const listing = parseListing(`<ListBucketResult>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/IA_Structures_20260913.zip</Key><LastModified>2026-09-22T00:00:00.000Z</LastModified><Size>428762152</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Iowa/Deliverable20250606IA.zip</Key><Size>314500000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Virginia/Deliverable20250606VA.zip</Key><Size>621324154</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Virginia/VA_Structures_20270915.zip</Key><Size>700000000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/Nebraska/NE_Structures_20260913.zip</Key><Size>241800000</Size></Contents>
    <Contents><Key>Partners/ORNL/USA_Structures/North Carolina/Deliverable20250606NC.zip</Key><Size>913283428</Size></Contents>
    </ListBucketResult>`).items;
  const loaded = {
    IA: { edition: '2026-09-13', file_name: 'IA_Structures_20260913.geojsonl', source_url: null },
    VA: { edition: '2025-06-06', file_name: 'Deliverable20250606VA.zip', source_url: 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Virginia/Deliverable20250606VA.zip' },
    NC: { edition: '2025-06-06', file_name: 'Deliverable20250606NC.zip', source_url: null },
  };
  test('the command line: a plan by default, commands with --download, a run only with --yes, named states and a folder', () => {
    assert.deepEqual(refreshArgs([]), { states: [], download: false, yes: false, dir: null, python: null, noDb: false, allowDevDb: false, help: false });
    assert.deepEqual(refreshArgs(['--state', 'ia', '--state', 'IA', '--download']).states, ['IA']);
    assert.equal(refreshArgs(['--state', 'IA', '--download', '--yes', '--dir', 'D:/x']).yes, true);
    refused(() => refreshArgs(['--yes']), /only goes with --download/);
    refused(() => refreshArgs(['--download', '--yes', '--dir', 'D:/x']), /named with --state/);
    refused(() => refreshArgs(['--state', 'IA', '--download', '--yes']), /needs --dir/);
    refused(() => refreshArgs(['--no-db']), /needs --state/);
    refused(() => refreshArgs(['--state', 'IA', '--no-db', '--download', '--yes', '--dir', 'x']), /not with --no-db/);
    refused(() => refreshArgs(['--state', 'ZZ']), /not a state/);
    refused(() => refreshArgs(['--force']), /unknown argument/);
  });
  test('each state against FEMA\'s newest file', () => {
    const vaUrl = 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Virginia/VA_Structures_20270915.zip';
    const ncUrl = 'https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/North%20Carolina/Deliverable20250606NC.zip';
    const heads = { [vaUrl]: { ok: true, status: 200, size: 700000000 }, [ncUrl]: { ok: false, status: 403, size: null } };
    const plan = refreshPlan({ states: ['IA', 'VA', 'NE', 'NC', 'GU'], loaded, items: listing, heads });
    assert.deepEqual(plan.map((r) => [r.state, r.current, r.currentFile, r.newest, r.edition, r.size, r.action]), [
      ['IA', '2026-09-13', 'IA_Structures_20260913.geojsonl', 'IA_Structures_20260913.zip', '2026-09-13', 428762152, 'up to date'],
      ['VA', '2025-06-06', 'Deliverable20250606VA.zip', 'VA_Structures_20270915.zip', '2027-09-15', 700000000, 'newer'],
      ['NE', null, null, 'NE_Structures_20260913.zip', '2026-09-13', 241800000, 'not loaded'],
      ['NC', '2025-06-06', 'Deliverable20250606NC.zip', 'Deliverable20250606NC.zip', '2025-06-06', 913283428, 'unreachable'],
      ['GU', null, null, null, null, null, 'not in bucket'],
    ]);
    assert.equal(plan[3].note, 'HEAD answered 403');
    assert.deepEqual(plan.filter(wantsRefresh).map((r) => r.state), ['VA', 'NE']);
    const odd = refreshPlan({ states: ['VA'], loaded, items: listing, heads: { [vaUrl]: { ok: true, status: 200, size: 5 } } })[0];
    assert.equal(odd.note, 'HEAD says 5 bytes, the listing 700000000');
  });
  test('the plan as a table', () => {
    const t = planTable(refreshPlan({ states: ['IA', 'NE'], loaded, items: listing })).split('\n');
    assert.equal(t.length, 3);
    assert.match(t[0], /^STATE\s+LOADED\s+LOADED FROM\s+NEWEST AT FEMA\s+EDITION\s+SIZE\s+WHAT$/);
    assert.match(t[1], /^IA\s+2026-09-13\s+IA_Structures_20260913\.geojsonl\s+IA_Structures_20260913\.zip\s+2026-09-13\s+428\.8 MB\s+up to date$/);
    assert.match(t[2], /^NE\s+-\s+-\s+NE_Structures_20260913\.zip\s+2026-09-13\s+241\.8 MB\s+not loaded$/);
    assert.equal(t[1].indexOf('IA_Structures_20260913.zip'), t[0].indexOf('NEWEST'), 'columns line up');
  });
  test('the commands: download, convert, load with the source, delete the converted file', () => {
    const [ne] = refreshPlan({ states: ['NE'], loaded, items: listing });
    const steps = refreshSteps(ne, { dir: 'D:/data/fema/', python: 'C:/Python314/python.exe' });
    assert.deepEqual(steps.map((s) => s.what), ['download', 'convert', 'load', 'delete']);
    assert.deepEqual(steps.map((s) => shellLine(s.cmd)), [
      'curl -sS -f -A ReportFarm -o D:/data/fema/NE_Structures_20260913.zip https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Nebraska/NE_Structures_20260913.zip',
      'C:/Python314/python.exe -E -P scripts/data/fema-convert.py D:/data/fema/NE_Structures_20260913.zip D:/data/fema/NE_Structures_20260913.geojsonl',
      'node scripts/data/load-fema-structures.mjs --state NE --file D:/data/fema/NE_Structures_20260913.geojsonl --source-name NE_Structures_20260913.zip --source-url https://fema-femadata.s3.amazonaws.com/Partners/ORNL/USA_Structures/Nebraska/NE_Structures_20260913.zip',
      'rm -f D:/data/fema/NE_Structures_20260913.geojsonl',
    ]);
    assert.equal(shellLine(['python', 'C:/My Data/a b.zip']), "python 'C:/My Data/a b.zip'");
    const al = { state: 'AL', newest: 'Deliverable202496AL.zip', url: sourceUrlFor('AL', 'Deliverable202496AL.zip'), size: 1 };
    assert.deepEqual(refreshSteps(al, { dir: 'x' })[2].cmd.slice(-2), ['--edition', 'YYYY-MM-DD'], 'a name without its edition asks for one');
    refused(() => refreshSteps({ state: 'GU', newest: null, url: null }, { dir: 'x' }), /no FEMA file/);
  });
});
