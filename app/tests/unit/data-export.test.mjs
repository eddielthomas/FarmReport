// What ends up in an exported file: cells a spreadsheet cannot run, outlines that stay
// valid GeoJSON, readings marked as the farm page marks them, and a file that says so
// when the limit cut it off. Reading the database is tests/integration/data-export.test.mjs.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  FILES, GUIDE, LIMITS, MOST_PARTS, NOT_INCLUDED, READINGS, SHAPES, SHEETS, TYPES, ZIP,
  askedPart, cell, collection, countWords, csv, downloadHeaders, downloadName, feature, iso, limitFrom, line, megabytes, num, readme, withChecks,
} from '../../api/v1/farm/features/data-export/rules.mjs';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import { readCsv, readTable, wouldRun } from '../fixtures/data-export-read.mjs';

describe('a cell a spreadsheet would run', () => {
  const RISKY = ['=1+1', '+1+1', '-1+1', '@SUM(A1)', '=HYPERLINK("http://x","click")', "=cmd|' /C calc'!A0", '  =1+1', '\t=1+1', '\r=1+1', '\n@x',
    '\uFF1D1+1', '\uFF0B1', '\uFF0D1', '\uFF20x', '-5', '+15551234567', '-',
    // Behind characters that cannot be seen (security review): zero-width space, joiners, word joiner, byte-order mark.
    '\u200B=1+1', '\u200C+1', '\u200D-1+1', '\u2060@x', '\uFEFF=1+1', '\u00A0@SUM(A1)', '\u200B \u200B=1'];
  test('gets a \' in front, so it is shown and not run', () => {
    for (const text of RISKY) {
      const [[back]] = readCsv(csv([text], []));
      assert.equal(back, `'${text}`, JSON.stringify(text));
      assert.equal(wouldRun(back), false, JSON.stringify(text));
    }
  });
  test('is made safe wherever it sits in a row, also when it needs quotes', () => {
    const rows = readCsv(csv(['a', 'b', 'c'], [['fine', '=A1,"x"', '@y'], ['-1+1', 'fine', '+z']]));
    assert.deepEqual(rows, [['a', 'b', 'c'], ['fine', '\'=A1,"x"', "'@y"], ["'-1+1", 'fine', "'+z"]]);
  });
  test('cannot break out of its cell to start a new one', () => {
    const [, row] = readCsv(csv(['a', 'b'], [['x",=1+1,"', 'y\r\n=2+2']]));
    assert.deepEqual(row, ['x",=1+1,"', 'y\r\n=2+2']);   // still two cells, neither beginning with =
  });
  test('a number we wrote stays a number, also a negative one', () => {
    assert.deepEqual([cell(-0.05), cell(0), cell(0.6123), cell(-12), cell(1e-7)], ['-0.05', '0', '0.6123', '-12', '1e-7']);
    assert.equal(wouldRun(cell(-0.05)), false);
  });
  test('text that only looks risky further in is left alone', () => {
    for (const text of ['North 80', 'a=b', 'corn + soybeans', 'x@example.com', '2026-12-18T14:03:00.000Z', "'already"]) assert.equal(cell(text), text);
  });
});

describe('a CSV file', () => {
  test('what we do not have is an empty cell, never a zero', () => {
    assert.deepEqual([cell(null), cell(undefined), cell(NaN), cell(Infinity), cell('')], ['', '', '', '', '']);
    assert.equal(line([null, 0, undefined, 'x']), ',0,,x');
  });
  test('comes back cell for cell: commas, quotes, line breaks, spaces at the ends and other alphabets', () => {
    const rows = [['Ferme "Les Prés", nord', 'two\nlines', ' padded '], ['Østergård', '農場', 'a\r\nb'], ['', 'plain', '']];
    assert.deepEqual(readCsv(csv(['a', 'b', 'c'], rows)), [['a', 'b', 'c'], ...rows]);
  });
  test('starts with a byte-order mark and ends every line with CR LF', () => {
    const text = csv(['a'], [['1'], ['2']]);
    assert.equal(text, '\uFEFFa\r\n1\r\n2\r\n');
    assert.deepEqual(Buffer.from(text, 'utf8').subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  });
  test('with no rows is the header line alone', () => assert.deepEqual(readCsv(csv(['a', 'b'], [])), [['a', 'b']]));
  test('dates are written in UTC; objects as JSON; yes and no in words', () => {
    assert.equal(cell(new Date('2026-12-18T08:03:00-06:00')), '2026-12-18T14:03:00.000Z');
    assert.deepEqual(readCsv(csv(['e'], [[{ drop: 0.2, passes: ['a', 'b'] }]]))[1], ['{"drop":0.2,"passes":["a","b"]}']);
    assert.deepEqual([cell(true), cell(false)], ['yes', 'no']);
  });
});

describe('values', () => {
  test('num keeps numbers and nothing else', () => {
    assert.deepEqual([num(0), num(-0.3), num('0.3'), num(null), num(undefined), num(NaN), num({})], [0, -0.3, null, null, null, null, null]);
  });
  test('iso gives UTC text, or null for no date', () => {
    assert.deepEqual([iso(new Date(0)), iso('2026-12-18T14:03:00Z'), iso(null), iso(''), iso('not a date')],
      ['1970-01-01T00:00:00.000Z', '2026-12-18T14:03:00.000Z', null, null, null]);
  });
});

describe('a GeoJSON file', () => {
  const square = '{"type":"Polygon","coordinates":[[[-93.6,42],[-93.59,42],[-93.59,42.01],[-93.6,42]]]}';
  test('is a valid collection, with each outline exactly as the database gave it', () => {
    const text = collection('zones', [feature(square, { name: 'A "quoted" zone', acres: 12.5 }), feature(square, { name: 'B', acres: null })], { included: 2, total: 2, cut: false });
    const doc = JSON.parse(text);
    assert.deepEqual([doc.type, doc.name, doc.features.length], ['FeatureCollection', 'zones', 2]);
    assert.deepEqual(doc.features[0], { type: 'Feature', geometry: JSON.parse(square), properties: { name: 'A "quoted" zone', acres: 12.5 } });
    assert.equal(doc.features[1].properties.acres, null, 'missing stays null');
    assert.ok(text.includes(square), 'the outline was not rewritten');
  });
  test('a farm with nothing drawn has a null geometry, which GeoJSON allows', () => {
    assert.deepEqual(JSON.parse(feature(null, { name: 'x' })), { type: 'Feature', geometry: null, properties: { name: 'x' } });
  });
  test('says whether it holds everything', () => {
    assert.deepEqual(JSON.parse(collection('farms', [], { included: 0, total: 0, cut: false })),
      { type: 'FeatureCollection', name: 'farms', report_farm: { complete: true, part: 1, first: 1, included: 0, total: 0, more_parts: false }, features: [] });
    assert.deepEqual(JSON.parse(collection('farms', [feature(null, {})], { included: 1, total: 9, cut: true })).report_farm,
      { complete: false, part: 1, first: 1, included: 1, total: 9, more_parts: true });
  });
  test('a later part says which part it is and where it starts, and is never "complete"', () => {
    assert.deepEqual(JSON.parse(collection('zones', [feature(null, {})], { part: 3, first: 21, included: 1, total: 21, cut: false })).report_farm,
      { complete: false, part: 3, first: 21, included: 1, total: 21, more_parts: false });
  });
  test('text typed by a customer cannot change the shape of the file', () => {
    const doc = JSON.parse(collection('zones', [feature(square, { name: '"},{"type":"Feature"', settings: { note: '</script>' } })], { included: 1, total: 1, cut: false }));
    assert.equal(doc.features.length, 1);
    assert.equal(doc.features[0].properties.name, '"},{"type":"Feature"');
  });
});

describe('what goes in each file', () => {
  test('every file has a kind, words for a row, and a way to write one', () => {
    for (const [file, f] of Object.entries(FILES)) {
      assert.ok(file.endsWith(`.${f.kind}`) && Object.hasOwn(TYPES, f.kind), file);
      assert.ok(f.one && f.many && f.first, file);
      assert.equal(typeof (f.kind === 'geojson' ? SHAPES[file] : SHEETS[file].row), 'function', file);
      assert.match(file, /^[a-z0-9][a-z0-9._-]{0,63}$/, 'fits the address');
    }
    assert.ok(!Object.hasOwn(FILES, ZIP) && !Object.hasOwn(FILES, GUIDE));
  });
  test('a row has as many cells as its header', () => {
    for (const [file, s] of Object.entries(SHEETS)) assert.equal(s.row({}).length, s.head.length, file);
  });
  test('a farm: what we lack is null, lists are lists', () => {
    assert.deepEqual(SHAPES['farms.geojson']({ farm_id: 'f1', name: 'Home', created_at: new Date(0) }), {
      farm_id: 'f1', name: 'Home', status: null, crops: [], farm_types: [], acres: null, timezone: null, supplier: null, sourcing_region: null, added: '1970-01-01T00:00:00.000Z',
    });
  });
  test('a reading: the check is in the farm page\'s words, and gaps stay gaps', () => {
    const row = (r) => Object.fromEntries(SHEETS[READINGS].head.map((h, i) => [h, SHEETS[READINGS].row(r)[i]]));
    const full = row({ farm: 'Home', zone: 'North', acquired_at: new Date('2026-07-01T16:50:00Z'), value: 0.71, low: 0.5, high: 0.8, cloud_pct: 3.2, check: 'unconfirmed', collection: 'sentinel-2-l2a', scene_id: 'S2B_1', farm_id: 'f1', zone_id: 'z1' });
    assert.deepEqual(full, { farm: 'Home', zone: 'North', date: '2026-07-01T16:50:00.000Z', greenness: 0.71, greenness_low: 0.5, greenness_high: 0.8, cloud_percent: 3.2,
      check: 'sharp drop, waiting for a second pass', source: 'sentinel-2-l2a', image: 'S2B_1', farm_id: 'f1', zone_id: 'z1' });
    const bare = row({ farm: 'Home', zone: 'North', acquired_at: new Date('2026-07-01T16:50:00Z'), value: 0.71, low: 'n/a', high: undefined, cloud_pct: null, check: 'ok' });
    assert.deepEqual([bare.greenness_low, bare.greenness_high, bare.cloud_percent, bare.check], [null, null, null, 'ok']);
    assert.equal(row({ check: 'rejected' }).check, 'ignored, likely haze');
  });
  test('an alert: plain words for its state, and no evidence written when there is none', () => {
    const row = (r) => Object.fromEntries(SHEETS['alerts.csv'].head.map((h, i) => [h, SHEETS['alerts.csv'].row(r)[i]]));
    assert.deepEqual([row({ status: 'ack' }).status, row({ status: 'resolved' }).status, row({ status: 'open' }).status, row({ status: 'something-new' }).status],
      ['seen', 'closed', 'open', 'something-new']);
    assert.equal(row({ status: 'constructor' }).status, 'constructor', 'looked up by its own keys only');
    assert.deepEqual([row({ close_reason: 'false_alarm' }).close_reason, row({}).close_reason], ['false alarm', null]);
    assert.deepEqual([row({ evidence: {} }).evidence, row({ evidence: [] }).evidence, row({ evidence: { drop: 0.2 } }).evidence], [null, null, { drop: 0.2 }]);
  });
});

describe('marking readings', () => {
  const day = (n) => new Date(Date.UTC(2026, 5, 1 + n));
  const r = (zone, n, value) => ({ zone_id: zone, acquired_at: day(n), value });
  const marks = (rows, next = null) => withChecks(rows, next, checkSeries).map((x) => x.check);

  test('uses the farm page\'s own check, zone by zone', () => {
    const a = [r('a', 0, 0.7), r('a', 5, 0.4), r('a', 10, 0.72), r('a', 15, 0.5)];   // haze, then a drop nothing has confirmed
    const b = [r('b', 0, 0.3), r('b', 5, 0.31)];                                        // a low zone is not a drop
    assert.deepEqual(marks([...a, ...b]), ['ok', 'rejected', 'ok', 'unconfirmed', 'ok', 'ok']);
    assert.deepEqual(marks(a), checkSeries(a.map((x) => ({ date: x.acquired_at.toISOString(), value: x.value }))).map((x) => x.status));
  });
  test('one zone\'s drop is never judged against another zone', () => {
    assert.deepEqual(marks([r('a', 0, 0.8), r('b', 5, 0.3)]), ['ok', 'ok']);
  });
  test('a file cut off in the middle of a zone marks its last reading as the whole file would', () => {
    const all = [r('a', 0, 0.7), r('a', 5, 0.4), r('a', 10, 0.72), r('a', 15, 0.71)];
    const whole = marks(all);
    for (let keep = 1; keep < all.length; keep++) {
      assert.deepEqual(marks(all.slice(0, keep), all[keep]), whole.slice(0, keep), `cut after ${keep}`);
    }
    // Without the reading that was left out, the drop would wrongly read as still waiting.
    assert.deepEqual(marks(all.slice(0, 2)), ['ok', 'unconfirmed']);
  });
  test('a later part judges its first readings with the passes of that zone in the parts before it', () => {
    const all = [r('a', 0, 0.7), r('a', 5, 0.4), r('a', 10, 0.72), r('a', 15, 0.71), r('b', 0, 0.3)];
    const whole = marks(all);
    for (let at = 1; at < all.length; at++) {
      const part = withChecks(all.slice(at), null, checkSeries, all.slice(0, at)).map((x) => x.check);
      assert.deepEqual(part, whole.slice(at), `part starting at ${at}`);
    }
    // A reading of another zone before the part does not count.
    assert.deepEqual(withChecks([r('a', 5, 0.4)], null, checkSeries, [r('b', 0, 0.9)]).map((x) => x.check), ['ok']);
  });
  test('the reading left out is used only when it belongs to the last zone', () => {
    assert.deepEqual(marks([r('a', 0, 0.7), r('a', 5, 0.4)], r('b', 6, 0.7)), ['ok', 'unconfirmed']);
  });
  test('keeps every row and its order, and changes nothing else', () => {
    const rows = [{ ...r('a', 0, 0.7), farm: 'Home' }, { ...r('b', 0, 0.2), farm: 'Away' }];
    assert.deepEqual(withChecks(rows, null, checkSeries), [{ ...rows[0], check: 'ok' }, { ...rows[1], check: 'ok' }]);
    assert.deepEqual(withChecks([], null, checkSeries), []);
  });
});

describe('the download', () => {
  test('is named for what it is and the day it was made, and says when it is not complete', () => {
    assert.equal(downloadName('zones.geojson', '2026-12-18'), 'report-farm-zones-2026-12-18.geojson');
    assert.equal(downloadName(READINGS, '2026-12-18', { cut: true, part: 1 }), 'report-farm-greenness-readings-2026-12-18-part-1.csv');
    assert.equal(downloadName(READINGS, '2026-12-18', { cut: false, part: 4 }), 'report-farm-greenness-readings-2026-12-18-part-4.csv');
    assert.equal(downloadName(ZIP, '2026-12-18', { cut: true }), 'report-farm-everything-2026-12-18-partial.zip');
    for (const file of [...Object.keys(FILES), ZIP]) {
      for (const how of [{ cut: true }, { part: MOST_PARTS }]) assert.match(downloadName(file, '2026-12-18', how), /^[a-z0-9.-]+$/, 'nothing to escape in a header');
    }
  });
  test('the address may choose a part, a small whole number, and nothing else', () => {
    assert.deepEqual(['', '?', '?part=1', '?part=2', '?part=9999'].map(askedPart), [1, 1, 1, 2, 9999]);
    for (const bad of ['?part=0', '?part=01', '?part=10000', '?part=-1', '?part=2.5', '?part=x', '?part=', '?part=2&part=3', '?part=2&x=1', '?PART=2', '?limit=5', '?part=1e3', '?part=%32']) {
      assert.equal(askedPart(bad), null, bad);
    }
  });
  test('its headers stop a browser guessing the type or showing it as a page', () => {
    const contents = [{ file: 'alerts.csv', included: 2, total: 2, cut: false }];
    const h = downloadHeaders({ type: TYPES.csv, name: 'report-farm-alerts-2026-12-18.csv', bytes: 42, contents });
    assert.equal(h['content-type'], 'text/csv; charset=utf-8');
    assert.equal(h['x-content-type-options'], 'nosniff');
    assert.equal(h['content-disposition'], 'attachment; filename="report-farm-alerts-2026-12-18.csv"');
    assert.equal(h['cache-control'], 'no-store');
    assert.equal(h['content-length'], 42);
    assert.deepEqual(JSON.parse(h['x-export-contents']), contents);
    assert.deepEqual([TYPES.geojson, TYPES.zip], ['application/geo+json; charset=utf-8', 'application/zip']);
  });
});

describe('limits', () => {
  test('the built-in ones are whole and positive', () => {
    assert.ok(Number.isInteger(LIMITS.rows) && LIMITS.rows > 0 && Number.isInteger(LIMITS.bytes) && LIMITS.bytes > 0);
  });
  test('a setting is used only when it is a whole number in range', () => {
    const from = (text) => limitFrom(text, 100, { least: 10, most: 1000 });
    assert.deepEqual([from('250'), from(' 250 '), from('10'), from('1000')], [250, 250, 10, 1000]);
    assert.deepEqual([from(undefined), from(''), from('9'), from('1001'), from('-5'), from('2.5'), from('1e3'), from('lots'), from(250)], [100, 100, 100, 100, 100, 100, 100, 100, 100]);
    assert.equal(limitFrom('0', 7, { most: 10 }), 7, 'never no rows at all');
  });
  test('megabytes are rounded, and never shown as zero', () => assert.deepEqual([megabytes(16 * 1024 * 1024), megabytes(1024)], [16, 1]));
});

describe('the guide in the zip', () => {
  const at = new Date('2026-12-18T14:03:59Z');
  const whole = Object.keys(FILES).map((file, i) => ({ file, included: i, total: i, cut: false }));
  test('lists every file with how many it holds, in words', () => {
    const text = readme({ account: 'Demo Buyer Co', at, contents: whole, limits: LIMITS });
    assert.match(text, /^YOUR REPORT\.FARM DATA\r\nMade 2026-12-18 14:03 UTC for Demo Buyer Co\.\r\n/);
    assert.match(text, /farms\.geojson\s+none yet\r\n/);
    assert.match(text, /parcels\.geojson\s+1 parcel\r\n/);
    assert.match(text, /zones\.geojson\s+2 zones\r\n/);
    assert.match(text, /greenness-readings\.csv\s+3 greenness readings\r\n/);
    assert.ok(!/NOT COMPLETE/.test(text));
    for (const l of text.split('\r\n')) assert.ok(!/[^\x20-\x7e]/.test(l), `plain characters only: ${l}`);
  });
  test('says which files were cut off, how much of each is there, and what the limit is', () => {
    const contents = whole.map((c) => (c.file === 'alerts.csv' ? { ...c, included: 100000, total: 123456, cut: true } : c));
    const text = readme({ account: null, at, contents, limits: { rows: 100000, bytes: 16 * 1024 * 1024 } });
    assert.match(text, /^YOUR REPORT\.FARM DATA\r\nMade 2026-12-18 14:03 UTC\.\r\n/, 'no account name, no gap');
    assert.match(text, /alerts\.csv\s+NOT COMPLETE: 100,000 of 123,456 alerts \(the newest\)/);
    assert.match(text, /at most 100,000 rows and about 16 MB/);
    assert.match(text, /The rest is still in your account/);
    assert.match(text, /it comes in parts/, 'says how to get the rest, and promises nothing else');
    assert.ok(!/ask us/i.test(text));
  });
  test('says plainly what is not in the files', () => {
    const text = readme({ account: null, at, contents: whole, limits: LIMITS });
    assert.match(text, /NOT IN THESE FILES\r\n/);
    for (const x of NOT_INCLUDED) assert.ok(text.includes(`  - ${x}`), x);
    for (const word of ['pages of your reports', 'rules', 'Livestock', 'sensor', 'Action cards', 'other than greenness', 'zones you removed', 'billing']) {
      assert.ok(NOT_INCLUDED.some((x) => x.includes(word)), word);
    }
  });
  test('says the low and high greenness cover only the clear part of a zone', () => {
    assert.match(readme({ account: null, at, contents: whole, limits: LIMITS }), /A tenth of the clear part of the zone was below/);
  });
  test('explains every column that needs it, and what greenness cannot tell', () => {
    const text = readme({ account: null, at, contents: whole, limits: LIMITS });
    for (const word of ['greenness_low', 'cloud_percent', 'check', 'close_reason', 'made_how', 'evidence', 'acres', 'settings']) assert.ok(text.includes(word), word);
    assert.match(text, /does not say why it changed/);
    assert.match(text, /never means zero/);
    // Every column of every table is either named in the guide or says what it is by itself.
    const plain = new Set(['farm', 'zone', 'date', 'kind', 'severity', 'title', 'summary', 'status', 'raised', 'closed', 'period_start', 'period_end', 'made', 'farm_id', 'zone_id', 'alert_id', 'report_id', 'source', 'image']);
    for (const s of Object.values(SHEETS)) for (const h of s.head) assert.ok(plain.has(h) || text.includes(h), `the guide does not mention ${h}`);
  });
  test('counts are in words', () => {
    assert.deepEqual([countWords('farms.geojson', 0), countWords('farms.geojson', 1), countWords(READINGS, 12345)], ['none yet', '1 farm', '12,345 greenness readings']);
  });
});

describe('reading a file back', () => {
  test('a table comes back as one object per row', () => {
    assert.deepEqual(readTable(csv(['a', 'b'], [['1', null], ['x,y', 'z']])), [{ a: '1', b: '' }, { a: 'x,y', b: 'z' }]);
  });
});
