// Irrigation planning: the rules, checked against the worked examples in FAO Irrigation
// and Drainage Paper 56 (https://www.fao.org/4/x0490e/x0490e00.htm).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { RAIN, addDays, countRain, dayOfYear, extraterrestrial, hargreaves, hoursOfDay, localDay, publicDay, soilWater, week, zoneWeek }
  from '../../api/v1/farm/features/irrigation-planning/rules.mjs';
import { CROPS, FREQUENT_WETTING, STAGES, isStage, kcFor, wettingCaution } from '../../api/v1/farm/features/irrigation-planning/crops.mjs';
import { hourly } from '../fixtures/irrigation-planning-forecast.mjs';

const near = (got, want, by, what) => assert.ok(Math.abs(got - want) <= by, `${what ?? ''} got ${got}, want ${want} within ${by}`);
const H = 3_600_000;
const TZ = 'America/Chicago';
const day = localDay(TZ);

describe('FAO-56 by the book', () => {
  test('Example 8: extraterrestrial radiation for 3 September at 20°S is 32.2 MJ, 13.1 mm a day', () => {
    assert.equal(dayOfYear('2026-09-03'), 246);
    const ra = extraterrestrial(-20, 246);
    assert.equal(ra.toFixed(1), '32.2');
    assert.equal((0.408 * ra).toFixed(1), '13.1');
  });
  test('Example 20: Lyon in July, 26.6 and 14.8 °C: Ra 40.55 MJ and Hargreaves (Equation 52) gives 5.0 mm a day', () => {
    assert.equal(dayOfYear('2026-07-15'), 196);
    const ra = extraterrestrial(45.72, 196);
    near(ra, 40.55, 0.01, 'Ra');
    assert.equal(hargreaves({ tminC: 14.8, tmaxC: 26.6, raMJ: ra }).toFixed(1), '5.0');
    assert.equal(hargreaves({ tminC: 14.8, tmaxC: 26.6, raMJ: 40.55 }).toFixed(1), '5.0', 'with the paper\'s own Ra');
  });
  test('day numbers run from 1 to 365, or 366 in a leap year', () => {
    assert.deepEqual(['2026-01-01', '2026-12-31', '2024-12-31', '2024-03-01'].map(dayOfYear), [1, 365, 366, 61]);
  });
  test('a missing value gives no number, and hard frost gives zero, never less', () => {
    for (const bad of [{ tminC: null, tmaxC: 20, raMJ: 30 }, { tminC: 10, tmaxC: undefined, raMJ: 30 }, { tminC: 10, tmaxC: 20, raMJ: null }, { tminC: 10, tmaxC: 20, raMJ: NaN }, { tminC: 21, tmaxC: 20, raMJ: 30 }]) {
      assert.equal(hargreaves(bad), null, JSON.stringify(bad));
    }
    assert.equal(hargreaves({ tminC: -30, tmaxC: -20, raMJ: 10 }), 0);
    assert.equal(hargreaves({ tminC: 15, tmaxC: 15, raMJ: 30 }), 0, 'no swing in temperature');
  });
  test('where the sun does not rise there is no radiation, and a place that is not a latitude has none to give', () => {
    assert.equal(extraterrestrial(70, 349), 0);
    assert.ok(extraterrestrial(70, 172) > 40, 'midnight sun');
    assert.deepEqual([extraterrestrial(91, 100), extraterrestrial(null, 100), extraterrestrial(40, NaN)], [null, null, null]);
  });
});

describe('local days', () => {
  test('a day has 24 hours, 23 when the clocks go forward and 25 when they go back', () => {
    assert.deepEqual(['2026-12-19', '2026-03-08', '2026-11-01'].map((d) => hoursOfDay(d, day).length), [24, 23, 25]);
    assert.equal(new Date(hoursOfDay('2026-12-19', day)[0]).toISOString(), '2026-12-19T06:00:00.000Z');
    for (const tz of ['Pacific/Kiritimati', 'Etc/GMT+12', 'Asia/Kolkata', 'UTC']) assert.equal(hoursOfDay('2026-06-10', localDay(tz)).length, 24, tz);
  });
  test('dates step over month and year ends', () => {
    assert.deepEqual([addDays('2026-12-31', 1), addDays('2024-02-28', 1), addDays('2026-07-14', 7)], ['2027-01-01', '2024-02-29', '2026-07-21']);
  });
});

// 14 July 2026, 1 PM in Chicago. Tomorrow is day 196, as in Example 20.
const NOW = Date.UTC(2026, 6, 14, 18);
const forecast = (shape, count = 200) => ({ tz: TZ, lat: 45.72, lon: -93, hours: hourly(NOW, count, shape) });
const on = (date, values) => (_i, t) => (day(t) === date ? values : {});

describe('the week ahead', () => {
  test('seven days starting tomorrow, each from that day\'s lowest and highest hour', () => {
    const w = week(forecast(), NOW);
    assert.deepEqual(w.map((d) => d.date), ['2026-07-15', '2026-07-16', '2026-07-17', '2026-07-18', '2026-07-19', '2026-07-20', '2026-07-21']);
    for (const d of w) { assert.equal(d.complete, true); near(d.tmin_c, 12, 1e-9); near(d.tmax_c, 28, 1e-9); assert.deepEqual([d.rain_mm, d.counted_mm, d.rain], [0, 0, 'none']); }
    near(w[0].eto_mm, hargreaves({ tminC: 12, tmaxC: 28, raMJ: extraterrestrial(45.72, 196) }), 1e-9);
  });
  test('the temperatures of Example 20 on its own day and latitude give its 5.0 mm', () => {
    const w = week(forecast((_i, t) => (day(t) === '2026-07-15' ? { temp_c: new Date(t).getUTCHours() === 21 ? 26.6 : 14.8 } : {})), NOW);
    assert.equal(w[0].eto_mm.toFixed(1), '5.0');
    assert.deepEqual(publicDay(w[0]), { date: '2026-07-15', complete: true, low_f: 59, high_f: 80, reference_in: 0.2, rain_in: 0, rain_chance: 0, rain_counted_in: 0, rain: 'none' });
  });
  test('one hour without a temperature: no number for that day, and the others are untouched', () => {
    const gap = Date.UTC(2026, 6, 17, 3);   // 10 PM on the 16th in Chicago
    const w = week(forecast((_i, t) => (t === gap ? { temp_c: null } : {})), NOW);
    assert.deepEqual(w.map((d) => d.complete), [true, false, true, true, true, true, true]);
    assert.deepEqual([w[1].eto_mm, w[1].tmin_c, w[1].tmax_c, w[1].counted_mm, w[1].rain], [null, null, null, null, null]);
    assert.deepEqual(publicDay(w[1]), { date: '2026-07-16', complete: false, low_f: null, high_f: null, reference_in: null, rain_in: 0, rain_chance: 0, rain_counted_in: null, rain: null });
  });
  test('an hour left out of the forecast altogether counts as missing too', () => {
    const f = forecast(); f.hours = f.hours.filter((h) => h.t !== '2026-07-18T12:00:00.000Z');
    assert.deepEqual(week(f, NOW).map((d) => d.complete), [true, true, true, false, true, true, true]);
  });
  test('a forecast that stops during the last day gives that day no number', () => {
    const w = week(forecast(undefined, 168), NOW);   // seven days of hours from 1 PM today
    assert.deepEqual(w.map((d) => d.complete), [true, true, true, true, true, true, false]);
  });
  test('today is never estimated: its first hours are gone', () => {
    assert.ok(!week(forecast(), NOW).some((d) => d.date === '2026-07-14'));
  });
  test('no forecast, no place or no time zone: nothing, not a guess', () => {
    assert.equal(week(null, NOW), null);
    assert.equal(week({ tz: TZ, lat: null, hours: [] }, NOW), null);
    assert.equal(week({ tz: 'Mars/Olympus', lat: 40, hours: [] }, NOW), null);
    assert.equal(week({ tz: TZ, lat: 40 }, NOW), null);
    assert.deepEqual(week({ tz: TZ, lat: 40, hours: [] }, NOW).map((d) => d.complete), Array(7).fill(false));
  });
});

describe('forecast rain, counted cautiously', () => {
  const eto = 5;
  test('the rule, case by case', () => {
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 10, chance: 80 }), { counted_mm: 5, rain: 'counted' }, 'half of it');
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 10, chance: 50 }), { counted_mm: 5, rain: 'counted' }, 'at the limit');
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 10, chance: 49 }), { counted_mm: 0, rain: 'unlikely' });
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 10, chance: null }), { counted_mm: 0, rain: 'no_chance' });
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 0.99, chance: 90 }), { counted_mm: 0, rain: 'small' }, 'under a fifth of the day\'s ETo (FAO-56 chapter 8)');
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 1, chance: 90 }), { counted_mm: 0.5, rain: 'counted' });
    assert.deepEqual(countRain({ etoMm: eto, rainMm: 0, chance: 90 }), { counted_mm: 0, rain: 'none' });
    assert.deepEqual(countRain({ etoMm: eto, rainMm: null, chance: 90 }), { counted_mm: null, rain: 'no_amount' });
    assert.deepEqual(countRain({ etoMm: null, rainMm: 10, chance: 90 }), { counted_mm: null, rain: null });
    assert.deepEqual([RAIN.share, RAIN.minChance, RAIN.minShareOfEto], [0.5, 50, 0.2]);
  });
  test('a day\'s rain is the sum of its hours, and its chance the highest hour', () => {
    const w = week(forecast(on('2026-07-16', { rain_mm: 0.5, pop: 70 })), NOW);
    near(w[1].rain_mm, 12, 1e-9); assert.equal(w[1].rain_chance, 70); near(w[1].counted_mm, 6, 1e-9); assert.equal(w[1].rain, 'counted');
    assert.deepEqual([w[0].rain, w[2].rain], ['none', 'none']);
  });
  test('an amount missing for one hour: the day has no rain figure and nothing is taken off', () => {
    const gap = Date.UTC(2026, 6, 16, 20);
    const w = week(forecast((_i, t) => (day(t) !== '2026-07-16' ? {} : t === gap ? { rain_mm: null, pop: 90 } : { rain_mm: 1, pop: 90 })), NOW);
    assert.deepEqual([w[1].rain_mm, w[1].counted_mm, w[1].rain, w[1].complete], [null, null, 'no_amount', true]);
    assert.equal(publicDay(w[1]).rain_in, null, 'never shown as zero');
  });
});

describe('a zone', () => {
  const days = week(forecast(on('2026-07-16', { rain_mm: 0.5, pop: 70 })), NOW);
  test('crop use is the coefficient times the reference, and the rows add up to the total', () => {
    const z = zoneWeek(days, 1.2);
    assert.equal(z.days.length, 7);
    for (const d of z.days) assert.equal(d.use_in, Math.round(1.2 * days.find((x) => x.date === d.date).eto_mm / 25.4 * 100) / 100);
    const add = (k) => Math.round(z.days.reduce((a, d) => a + d[k], 0) * 100) / 100;
    assert.deepEqual(z.total, { use_in: add('use_in'), rain_off_in: add('rain_off_in'), need_in: add('need_in'), days: 7, of: 7 });
    for (const d of z.days) near(d.use_in - d.rain_off_in, d.need_in, 1e-9, d.date);
  });
  test('rain is taken off only up to what the crop uses that day, and none is carried over', () => {
    const soaked = week(forecast(on('2026-07-16', { rain_mm: 2, pop: 90 })), NOW);   // 48 mm in the day, 24 counted
    const z = zoneWeek(soaked, 1.2); const wet = z.days[1];
    assert.ok(soaked[1].counted_mm / 25.4 > wet.use_in * 3, 'far more rain counted than the crop uses');
    assert.deepEqual([wet.rain_off_in, wet.need_in], [wet.use_in, 0]);
    assert.equal(z.days[2].need_in, z.days[2].use_in, 'the day after is not credited');
  });
  test('a day with no number stays out of the total, which says how many days it covers', () => {
    const holed = days.map((d, i) => (i === 3 ? { ...d, complete: false, eto_mm: null, counted_mm: null, rain: null } : d));
    const z = zoneWeek(holed, 1);
    assert.deepEqual(z.days[3], { date: '2026-07-18', use_in: null, rain_off_in: null, need_in: null });
    assert.deepEqual([z.total.days, z.total.of], [6, 7]);
    assert.equal(z.total.use_in, Math.round(z.days.reduce((a, d) => a + (d.use_in ?? 0), 0) * 100) / 100);
  });
  test('no rain amount: nothing is taken off, and it is not written as zero', () => {
    const z = zoneWeek(days.map((d, i) => (i === 0 ? { ...d, rain_mm: null, counted_mm: null, rain: 'no_amount' } : d)), 1);
    assert.deepEqual([z.days[0].rain_off_in, z.days[0].need_in], [null, z.days[0].use_in]);
  });
  test('no crop chosen, or no forecast: no numbers and no total', () => {
    for (const kc of [null, undefined, NaN, -1]) {
      const z = zoneWeek(days, kc);
      assert.equal(z.total, null); assert.ok(z.days.every((d) => d.use_in === null && d.need_in === null && d.rain_off_in === null));
    }
    assert.deepEqual(zoneWeek(null, 1), { days: [], total: null });
    assert.equal(zoneWeek(week({ tz: TZ, lat: 40, hours: [] }, NOW), 1).total, null);
  });
  test('Example 20 through to a corn field at full cover: 5.0 mm x 1.20 = 0.24 inches', () => {
    const w = week(forecast((_i, t) => ({ temp_c: new Date(t).getUTCHours() === 21 ? 26.6 : 14.8 })), NOW);
    assert.equal(zoneWeek(w, kcFor('corn-grain', 'mid').value).days[0].use_in, 0.24);
  });
});

describe('crop coefficients (FAO-56 Table 12)', () => {
  test('the table\'s figures for the stages that are level', () => {
    assert.deepEqual(kcFor('corn-grain', 'initial'), { value: 0.3, low: 0.3, high: 0.3 });
    assert.deepEqual(kcFor('corn-grain', 'mid'), { value: 1.2, low: 1.2, high: 1.2 });
    assert.deepEqual(kcFor('soybeans', 'mid'), { value: 1.15, low: 1.15, high: 1.15 });
    assert.deepEqual(kcFor('alfalfa-hay', 'mid'), { value: 0.95, low: 0.95, high: 0.95 });
    assert.deepEqual(kcFor('potatoes', 'initial'), { value: 0.5, low: 0.5, high: 0.5 });
  });
  test('growing and ripening use the middle of the line between stages, and give both ends', () => {
    assert.deepEqual(kcFor('soybeans', 'development'), { value: 0.78, low: 0.4, high: 1.15 });   // (0.40 + 1.15) / 2 = 0.775
    assert.deepEqual(kcFor('soybeans', 'late'), { value: 0.83, low: 0.5, high: 1.15 });          // (1.15 + 0.50) / 2 = 0.825
    assert.deepEqual(kcFor('corn-grain', 'development'), { value: 0.75, low: 0.3, high: 1.2 });
  });
  test('where the table gives a range, its middle is used and the range is kept', () => {
    assert.deepEqual(kcFor('cotton', 'mid'), { value: 1.18, low: 1.15, high: 1.2 });             // 1.15 to 1.20
    assert.deepEqual(kcFor('wheat-winter', 'initial'), { value: 0.55, low: 0.4, high: 0.7 });    // frozen or not
    assert.deepEqual(kcFor('corn-grain', 'late'), { value: 0.84, low: 0.35, high: 1.2 });        // end 0.35 to 0.60
  });
  test('only crops and stages we know', () => {
    for (const [c, s] of [['hemp', 'mid'], ['__proto__', 'mid'], ['constructor', 'mid'], ['toString', 'mid'], ['corn-grain', 'flowering'], ['corn-grain', null], [null, 'mid'], [7, 'mid'], [['corn-grain'], 'mid']]) {
      assert.equal(kcFor(c, s), null, `${String(c)} ${s}`);
    }
    assert.deepEqual([isStage('mid'), isStage('toString'), isStage(null)], [true, false, false]);
  });
  test('every crop is complete and plausible in every stage', () => {
    assert.ok(Object.keys(CROPS).length >= 20);
    for (const [id, c] of Object.entries(CROPS)) {
      assert.match(id, /^[a-z][a-z0-9-]{1,40}$/); assert.ok(c.name.length > 2);
      for (const k of ['ini', 'mid', 'end']) assert.ok(c[k].length === 2 && c[k][0] > 0 && c[k][0] <= c[k][1] && c[k][1] <= 1.3, `${id} ${k}`);
      for (const s of STAGES) { const kc = kcFor(id, s.id); assert.ok(kc.low <= kc.value && kc.value <= kc.high, `${id} ${s.id}`); }
    }
    assert.deepEqual(STAGES.map((s) => s.id), ['initial', 'development', 'mid', 'late']);
  });
});

// Every crop's figures as printed in FAO-56 Table 12 (https://www.fao.org/4/x0490e/x0490e0b.htm),
// written out again from the page on 2026-12-18 and not copied from crops.mjs. A blank
// initial figure is the group's: small vegetables 0.7, solanum 0.6, cucumber 0.5, roots
// and tubers 0.5, legumes 0.4, fibre 0.35, oil 0.35, cereals 0.3. A range is [low, high].
// Any change to crops.mjs that does not match the paper fails here.
const TABLE_12 = {
  'corn-grain':    [[0.3, 0.3], [1.2, 1.2], [0.35, 0.6]],   // Maize, field (grain); end fn 11
  'corn-sweet':    [[0.3, 0.3], [1.15, 1.15], [1.05, 1.05]],
  'wheat-winter':  [[0.4, 0.7], [1.15, 1.15], [0.25, 0.4]], // frozen / non-frozen soils
  'wheat-spring':  [[0.3, 0.3], [1.15, 1.15], [0.25, 0.4]],
  barley:          [[0.3, 0.3], [1.15, 1.15], [0.25, 0.25]],
  oats:            [[0.3, 0.3], [1.15, 1.15], [0.25, 0.25]],
  'sorghum-grain': [[0.3, 0.3], [1.0, 1.1], [0.55, 0.55]],
  rice:            [[1.05, 1.05], [1.2, 1.2], [0.6, 0.9]],
  soybeans:        [[0.4, 0.4], [1.15, 1.15], [0.5, 0.5]],
  'beans-dry':     [[0.4, 0.4], [1.15, 1.15], [0.35, 0.35]],
  'beans-green':   [[0.5, 0.5], [1.05, 1.05], [0.9, 0.9]],
  peanuts:         [[0.4, 0.4], [1.15, 1.15], [0.6, 0.6]],
  cotton:          [[0.35, 0.35], [1.15, 1.2], [0.5, 0.7]],
  sunflower:       [[0.35, 0.35], [1.0, 1.15], [0.35, 0.35]],
  canola:          [[0.35, 0.35], [1.0, 1.15], [0.35, 0.35]],
  potatoes:        [[0.5, 0.5], [1.15, 1.15], [0.75, 0.75]],
  'sugar-beets':   [[0.35, 0.35], [1.2, 1.2], [0.7, 1.0]],  // end 0.70, "up to 1.0" with irrigation in the last month (fn 5)
  'alfalfa-hay':   [[0.4, 0.4], [0.95, 0.95], [0.9, 0.9]],
  lettuce:         [[0.7, 0.7], [1.0, 1.0], [0.95, 0.95]],
  cabbage:         [[0.7, 0.7], [1.05, 1.05], [0.95, 0.95]],
  broccoli:        [[0.7, 0.7], [1.05, 1.05], [0.95, 0.95]],
  carrots:         [[0.7, 0.7], [1.05, 1.05], [0.95, 0.95]],
  'onions-dry':    [[0.7, 0.7], [1.05, 1.05], [0.75, 0.75]],
  tomatoes:        [[0.6, 0.6], [1.15, 1.15], [0.7, 0.9]],
  'peppers-bell':  [[0.6, 0.6], [1.05, 1.05], [0.9, 0.9]],
  watermelon:      [[0.4, 0.4], [1.0, 1.0], [0.75, 0.75]],
  cantaloupe:      [[0.5, 0.5], [0.85, 0.85], [0.6, 0.6]],
  pumpkin:         [[0.5, 0.5], [1.0, 1.0], [0.8, 0.8]],
};

describe('every crop matches Table 12 as printed', () => {
  test('the same crops, and every initial, mid-season and end figure', () => {
    assert.deepEqual(Object.keys(CROPS).sort(), Object.keys(TABLE_12).sort());
    for (const [id, [ini, mid, end]] of Object.entries(TABLE_12)) assert.deepEqual([CROPS[id].ini, CROPS[id].mid, CROPS[id].end], [ini, mid, end], id);
  });
  test('sugar beets at ripening show the irrigated end of the range, not only the unirrigated figure', () => {
    assert.deepEqual(kcFor('sugar-beets', 'late'), { value: 1.03, low: 0.7, high: 1.2 });   // (1.20 + 0.85) / 2 = 1.025
  });
});

describe('frequent wetting just after planting', () => {
  test('a warning for the initial stage when the figure is under what frequent wetting can reach', () => {
    assert.deepEqual(FREQUENT_WETTING, [1.0, 1.2]);
    assert.deepEqual(wettingCaution('corn-grain', 'initial'), { used: 0.3, may_reach: [1.0, 1.2] });
    assert.deepEqual(wettingCaution('lettuce', 'initial'), { used: 0.7, may_reach: [1.0, 1.2] });
    assert.deepEqual(wettingCaution('wheat-winter', 'initial'), { used: 0.55, may_reach: [1.0, 1.2] });
  });
  test('no warning in the other stages, for rice (already 1.05), or for what we do not know', () => {
    for (const s of ['development', 'mid', 'late']) assert.equal(wettingCaution('corn-grain', s), null, s);
    assert.equal(wettingCaution('rice', 'initial'), null);
    for (const [c, st] of [['hemp', 'initial'], [null, 'initial'], ['corn-grain', null]]) assert.equal(wettingCaution(c, st), null);
  });
  test('the panel says what the figures assume about climate and wetting, under every estimate', async () => {
    const { readFile } = await import('node:fs/promises');
    const tsx = (await readFile(new URL('../../src/crm/features/irrigation-planning/IrrigationPanel.tsx', import.meta.url), 'utf8')).replace(/\s+/g, ' ');
    assert.match(tsx, /in a moderately humid climate with light wind; in dry or windy places/);
    assert.match(tsx, /wetted often \(frequent sprinkling or daily rain\) can use much more than/);
    assert.match(tsx, /zone\.caution && \(/, 'the warning beside the week for the initial stage');
    assert.match(tsx, /usually dries off before the crop can use it/);
  });
});

describe('the soil, as context', () => {
  const soils = (list) => ({ data: { soils: list } });
  test('the survey\'s figures, weighted by how much of the zone each soil covers', () => {
    assert.deepEqual(soilWater(soils([{ name: 'A', share: 0.65, water_in: 7.1 }, { name: 'B', share: 0.3, water_in: 8 }])), { inches: 7.4, share: 0.95 });
  });
  test('soils with no figure are left out, and the share says how much is spoken for', () => {
    assert.deepEqual(soilWater(soils([{ name: 'A', share: 0.5, water_in: 6 }, { name: 'Water', share: 0.5, water_in: null }])), { inches: 6, share: 0.5 });
  });
  test('nothing known is nothing shown', () => {
    for (const s of [null, undefined, {}, { none: 'no_map' }, { failed: true }, soils([]), soils([{ name: 'A', share: 1, water_in: null }]), { data: {} }]) assert.equal(soilWater(s), null, JSON.stringify(s));
  });
});
