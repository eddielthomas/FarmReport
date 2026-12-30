// farm-instruments: reading the CSV, farm-local time and daylight saving, and working
// irrigation windows out from readings. Made-up data only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
// The feature module opens no connection on import; these only satisfy the pool's settings check.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { parseStamp, localDay, fromWall, validZone, localTime } = await import('../../api/v1/farm/features/farm-instruments/time.mjs');
const { readCsv, splitCsv, readHeader, MAX_ROWS, FORMAT } = await import('../../api/v1/farm/features/farm-instruments/csv.mjs');
const { intervals, events, rainFor, probeAround, deriveWindows, band, RISE } = await import('../../api/v1/farm/features/farm-instruments/derive.mjs');

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 23, 12);
const Z1 = '11111111-1111-4111-8111-111111111111';
const HEAD = 'instrument,kind,zone_id,depth_cm,observed_at,value,unit';
const csv = (...lines) => [HEAD, ...lines].join('\n');
const read = (text, tz = 'UTC') => readCsv(text, { tz, now: NOW });

describe('time', () => {
  test('a stamp with an offset or Z is exact', () => {
    assert.equal(parseStamp('2026-07-01T06:00:00Z', 'UTC', NOW).ms, Date.UTC(2026, 6, 1, 6));
    assert.equal(parseStamp('2026-07-01 08:00:00+02:00', 'UTC', NOW).ms, Date.UTC(2026, 6, 1, 6));
    assert.equal(parseStamp('2026-07-01T01:00-0500', 'UTC', NOW).ms, Date.UTC(2026, 6, 1, 6));
  });
  test('a wall time is the farm\'s clock, summer and winter', () => {
    assert.equal(parseStamp('2026-07-01 06:00', 'America/Chicago', NOW).ms, Date.UTC(2026, 6, 1, 11));
    assert.equal(parseStamp('2026-01-15 06:00', 'America/Chicago', NOW).ms, Date.UTC(2026, 0, 15, 12));
  });
  test('the hour skipped in spring does not exist; the hour repeated in autumn is ambiguous', () => {
    assert.deepEqual(parseStamp('2026-03-08 02:30', 'America/Chicago', NOW), { error: 'time_does_not_exist' });
    assert.deepEqual(parseStamp('2026-11-01 01:30', 'America/Chicago', NOW), { error: 'time_ambiguous' });
    assert.equal(parseStamp('2026-11-01T01:30:00-05:00', 'America/Chicago', NOW).ms, Date.UTC(2026, 10, 1, 6, 30), 'with an offset it is fine');
    assert.equal(parseStamp('2026-03-08 03:30', 'America/Chicago', NOW).ms, Date.UTC(2026, 2, 8, 8, 30));
  });
  test('bad stamps are refused', () => {
    for (const s of ['', 'yesterday', '2026-02-30 06:00', '2026-07-01', '2026-07-01T25:00Z', '2026-07-01T06:00+15:00', 7, null]) {
      assert.ok(parseStamp(s, 'UTC', NOW).error, String(s));
    }
    assert.deepEqual(parseStamp('1999-12-31T23:00Z', 'UTC', NOW), { error: 'time_too_old' });
    assert.deepEqual(parseStamp('2026-12-25T12:00Z', 'UTC', NOW), { error: 'time_in_future' });
  });
  test('the local day follows the farm, across midnight and daylight saving', () => {
    assert.equal(localDay('America/Chicago', Date.UTC(2026, 6, 2, 3)), '2026-07-01');
    assert.equal(localDay('Europe/Rome', Date.UTC(2026, 6, 1, 23)), '2026-07-02');
    assert.equal(localDay('UTC', Date.UTC(2026, 6, 1, 23)), '2026-07-01');
    assert.equal(localTime('America/Chicago', '2026-03-08', 8), Date.UTC(2026, 2, 8, 13));
    assert.equal(localTime('America/Chicago', '2026-03-07', 8), Date.UTC(2026, 2, 7, 14));
    assert.ok(fromWall('Europe/Rome', Date.UTC(2026, 2, 29, 2, 30)).error);
    assert.ok(validZone('Europe/Rome') && !validZone('Mars/Base') && !validZone(''));
  });
});

describe('reading the CSV', () => {
  test('a good file reads, with units converted and source order kept', () => {
    const r = read(csv(
      `m1,meter_total,${Z1},,2026-07-01T06:00:00Z,100,m3`,
      `p1,probe,${Z1},30,2026-07-01T06:00:00Z,21.5,%`,
      'g1,rain,,,2026-07-01T06:00:00Z,0.5,in',
      `m2,meter_interval,${Z1.toUpperCase()},,2026-07-01T06:00:00Z,10,gal`,
    ));
    assert.deepEqual([r.rowCount, r.rejected, r.failed], [4, [], []]);
    assert.deepEqual(r.records.map((x) => [x.label, x.kind, x.mode, x.value, x.depthCm, x.zoneId]), [
      ['m1', 'meter_litres', 'total', 100000, null, Z1], ['p1', 'probe_theta', null, 0.215, 30, Z1],
      ['g1', 'rain_mm', null, 12.7, null, null], ['m2', 'meter_litres', 'interval', 37.85411784, null, Z1],
    ]);
    assert.ok(r.records.every((x) => x.qualityOk));
  });
  test('the header is needed, in any order and case; other columns are ignored and listed', () => {
    assert.deepEqual(read('instrument,kind\nm1,probe').error, 'missing_columns');
    assert.deepEqual(read('instrument,kind\nm1,probe').missing, ['zone_id', 'depth_cm', 'observed_at', 'value', 'unit']);
    assert.equal(read(`${HEAD},kind\nx`).error, 'duplicate_columns');
    const r = read(`Unit,VALUE,observed_at,depth_cm,zone_id,kind,instrument,note\nmm,1,2026-07-01T06:00Z,,,rain,g1,hello`);
    assert.deepEqual([r.records.length, r.ignored], [1, ['note']]);
    for (const [text, error] of [['', 'empty_file'], ['  \n ', 'empty_file'], [HEAD, 'no_rows'], [`${HEAD}\n"open`, 'unclosed_quote'], ['a\u0000b', 'not_text']]) {
      assert.equal(read(text).error, error, JSON.stringify(text));
    }
  });
  test('too many rows or bytes is refused whole', () => {
    const many = Array.from({ length: MAX_ROWS + 1 }, (_, i) => `g1,rain,,,2026-07-01T06:00:${String(i % 60).padStart(2, '0')}Z,0,mm`);
    assert.equal(read(csv(...many)).error, 'too_many_rows');
    assert.equal(read(`${HEAD}\n${'x'.repeat(FORMAT.maxBytes)}`).error, 'file_too_large');
  });
  test('rows that cannot be used are turned away with a reason and their line', () => {
    const r = read(csv(
      `,probe,${Z1},30,2026-07-01T06:00Z,0.2,m3/m3`,
      `p1,soil,${Z1},30,2026-07-01T06:00Z,0.2,m3/m3`,
      `p1,probe,${Z1},30,2026-07-01T06:00Z,0.2,kPa`,
      `p1,probe,north,30,2026-07-01T06:00Z,0.2,m3/m3`,
      'p1,probe,,30,2026-07-01T06:00Z,0.2,m3/m3',
      `p1,probe,${Z1},0,2026-07-01T06:00Z,0.2,m3/m3`,
      `p1,probe,${Z1},abc,2026-07-01T06:00Z,0.2,m3/m3`,
      `m1,meter_total,${Z1},30,2026-07-01T06:00Z,1,L`,
      `p1,probe,${Z1},30,2026-07-01 06:00,0.2,m3/m3`,
      `p1,probe,${Z1},30,2026-07-01T06:00:00+00:00,0.3,m3/m3`,
      `p1,probe,${Z1},60,2026-07-01T07:00Z,0.2,m3/m3`,
      `p2,probe,${Z1},30,soon,0.2,m3/m3`,
    ));
    assert.deepEqual(r.rejected.map((x) => [x.line, x.reason]), [
      [2, 'missing_instrument'], [3, 'unknown_kind'], [4, 'unknown_unit'], [5, 'invalid_zone'], [6, 'missing_zone'],
      [7, 'invalid_depth'], [8, 'invalid_depth'], [9, 'depth_not_allowed'], [11, 'duplicate_row'], [12, 'instrument_changed'], [13, 'invalid_time'],
    ]);
    assert.deepEqual(r.records.map((x) => x.line), [10]);
  });
  test('zones must be the farm\'s, and an instrument already stored keeps its form', () => {
    const Z2 = '22222222-2222-4222-8222-222222222222';
    const r = readCsv(csv(
      `p1,probe,${Z2},30,2026-07-01T06:00Z,0.2,m3/m3`,
      `p1,probe,${Z1},60,2026-07-01T07:00Z,0.2,m3/m3`,
      `p1,probe,${Z1},30,2026-07-01T08:00Z,0.2,m3/m3`,
    ), { tz: 'UTC', now: NOW, zones: new Set([Z1]), known: new Map([['p1', `probe_theta|null|${Z1}|30`]]) });
    assert.deepEqual(r.rejected.map((x) => [x.line, x.reason]), [[2, 'unknown_zone'], [3, 'instrument_changed']]);
    assert.deepEqual(r.records.map((x) => x.line), [4]);
  });
  test('failed readings are kept with no value, never zero', () => {
    const r = read(`${HEAD},quality_ok\n` + [
      `p1,probe,${Z1},30,2026-07-01T06:00Z,,m3/m3,1`,
      `p1,probe,${Z1},30,2026-07-01T07:00Z,ERR,m3/m3,1`,
      `p1,probe,${Z1},30,2026-07-01T08:00Z,1.4,m3/m3,1`,
      `p1,probe,${Z1},30,2026-07-01T09:00Z,0.25,m3/m3,0`,
      `p1,probe,${Z1},30,2026-07-01T10:00Z,0.25,m3/m3,1`,
      `m1,meter_interval,${Z1},,2026-07-01T10:00Z,-5,L,1`,
      `p1,probe,${Z1},30,2026-07-01T11:00Z,0,m3/m3,1`,
    ].join('\n'));
    assert.deepEqual(r.failed.map((x) => [x.line, x.reason]), [[2, 'blank'], [3, 'not_a_number'], [4, 'out_of_range'], [5, 'logger_flagged'], [7, 'out_of_range']]);
    assert.deepEqual(r.records.map((x) => [x.value, x.qualityOk]), [[null, false], [null, false], [null, false], [0.25, false], [0.25, true], [null, false], [0, true]],
      'a real zero is a measurement and stays zero');
  });
  test('quoted cells, CRLF and a byte order mark are read', () => {
    const s = splitCsv(`\ufeffa,b\r\n"x, ""y""",2\r\n\r\n"multi\nline",3`);
    assert.deepEqual(s.rows.map((r) => [r.line, r.cells]), [[1, ['a', 'b']], [2, ['x, "y"', '2']], [4, ['multi\nline', '3']]]);
    assert.equal(readHeader(['instrument', 'kind']).error, 'missing_columns');
  });
  test('reading the same text twice gives the same result', () => {
    const text = csv(`p1,probe,${Z1},30,2026-07-01 06:00,0.2,m3/m3`);
    assert.deepEqual(read(text, 'Europe/Rome'), read(text, 'Europe/Rome'));
  });
});

// A zone with a register meter, three shallow and three deep probes, and a farm-wide rain gauge, hourly.
function farm({ water = [[Date.UTC(2026, 6, 10, 6), 3, 4000]], rain = () => 0, rise = (p, h) => 0, failMeterAt = null, failRainAt = null, days = 6 } = {}) {
  const start = Date.UTC(2026, 6, 8, 0);
  const instruments = [
    { id: 'm', label: 'Meter', kind: 'meter_litres', mode: 'total', zoneId: Z1, depthCm: null },
    { id: 'g', label: 'Gauge', kind: 'rain_mm', mode: null, zoneId: null, depthCm: null },
    ...[1, 3, 5].map((k) => ({ id: `p${k}`, label: `Port${k}`, kind: 'probe_theta', mode: null, zoneId: Z1, depthCm: 30 })),
    ...[2, 4, 6].map((k) => ({ id: `p${k}`, label: `Port${k}`, kind: 'probe_theta', mode: null, zoneId: Z1, depthCm: 60 })),
  ];
  const readings = new Map(instruments.map((i) => [i.id, []]));
  let total = 1_000_000;
  for (let t = start; t < start + days * 24 * H; t += H) {
    const w = water.find(([s, hours]) => t > s && t <= s + hours * H);
    if (w) total += w[2] / w[1];
    readings.get('m').push(t === failMeterAt ? { t, v: null, ok: false } : { t, v: total, ok: true });
    readings.get('g').push(t === failRainAt ? { t, v: null, ok: false } : { t, v: rain(t), ok: true });
    for (const k of [1, 2, 3, 4, 5, 6]) readings.get(`p${k}`).push({ t, v: 0.2 + rise(k, t), ok: true });
  }
  return { instruments, readings, tz: 'UTC' };
}
const T0 = Date.UTC(2026, 6, 10, 6);

describe('meters and waterings', () => {
  test('a register meter gives what it delivered between readings; a drop is unknown', () => {
    const iv = intervals({ mode: 'total' }, [{ t: 0, v: 10, ok: true }, { t: H, v: null, ok: false }, { t: 2 * H, v: 30, ok: true }, { t: 3 * H, v: 5, ok: true }, { t: 4 * H, v: 5, ok: true }]);
    assert.deepEqual(iv.map((x) => [x.from, x.to, x.litres]), [[0, 2 * H, 20], [2 * H, 3 * H, null], [3 * H, 4 * H, 0]]);
  });
  test('an interval meter: each reading is its own interval; a failed one is unknown', () => {
    const iv = intervals({ mode: 'interval' }, [{ t: 0, v: 0, ok: true }, { t: H, v: 50, ok: true }, { t: 2 * H, v: null, ok: false }]);
    assert.deepEqual(iv.map((x) => [x.from, x.to, x.litres]), [[null, 0, 0], [0, H, 50], [H, 2 * H, null]]);
  });
  test('a watering next to an unreadable interval has an unknown total', () => {
    const m = { id: 'm', zoneId: Z1 };
    assert.deepEqual(events(m, [{ from: 0, to: H, litres: 0 }, { from: H, to: 2 * H, litres: 10 }, { from: 2 * H, to: 3 * H, litres: 5 }, { from: 3 * H, to: 4 * H, litres: 0 }])
      .map((e) => [e.start, e.end, e.litres]), [[H, 3 * H, 15]]);
    assert.equal(events(m, [{ from: 0, to: H, litres: 10 }, { from: H, to: 2 * H, litres: null }])[0].litres, null);
    assert.equal(events(m, [{ from: 0, to: H, litres: null }, { from: H, to: 2 * H, litres: 10 }])[0].litres, null);
    assert.deepEqual(events(m, [{ from: 0, to: H, litres: null }]), [], 'an unreadable interval alone is not a watering');
  });
});

describe('rain', () => {
  const g = (vals) => [{ readings: vals.map(([h, v]) => ({ t: T0 + h * H, v, ok: v !== null })) }];
  test('rain-free needs readings on both sides and nothing failed inside', () => {
    assert.equal(rainFor(g([[-6, 0], [0, 0], [24, 0]]), T0), 0);
    assert.equal(rainFor(g([[-6, 0], [3, 1.5], [24, 0.5]]), T0), 2);
    assert.equal(rainFor(g([[0, 0], [24, 0]]), T0), null, 'nothing before the span');
    assert.equal(rainFor(g([[-6, 0], [10, 0]]), T0), null, 'nothing after the span');
    assert.equal(rainFor(g([[-6, 0], [3, null], [24, 0]]), T0), null, 'a failed reading inside');
    assert.equal(rainFor([], T0), null, 'no gauge');
  });
  test('the wettest covering gauge is used', () => {
    assert.equal(rainFor([...g([[-6, 0], [24, 0]]), ...g([[-6, 0], [24, 3]])], T0), 3);
  });
});

describe('probes', () => {
  const p = (depthCm) => ({ depthCm });
  const rs = (f) => Array.from({ length: 40 }, (_, i) => ({ t: T0 + (i - 6) * H, v: f(i - 6), ok: true }));
  test('baseline 4 to 2 hours before; peak in 12 hours shallow, 24 deep', () => {
    const shallow = probeAround(p(30), rs((h) => (h === 5 ? 0.21 : h === 20 ? 0.3 : 0.2)), T0);
    assert.deepEqual(shallow, { rise: 0.01, onset_h: 5, post_minus_pre: 0 });
    const deep = probeAround(p(60), rs((h) => (h === 20 ? 0.3 : h > 22 ? 0.25 : 0.2)), T0);
    assert.deepEqual(deep, { rise: 0.1, onset_h: 20, post_minus_pre: 0.05 });
    assert.deepEqual([band(30), band(44), band(45), band(60)], ['shallow', 'shallow', 'deep', 'deep']);
  });
  test('no baseline or no readings after: nothing is said', () => {
    assert.deepEqual(probeAround(p(30), rs(() => 0.2).filter((r) => r.t > T0 - H), T0), { rise: null, onset_h: null, post_minus_pre: null });
    assert.equal(probeAround(p(30), rs(() => 0.2).filter((r) => r.t < T0), T0).rise, null);
    assert.equal(probeAround(p(30), rs(() => 0.2).map((r) => ({ ...r, ok: false })), T0).rise, null);
  });
  test('the threshold is the kit\'s 0.003', () => assert.equal(RISE, 0.003));
});

describe('windows', () => {
  test('one watering becomes one event with litres, rain and six probes', () => {
    const f = farm({ rise: (k, t) => (t > T0 + 2 * H && [1, 3, 2].includes(k) ? 0.01 : 0) });
    const ws = deriveWindows(f);
    const ev = ws.filter((w) => w.kind === 'event');
    assert.equal(ev.length, 1);
    assert.deepEqual([ev[0].startsAt, ev[0].litres, ev[0].rainMm, ev[0].localDay, ev[0].startUncertaintyH, ev[0].overlapped], [T0, 4000, 0, '2026-07-10', 1, false]);
    assert.deepEqual(ev[0].probes.map((x) => [x.probeLabel, x.depthCm, x.rise]), [
      ['Port1', 30, 0.01], ['Port3', 30, 0.01], ['Port5', 30, 0], ['Port2', 60, 0.01], ['Port4', 60, 0], ['Port6', 60, 0]]);
  });
  test('controls are dry, rain-free and apart, and stand beside the events', () => {
    const ws = deriveWindows(farm({ days: 8 }));
    const controls = ws.filter((w) => w.kind === 'control');
    assert.ok(controls.length >= 2, JSON.stringify(controls.map((c) => c.localDay)));
    for (const c of controls) {
      assert.deepEqual([c.litres, c.rainMm], [0, 0]);
      assert.ok(Math.abs(c.startsAt - T0) > 24 * H, 'not inside the watering');
    }
    for (let i = 1; i < controls.length; i++) assert.ok(controls[i].startsAt - controls[i - 1].startsAt >= 28 * H);
  });
  test('rain or an unreadable gauge makes no control, and the event carries what is known', () => {
    const wet = deriveWindows(farm({ rain: (t) => (t === T0 + 3 * H ? 2 : 0), days: 4 }));
    assert.equal(wet.find((w) => w.kind === 'event').rainMm, 2);
    const unknown = deriveWindows(farm({ failRainAt: T0 + 3 * H, days: 4 }));
    assert.equal(unknown.find((w) => w.kind === 'event').rainMm, null);
  });
  test('a meter that could not be read beside the watering leaves litres unknown', () => {
    const ws = deriveWindows(farm({ failMeterAt: T0 + 4 * H }));
    const ev = ws.find((w) => w.kind === 'event');
    assert.equal(ev.litres, 4000, 'the register is bridged over a failed reading');
    const reset = farm();
    const m = reset.readings.get('m');
    m[60] = { ...m[60], v: 5 };   // the register jumps down inside the watering
    assert.ok(deriveWindows(reset).filter((w) => w.kind === 'event').some((e) => e.litres === null));
  });
  test('two waterings within a day mark the first as overlapped', () => {
    const ws = deriveWindows(farm({ water: [[T0, 2, 1000], [T0 + 10 * H, 2, 1000]] }));
    assert.deepEqual(ws.filter((w) => w.kind === 'event').map((e) => e.overlapped), [true, false]);
  });
  test('a coarse meter leaves probes untimed', () => {
    const f = farm();
    f.readings.set('m', f.readings.get('m').filter((r, i) => i % 6 === 0));
    const ev = deriveWindows(f).find((w) => w.kind === 'event');
    assert.equal(ev.startUncertaintyH, 6);
    assert.ok(ev.probes.every((p) => p.rise === null));
  });
  test('no meter: no windows; working out twice gives the same', () => {
    const f = farm();
    assert.deepEqual(deriveWindows({ ...f, instruments: f.instruments.filter((i) => i.kind !== 'meter_litres') }), []);
    assert.deepEqual(deriveWindows(f), deriveWindows(f));
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and every handler answers 404 without touching anything', async () => {
    const mod = await import('../../api/v1/farm/features/farm-instruments/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    assert.equal(mod.ROUTES.length, 4);
    for (const r of mod.ROUTES) {
      let status = null;
      const res = { req: {}, writeHead: (s) => { status = s; }, end: () => {} };
      await r.handler({ tenant: { id: Z1 } }, res, { farmId: Z1, importId: Z1 });
      assert.equal(status, 404, `${r.method} ${r.path}`);
    }
  });
});
