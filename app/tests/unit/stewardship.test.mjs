// What greenness readings may and may not be taken to show about green cover.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';
import * as rules from '../../api/v1/farm/features/stewardship/rules.mjs';

const { GREEN, MIN_PASSES, MAX_GAP_DAYS, judge, lookRange, say } = rules;
const WIN = { cash_off: '2025-11-10', next_in: '2026-04-15' };
const WHOLE = { start: '2025-11-11', end: '2026-04-14', whole: true };
// [day, value], … → one zone's readings, checked the way crop health checks them
const series = (...p) => checkSeries(p.map(([day, value]) => ({ date: `${day}T17:00:00.000Z`, value })));
// Enough low passes, close enough together, to say "none seen" over the whole default window.
const BARE = [['2025-11-20', 0.2], ['2025-12-28', 0.18], ['2026-02-05', 0.19], ['2026-03-15', 0.21], ['2026-04-10', 0.22]];

describe('the dates', () => {
  test('a real calendar day, written one way', () => {
    assert.deepEqual(['2026-02-28', '2024-02-29', '2026-02-30', '2026-13-01', '2026-2-3', '20260203', 20260203, null, ''].map(rules.isDay),
      [true, true, false, false, false, false, false, false, false]);
  });
  test('the default window, and that it says it is one', () => {
    assert.deepEqual(rules.defaultWindow(2026), { cash_off: '2026-11-10', next_in: '2027-04-15', is_default: true });
  });
  test('dates a customer gives', () => {
    const check = (w) => rules.checkWindow({ season: 2026, cash_off: '2026-10-05', next_in: '2027-05-01', ...w }, 2026);
    assert.equal(check({}), null);
    assert.equal(check({ next_in: '2026-10-06' }), null, 'the shortest window');
    assert.equal(check({ next_in: '2027-10-06' }), null, 'a year of fallow');
    for (const season of [2027, 2015, 2026.5, '2026', null, undefined]) assert.equal(check({ season }), 'invalid_season', String(season));
    for (const cash_off of ['2025-10-05', '2027-01-01', '2026-02-30', 'soon', null, 20261005]) assert.equal(check({ cash_off }), 'invalid_cash_off', String(cash_off));
    for (const next_in of ['2026-10-05', '2026-09-01', '2027-10-07', '2027-02-30', '', null, {}]) assert.equal(check({ next_in }), 'invalid_next_in', String(next_in));
  });
  test('which season a day falls in', () => {
    assert.deepEqual(['2026-11-10', '2026-11-11', '2026-12-18', '2027-01-05', '2027-07-01'].map(rules.seasonAt), [2025, 2026, 2026, 2026, 2026]);
  });
  test('the seasons offered: this year back to the oldest reading, five at most, never fewer than two', () => {
    assert.deepEqual(rules.seasonChoices(2026, null), [2026, 2025]);
    assert.deepEqual(rules.seasonChoices(2026, 2026), [2026, 2025]);
    assert.deepEqual(rules.seasonChoices(2026, 2024), [2026, 2025, 2024, 2023]);
    assert.deepEqual(rules.seasonChoices(2026, 2017), [2026, 2025, 2024, 2023, 2022]);
    assert.deepEqual(rules.seasonChoices(2017, 2016), [2017, 2016]);
  });
  test('ahead, open, over', () => {
    assert.deepEqual(['2025-11-10', '2025-11-11', '2026-04-14', '2026-04-15'].map((d) => rules.phase(WIN, d)), ['ahead', 'open', 'open', 'over']);
  });
});

describe('the days looked at', () => {
  test('strictly between the two dates', () => assert.deepEqual(lookRange(WIN, { until: '2026-12-01' }), WHOLE));
  test('a window still open stops at today', () => {
    assert.deepEqual(lookRange(WIN, { until: '2025-12-18' }), { start: '2025-11-11', end: '2025-12-18', whole: false });
  });
  test('a report\'s period cuts it at either end', () => {
    assert.deepEqual(lookRange(WIN, { from: '2026-01-01', until: '2026-02-01' }), { start: '2026-01-01', end: '2026-02-01', whole: false });
    assert.deepEqual(lookRange(WIN, { from: '2025-01-01', until: '2026-12-01' }), WHOLE);
  });
  test('nothing to look at: not begun, outside the period, or no day between the dates', () => {
    assert.equal(lookRange(WIN, { until: '2025-11-10' }), null);
    assert.equal(lookRange(WIN, { from: '2026-05-01', until: '2026-06-01' }), null);
    assert.equal(lookRange({ cash_off: '2026-06-25', next_in: '2026-06-26' }, { until: '2026-12-01' }), null);
  });
});

describe('what the passes show', () => {
  test('green cover: seen on N of the clear passes', () => {
    const r = judge(series(['2025-11-20', 0.22], ['2025-12-05', 0.31], ['2026-03-20', 0.46], ['2026-04-05', 0.62]), WHOLE);
    assert.deepEqual([r.verdict, r.why, r.green, r.clear], ['green_cover', null, 2, 4]);
    assert.deepEqual(r.passes.map((p) => [p.date, p.value, p.green]), [['2025-11-20', 0.22, false], ['2025-12-05', 0.31, false], ['2026-03-20', 0.46, true], ['2026-04-05', 0.62, true]]);
    assert.equal(say(r), 'Green cover seen on 2 of 4 clear passes.');
  });
  test('one green pass is enough to say it was seen, and it says it was one', () => {
    const r = judge(series(['2026-03-20', 0.41]), WHOLE);
    assert.deepEqual([r.verdict, r.green, r.clear], ['green_cover', 1, 1]);
    assert.equal(say(r), 'Green cover seen on 1 of 1 clear pass.');
  });
  test('the line is decided on the number that is shown', () => {
    const r = judge(series(['2026-03-01', 0.394], ['2026-03-06', 0.396], ['2026-03-11', GREEN]), WHOLE);
    assert.deepEqual(r.passes.map((p) => [p.value, p.green]), [[0.39, false], [0.4, true], [0.4, true]]);
  });
  test('none seen: only with enough passes and no long stretch unwatched', () => {
    const r = judge(series(...BARE), WHOLE);
    assert.deepEqual([r.verdict, r.why, r.green, r.clear], ['no_green_cover', null, 0, 5]);
    assert.ok(r.gap.days <= MAX_GAP_DAYS);
    assert.equal(say(r), 'No green cover seen on 5 clear passes. The highest greenness was 0.22, under the 0.40 line. Thin or young growth can stay under it.');
  });
  test('too few passes cannot say there was none', () => {
    const r = judge(series(...BARE.slice(0, MIN_PASSES - 1)), { ...WHOLE, end: '2026-01-10' });
    assert.deepEqual([r.verdict, r.why, r.clear], ['not_enough', 'few_passes', 2]);
    assert.equal(say(r), 'Not enough clear passes to say. Only 2 clear passes, with no green cover.');
  });
  test('a long stretch with no clear pass cannot say there was none, wherever it falls', () => {
    const middle = judge(series(['2025-11-20', 0.2], ['2025-12-01', 0.2], ['2026-03-01', 0.2], ['2026-04-01', 0.2]), WHOLE);
    assert.deepEqual([middle.verdict, middle.why, middle.gap], ['not_enough', 'long_gap', { days: 90, from: '2025-12-01', to: '2026-03-01' }]);
    assert.equal(say(middle), 'Not enough clear passes to say. None of the 4 clear passes showed green cover, but there was no clear pass for 90 days, Dec 1 to Mar 1.');
    const lead = judge(series(['2026-02-01', 0.2], ['2026-03-01', 0.2], ['2026-04-01', 0.2]), WHOLE);
    assert.deepEqual([lead.verdict, lead.gap.from, lead.gap.to], ['not_enough', '2025-11-11', '2026-02-01']);
    const tail = judge(series(['2025-11-15', 0.2], ['2025-12-10', 0.2], ['2026-01-05', 0.2]), WHOLE);
    assert.deepEqual([tail.verdict, tail.gap.from, tail.gap.to], ['not_enough', '2026-01-05', '2026-04-14']);
  });
  test('exactly at the limits counts', () => {
    const r = judge(series(['2025-12-26', 0.2], ['2026-02-09', 0.2], ['2026-03-26', 0.2]), { start: '2025-11-11', end: '2026-04-14', whole: true });
    assert.deepEqual([r.clear, r.gap.days, r.verdict], [3, 45, 'no_green_cover']);
    const over = judge(series(['2025-12-27', 0.2], ['2026-02-09', 0.2], ['2026-03-26', 0.2]), WHOLE);
    assert.deepEqual([over.gap.days, over.verdict], [46, 'not_enough']);
  });
  test('no pass at all: missing stays missing, no zero greenness is invented', () => {
    const r = judge([], WHOLE);
    assert.deepEqual([r.verdict, r.why, r.clear, r.green, r.passes], ['not_enough', 'few_passes', 0, 0, []]);
    assert.deepEqual(r.gap, { days: 154, from: '2025-11-11', to: '2026-04-14' });
    assert.equal(say(r), 'Not enough clear passes to say. There was no clear pass between these dates.');
    assert.equal(say(null), 'There are no days to look at between these dates.');
  });
  test('a reading with no value is left out, not read as zero', () => {
    const r = judge([{ date: '2026-03-01T17:00:00Z', value: null, status: 'ok' }, { date: '2026-03-02T17:00:00Z', value: NaN, status: 'ok' }, { date: '2026-03-03T17:00:00Z', status: 'ok' }], WHOLE);
    assert.deepEqual([r.clear, r.passes], [0, []]);
  });
  test('only passes between the dates count: not the cash crop before, not the next crop after', () => {
    const trusted = [['2025-10-01', 0.8], ['2025-11-10', 0.45], ['2025-11-11', 0.2], ['2026-04-14', 0.21], ['2026-04-15', 0.5], ['2026-06-20', 0.85]]
      .map(([day, value]) => ({ date: `${day}T17:00:00.000Z`, value, status: 'ok' }));
    const r = judge(trusted, WHOLE);
    assert.deepEqual(r.passes.map((p) => p.date), ['2025-11-11', '2026-04-14']);
    assert.deepEqual([r.verdict, r.green, r.clear], ['not_enough', 0, 2]);
  });
  test('a pass crop health does not trust is listed but never counted, green or not', () => {
    // 0.2 bounces straight back (likely haze); the last 0.2 has no later pass to confirm it.
    const s = series(['2025-11-20', 0.5], ['2025-11-25', 0.2], ['2025-11-30', 0.52], ['2025-12-05', 0.2]);
    assert.deepEqual(s.map((x) => x.status), ['ok', 'rejected', 'ok', 'unconfirmed']);
    const r = judge(s, WHOLE);
    assert.deepEqual(r.passes.map((p) => [p.counted, p.green, p.held]), [[true, true, null], [false, false, 'rejected'], [true, true, null], [false, false, 'unconfirmed']]);
    assert.deepEqual([r.verdict, r.green, r.clear], ['green_cover', 2, 2]);
    // A green pass that is itself an unconfirmed drop from the standing crop is held back too.
    const g = judge(series(['2025-11-01', 0.85], ['2025-11-20', 0.45]), WHOLE);
    assert.deepEqual([g.verdict, g.clear, g.passes[0].held], ['not_enough', 0, 'unconfirmed']);
  });
  test('held-back passes do not fill a gap either', () => {
    const s = [...series(['2025-11-20', 0.2], ['2025-12-01', 0.2], ['2026-03-01', 0.2], ['2026-04-01', 0.2]), { date: '2026-01-15T17:00:00Z', value: 0.1, status: 'unconfirmed' }];
    assert.deepEqual([judge(s, WHOLE).verdict, judge(s, WHOLE).gap.days], ['not_enough', 90]);
  });
  test('order does not matter', () => {
    const s = series(...BARE);
    assert.deepEqual(judge([...s].reverse(), WHOLE), judge(s, WHOLE));
  });
});

describe('the first lines of a report', () => {
  const f = (verdict, is_default = false) => ({ verdict, is_default });
  test('counts each answer, and says when default dates were used', () => {
    assert.deepEqual(rules.headlines([f('green_cover'), f('green_cover', true), f('no_green_cover'), f('not_enough'), f('not_enough')]), [
      'Green cover seen on 2 of 5 fields.', 'No green cover seen on 1 of 5 fields.', 'Not enough clear passes to say on 2 of 5 fields.',
      '1 of 5 fields uses our default dates, because none were given.']);
    assert.deepEqual(rules.headlines([f('green_cover')]), ['Green cover seen on 1 of 1 field.']);
  });
  test('never the words of a certificate', () => {
    const all = [say(null), ...[series(...BARE), series(['2026-03-20', 0.5]), series(['2026-03-20', 0.2]), series(...BARE, ['2026-01-10', 0.6]), []].map((s) => say(judge(s, WHOLE))),
      ...rules.headlines([{ ...f('green_cover', true), green: 1, looked: { whole: false } }, f('green_cover'), f('no_green_cover'), f('not_enough')])].join(' ');
    assert.doesNotMatch(all, /certif|verified|complian|proof|proves|confirm|cover crop|tillage|planted|sown/i);
  });
});

describe('the report body', async () => {
  const { compose, ABOUT } = await import('../../api/v1/farm/features/stewardship/report.mjs');
  const ID = '11111111-2222-4333-8444-555555555555';
  // A zone as evidence() in feature.mjs gives it.
  const zone = (name, readings, win = rules.defaultWindow(2025), o = {}) => {
    const looked = lookRange(win, { until: '2026-12-01', ...o });
    const r = looked ? judge(readings, looked) : null;
    return { zone_id: ID, name, acres: 40.2, ...win, phase: 'over', looked, verdict: r?.verdict ?? null, clear: r?.clear ?? null, green: r?.green ?? null, gap: r?.gap ?? null, says: say(r), passes: r?.passes ?? [] };
  };
  const farm = { id: ID, name: 'Home Place', acres: 318.6, lat: 42.03, lon: -93.61 };
  const GIVEN = { cash_off: '2025-10-20', next_in: '2026-05-01', is_default: false };
  const make = (zones) => compose({ farm, account: 'Acme Produce', season: 2025, zones });

  test('each field with its dates, its passes and its answer; what is missing is said', () => {
    const b = make([zone('North', series(['2025-11-20', 0.22], ['2026-03-20', 0.46]), GIVEN), zone('South', []), zone('Later', [], rules.defaultWindow(2025), { until: '2025-11-01' })]);
    assert.deepEqual([b.account, b.farm, b.season, b.green_line, b.about], ['Acme Produce', { name: 'Home Place', acres: 319 }, 2025, GREEN, ABOUT]);
    assert.deepEqual(b.fields.map((f) => [f.name, f.is_default, f.verdict, f.clear, f.passes.length]), [['North', false, 'green_cover', 2, 2], ['South', true, 'not_enough', 0, 0]]);
    assert.deepEqual(b.highlights, ['Green cover seen on 1 of 2 fields.', 'That field showed it on one pass only.', 'Not enough clear passes to say on 1 of 2 fields.', '1 of 2 fields uses our default dates, because none were given.']);
    assert.deepEqual(b.missing, ["Later: none of the days between its two crops fall inside this report's dates.", 'South: no clear satellite pass that could be counted between its dates.',
      'Tillage, crop residue and other practices are not looked at. This report covers green cover only.']);
    assert.equal(b.sources.length, 4); assert.match(b.sources[0], /Contains modified Copernicus Sentinel data 2025 to 2026\./);
  });
  test('only the sources that were used', () => {
    const all = make([zone('North', series(['2026-03-20', 0.46]), GIVEN)]).sources.join(' ');
    assert.match(all, /Contains modified Copernicus Sentinel data 2026\./); assert.match(all, /Hively/); assert.match(all, /given by the account holder/); assert.doesNotMatch(all, /Default dates/);
    assert.match(make([zone('South', series(['2026-03-20', 0.46]))]).sources.join(' '), /Default dates, Nov 10 to Apr 15,/);
  });
  test('nothing to say: no field with a counted pass', () => {
    assert.equal(make([]), null);
    assert.equal(make([zone('South', [])]), null);
    assert.equal(make([zone('Later', [], rules.defaultWindow(2025), { until: '2025-11-01' })]), null);
    assert.equal(make([zone('Held', [{ date: '2026-03-01T17:00:00Z', value: 0.5, status: 'unconfirmed' }])]), null);
  });
  test('no ids or places inside, and it says what it is not', () => {
    const b = make([zone('North', series(['2025-11-20', 0.22], ['2026-03-20', 0.46]), GIVEN), zone('South', [])]);
    const text = JSON.stringify(b);
    for (const no of [ID, 'zone_id', '42.03', '-93.61', 'phase']) assert.ok(!text.includes(no), no);
    assert.match(b.about, /not a certificate, an inspection or a verification/);
    assert.ok(b.cannot_tell.some((c) => /Which plant/.test(c)) && b.cannot_tell.some((c) => /sown/.test(c)) && b.cannot_tell.some((c) => /tillage/.test(c)) && b.cannot_tell.some((c) => /cloud, haze or snow/.test(c)));
    assert.doesNotMatch(text, /certified|is verified|was verified|complian|proof|proves|guarantee/i);
  });
});

describe('review fixes: what the passes may be taken to show', () => {
  // [day, value], … → one zone's readings, checked the way the feature checks them
  const passes = (...p) => rules.checkPasses(p.map(([day, value]) => ({ date: `${day}T17:00:00.000Z`, value })));

  test('one high pass does not hold back every bare pass after it when later passes agree, however far apart', () => {
    const s = passes(['2025-11-20', 0.2], ['2025-12-20', 0.21], ['2026-01-10', 0.62], ['2026-01-30', 0.2], ['2026-03-10', 0.2], ['2026-04-10', 0.2]);
    assert.deepEqual(s.map((x) => x.status), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    const r = judge(s, WHOLE);
    assert.deepEqual([r.verdict, r.green, r.clear], ['green_cover', 1, 6]);
    assert.equal(say(r), 'Green cover seen on 1 of 6 clear passes only. The other 5 passes showed none.');
    // The crop-health check alone would have held the three bare passes back.
    assert.deepEqual(series(['2026-01-10', 0.62], ['2026-01-30', 0.2], ['2026-03-10', 0.2], ['2026-04-10', 0.2]).map((x) => x.status), ['ok', 'unconfirmed', 'unconfirmed', 'unconfirmed']);
  });
  test('a drop is still held when the next pass bounces back, or when no pass comes after it', () => {
    assert.deepEqual(passes(['2025-11-20', 0.5], ['2025-11-25', 0.2], ['2025-11-30', 0.52]).map((x) => x.status), ['ok', 'rejected', 'ok'], 'bounced back within 20 days: likely haze');
    assert.deepEqual(passes(['2025-11-20', 0.5], ['2025-11-25', 0.2], ['2026-01-30', 0.52]).map((x) => x.status), ['ok', 'unconfirmed', 'ok'], 'bounced back much later: cannot say');
    assert.deepEqual(passes(['2025-11-20', 0.5], ['2025-11-25', 0.2]).map((x) => x.status), ['ok', 'unconfirmed'], 'nothing after it yet');
    assert.deepEqual(passes(['2025-11-20', 0.5], ['2025-11-25', 0.45], ['2025-11-30', 0.2], ['2025-12-02', 0.21]).map((x) => x.status), ['ok', 'ok', 'ok', 'ok']);
  });
  test('"none seen" says how high it got, and that thin growth can stay under the line', () => {
    const r = judge(passes(['2025-11-20', 0.33], ['2025-12-20', 0.35], ['2026-01-25', 0.34], ['2026-03-01', 0.37], ['2026-04-05', 0.39]), WHOLE);
    assert.deepEqual([r.verdict, r.clear, r.top], ['no_green_cover', 5, 0.39]);
    assert.equal(say(r), 'No green cover seen on 5 clear passes. The highest greenness was 0.39, under the 0.40 line. Thin or young growth can stay under it.');
    assert.equal(judge([], WHOLE).top, null);
  });
  test('two readings on one day are one pass', () => {
    const two = [{ date: '2025-11-20T10:00:00Z', value: 0.2 }, { date: '2025-11-20T17:00:00Z', value: 0.25 }, { date: '2025-12-20T17:00:00Z', value: 0.2 }];
    assert.deepEqual(rules.onePerDay(two).map((x) => x.value), [0.25, 0.2]);
    assert.deepEqual(rules.onePerDay([...two].reverse()).map((x) => x.value).sort(), [0.2, 0.25]);
    const r = judge([...two, ...[['2026-01-25', 0.2], ['2026-03-01', 0.2], ['2026-04-05', 0.2]].map(([d, value]) => ({ date: `${d}T17:00:00Z`, value }))].map((x) => ({ ...x, status: 'ok' })), WHOLE);
    assert.deepEqual([r.clear, r.passes.length, new Set(r.passes.map((p) => p.date)).size], [5, 5, 5]);
    // A trusted reading wins over a held one on the same day.
    const held = judge([{ date: '2026-03-01T10:00:00Z', value: 0.1, status: 'unconfirmed' }, { date: '2026-03-01T09:00:00Z', value: 0.45, status: 'ok' }], WHOLE);
    assert.deepEqual(held.passes.map((p) => [p.value, p.counted]), [[0.45, true]]);
  });
  test('a report that saw only part of the time between crops says so in its first lines', () => {
    const part = { start: '2026-11-11', end: '2026-12-18', whole: false };
    assert.deepEqual(rules.headlines([{ verdict: 'no_green_cover', is_default: true, looked: part }]), [
      'No green cover seen on 1 of 1 field.', '1 of 1 field was looked at for only part of the time between the two crops, so the answer could change.',
      '1 of 1 field uses our default dates, because none were given.']);
    assert.deepEqual(rules.headlines([{ verdict: 'green_cover', green: 1, looked: WHOLE }, { verdict: 'green_cover', green: 3, looked: WHOLE }]),
      ['Green cover seen on 2 of 2 fields.', '1 of those 2 fields showed it on one pass only.']);
  });
});

describe('review fixes: the report body', async () => {
  const { CANNOT_TELL, compose } = await import('../../api/v1/farm/features/stewardship/report.mjs');
  test('it says that "no green cover seen" does not mean nothing was sown', () => {
    assert.ok(CANNOT_TELL.some((c) => /thin, young or late-sown cover crop can stay under the 0\.40 line/.test(c) && /does not mean nothing was sown/.test(c)));
  });
  test('the green line is cited to the slides it was read from', () => {
    const looked = WHOLE; const r = judge(series(['2026-03-20', 0.5]), looked);
    const b = compose({ farm: { name: 'F', acres: 10 }, account: null, season: 2025, zones: [{ name: 'Z', acres: 10, ...rules.defaultWindow(2025), looked, ...r, says: say(r) }] });
    const line = b.sources.find((x) => /green-cover line/.test(x));
    assert.match(line, /slides/); assert.match(line, /NESARE/); assert.match(line, /not been checked against the article/);
  });
});
