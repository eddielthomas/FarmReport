// Season so far: the rules, with no database, network or clock.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  BEHIND_DAYS, CROPS, DEFAULTS, RAIN_DAY_IN, STALE_H, askFrom, dayNum, dayStr, drySpell, gddDay, localDate, merge, seasonStart, statusOf, summarize, trim, validStart, yearsBefore,
} from '../../api/v1/farm/features/season-weather/rules.mjs';
import { toSeries } from '../../api/v1/farm/features/season-weather/power.mjs';

const C = (f) => (f - 32) * 5 / 9; const MM = (inches) => inches * 25.4;
// Every day from `from` to `to`: 80 °F, 60 °F and dry (20 corn degree days), unless f(date) says otherwise.
// f may return null for a day the source does not have.
function make(from, to, f = () => ({})) {
  const s = { from, tmax_c: [], tmin_c: [], rain_mm: [] };
  for (let n = dayNum(from); n <= dayNum(to); n++) {
    const d = f(dayStr(n));
    const v = d === null ? { high: null, low: null, rain: null } : { high: 80, low: 60, rain: 0, ...d };
    s.tmax_c.push(v.high === null ? null : C(v.high)); s.tmin_c.push(v.low === null ? null : C(v.low)); s.rain_mm.push(v.rain === null ? null : MM(v.rain));
  }
  return s;
}
// The source runs two days behind: on July 12 the latest day is July 10.
const TODAY = '2026-07-12'; const LAST = '2026-07-10';
const sum = (s, o = {}) => summarize(s, { today: TODAY, ...DEFAULTS, ...o });
const on = (days) => (d) => (Object.hasOwn(days, d) ? days[d] : {});

describe('degree days for one day', () => {
  test('corn, as North Dakota State University works its examples', () => {
    assert.equal(gddDay(80, 56, CROPS.corn), 18);
    assert.equal(gddDay(66, 38, CROPS.corn), 8, 'a low under 50 counts as 50');
    assert.equal(gddDay(94, 73, CROPS.corn), 29.5, 'a high over 86 counts as 86');
    assert.equal(gddDay(90, 40, CROPS.corn), 18, 'both at once');
    assert.equal(gddDay(45, 30, CROPS.corn), 0, 'a cold day adds nothing, and takes nothing away');
  });
  test('other crops have their own base, and some have no cap', () => {
    assert.equal(gddDay(75, 50, CROPS.sunflower), 18.5); assert.equal(gddDay(66, 34, CROPS.sunflower), 11);
    assert.equal(gddDay(100, 60, CROPS.canola), 39);
    assert.equal(gddDay(90, 30, CROPS.sugarbeet), 26);
    assert.deepEqual([CROPS.soybean.base_f, CROPS.soybean.cap_f], [50, 86]);
  });
  test('wheat and barley hold the high at 70 °F until the crop is under way, then at 95 °F', () => {
    assert.equal(gddDay(80, 50, CROPS.wheat, 0), 28); assert.equal(gddDay(80, 50, CROPS.wheat, 394), 28);
    assert.equal(gddDay(80, 50, CROPS.wheat, 395), 33); assert.equal(gddDay(100, 60, CROPS.wheat, 400), 45.5);
    assert.equal(gddDay(80, 50, CROPS.barley, 384), 33);
  });
});

describe('dates', () => {
  test('the season is the latest one to have started', () => {
    assert.equal(seasonStart('2026-03-10', '04-01'), '2025-04-01'); assert.equal(seasonStart('2026-04-01', '04-01'), '2026-04-01');
    assert.equal(seasonStart('2026-02-01', '10-01'), '2025-10-01'); assert.equal(seasonStart('2026-12-31', '01-01'), '2026-01-01');
  });
  test('a season start must be a day that exists every year', () => {
    assert.deepEqual(['04-01', '12-31', '02-28'].map(validStart), [true, true, true]);
    assert.deepEqual(['02-29', '02-30', '13-01', '00-10', 'Apr 1', '4-1', '', null, 401].map(validStart), Array(9).fill(false));
  });
  test('today is the day at the farm, by the sun', () => {
    const t = Date.parse('2026-06-01T03:00:00Z');
    assert.deepEqual([localDate(t, -93.62), localDate(t, 0), localDate(t, 151.2)], ['2026-05-31', '2026-06-01', '2026-06-01']);
  });
  test('the same day in an earlier year; Feb 29 becomes Feb 28', () => {
    assert.deepEqual([yearsBefore('2026-07-10', 3), yearsBefore('2024-02-29', 1), yearsBefore('2024-02-29', 4)], ['2023-07-10', '2023-02-28', '2020-02-29']);
  });
});

describe('the season so far', () => {
  test('adds up from the start of the season to the latest day we have', () => {
    const r = sum(make('2014-01-01', LAST));
    assert.deepEqual(r.season, { start: '2026-04-01', through: LAST, days: 101, missing_days: 0 });
    assert.deepEqual([r.as_of, r.gdd.total, r.rain.total_in], [LAST, 2020, 0]);
    assert.deepEqual([r.compared_years, r.gdd.usual, r.rain.usual_in], [10, 2020, 0]);
  });
  test('rain is the total; only a quarter inch or more in a day ends a dry spell', () => {
    const r = sum(make('2014-01-01', LAST, on({ '2026-05-01': { rain: 1 }, '2026-06-20': { rain: 1 }, '2026-07-05': { rain: 0.1 } })));
    assert.equal(r.rain.total_in, 2.1);
    assert.deepEqual([r.dry.days, r.dry.last_rain, r.dry.exact], [20, '2026-06-20', true]);
    const edge = sum(make('2014-01-01', LAST, on({ '2026-07-08': { rain: RAIN_DAY_IN } })));
    assert.deepEqual([edge.dry.days, edge.dry.last_rain], [2, '2026-07-08']);
    assert.equal(sum(make('2014-01-01', LAST, on({ [LAST]: { rain: 0.5 } }))).dry.days, 0, 'rain on the latest day');
  });
  test('"usual" is the same dates in the ten years before, averaged', () => {
    const wetMays = (d) => (d.slice(5) === '05-10' && d < '2026' ? { rain: Number(d.slice(0, 4)) % 2 ? 1 : 0.5 } : d >= '2026-04-01' ? { high: 90, low: 70 } : {});
    const r = sum(make('2014-01-01', LAST, wetMays));
    assert.deepEqual([r.rain.total_in, r.rain.usual_in], [0, 0.75]);
    assert.deepEqual([r.gdd.total, r.gdd.usual], [2828, 2020]);
    assert.deepEqual([r.dry.usual_days, r.dry.years], [61, 10], 'May 10 to July 10, each year');
    assert.equal(sum(make('2014-01-01', LAST, (d) => (d === '2019-03-31' || d === '2019-07-11' ? { rain: 9 } : {}))).rain.usual_in, 0, 'days outside the dates are not counted');
  });
  test('a day we do not have is left out of this season and of every year it is compared with', () => {
    const r = sum(make('2014-01-01', LAST, (d) => (d === '2026-05-15' ? null : d.slice(5) === '05-15' ? { rain: 3 } : {})));
    assert.deepEqual(r.season, { start: '2026-04-01', through: LAST, days: 100, missing_days: 1 });
    assert.deepEqual([r.gdd.total, r.gdd.usual, r.rain.usual_in], [2000, 2000, 0]);
  });
  test('a missing temperature or rain figure makes the day missing; it is never read as zero', () => {
    const s = make('2014-01-01', LAST);
    s.tmax_c[dayNum('2026-06-01') - dayNum(s.from)] = null; s.rain_mm[dayNum('2026-06-02') - dayNum(s.from)] = null;
    const r = sum(s);
    assert.deepEqual([r.season.missing_days, r.gdd.total], [2, 1980]);
  });
  test('an earlier year with a hole in it is not used, and the answer says how many were', () => {
    const r = sum(make('2014-01-01', LAST, (d) => (d === '2021-06-01' ? null : {})));
    assert.deepEqual([r.compared_years, r.gdd.usual], [9, 2020]);
  });
  test('with too few earlier years there is no "usual", only this season', () => {
    const r = sum(make('2022-01-01', LAST));
    assert.deepEqual([r.compared_years, r.gdd.total, r.gdd.usual, r.rain.usual_in, r.dry.usual_days], [4, 2020, null, null, null]);
  });
  test('a season with too many days missing is not added up', () => {
    const r = sum(make('2014-01-01', LAST, (d) => (d >= '2026-05-01' && d <= '2026-05-20' ? null : {})));
    assert.deepEqual(r.season, { start: '2026-04-01', through: LAST, days: 81, missing_days: 20 });
    assert.deepEqual([r.rain, r.gdd, r.compared_years], [{ total_in: null, usual_in: null }, { total: null, usual: null }, 0]);
  });
  test('a season that has just begun has no numbers yet, but the dry spell is still known', () => {
    const r = summarize(make('2014-01-01', '2026-03-31', on({ '2026-03-20': { rain: 0.4 } })), { today: '2026-04-02', ...DEFAULTS });
    assert.deepEqual(r.season, { start: '2026-04-01', through: null, days: 0, missing_days: 0 });
    assert.deepEqual([r.as_of, r.rain.total_in, r.gdd.total, r.dry.days], ['2026-03-31', null, null, 11]);
  });
  test('nothing stored, or nothing but gaps: every number is missing, none is zero', () => {
    for (const s of [null, { from: '2026-01-01', tmax_c: [], tmin_c: [], rain_mm: [] }, make('2026-01-01', LAST, () => null)]) {
      const r = sum(s);
      assert.deepEqual([r.as_of, r.season.through, r.rain.total_in, r.rain.usual_in, r.gdd.total, r.gdd.usual, r.dry], [null, null, null, null, null, null, null]);
    }
  });
  test('a season can run over New Year', () => {
    const r = summarize(make('2013-01-01', '2026-02-10', (d) => (d.slice(5) === '12-25' ? { rain: 1 } : {})), { today: '2026-02-12', season_start: '10-01', crop: 'corn' });
    assert.deepEqual(r.season, { start: '2025-10-01', through: '2026-02-10', days: 133, missing_days: 0 });
    assert.deepEqual([r.rain.total_in, r.rain.usual_in, r.compared_years, r.dry.days, r.dry.usual_days], [1, 1, 10, 47, 47]);
  });
  test('Feb 29: earlier years stop at Feb 28 unless they have one too', () => {
    const r = summarize(make('2013-01-01', '2024-02-29'), { today: '2024-03-02', season_start: '01-01', crop: 'corn' });
    assert.deepEqual([r.season.days, r.gdd.total, r.gdd.usual], [60, 1200, 1184]);   // eight years of 59 days, two of 60
  });
  test('the chosen crop decides how the degrees are counted', () => {
    const s = make('2014-01-01', LAST);
    assert.equal(sum(s, { crop: 'canola' }).gdd.total, 101 * 29);
    assert.equal(sum(s, { crop: 'sunflower' }).gdd.total, 101 * 26);
    // Wheat: 33 a day while the high is held at 70 °F (12 days reach 396), then 38 a day.
    assert.equal(sum(s, { crop: 'wheat' }).gdd.total, 12 * 33 + 89 * 38);
  });
});

describe('days since a real rain', () => {
  const s = make('2026-01-01', LAST, (d) => (d === '2026-07-06' ? null : d === '2026-06-01' ? { rain: 2 } : {}));
  test('a gap in the record means "at least", never a guess', () => {
    assert.deepEqual(drySpell(s, dayNum(LAST)), { days: 4, last_rain: null, exact: false });
    assert.deepEqual(drySpell(s, dayNum('2026-07-05')), { days: 34, last_rain: '2026-06-01', exact: true });
  });
  test('running out of record is the same', () => {
    assert.deepEqual(drySpell(s, dayNum('2026-05-31')), { days: 151, last_rain: null, exact: false });
  });
});

describe('keeping the stored days', () => {
  const old = make('2026-01-01', '2026-01-05', on({ '2026-01-04': { rain: 1 }, '2026-01-05': null }));
  test('newer figures replace older ones and add the days since', () => {
    const m = merge(old, make('2026-01-04', '2026-01-07', on({ '2026-01-04': { rain: 2 }, '2026-01-07': null })));
    assert.equal(m.from, '2026-01-01'); assert.equal(m.rain_mm.length, 7);
    assert.deepEqual(m.rain_mm.map((v) => (v === null ? null : Number((v / 25.4).toFixed(2)))), [0, 0, 0, 2, 0, 0, null]);
  });
  test('a day the source knew before and does not know now is kept', () => {
    const m = merge(old, make('2026-01-03', '2026-01-05', () => null));
    assert.deepEqual(m, old);
  });
  test('days older than twelve years back from January are dropped; a shorter series is left alone', () => {
    const t = trim(make('2013-12-30', '2026-01-02', on({ '2014-01-01': { rain: 1 } })), '2026-01-02');
    assert.equal(t.from, '2014-01-01'); assert.equal(t.rain_mm.length, dayNum('2026-01-02') - dayNum('2014-01-01') + 1);
    assert.equal(t.rain_mm[0], 25.4);
    const s = make('2020-01-01', '2020-01-03');
    assert.equal(trim(s, '2026-01-02'), s);
  });
  test('nothing stored: the new stretch is the series; a stretch that does not touch leaves a gap, not zeros', () => {
    const fresh = make('2026-02-01', '2026-02-02');
    assert.equal(merge(null, fresh), fresh);
    const m = merge(make('2026-01-01', '2026-01-02'), make('2026-01-05', '2026-01-05'));
    assert.deepEqual(m.rain_mm, [0, 0, null, null, 0]);
  });
});

describe('what to ask the source for', () => {
  test('everything the first time: twelve years back from January', () => {
    assert.equal(askFrom(null, TODAY), '2014-01-01'); assert.equal(askFrom(make('2014-01-01', LAST, () => null), TODAY), '2014-01-01');
  });
  test('afterwards only the months it may still revise', () => {
    assert.equal(askFrom(make('2014-01-01', LAST), TODAY), dayStr(dayNum(LAST) - 120));
    assert.equal(askFrom(make('2014-01-01', '2026-12-30'), '2027-01-02'), '2026-09-01', 'a new year does not start over');
  });
  test('all of it again when what is stored does not go back far enough', () => {
    assert.equal(askFrom(make('2020-01-01', LAST), TODAY), '2014-01-01');
    assert.equal(askFrom(make('2026-07-01', LAST), TODAY), '2014-01-01');
  });
});

describe('reading the source', () => {
  const body = (over = {}) => ({
    header: { fill_value: -999, time_standard: 'LST', ...over.header },
    parameters: { T2M_MAX: { units: 'C' }, T2M_MIN: { units: 'C' }, PRECTOTCORR: { units: 'mm/day' }, ...over.parameters },
    properties: { parameter: {
      T2M_MAX: { 20260101: 10.5, 20260102: 12, 20260103: -999 }, T2M_MIN: { 20260101: -2, 20260102: 1.25, 20260103: -999 },
      PRECTOTCORR: { 20260101: 0, 20260102: 6.35, 20260103: -999 }, ...over.parameter } },
  });
  test('days come out in order, and the source\'s "no value" is null', () => {
    assert.deepEqual(toSeries(body(), '2026-01-01', '2026-01-04'),
      { from: '2026-01-01', tmax_c: [10.5, 12, null, null], tmin_c: [-2, 1.25, null, null], rain_mm: [0, 6.35, null, null] });
  });
  test('a change of units or of how days are counted is a failure, not a heat wave', () => {
    assert.throws(() => toSeries(body({ parameters: { T2M_MAX: { units: 'F' } } }), '2026-01-01', '2026-01-03'), /T2M_MAX is in F/);
    assert.throws(() => toSeries(body({ parameters: { PRECTOTCORR: { units: 'inches' } } }), '2026-01-01', '2026-01-03'), /PRECTOTCORR/);
    assert.throws(() => toSeries(body({ header: { time_standard: 'UTC' } }), '2026-01-01', '2026-01-03'), /UTC/);
  });
  test('values that cannot be weather are dropped; an answer with no days at all is a failure', () => {
    const odd = toSeries(body({ parameter: { T2M_MAX: { 20260101: 99, 20260102: 12 }, T2M_MIN: { 20260101: '-2', 20260102: 1.25 }, PRECTOTCORR: { 20260101: -1, 20260102: 6.35 } } }), '2026-01-01', '2026-01-02');
    assert.deepEqual(odd, { from: '2026-01-01', tmax_c: [null, 12], tmin_c: [null, 1.25], rain_mm: [null, 6.35] });
    assert.throws(() => toSeries(body(), '2026-01-03', '2026-01-04'), /no days/);
    assert.throws(() => toSeries({}, '2026-01-01', '2026-01-02'), /not understood/);
  });
});

describe('saying how far the numbers reach', () => {
  test('the dry spell counts to the latest day we have, and the days after it are counted as not in yet', () => {
    const r = sum(make('2014-01-01', LAST, on({ [LAST]: { rain: 0.5 } })));
    assert.deepEqual([r.today, r.as_of, r.behind_days, r.dry.days, r.dry.last_rain], [TODAY, LAST, 2, 0, LAST]);
    const late = sum(make('2014-01-01', '2026-06-12'));
    assert.deepEqual([late.as_of, late.behind_days], ['2026-06-12', 30]);
    assert.deepEqual([sum(null).behind_days, sum(null).years_back], [null, 10]);
  });
  const base = { located: true, updating: true, stored: true, fetchedAgoH: 1, behindDays: 2 };
  test('a source that answers but has nothing new for days is "behind", not "ok"', () => {
    assert.equal(statusOf(base), 'ok');
    assert.equal(statusOf({ ...base, behindDays: BEHIND_DAYS }), 'ok');
    assert.equal(statusOf({ ...base, behindDays: BEHIND_DAYS + 1 }), 'behind');
    assert.equal(statusOf({ ...base, behindDays: null }), 'ok');
  });
  test('no answer for two days is "stale", which says more than "behind"', () => {
    assert.equal(statusOf({ ...base, fetchedAgoH: STALE_H }), 'ok');
    assert.equal(statusOf({ ...base, fetchedAgoH: STALE_H + 1, behindDays: 30 }), 'stale');
    assert.equal(statusOf({ ...base, fetchedAgoH: null }), 'stale', 'a time we do not know is not called fresh');
  });
  test('no outline, paused and nothing stored come first, in that order', () => {
    assert.equal(statusOf({ ...base, located: false, updating: false, stored: false }), 'no_location');
    assert.equal(statusOf({ ...base, updating: false, stored: false, behindDays: 30 }), 'paused');
    assert.equal(statusOf({ ...base, stored: false, fetchedAgoH: null, behindDays: null }), 'unavailable');
  });
});
