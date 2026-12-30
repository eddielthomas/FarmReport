import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, covers, daily, describe as words, findEvent, inSeason, sprayWindows, sun, wetBulb } from '../../api/v1/farm/weather/rules.mjs';
import { interval, toHours } from '../../api/v1/farm/weather/nws.mjs';

const H = 3_600_000; const tz = 'America/Chicago'; const lat = 42.03; const lon = -93.62;
const T0 = Date.parse('2026-05-12T17:00:00Z');   // noon in Iowa
const C = (f) => (f - 32) * 5 / 9; const K = (m) => m * 1.609344;
// f(i) changes hour i; everything else is a mild, dry, breezy day.
const make = (f = () => ({}), n = 168, from = T0) => Array.from({ length: n }, (_, i) => ({
  t: new Date(from + i * H).toISOString(), temp_c: 20, rh: 55, wind_kmh: K(7), gust_kmh: K(10), pop: 0, rain_mm: 0, ...f(i) }));
const find = (h, kind, rule = {}, o = {}) => findEvent(h, kind, { ...DEFAULTS, ...rule }, { now: T0, tz, ...o });
const between = (a, b, x) => (i) => (i >= a && i < b ? x : {});

describe('warnings', () => {
  test('an ordinary week raises nothing', () => { for (const k of ['frost', 'heat', 'wind', 'rain']) assert.equal(find(make(), k), null, k); });
  test('frost tomorrow night', () => {
    const e = find(make(between(14, 20, { temp_c: C(34) })), 'frost');
    assert.deepEqual([e.hours, Math.round(e.peak), e.severity], [6, 34, 'medium']);
    const w = words(e, tz);
    assert.equal(w.title, 'Frost forecast, Wed, May 13');
    assert.match(w.summary, /34°F, around 2.AM on Wed, May 13.*about 6 hours.*Low spots/);
  });
  test('28 °F or lower is a freeze, and serious', () => {
    const e = find(make(between(14, 20, { temp_c: C(27) })), 'frost');
    assert.equal(e.severity, 'high'); assert.match(words(e, tz).title, /^Freeze/);
  });
  test('two nights are one spell; a night four days later is not part of it', () => {
    const cold = { temp_c: C(33) };
    const e = find(make((i) => ((i >= 14 && i < 18) || (i >= 38 && i < 42) || (i >= 110 && i < 114) ? cold : {})), 'frost');
    assert.deepEqual([e.hours, e.days], [8, 2]); assert.match(words(e, tz).title, /Wed, May 13 to Thu, May 14/);
  });
  test('too far ahead to be worth a warning yet', () => assert.equal(find(make(between(90, 96, { temp_c: C(30) })), 'frost'), null));
  test('frost out of season is not news, and a season can run over New Year', () => {
    const jan = Date.parse('2027-01-10T18:00:00Z'); const h = make(between(10, 16, { temp_c: C(20) }), 168, jan);
    assert.equal(find(h, 'frost', {}, { now: jan }), null);
    assert.ok(find(h, 'frost', { frost_from: '11-01', frost_to: '03-31' }, { now: jan }));
    assert.deepEqual(['12-31', '01-01', '06-01'].map((d) => inSeason(d, '11-01', '03-31')), [true, true, false]);
  });
  test('heat, wind and rain', () => {
    const heat = find(make(between(2, 6, { temp_c: C(97) })), 'heat'); assert.equal(Math.round(heat.peak), 97);
    const wind = find(make(between(2, 4, { gust_kmh: K(60) })), 'wind'); assert.equal(wind.severity, 'high');
    const rain = find(make(between(10, 20, { rain_mm: 5.08 })), 'rain'); assert.equal(rain.peak, 2); assert.match(words(rain, tz).summary, /2\.0 inches/);
    assert.equal(find(make(between(10, 20, { rain_mm: 2 })), 'rain'), null);
  });
  test('each can be turned off', () => assert.equal(find(make(between(2, 6, { temp_c: C(110) })), 'heat', { heat_f: null }), null));
  test('missing numbers are never read as a warning, or as an all-clear', () => {
    const h = make(between(0, 168, { temp_c: null }));
    assert.equal(find(h, 'frost'), null);
    assert.equal(covers(h, 'frost', h[10].t, h[16].t, T0), false);
    assert.equal(covers(make(), 'frost', h[10].t, h[16].t, T0), true);
  });
  test('a degree over the limit does not withdraw a warning; five does', () => {
    assert.ok(find(make(between(14, 20, { temp_c: C(37) })), 'frost', {}, { loosen: true }));
    assert.equal(find(make(between(14, 20, { temp_c: C(41) })), 'frost', {}, { loosen: true }), null);
  });
});

describe('spray windows', () => {
  const at = { now: T0, lat, lon };
  test('a mild breezy day has one, well inside daylight', () => {
    const w = sprayWindows(make(), at); const s = sun(T0, lat, lon);
    assert.ok(w.length >= 1);
    assert.ok(Date.parse(w[0].end) <= s.set - 2 * H);
    for (const x of w) { const d = sun(Date.parse(x.start), lat, lon); assert.ok(Date.parse(x.start) >= d.rise + 2 * H || Date.parse(x.start) <= T0); }
  });
  for (const [why, x] of Object.entries({ 'calm air (inversion risk)': { wind_kmh: K(2) }, wind: { wind_kmh: K(13) }, gusts: { gust_kmh: K(20) }, 'air too dry': { temp_c: 35, rh: 15 },
    'air too damp': { rh: 97 }, cold: { temp_c: 2 }, 'rain likely': { pop: 60 }, 'unknown wind': { wind_kmh: null }, 'unknown rain': { pop: null } })) {
    test(`none with ${why}`, () => assert.deepEqual(sprayWindows(make(() => x), at), []));
  }
  test('rain a few hours later rules out the hours before it', () => {
    const w = sprayWindows(make(between(5, 8, { pop: 80 })), at);
    assert.ok(!w.some((x) => Date.parse(x.start) < T0 + 5 * H), JSON.stringify(w[0]));
  });
});

test('wet bulb matches the published example (20 °C, 50% → 13.7 °C)', () => assert.ok(Math.abs(wetBulb(20, 50) - 13.7) < 0.1));
test('sunrise and sunset in Ames, Iowa on 12 May are within 5 minutes of 5:54 and 20:23', () => {
  const s = sun(T0, lat, lon);
  assert.ok(Math.abs(s.rise - Date.parse('2026-05-12T10:54:00Z')) < 5 * 60_000, new Date(s.rise).toISOString());
  assert.ok(Math.abs(s.set - Date.parse('2026-05-13T01:23:00Z')) < 5 * 60_000, new Date(s.set).toISOString());
});
test('the week: local days, rest of today first, no half days at the end', () => {
  const d = daily(make(between(0, 12, { rain_mm: 2.54 })), { now: T0, tz });
  assert.equal(d[0].date, '2026-05-12'); assert.equal(d[0].rain_in, 1.2); assert.equal(d.length, 7); assert.equal(d[1].high_f, 68);
});

describe('reading the National Weather Service format', () => {
  const v = (validTime, value) => ({ validTime, value });
  test('stretches become hours; rain is shared out, not repeated', () => {
    const h = toHours({ temperature: { uom: 'wmoUnit:degC', values: [v('2026-05-12T17:00:00+00:00/PT3H', 5)] },
      quantitativePrecipitation: { uom: 'wmoUnit:mm', values: [v('2026-05-12T17:00:00+00:00/PT6H', 12)] } });
    assert.equal(h.length, 6); assert.deepEqual([h[2].temp_c, h[3].temp_c, h[0].rain_mm, h[0].rh], [5, null, 2, null]);
  });
  test('intervals', () => {
    assert.equal(interval('2026-05-12T17:00:00+00:00/P1DT6H').hours, 30); assert.equal(interval('2026-05-12T17:00:00+00:00/P7D').hours, 168);
    for (const bad of ['', 'x/PT1H', '2026-05-12T17:00:00+00:00', '2026-05-12T17:00:00+00:00/PT30M']) assert.throws(() => interval(bad));
  });
  test('a change of units stops everything', () =>
    assert.throws(() => toHours({ temperature: { uom: 'wmoUnit:degF', values: [v('2026-05-12T17:00:00+00:00/PT1H', 30)] } }), /expected wmoUnit:degC/));
});
