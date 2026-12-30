// Certainty labels: the rules that turn what we hold into a level and its reasons.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import { LEVELS, RULES, TOP, greenness, newestDrop, forecast, soil, crops, slope } from '../../api/v1/farm/features/certainty-labels/rules.mjs';

const NOW = Date.parse('2026-12-18T15:00:00Z');
const DAY = 86_400_000; const HOUR = 3_600_000;
const ago = (days) => new Date(NOW - days * DAY).toISOString();
const hoursBack = (h) => new Date(NOW - h * HOUR).toISOString();
// readings: [daysAgo, value] pairs, checked the way the platform checks them
const zone = (...pairs) => greenness(checkSeries(pairs.map(([d, value]) => ({ date: ago(d), value }))), { now: NOW, recheck: checkSeries });
const text = (label) => label.reasons.join(' ');

describe('greenness', () => {
  test('recent, with several clear passes: strong, and it says how old and how many', () => {
    const g = zone([40, 0.7], [22, 0.71], [12, 0.72], [6, 0.74]);
    assert.deepEqual([g.level, g.age_days, g.passes, g.drop], ['strong', 6, 3, null]);
    assert.equal(g.newest, ago(6));
    assert.match(text(g), /newest reading we trust is from Dec 12, 6 days ago\./);
    assert.match(text(g), /3 clear passes in the last 30 days\./);
  });
  test('the limits are where the rules say: 10 days and 3 passes for strong, 30 days for fair', () => {
    assert.deepEqual(RULES.greenness, { freshDays: 10, windowDays: 30, enoughPasses: 3 });
    assert.equal(zone([20, 0.7], [15, 0.7], [10, 0.7]).level, 'strong');
    assert.equal(zone([20, 0.7], [15, 0.7], [11, 0.7]).level, 'fair', 'a day too old');
    assert.equal(zone([60, 0.7], [15, 0.7], [3, 0.7]).level, 'fair', 'one pass too few');
    assert.equal(zone([30, 0.7]).level, 'fair');
    assert.equal(zone([31, 0.7]).level, 'thin');
  });
  test('few passes and gaps are said in words', () => {
    const one = zone([3, 0.7]);
    assert.deepEqual([one.level, one.passes], ['fair', 1]);
    assert.match(text(one), /Only 1 clear pass in the last 30 days\./);
    const gap = zone([18, 0.7]);
    assert.match(text(gap), /18 days ago\. The satellite passes about every 5 days/);
    const old = zone([200, 0.6], [49, 0.7]);
    assert.deepEqual([old.level, old.passes, old.age_days], ['thin', 0, 49]);
    assert.match(text(old), /too old to say how the field looks now/);
    assert.match(text(old), /No reading in the last 30 days/);
  });
  test('no reading at all: nothing to label, and nothing invented', () => {
    assert.deepEqual(zone(), { level: null, reasons: ['No clear satellite pass over this zone has been read yet, so there is no number to label.'], newest: null, age_days: null, passes: null, drop: null });
  });
  test('a sharp drop on the newest pass is held back: thin, and the trusted number is the older one', () => {
    const g = zone([16, 0.8], [11, 0.79], [6, 0.8], [1, 0.4]);
    assert.deepEqual([g.level, g.age_days, g.passes], ['thin', 6, 3]);
    assert.deepEqual(g.drop, { state: 'waiting', date: ago(1) });
    assert.match(text(g), /newest pass, on Dec 17, showed a sharp drop\. It is held back until a second clear pass agrees/);
    assert.match(text(g), /newest reading we trust is from Dec 12/);
  });
  test('a drop the next pass agreed with is confirmed, and does not claim a cause', () => {
    const g = zone([21, 0.8], [16, 0.8], [11, 0.4], [6, 0.38], [1, 0.39]);
    assert.deepEqual([g.level, g.drop], ['strong', { state: 'confirmed', date: ago(11) }]);
    assert.match(text(g), /sharp drop on Dec 7 was confirmed by the next clear pass/);
    assert.match(text(g), /does not say what caused/);
  });
  test('a drop that bounced straight back was haze: set aside and not counted', () => {
    const g = zone([16, 0.8], [11, 0.5], [6, 0.82], [1, 0.8]);
    assert.deepEqual([g.level, g.passes, g.drop], ['strong', 3, { state: 'set_aside', date: ago(11) }]);
    assert.match(text(g), /set aside as likely haze and is not counted/);
  });
  test('a drop nobody could confirm in time keeps the label from strong', () => {
    // 25 days between the drop and the next clear pass: too late to confirm or reject it.
    const g = zone([60, 0.8], [40, 0.8], [35, 0.8], [29, 0.4], [4, 0.8], [3, 0.8], [2, 0.8]);
    assert.deepEqual([g.level, g.drop.state, g.passes], ['fair', 'unsettled', 3]);
  });
  test('a drop from before the last 30 days is no longer mentioned', () => {
    const g = zone([70, 0.8], [65, 0.3], [60, 0.3], [8, 0.35], [5, 0.34], [2, 0.36]);
    assert.deepEqual([g.level, g.drop], ['strong', null]);
  });
  test('newestDrop uses the platform\'s own check, so the two cannot disagree about "sharp"', () => {
    const rows = checkSeries([{ date: ago(6), value: 0.8 }, { date: ago(1), value: 0.75 }]);
    assert.equal(newestDrop(rows, { now: NOW, recheck: checkSeries }), null, 'a small dip is not a drop');
    assert.equal(newestDrop(rows, { now: NOW, recheck: (r) => r.map((x) => ({ ...x, status: 'unconfirmed' })) }).state, 'confirmed', 'the answer follows the check it is given');
  });
  test('dates from another year carry the year', () => {
    assert.match(text(greenness(checkSeries([{ date: '2025-11-02T17:00:00Z', value: 0.6 }]), { now: NOW, recheck: checkSeries })), /from Nov 2, 2025, 411 days ago/);
  });
});

describe('the forecast', () => {
  const row = (o = {}) => ({ supported: true, source: 'National Weather Service', tz: 'America/Chicago', issued_at: hoursBack(3), fetched_at: hoursBack(1), ...o });
  test('a current forecast is fair, never strong, and says when it was issued and what it covers', () => {
    const f = forecast(row(), { now: NOW });
    assert.equal(f.level, 'fair'); assert.equal(TOP.forecast, 'fair');
    assert.match(text(f), /^Issued Dec 18, 6:00 AM, 3 hours ago, by the National Weather Service\./, 'on the farm\'s clock');
    assert.match(text(f), /one forecast for the whole farm/);
    assert.match(text(f), /a prediction, not a measurement/);
    assert.deepEqual([f.source, f.issued_at, f.fetched_at], ['National Weather Service', hoursBack(3), hoursBack(1)]);
  });
  test('one we could not renew for 12 hours is thin, as the platform itself treats it', () => {
    assert.equal(forecast(row({ issued_at: hoursBack(12.5), fetched_at: hoursBack(11.9) }), { now: NOW }).level, 'fair');
    const f = forecast(row({ issued_at: hoursBack(14), fetched_at: hoursBack(12.1) }), { now: NOW });
    assert.equal(f.level, 'thin');
    assert.match(text(f), /have not been able to get a newer one since Dec 17, 8:54 PM, so this one is out of date/);
  });
  test('one the service issued more than a day ago is thin', () => {
    assert.equal(forecast(row({ issued_at: hoursBack(23.9) }), { now: NOW }).level, 'fair');
    const f = forecast(row({ issued_at: hoursBack(30) }), { now: NOW });
    assert.equal(f.level, 'thin');
    assert.match(text(f), /30 hours ago/); assert.match(text(f), /more than a day old/);
  });
  test('no forecast is no label: never fetched, outside the United States, no outline, never arrived', () => {
    for (const [r, o, words] of [
      [null, {}, /No forecast has been fetched/],
      [row({ supported: false, issued_at: null, fetched_at: null }), {}, /United States only/],
      [row({ issued_at: null, fetched_at: null }), {}, /have not been able to get a forecast/],
      [null, { located: false }, /Draw the farm's boundary first/],
    ]) {
      const f = forecast(r, { now: NOW, ...o });
      assert.deepEqual([f.level, f.issued_at, f.fetched_at, f.reasons.length], [null, null, null, 1]);
      assert.match(text(f), words);
    }
  });
  test('an unknown time zone falls back to UTC and says so', () => {
    assert.match(text(forecast(row({ tz: null }), { now: NOW })), /Issued Dec 18, 12:00 PM UTC,/);
    assert.match(text(forecast(row({ tz: 'Mars/Olympus' }), { now: NOW })), /Issued Dec 18, 12:00 PM UTC,/);
  });
});

describe('soil, crop history and slope', () => {
  const at = ago(1);
  const years = (n, from = 2025) => ({ years: Array.from({ length: n }, (_, i) => ({ year: from - i, cover: [{ name: 'Corn', share: 0.9 }] })) });
  test('soil from the survey is fair: it names the source, the day we looked, and what a survey is not', () => {
    const s = soil({ data: { mapped: 0.97, soils: [] }, at }, { now: NOW });
    assert.deepEqual([s.level, s.source, s.looked_up], ['fair', 'USDA soil survey (SSURGO)', at]);
    assert.match(text(s), /^From the USDA soil survey \(SSURGO\), looked up Dec 17\./);
    assert.match(text(s), /does not replace a soil test/);
  });
  test('a survey that covers only part of the field, or an old lookup, is thin', () => {
    const part = soil({ data: { mapped: 0.62 }, at }, { now: NOW });
    assert.equal(part.level, 'thin'); assert.match(text(part), /covers only 62% of this field/);
    assert.equal(soil({ data: { mapped: 0.9 }, at }, { now: NOW }).level, 'fair');
    assert.equal(soil({ data: { mapped: 1 }, at: ago(365) }, { now: NOW }).level, 'fair');
    const old = soil({ data: { mapped: 1 }, at: ago(366) }, { now: NOW });
    assert.equal(old.level, 'thin'); assert.match(text(old), /looked up Dec 17, 2025\. That is more than a year ago/);
    const undated = soil({ data: { mapped: 1 } }, { now: NOW });
    assert.deepEqual([undated.level, undated.looked_up], ['thin', null]); assert.match(text(undated), /on a date we did not record/);
  });
  test('coverage we were not told is not guessed', () => {
    const s = soil({ data: {}, at }, { now: NOW });
    assert.equal(s.level, 'fair'); assert.doesNotMatch(text(s), /covers only/);
  });
  test('crop history gives the years it holds and the accuracy USDA states, as USDA\'s', () => {
    const c = crops({ data: years(10), at }, { now: NOW });
    assert.deepEqual([c.level, c.source], ['fair', 'USDA Cropland Data Layer']);
    assert.match(text(c), /It holds 10 years for this field, 2016 to 2025\./);
    assert.match(text(c), /It states that the main crops in a state are normally 85% to 95% right in this map, and other crops less/);
  });
  test('a short or broken history is said, and fewer than five years is thin', () => {
    assert.equal(crops({ data: years(5), at }, { now: NOW }).level, 'fair');
    const short = crops({ data: years(3), at }, { now: NOW });
    assert.equal(short.level, 'thin'); assert.match(text(short), /It holds 3 years for this field, 2023 to 2025\. That is a short history\./);
    const gaps = crops({ data: { years: [2024, 2023, 2022, 2007].map((year) => ({ year })) }, at }, { now: NOW });
    assert.match(text(gaps), /4 years for this field, between 2007 and 2024/);
    assert.match(text(crops({ data: years(1), at }, { now: NOW })), /It holds 1 year for this field: 2025\./);
    assert.equal(crops({ data: years(10), at: ago(400) }, { now: NOW }).level, 'thin');
    assert.equal(crops({ data: { years: [] }, at }, { now: NOW }).level, 'thin');
  });
  test('slope is fair however long ago we looked: the ground changes slowly', () => {
    const t = slope({ data: { slope_mean_pct: 2.1 }, at: ago(900) }, { now: NOW });
    assert.deepEqual([t.level, t.source], ['fair', 'U.S. Geological Survey elevation map']);
    assert.match(text(t), /does not show terraces or ditches/);
  });
  test('nothing looked up, nothing on the map, or a map we could not reach: no label, and it says which', () => {
    for (const f of [soil, crops, slope]) {
      assert.deepEqual([f(null, { now: NOW }).level, f(undefined, { now: NOW }).reasons], [null, ['Not looked up yet. It takes about a minute once the Soil and land panel has been opened.']]);
      assert.match(text(f({ failed: true }, { now: NOW })), /could not reach this map/);
      assert.equal(f({ failed: true }, { now: NOW }).level, null);
      assert.deepEqual(f({ none: 'no_map', at }, { now: NOW }), { level: null, reasons: ['The public map does not cover this field.'], source: f(null, { now: NOW }).source, looked_up: at });
      assert.match(text(f({ none: 'outline_too_small', at }, { now: NOW })), /too small/);
      assert.match(text(f({ none: 'constructor', at }, { now: NOW })), /This map has nothing for this field/, 'an unknown reason is not looked up blindly');
    }
  });
});

describe('every label', () => {
  const samples = [
    zone(), zone([3, 0.7]), zone([40, 0.7], [22, 0.71], [12, 0.72], [6, 0.74]), zone([6, 0.8], [1, 0.4]), zone([200, 0.6]),
    forecast(null, { now: NOW }), forecast({ supported: true, source: 'National Weather Service', tz: 'America/Chicago', issued_at: hoursBack(2), fetched_at: hoursBack(1) }, { now: NOW }),
    soil({ data: { mapped: 0.5 }, at: ago(2) }, { now: NOW }), crops({ data: { years: [{ year: 2025 }] }, at: ago(2) }, { now: NOW }), slope({ data: {}, at: ago(2) }, { now: NOW }), slope(null, { now: NOW }),
  ];
  test('has one of three levels or none, and reasons in words', () => {
    for (const s of samples) {
      assert.ok(s.level === null || LEVELS.includes(s.level), String(s.level));
      assert.ok(s.reasons.length >= 1 && s.reasons.every((r) => typeof r === 'string' && /^[A-Z0-9].*\.$/.test(r)), JSON.stringify(s.reasons));
    }
    assert.deepEqual(LEVELS, ['thin', 'fair', 'strong']);
  });
  test('is never a measured accuracy: no score, and the only accuracy quoted is USDA\'s own for its crop map', () => {
    for (const s of samples) {
      assert.deepEqual(Object.keys(s).filter((k) => /accura|confiden|score|probab|percent/i.test(k)), []);
      for (const r of s.reasons) {
        assert.doesNotMatch(r, /accura|confiden|certain|reliab/i, r);
        if (/%/.test(r)) assert.match(r, /^USDA reads|^The survey covers only/, r);
      }
    }
  });
  test('only greenness, measured on the farm itself, can reach the top level', () => {
    assert.deepEqual(TOP, { greenness: 'strong', forecast: 'fair', soil: 'fair', crops: 'fair', slope: 'fair' });
  });
});
