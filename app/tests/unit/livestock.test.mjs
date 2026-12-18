// The rules of the livestock feature: the heat index, its levels, hot spells, who is
// told when, and the pasture trend. No database and no clock.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  GAP_H, LEAD_H, SPECIES, daily, describe as words, findSpell, follow, forecastSlots, heatView, isClear, isSpecies,
  pastureTrend, thi, unknownHours,
} from '../../api/v1/farm/features/livestock/rules.mjs';

const H = 3_600_000; const tz = 'America/Chicago';
const T0 = Date.parse('2026-07-13T17:00:00Z');   // noon on Monday in Iowa
const C = (f) => (f - 32) * 5 / 9;
// At 100% humidity the index equals the temperature in °F, which makes exact values easy.
const index = (v) => ({ temp_c: C(v), rh: 100 });
// f(i) gives the index for hour i from T0, null for "no humidity", undefined for a mild 60.
const make = (f = () => undefined, n = 168, from = T0) => Array.from({ length: n }, (_, i) => {
  const v = f(i);
  return { t: new Date(from + i * H).toISOString(), ...(v === null ? { temp_c: 30, rh: null } : index(v ?? 60)) };
});
const between = (a, b, v) => (i) => (i >= a && i < b ? v : undefined);
const slots = (f, species = 'beef', now = T0) => forecastSlots(make(f), species, now);
const spell = (f, species = 'beef', now = T0) => findSpell(slots(f, species, now), now);

describe('the temperature-humidity index', () => {
  test('matches the published chart', () => {
    // Livestock Weather Hazard Guide: 90 °F at 50% is 81, 85 °F at 50% is 78; saturated air reads as its temperature.
    assert.equal(Math.round(thi(C(90), 50)), 81);
    assert.equal(Math.round(thi(C(85), 50)), 78);
    assert.equal(Math.round(thi(C(80), 100)), 80);
  });
  test('agrees with the Celsius form Mader and others print, to a third of a point', () => {
    for (const t of [20, 25, 28.9, 32, 38, 43]) for (const rh of [10, 35, 60.2, 85, 100]) {
      const theirs = 0.8 * t + (rh / 100) * (t - 14.3) + 46.4;
      assert.ok(Math.abs(thi(t, rh) - theirs) < 0.3, `${t} °C at ${rh}%: ${thi(t, rh)} against ${theirs}`);
    }
    // Their own example: 28.9 °C at 60.2% is about 78.
    assert.equal(Math.round(thi(28.9, 60.2)), 78);
  });
  test('has no value without both numbers', () => {
    for (const [t, rh] of [[null, 50], [30, null], [undefined, 50], [30, undefined], ['30', 50], [NaN, 50], [30, Infinity]]) assert.equal(thi(t, rh), null);
  });
});

describe('the published levels', () => {
  const level = (species, v) => {
    const [s] = forecastSlots(make(() => v, 1), species, T0);
    return s.rank ? SPECIES[species].levels[s.rank - 1].name : null;
  };
  test('beef cattle: the Livestock Weather Safety Index', () => {
    assert.deepEqual([74, 75, 78, 79, 83, 84, 95].map((v) => level('beef', v)), [null, 'Alert', 'Alert', 'Danger', 'Danger', 'Emergency', 'Emergency']);
  });
  test('dairy cows in milk', () => {
    assert.deepEqual([67, 68, 71, 72, 79, 80, 89, 90].map((v) => level('dairy', v)),
      [null, 'Stress threshold', 'Stress threshold', 'Mild to moderate', 'Mild to moderate', 'Moderate to severe', 'Moderate to severe', 'Severe']);
  });
  test('sheep and goats', () => {
    for (const s of ['sheep', 'goats']) assert.deepEqual([81, 82, 83, 84, 85, 86].map((v) => level(s, v)), [null, 'Moderate', 'Moderate', 'Severe', 'Severe', 'Extreme']);
  });
  test('the index is rounded to a whole number first, as the levels are published', () => {
    const at = (v) => forecastSlots([{ t: new Date(T0).toISOString(), ...index(v) }], 'beef', T0)[0];
    assert.deepEqual([at(74.4).rank, at(74.6).rank, at(78.5).thi, at(78.5).rank], [0, 1, 79, 2]);
  });
  test('only the animals with a published level can be chosen', () => {
    assert.deepEqual(Object.keys(SPECIES), ['beef', 'dairy', 'sheep', 'goats']);
    assert.deepEqual(['beef', 'pigs', '__proto__', 'toString', null, 5].map(isSpecies), [true, false, false, false, false, false]);
    for (const s of Object.values(SPECIES)) assert.ok(s.levels.every((l, i) => i === 0 || l.from > s.levels[i - 1].from), s.name);
  });
});

describe('the forecast, hour by hour', () => {
  test('starts at the hour we are in and leaves the past out', () => {
    const s = forecastSlots(make(), 'beef', T0 + 2.5 * H);
    assert.deepEqual([s[0].at, s.length], [T0 + 2 * H, 166]);
  });
  test('an hour without humidity, and an hour the forecast leaves out, have no index', () => {
    const hours = make((i) => (i === 3 ? null : undefined)).filter((_, i) => i !== 5);
    const s = forecastSlots(hours, 'beef', T0);
    assert.deepEqual([s.length, s[3].thi, s[3].rank, s[5].thi, s[5].rank, s[4].thi], [168, null, null, null, null, 60]);
  });
  test('no forecast gives no hours', () => {
    assert.deepEqual([forecastSlots([], 'beef', T0), forecastSlots(null, 'beef', T0), forecastSlots([{ t: 'never' }], 'beef', T0)], [[], [], []]);
  });
});

describe('hot spells', () => {
  test('an ordinary week has none', () => { for (const s of Object.keys(SPECIES)) assert.equal(spell(undefined, s), null, s); });
  test('a hot afternoon tomorrow', () => {
    const e = spell((i) => (i === 28 ? 82 : between(26, 32, 80)(i)));
    assert.deepEqual(e, { start: T0 + 26 * H, end: T0 + 32 * H, hours: 6, rank: 2, top_start: T0 + 26 * H, top_end: T0 + 32 * H, peak: 82, peak_at: T0 + 28 * H });
    const w = words(e, 'beef', tz);
    assert.equal(w.title, 'Heat stress forecast for beef cattle: Danger, Tue, Jul 14');
    assert.equal(w.severity, 'high');
    assert.match(w.summary, /reach 82 around 4.PM on Tue, Jul 14\. For beef cattle that is the Danger level, which starts at 79\. It is at 75 or above for about 6 hours, on Tue, Jul 14\./);
    assert.match(w.summary, /in the shade/);
  });
  test('the first level is not marked serious, and one hour is "1 hour"', () => {
    const w = words(spell(between(27, 28, 76)), 'beef', tz);
    assert.equal(w.severity, 'medium'); assert.match(w.title, /: Alert, Tue, Jul 14$/); assert.match(w.summary, /about 1 hour, on/);
  });
  test('hot afternoons on days in a row are one spell; one four days later is not part of it', () => {
    const e = spell((i) => ((i >= 2 && i < 6) || (i >= 26 && i < 30) || (i >= 122 && i < 126) ? 77 : undefined));
    assert.deepEqual([e.start, e.end, e.hours], [T0 + 2 * H, T0 + 30 * H, 8]);
    assert.match(words(e, 'beef', tz).title, /Mon, Jul 13 to Tue, Jul 14$/);
    assert.match(words(e, 'beef', tz).summary, /between Mon, Jul 13 and Tue, Jul 14/);
  });
  test('more than three days ahead is too far to warn about yet', () => {
    assert.equal(spell(between(LEAD_H + 1, LEAD_H + 6, 90)), null);
    assert.ok(spell(between(LEAD_H, LEAD_H + 6, 90)));
  });
  test('the level is the worst of the next three days, not of the days after', () => {
    // Alert each afternoon for six days; Emergency only on the fifth.
    const e = spell((i) => (i >= 98 && i < 102 ? 86 : i % 24 >= 2 && i % 24 < 6 && i < 144 ? 76 : undefined));
    assert.deepEqual([e.rank, e.peak, e.hours, e.end], [1, 76, 24, T0 + 126 * H]);
  });
  test('a milder spell now and a worse one two days later: told at the worse level from the start', () => {
    // Alert in hours 2-5, cool, then Emergency in hours 50-54: more than a day apart, both within three days.
    const e = spell((i) => (i >= 2 && i < 6 ? 76 : i >= 50 && i < 55 ? 90 : undefined));
    assert.deepEqual([e.rank, e.peak, e.peak_at, e.start, e.end, e.hours, e.top_start, e.top_end],
      [3, 90, T0 + 50 * H, T0 + 2 * H, T0 + 55 * H, 9, T0 + 50 * H, T0 + 55 * H]);
    assert.match(words(e, 'beef', tz).title, /: Emergency, Mon, Jul 13 to Wed, Jul 15$/);
    const v = heatView('beef', { tz, issued_at: null, hours: make((i) => (i >= 2 && i < 6 ? 76 : i >= 50 && i < 55 ? 90 : undefined)) }, T0);
    assert.deepEqual([v.next.level, v.next.serious], ['Emergency', true]);
  });
  test('heat beyond three days still is not chained in by a cool gap', () => {
    const e = spell((i) => (i >= 2 && i < 6 ? 76 : i >= 100 && i < 105 ? 90 : undefined));
    assert.deepEqual([e.rank, e.end], [1, T0 + 6 * H]);
  });
  test('the stretch at the worst level is its own run inside the spell', () => {
    // Alert from now for two days, Danger for three hours tomorrow.
    const e = spell((i) => (i >= 26 && i < 29 ? 80 : i < 48 ? 76 : undefined));
    assert.deepEqual([e.rank, e.start, e.end, e.top_start, e.top_end], [2, T0, T0 + 48 * H, T0 + 26 * H, T0 + 29 * H]);
  });
  test('an hour with no humidity cannot start a spell, and does not hide one', () => {
    assert.equal(spell((i) => (i >= 26 && i < 30 ? null : undefined)), null);
    assert.equal(spell((i) => (i === 27 ? null : between(26, 30, 80)(i))).hours, 3);
  });
  test('how much of the next three days is unknown', () => {
    assert.equal(unknownHours(slots(), T0), 0);
    assert.equal(unknownHours(slots((i) => (i >= 26 && i < 30 ? null : undefined)), T0), 4);
    assert.equal(unknownHours(forecastSlots(make(undefined, 24), 'beef', T0), T0), LEAD_H + 1 - 24);
    assert.equal(unknownHours([], T0), LEAD_H + 1);
  });
});

describe('calling a warning off', () => {
  const until = T0 + 32 * H;
  test('a forecast that is known and clearly below the first level is clear', () => assert.equal(isClear(slots(), 'beef', until), true));
  test('one hour with no index in that time is not', () => assert.equal(isClear(slots((i) => (i === 40 ? null : undefined)), 'beef', until), false));
  test('an hour left out of the forecast is not', () => {
    assert.equal(isClear(forecastSlots(make().filter((_, i) => i !== 40), 'beef', T0), 'beef', until), false);
  });
  test('one point under the level is not clearly below it', () => {
    assert.equal(isClear(slots(between(26, 32, 74)), 'beef', until), false);
    assert.equal(isClear(slots(between(26, 32, 73)), 'beef', until), true);
  });
  test('a forecast that stops before the spell was to end is not', () => {
    assert.equal(isClear(forecastSlots(make(undefined, 20), 'beef', T0), 'beef', until), false);
    assert.equal(isClear([], 'beef', until), false);
  });
  test('a forecast that stops less than a day after the spell is not clear: the hours after it are unknown', () => {
    // until = hour 32; the forecast runs to hour 42 only, all cool.
    assert.equal(isClear(forecastSlots(make(undefined, 43), 'beef', T0), 'beef', until), false);
    assert.equal(isClear(forecastSlots(make(undefined, 32 + GAP_H - 1), 'beef', T0), 'beef', until), false);
    assert.equal(isClear(forecastSlots(make(undefined, 32 + GAP_H), 'beef', T0), 'beef', until), true);
  });
  test('what happens more than a day after the spell does not matter', () => {
    assert.equal(isClear(slots((i) => (i === 32 + GAP_H ? null : undefined)), 'beef', until), true);
  });
});

describe('who is told, and when', () => {
  const at = (h) => T0 + h * H;
  // A spell in hours from T0: the whole of it, and the stretch at its worst level.
  const S = (rank, start, end, topStart = start, topEnd = end) => ({ rank, start: at(start), end: at(end), top_start: at(topStart), top_end: at(topEnd), hours: end - start, peak: 80, peak_at: at(topStart) });
  const told = (rank, start, until, topUntil = until) => ({ rank, start: at(start), until: at(until), top_until: at(topUntil) });

  test('nothing forecast, nothing told', () => assert.deepEqual(follow(null, null, { now: T0 }), { told: null }));
  test('a new spell is told once', () => {
    const e = S(1, 26, 32);
    const first = follow(null, e, { now: T0 });
    assert.deepEqual(first, { told: told(1, 26, 32), raise: e });
    assert.deepEqual(follow(first.told, e, { now: at(1) }), { told: first.told });
  });
  test('it follows the forecast without telling anyone again', () => {
    const r = follow(told(1, 26, 32), S(1, 25, 56), { now: at(3) });
    assert.deepEqual(r, { told: told(1, 25, 56) });
  });
  test('a worse level in the same spell is told, and the milder alert is withdrawn', () => {
    const e = S(3, 26, 56, 50, 53);
    const r = follow(told(1, 26, 32), e, { now: at(3) });
    assert.deepEqual(r, { told: told(3, 26, 56, 53), close: 'forecast_changed', raise: e });
  });
  test('the same level again after more than a day below it is told again', () => {
    // Danger ended at hour 31. Now Danger is forecast from hour 60 on; the spell itself never broke.
    const quiet = follow(told(2, 2, 40, 31), S(2, 33, 80, 54, 58), { now: at(33) });
    assert.equal(quiet.raise, undefined, 'within a day: the same stretch');
    const e = S(2, 33, 80, 60, 64);
    assert.deepEqual(follow(told(2, 2, 40, 31), e, { now: at(33) }), { told: told(2, 2, 80, 64), close: 'forecast_changed', raise: e });
  });
  test('a forecast that moves the worst stretch earlier and back again is told once', () => {
    const start = told(2, 2, 90, 80);
    const earlier = follow(start, S(2, 2, 90, 20, 26), { now: at(3) });
    assert.deepEqual(earlier, { told: start });
    assert.deepEqual(follow(earlier.told, S(2, 3, 90, 70, 80), { now: at(4) }), { told: start });
  });
  test('a milder forecast does not take the level back until the worse stretch is a day behind us', () => {
    const before = follow(told(3, 2, 40, 30), S(1, 20, 60), { now: at(20) });
    assert.deepEqual(before, { told: told(3, 2, 60, 30) });
    const after = follow(before.told, S(1, 55, 90), { now: at(55) });
    assert.deepEqual(after, { told: told(1, 2, 90, 90) });
    const again = follow(after.told, S(3, 60, 90, 70, 74), { now: at(60) });
    assert.equal(again.close, 'forecast_changed'); assert.equal(again.raise.rank, 3);
  });
  test('a forecast that clearly changed before the heat began withdraws the warning', () => {
    assert.deepEqual(follow(told(1, 26, 32), null, { now: at(3), clear: true }), { told: null, close: 'forecast_changed' });
  });
  test('once it has begun, clear weather ahead means it is over', () => {
    assert.deepEqual(follow(told(1, 26, 32), null, { now: at(33), clear: true }), { told: null, close: 'passed' });
  });
  test('missing hours never call it off; a day after its end it is over whatever the forecast says', () => {
    assert.deepEqual(follow(told(1, 26, 32), null, { now: at(3), clear: false }), { told: told(1, 26, 32) });
    assert.deepEqual(follow(told(1, 26, 32), null, { now: at(32 + GAP_H), clear: false }), { told: told(1, 26, 32) });
    assert.deepEqual(follow(told(1, 26, 32), null, { now: at(33 + GAP_H), clear: false }), { told: null, close: 'passed' });
  });
  test('a spell more than a day later is a new one, once the old one is known to be over', () => {
    const e = S(1, 70, 76);
    assert.deepEqual(follow(told(1, 2, 8), e, { now: at(9), clear: true }), { told: told(1, 70, 76), close: 'passed', raise: e });
    assert.deepEqual(follow(told(1, 2, 8), e, { now: at(40), clear: false }), { told: told(1, 70, 76), close: 'passed', raise: e });
  });
  test('while the old one is not known to be over, a later spell waits its turn, unless it is worse', () => {
    assert.deepEqual(follow(told(1, 2, 8), S(1, 70, 76), { now: at(9), clear: false }), { told: told(1, 2, 8) });
    const worse = S(2, 70, 76);
    assert.deepEqual(follow(told(1, 2, 8), worse, { now: at(9), clear: false }), { told: told(2, 70, 76), close: 'forecast_changed', raise: worse });
  });
  test('heat that arrives earlier than told is the same spell', () => {
    assert.deepEqual(follow(told(1, 26, 32), S(1, 20, 32), { now: at(3) }), { told: told(1, 20, 32) });
  });
});

describe('the days on the page', () => {
  test('the day the clocks spring forward has 23 hours, and a full forecast misses none', () => {
    const from = Date.parse('2027-03-13T06:00:00Z');   // midnight in Chicago, the day before
    const d = daily(forecastSlots(make(undefined, 96, from), 'beef', from), 'beef', tz);
    const spring = d.find((x) => x.date === '2027-03-14');
    assert.deepEqual([spring.missing_hours, /no forecast/.test(spring.text)], [0, false]);
    assert.ok(d.slice(0, 3).every((x) => x.missing_hours === 0), JSON.stringify(d.map((x) => x.missing_hours)));
  });
  test('the day the clocks fall back has 25 hours, and the 25th is counted', () => {
    const from = Date.parse('2026-10-31T05:00:00Z');   // midnight in Chicago, the day before
    const full = daily(forecastSlots(make(undefined, 96, from), 'beef', from), 'beef', tz).find((x) => x.date === '2026-11-01');
    assert.equal(full.missing_hours, 0);
    const short = daily(forecastSlots(make((i) => (i === 30 ? null : undefined), 96, from), 'beef', from), 'beef', tz).find((x) => x.date === '2026-11-01');
    assert.equal(short.missing_hours, 1);
  });
  test('each day has its worst hour in words', () => {
    const d = daily(slots((i) => (i === 28 ? 82 : between(26, 32, 80)(i))), 'beef', tz);
    assert.equal(d.length, 7);
    assert.deepEqual(d[0], { date: '2026-07-13', level: null, serious: false, peak: 60, peak_at: new Date(T0).toISOString(), hot_hours: 0, missing_hours: 0,
      text: d[0].text });
    assert.match(d[0].text, /^The index peaks at 60 around 12.PM\. The first level starts at 75\.$/);
    assert.deepEqual([d[1].date, d[1].level, d[1].serious, d[1].peak, d[1].peak_at, d[1].hot_hours, d[1].missing_hours],
      ['2026-07-14', 'Danger', true, 82, new Date(T0 + 28 * H).toISOString(), 6, 0]);
    assert.match(d[1].text, /^The index peaks at 82 around 4.PM\. 6 hours at 75 or above\.$/);
  });
  test('a day with hours missing says so, and is never called below the level without saying it', () => {
    const d = daily(slots((i) => (i >= 24 && i < 30 ? null : between(30, 32, 80)(i))), 'beef', tz);
    assert.deepEqual([d[1].level, d[1].missing_hours, d[1].hot_hours], ['Danger', 6, 2]);
    assert.match(d[1].text, /2 hours at 75 or above\. 6 hours of this day have no forecast, so it may be worse\.$/);
    const mild = daily(slots((i) => (i === 30 ? null : undefined)), 'beef', tz)[1];
    assert.deepEqual([mild.level, mild.missing_hours], [null, 1]);
    assert.match(mild.text, /The first level starts at 75\. 1 hour of this day has no forecast\.$/);
  });
  test('a day with nothing known is not known, not safe', () => {
    const d = daily(slots((i) => (i >= 12 && i < 36 ? null : undefined)), 'beef', tz)[1];
    assert.deepEqual(d, { date: '2026-07-14', level: null, serious: false, peak: null, peak_at: null, hot_hours: null, missing_hours: 24, text: 'No forecast for this day.' });
  });
  test('a last day the forecast only touches is left out; one it nearly covers counts the rest as missing', () => {
    assert.equal(daily(forecastSlots(make(undefined, 12 + 24 + 6), 'beef', T0), 'beef', tz).length, 2);
    const d = daily(forecastSlots(make(undefined, 12 + 24 + 21), 'beef', T0), 'beef', tz);
    assert.deepEqual([d.length, d[2].missing_hours], [3, 3]);
  });
});

describe('the dairy levels are said to be daily levels used hour by hour', () => {
  test('in the alert, and in the choices the page shows', () => {
    const e = spell(between(26, 32, 70), 'dairy');
    const w = words(e, 'dairy', tz);
    assert.match(w.summary, /For dairy cows in milk that is the Stress threshold level, which starts at 68\./);
    assert.match(w.summary, /whole day's average index .* applied to single forecast hours, so they will warn earlier/);
    assert.doesNotMatch(words(spell(between(26, 32, 80)), 'beef', tz).summary, /whole day/);
    const v = heatView('dairy', null, T0);
    assert.match(v.choices.find((c) => c.key === 'dairy').caveat, /single forecast hours/);
    assert.equal(v.choices.find((c) => c.key === 'beef').caveat, null);
  });
});

describe('what the heat panel is given', () => {
  const forecast = (f, n) => ({ tz, issued_at: new Date(T0).toISOString(), hours: make(f, n) });
  test('no animals chosen: the choices, and nothing about heat', () => {
    for (const s of [null, undefined, 'pigs', 'constructor']) {
      const v = heatView(s, forecast(between(26, 32, 90)), T0);
      assert.deepEqual([v.species, v.status, v.days, v.next], [null, 'choose', [], null], String(s));
      assert.deepEqual(v.choices.map((c) => c.key), ['beef', 'dairy', 'sheep', 'goats']);
      assert.deepEqual(v.choices[0].levels, [{ name: 'Alert', from: 75 }, { name: 'Danger', from: 79 }, { name: 'Emergency', from: 84 }]);
    }
  });
  test('no forecast, or one with no usable hour, is said to be missing', () => {
    for (const f of [null, { tz, hours: [] }, { tz: null, hours: make() }, forecast(() => null)]) {
      const v = heatView('beef', f, T0);
      assert.deepEqual([v.status, v.days, v.next, v.unknown_hours], ['no_forecast', [], null, null]);
    }
  });
  test('a forecast: the days, and what the next three days hold', () => {
    const mild = heatView('sheep', forecast(between(26, 32, 80)), T0);
    assert.deepEqual([mild.status, mild.days.length, mild.next, mild.unknown_hours, mild.lead_days, mild.tz], ['ok', 7, null, 0, 3, tz]);
    const hot = heatView('beef', forecast(between(26, 32, 80)), T0);
    assert.deepEqual([hot.next.level, hot.next.serious], ['Danger', true]);
    assert.match(hot.next.title, /^Heat stress forecast for beef cattle: Danger/);
  });
  test('unknown hours in the next three days are counted, so the page cannot call them fine', () => {
    assert.equal(heatView('beef', forecast((i) => (i >= 30 && i < 40 ? null : undefined)), T0).unknown_hours, 10);
    assert.equal(heatView('beef', forecast(undefined, 30), T0).unknown_hours, LEAD_H + 1 - 30);
  });
});

describe('the pasture trend', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const r = (date, value) => ({ date: `${date}T17:00:00.000Z`, value, status: 'ok' });
  const zone = (o) => ({ readings: [r('2026-11-02', 0.5), r('2026-12-03', 0.6)], latest: r('2026-12-03', 0.6), change: 0.1, since: '2026-11-02T17:00:00.000Z', unconfirmed: false, ...o });
  test('greener', () => {
    const t = pastureTrend(zone(), now);
    assert.deepEqual([t.direction, t.value, t.change, t.age_days, t.unconfirmed], ['up', 0.6, 0.1, 6, false]);
    assert.equal(t.text, 'Greenness was 0.60 on Dec 3, up 0.10 from Nov 2.');
  });
  test('less green', () => {
    const t = pastureTrend(zone({ latest: r('2026-12-03', 0.38), change: -0.12 }), now);
    assert.deepEqual([t.direction, t.text], ['down', 'Greenness was 0.38 on Dec 3, down 0.12 from Nov 2.']);
  });
  test('a small change is called little changed', () => {
    assert.equal(pastureTrend(zone({ change: 0.049 }), now).direction, 'steady');
    assert.equal(pastureTrend(zone({ change: -0.05 }), now).direction, 'down');
    assert.equal(pastureTrend(zone({ change: 0 }), now).text, 'Greenness was 0.60 on Dec 3, the same as on Nov 2.');
  });
  test('nothing to compare with: the reading, and no trend', () => {
    const t = pastureTrend(zone({ change: null, since: null }), now);
    assert.deepEqual([t.direction, t.change, t.since], [null, null, null]);
    assert.equal(t.text, 'Greenness was 0.60 on Dec 3. There is no reading from about a month earlier to compare it with.');
  });
  test('an old reading is said to be old', () => {
    assert.match(pastureTrend(zone(), Date.parse('2027-01-05T12:00:00Z')).text, /That pass was 32 days ago, so the pasture may look different now\.$/);
    assert.doesNotMatch(pastureTrend(zone(), Date.parse('2026-12-24T12:00:00Z')).text, /days ago/);
  });
  test('a sharp drop waiting for a second pass is mentioned, not counted', () => {
    const t = pastureTrend(zone({ unconfirmed: true }), now);
    assert.equal(t.unconfirmed, true); assert.equal(t.value, 0.6); assert.match(t.text, /sharp drop\. It will count once a second clear pass agrees\.$/);
  });
  test('no reading is no number', () => {
    for (const z of [{ readings: [], latest: null, change: null, since: null, unconfirmed: false }, {}, null]) {
      const t = pastureTrend(z, now);
      assert.deepEqual([t.value, t.date, t.change, t.direction, t.age_days], [null, null, null, null, null]);
      assert.equal(t.text, 'No clear satellite pass over this pasture yet.');
    }
  });
});
