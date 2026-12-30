// The season review's rules: the default season, which seasons can be reviewed, one
// zone's season from its checked readings, rain and degree days, and the stored report.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  cropKey, defaultSeason, defaultYear, firstYear, checkSeason, zoneSeason, seasonWeather, gddCrop, compose, distinct, alertOut, MIN_RISE, DROP,
} from '../../api/v1/farm/features/report-season/rules.mjs';

const ok = (date, value) => ({ date: `${date}T17:00:00.000Z`, value, status: 'ok' });
const held = (date, value, status = 'unconfirmed') => ({ date: `${date}T17:00:00.000Z`, value, status });
const SEASON = { start: '2026-04-01', end: '2026-10-31', upTo: '2026-10-31' };

describe('the default season', () => {
  test('crop names are understood loosely, and unknown ones are not guessed', () => {
    assert.deepEqual(['corn', 'Soybeans', ' maize ', 'Winter Wheat', 'spring_wheat', 'sugar beet', 'kale', '', null, 7].map(cropKey),
      ['corn', 'soybean', 'corn', 'winter-wheat', 'spring-wheat', 'sugarbeet', null, null, null, null]);
  });
  test('corn and soybeans: April to October, and it says why', () => {
    const d = defaultSeason(['corn', 'soybean'], 2026, 42);
    assert.deepEqual([d.start, d.end], ['2026-04-01', '2026-10-31']);
    assert.match(d.basis, /corn and soybeans on US farms/);
  });
  test('winter wheat starts the autumn before the year it is harvested', () => {
    assert.deepEqual(Object.values(defaultSeason(['winter wheat'], 2026, 38)).slice(1, 3), ['2025-10-01', '2026-07-31']);
    const both = defaultSeason(['winter wheat', 'corn'], 2026, 38);
    assert.deepEqual([both.start, both.end], ['2025-11-01', '2026-10-31'], 'cut to one year');
  });
  test('no known crop, or south of the equator: a wide window, and the reason is said', () => {
    const none = defaultSeason(['kale'], 2026, 42);
    assert.deepEqual([none.start, none.end], ['2026-03-01', '2026-11-30']); assert.match(none.basis, /no crops we know/);
    const south = defaultSeason(['corn'], 2026, -30);
    assert.deepEqual([south.start, south.end], ['2025-07-01', '2026-06-30']); assert.match(south.basis, /north of the equator/);
    assert.equal(defaultSeason(null, 2026).start, '2026-03-01');
  });
  test('the default year is the latest season that has ended', () => {
    assert.equal(defaultYear(['corn'], '2026-12-19', 42), 2026);
    assert.equal(defaultYear(['corn'], '2026-10-30', 42), 2025);
    assert.equal(defaultYear(['corn'], '2026-10-31', 42), 2026);
  });
  test('crops sown in autumn beside crops harvested late are cut to one year', () => {
    const d = defaultSeason(['winter wheat', 'cotton'], 2026, 35);
    assert.deepEqual([d.start, d.end], ['2025-12-01', '2026-11-30']); assert.match(d.basis, /cut to one year/);
  });
  test('the first year offered is one whose default can be reviewed', () => {
    assert.deepEqual([firstYear(['corn'], 40), firstYear(['winter wheat'], 40), firstYear(['corn'], -30), firstYear([], null)], [2016, 2017, 2017, 2016]);
    for (const [c, lat] of [[['winter wheat'], 40], [['corn'], -30], [['wheat', 'cotton'], 35], [['corn'], 42]]) {
      assert.equal(checkSeason(defaultSeason(c, firstYear(c, lat), lat), '2026-12-19'), null, c.join());
    }
    assert.equal(checkSeason(defaultSeason(['winter wheat'], 2016, 40), '2026-12-19'), 'too_early', 'the year before it could not be');
  });
  test('every default can be reviewed', () => {
    for (const c of [['corn'], ['winter wheat', 'cotton'], ['wheat', 'hay'], []]) assert.equal(checkSeason(defaultSeason(c, 2025, 40), '2026-12-19'), null, c.join());
  });
});

describe('which seasons can be reviewed', () => {
  test('refused, each with its reason', () => {
    const today = '2026-12-19';
    for (const [s, want] of [
      [{ start: '2026-02-30', end: '2026-10-31' }, 'invalid_date'], [{ start: '2026-04-01', end: 'soon' }, 'invalid_date'], [{ start: 20260401, end: '2026-10-31' }, 'invalid_date'],
      [{ start: '2015-04-01', end: '2015-10-31' }, 'too_early'], [{ start: '2027-01-01', end: '2027-03-01' }, 'not_started'],
      [{ start: '2026-04-01', end: '2026-04-20' }, 'too_short'], [{ start: '2026-04-01', end: '2026-03-01' }, 'too_short'],
      [{ start: '2025-01-01', end: '2026-03-01' }, 'too_long'],
    ]) assert.equal(checkSeason(s, today), want, JSON.stringify(s));
    assert.equal(checkSeason({ start: '2026-06-01', end: '2027-01-31' }, today), null, 'a season still running can be reviewed so far');
  });
});

describe('one zone', () => {
  // A plain corn year: bare in spring, green by early July, down by October.
  const year = [ok('2026-04-10', 0.2), ok('2026-05-05', 0.22), ok('2026-05-30', 0.35), ok('2026-06-14', 0.55), ok('2026-07-04', 0.82),
    ok('2026-07-24', 0.84), ok('2026-08-23', 0.8), ok('2026-09-12', 0.62), ok('2026-09-27', 0.45), ok('2026-10-17', 0.3)];

  test('peak, when it rose and when it fell, passes and the longest gap', () => {
    const z = zoneSeason(year, SEASON);
    assert.deepEqual(z.peak, { date: '2026-07-24', value: 0.84 });
    // Low before the peak 0.2: halfway is 0.52, first reached Jun 14 (after May 30).
    assert.deepEqual(z.rose, { date: '2026-06-14', after: '2026-05-30' });
    // Low after it 0.3: halfway is 0.57, first at or under it on Sep 27 (after Sep 12).
    assert.deepEqual(z.fell, { date: '2026-09-27', after: '2026-09-12' });
    assert.equal(z.passes, 10); assert.equal(z.held, 0);
    assert.deepEqual(z.gap, { days: 30, from: '2026-07-24', to: '2026-08-23' });
    // Aug 23 to Sep 12 fell 0.18 between two passes and never came back: the season's own fall.
    assert.deepEqual(z.drops, [{ date: '2026-09-12', from: { date: '2026-08-23', value: 0.8 }, to: 0.62, lowest: 0.3, back: null, days: 35, open: true, after_peak: true, last_pass: false }]);
    assert.deepEqual(zoneSeason(year.filter((r) => r.date < '2026-09'), SEASON).drops, [], 'a gradual change is not a sharp drop');
    assert.equal(z.series.length, 10);
  });
  test('the edges of the season count in the longest gap', () => {
    const z = zoneSeason([ok('2026-06-01', 0.5), ok('2026-06-11', 0.6)], SEASON);
    assert.deepEqual(z.gap, { days: 142, from: '2026-06-11', to: '2026-10-31' });
    const early = zoneSeason([ok('2026-08-01', 0.5)], { ...SEASON, upTo: '2026-08-10' });
    assert.deepEqual(early.gap, { days: 122, from: '2026-04-01', to: '2026-08-01' }, 'a season still running ends today');
  });
  test('passes that do not count are not in any number, but are counted as held back', () => {
    const z = zoneSeason([...year, held('2026-07-14', 0.3, 'rejected'), held('2026-10-25', 0.05)], SEASON);
    assert.equal(z.passes, 10); assert.equal(z.held, 2);
    assert.deepEqual(z.peak, { date: '2026-07-24', value: 0.84 }); assert.deepEqual(z.drops.map((d) => d.date), ['2026-09-12']);
    assert.deepEqual(z.series.map((s) => s.status).filter((s) => s !== 'ok'), ['rejected', 'unconfirmed']);
  });
  test('passes outside the season are left out, a drop on its first pass is still seen', () => {
    const z = zoneSeason([ok('2026-03-20', 0.7), ok('2026-04-05', 0.5), ok('2026-04-20', 0.72), ok('2026-11-10', 0.1)], SEASON);
    assert.equal(z.passes, 2);
    assert.deepEqual(z.drops, [{ date: '2026-04-05', from: { date: '2026-03-20', value: 0.7 }, to: 0.5, lowest: 0.5, back: '2026-04-20', days: 15, open: false, after_peak: false, last_pass: false }]);
  });
  test('a sharp drop that came back, and one that did not', () => {
    const z = zoneSeason([ok('2026-06-01', 0.8), ok('2026-06-11', 0.6), ok('2026-06-16', 0.55), ok('2026-07-01', 0.75), ok('2026-08-01', 0.8), ok('2026-08-11', 0.5), ok('2026-08-21', 0.45)], SEASON);
    assert.deepEqual(z.drops.map((d) => [d.date, d.from.value, d.lowest, d.back, d.days, d.open, d.after_peak]), [
      ['2026-06-11', 0.8, 0.55, '2026-07-01', 20, false, false],
      ['2026-08-11', 0.8, 0.45, null, 10, true, true],
    ]);
  });
  test(`a step of exactly ${DROP} is not a sharp drop`, () => {
    assert.deepEqual(zoneSeason([ok('2026-06-01', 0.7), ok('2026-06-11', 0.6)], SEASON).drops, []);
  });
  test('no rise or fall is named when the season had none, and why', () => {
    const flat = zoneSeason([ok('2026-05-01', 0.6), ok('2026-06-01', 0.65), ok('2026-07-01', 0.62)], SEASON);
    assert.deepEqual([flat.rose, flat.fell], [{ none: 'small' }, { none: 'small' }]);
    assert.ok(0.65 - 0.6 < MIN_RISE);
    const rising = zoneSeason([ok('2026-05-01', 0.2), ok('2026-06-01', 0.7)], SEASON);
    assert.deepEqual([rising.rose, rising.fell], [{ date: '2026-06-01', after: '2026-05-01' }, { none: 'after_peak' }]);
    const falling = zoneSeason([ok('2026-05-01', 0.8), ok('2026-06-01', 0.3)], SEASON);
    assert.deepEqual(falling.rose, { none: 'before_peak' });
  });
  test('drops are found on the raw values, as the platform\'s own check finds them', () => {
    // 0.704 to 0.60 is a fall of 0.104: checkSeries() calls it a sharp drop. Rounded first, it would be 0.10 and missed.
    const z = zoneSeason([ok('2026-06-01', 0.704), ok('2026-06-11', 0.6), ok('2026-06-21', 0.59)], SEASON);
    assert.equal(z.drops.length, 1);
    assert.deepEqual([z.drops[0].from, z.drops[0].to], [{ date: '2026-06-01', value: 0.7 }, 0.6], 'rounded only where stored');
    assert.deepEqual(z.peak, { date: '2026-06-01', value: 0.7 });
  });
  test('a drop on the season\'s last pass is said to be on the last pass, not "0 days later"', () => {
    const z = zoneSeason([ok('2026-05-01', 0.3), ok('2026-07-01', 0.8), ok('2026-10-20', 0.5)], SEASON);
    assert.deepEqual(z.drops.map((d) => [d.date, d.days, d.open, d.after_peak, d.last_pass]), [['2026-10-20', 0, true, true, true]]);
  });
  test('two equal peaks: the earlier one', () => {
    assert.equal(zoneSeason([ok('2026-05-01', 0.2), ok('2026-06-01', 0.8), ok('2026-07-01', 0.8), ok('2026-08-01', 0.2)], SEASON).peak.date, '2026-06-01');
  });
  test('no passes: nothing is made up', () => {
    const z = zoneSeason([held('2026-06-01', 0.3)], SEASON);
    assert.deepEqual([z.passes, z.held, z.peak, z.rose, z.fell, z.drops], [0, 1, null, null, null, []]);
    assert.deepEqual(z.gap, { days: 213, from: '2026-04-01', to: '2026-10-31' });
  });
});

describe('weather', () => {
  // Every day from 2015 to 2026: 25 °C high, 15 °C low, 2.54 mm of rain (0.1 in).
  const from = '2015-01-01';
  const n = 12 * 366;
  const every = (over = {}) => ({ from, tmax_c: Array(n).fill(25), tmin_c: Array(n).fill(15), rain_mm: Array(n).fill(2.54), ...over });
  const S = { start: '2026-04-01', end: '2026-04-30', crop: 'corn' };

  test('rain and degree days over the season, beside the usual', () => {
    // 77 °F and 59 °F: (77 + 59) / 2 - 50 = 18 a day, for 30 days.
    const w = seasonWeather(every(), S);
    assert.deepEqual(w, { crop: 'corn', rain_in: 3, gdd: 540, usual_rain_in: 3, usual_gdd: 540, years: 10, days: 30, missing_days: 0 });
  });
  test('a missing day is left out of the season and of every usual year; missing is never zero', () => {
    const s = every(); const i = (Date.parse('2026-04-10') - Date.parse(from)) / 86_400_000; s.rain_mm[i] = null;
    const w = seasonWeather(s, S);
    assert.deepEqual([w.rain_in, w.gdd, w.usual_rain_in, w.days, w.missing_days], [2.9, 522, 2.9, 29, 1]);
  });
  test('too many missing days: no totals', () => {
    const s = every(); const i = (Date.parse('2026-04-01') - Date.parse(from)) / 86_400_000;
    for (let k = 0; k < 4; k++) s.tmax_c[i + k] = null;
    assert.deepEqual(seasonWeather(s, S), { none: 'gaps', days: 26, missing_days: 4 });
    assert.deepEqual(seasonWeather({ from: '2026-05-01', tmax_c: [20], tmin_c: [10], rain_mm: [0] }, S), { none: 'no_days' });
    assert.deepEqual(seasonWeather(null, S), { none: 'no_days' });
  });
  test('fewer than five whole earlier years: no usual', () => {
    const s = every(); const start = (Date.parse('2026-04-01') - Date.parse(from)) / 86_400_000;
    const w = seasonWeather({ from: '2026-04-01', tmax_c: s.tmax_c.slice(start), tmin_c: s.tmin_c.slice(start), rain_mm: s.rain_mm.slice(start) }, S);
    assert.deepEqual([w.rain_in, w.usual_rain_in, w.usual_gdd, w.years], [3, null, null, 0]);
  });
  test('the usual is the mean of the earlier years, each year its own', () => {
    // Each year differs: in year Y every day has 0.1 × (Y − 2015) in of rain and a high of
    // 20 + (Y − 2015) °C, low 10 °C (50 °F). Corn: base 50 °F, cap 86 °F.
    const days = []; for (let t = Date.parse(from); t < Date.parse('2027-01-01'); t += 86_400_000) days.push(new Date(t).getUTCFullYear() - 2015);
    const s = { from, tmax_c: days.map((k) => 20 + k), tmin_c: days.map(() => 10), rain_mm: days.map((k) => 2.54 * k) };   // 0.1 in × k
    const w = seasonWeather(s, { start: '2026-04-01', end: '2026-04-20', crop: 'corn' });
    // 2026 (k 11): 1.1 in a day for 20 days; the high 31 °C is over the cap, so (86 + 50) / 2 − 50 = 18 a day.
    // 2016–2025 (k 1–10): rain 0.1k a day, mean 0.55 → 11.0 in; degree days (68 + 1.8k − 50) / 2 = 9 + 0.9k, mean 13.95 → 279.
    assert.deepEqual([w.rain_in, w.gdd, w.usual_rain_in, w.usual_gdd, w.years], [22, 360, 11, 279, 10]);
  });
  test('in a season longer than a year, a missing day leaves out only that day', () => {
    // 395 days, 0.1 in every day, one day missing: 394 days counted, 39.4 in.
    const s = every(); const i = (Date.parse('2025-04-10') - Date.parse(from)) / 86_400_000; s.rain_mm[i] = null;
    const w = seasonWeather(s, { start: '2025-04-01', end: '2026-04-30', crop: 'corn' });
    assert.deepEqual([w.days, w.missing_days, w.rain_in, w.usual_rain_in], [394, 1, 39.4, 39.4]);
  });
  test('the crop: the one chosen on the weather panel, else the farm\'s, else corn', () => {
    assert.deepEqual([gddCrop('wheat', ['corn']), gddCrop(null, ['kale', 'Soybeans']), gddCrop(undefined, ['winter wheat']), gddCrop('toString', []), gddCrop(null, null)],
      ['wheat', 'soybean', 'wheat', 'corn', 'corn']);
  });
});

describe('the stored report', () => {
  const farm = { name: 'Demo Corn Farm', crops: ['corn'], acres: 2965.3 };
  const zones = [
    { name: 'North', acres: 80.04, readings: [ok('2026-05-01', 0.2), ok('2026-07-01', 0.8), ok('2026-07-11', 0.6), ok('2026-07-21', 0.78), ok('2026-09-30', 0.3)] },
    { name: 'North', acres: 40, readings: [held('2026-06-01', 0.3)] },
  ];
  const at = { start: '2026-04-01', end: '2026-10-31', today: '2026-12-19', usual: { start: '2026-04-01', end: '2026-10-31', basis: 'The usual.' } };
  const alert = { category: 'greenness-drop', title: 'Greenness fell in North', status: 'resolved', close_reason: 'recovered', created_at: new Date('2026-07-12T00:00:00Z'), closed_at: new Date('2026-07-22T00:00:00Z'), zone_name: 'North (1)' };

  test('each zone, the season, alerts and the missing weather, in words', () => {
    const r = compose({ farm, zones, alerts: [alert], alertKinds: ['crop'], weather: { none: 'not_in_plan' } }, at);
    const b = r.body;
    assert.equal(r.title, 'Season review 2026: Demo Corn Farm');
    assert.deepEqual(b.zones.map((z) => [z.name, z.passes, z.held]), [['North (1)', 5, 0], ['North (2)', 0, 1]]);
    assert.deepEqual(b.season, { start: '2026-04-01', end: '2026-10-31', days: 214, ended: true, made_through: '2026-10-31', default: true, basis: 'The usual.' });
    assert.equal(b.highlights[0], 'North (1): greenness peaked at 0.80 on Jul 1, rose by Jul 1 and fell by Sep 30.');
    assert.equal(b.highlights[1], '1 sharp drop confirmed by a second clear pass, in North (1). Greenness came back after each.');
    assert.equal(b.highlights[2], 'After the peak, greenness fell sharply and did not come back before the season ended in North (1). Ripening and harvest look like this.');
    assert.ok(b.highlights.includes('No clear pass that counts this season: North (2).'));
    assert.ok(b.highlights.includes('1 alert raised this season; all closed.'));
    assert.deepEqual(b.alerts.list, [{ kind: 'crop', title: 'Greenness fell in North', zone: 'North (1)', raised: '2026-07-12T00:00:00.000Z', closed: '2026-07-22T00:00:00.000Z', outcome: 'Closed by itself: greenness came back' }]);
    assert.deepEqual(b.weather, { included: false, why: 'season weather is not part of this account' });
    assert.ok(b.missing.includes('Weather: not included, because season weather is not part of this account.'));
    assert.ok(b.missing.includes('North (2): no clear satellite pass that counts between Apr 1 and Oct 31.'));
    assert.ok(b.method.some((m) => /not a yield estimate/.test(m)));
    assert.ok(b.sources[0].endsWith('Contains modified Copernicus Sentinel data 2026.'));
    assert.equal(r.summary, b.highlights.join(' '));
  });
  test('dates the person chose are not called the default; a season still running says so', () => {
    const b = compose({ farm, zones, alerts: [], alertKinds: ['crop'], weather: { none: 'no_data' } }, { ...at, end: '2027-01-31', today: '2026-12-19' }).body;
    assert.deepEqual([b.season.default, b.season.basis, b.season.ended, b.season.made_through], [false, null, false, '2026-12-19']);
    assert.ok(b.missing.includes('The season had not ended when this report was made. It covers Apr 1 to Dec 19.'));
    assert.ok(b.highlights.includes('No alerts were raised this season.'));
    assert.ok(b.missing.includes('Weather: not included, because there is no stored weather for this farm over these dates.'));
  });
  test('weather beside the usual, and alerts left out when the account has none', () => {
    const weather = { crop: 'corn', rain_in: 18.2, gdd: 2850, usual_rain_in: 20.1, usual_gdd: 2700, years: 10, days: 214, missing_days: 0 };
    const b = compose({ farm, zones, alerts: null, alertKinds: [], weather }, at).body;
    assert.deepEqual(b.weather, { included: true, ...weather });
    assert.ok(b.highlights.includes('Rain over the season: 18.2 inches, against a usual 20.1. Growing degree days for corn: 2,850, against a usual 2,700.'));
    assert.equal(b.alerts, null); assert.ok(b.missing.includes('Alerts: not included, because alerts are not part of this account.'));
    assert.ok(b.sources.some((s) => /NASA POWER/.test(s)));
  });
  test('more alerts than are listed: the count and the open ones are over all of them', () => {
    const many = Array.from({ length: 250 }, (_, i) => (i < 200 ? alert : { ...alert, status: 'open', close_reason: null, closed_at: null }));
    const b = compose({ farm, zones, alerts: many, alertKinds: ['crop'], weather: { none: 'no_data' } }, at).body;
    assert.ok(b.highlights.includes('250 alerts raised this season; 50 still open.'), b.highlights.join('\n'));
    assert.deepEqual([b.alerts.list.length, b.alerts.more], [200, 50]);
    // As feature.mjs gives it: only the listed rows, and the counts from SQL over every row.
    const c = compose({ farm, zones, alerts: many.slice(0, 200), alertCount: { total: 1300, open: 70, crop: 1300 }, alertKinds: ['crop'], weather: { none: 'no_data' } }, at).body;
    assert.ok(c.highlights.includes('1300 alerts raised this season; 70 still open.'), c.highlights.join('\n'));
    assert.deepEqual([c.alerts.list.length, c.alerts.more], [200, 1100]);
  });
  test('"no sharp drop" says what was measured, and that crop alerts measure differently', () => {
    // A slow fall of 0.16 over two passes: no single step over 0.10, but the platform raised an alert.
    const slow = [{ name: 'North', acres: 80, readings: [ok('2026-06-01', 0.8), ok('2026-06-11', 0.72), ok('2026-06-21', 0.64), ok('2026-07-01', 0.8)] }];
    const b = compose({ farm, zones: slow, alerts: [alert], alertKinds: ['crop'], weather: { none: 'no_data' } }, at).body;
    assert.ok(!b.highlights.some((h) => /No sharp drop/.test(h)), b.highlights.join('\n'));
    assert.ok(b.highlights.includes('No fall in greenness of more than 0.10 from one clear pass to the next was confirmed this season. The crop alerts below use a different measure, so they can be raised when this finds none.'), b.highlights.join('\n'));
    assert.ok(b.method.some((m) => /crop alerts listed below use their own measure/.test(m)));
    const quiet = compose({ farm, zones: slow, alerts: [], alertKinds: ['crop'], weather: { none: 'no_data' } }, at).body;
    assert.ok(quiet.highlights.includes('No fall in greenness of more than 0.10 from one clear pass to the next was confirmed this season.'));
  });
  test('no pass that counts in any zone: empty, so nobody is charged', () => {
    assert.deepEqual(compose({ farm, zones: [zones[1]], alerts: [alert], alertKinds: ['crop'], weather: { none: 'no_data' } }, at), { empty: true });
    assert.deepEqual(compose({ farm, zones: [], alerts: [], alertKinds: [], weather: { none: 'no_data' } }, at), { empty: true });
  });
  test('no ids, people or notes: only what the report needs', () => {
    const a = alertOut({ ...alert, id: 'x-id', close_note: 'SECRET', closed_by: 'someone', status: 'ack', closed_at: null }, null);
    assert.deepEqual(a, { kind: 'crop', title: 'Greenness fell in North', zone: null, raised: '2026-07-12T00:00:00.000Z', closed: null, outcome: 'Still open: seen, not closed' });
    assert.equal(alertOut({ ...alert, category: 'frost', close_reason: 'toString' }, null).outcome, 'Closed');
    assert.equal(alertOut({ ...alert, category: 'frost' }, null).kind, 'weather');
  });
  test('repeated zone names each get a number', () => {
    assert.deepEqual(distinct(['A', 'B', 'A', 'A (1)']), ['A (2)', 'B', 'A (3)', 'A (1)']);
  });
});
