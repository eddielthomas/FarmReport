// early-stress: the rules (pure). Numbers are made up, or come from the RF2 kit's simulated
// Pivot 07 example (tests/fixtures/early-stress-pivot07.mjs), labelled so.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkedHeat, isWarm, episodes, byDay, greennessSeries, outcomeOf, judgeEpisode, judgeZone, leadSeen, isDay,
  WARM_K, FALL, LEAD_MAX_DAYS, NEEDS_CHECKING, RULE,
} from '../../api/v1/farm/features/early-stress/rules.mjs';
import { finding, unavailable } from '../../api/v1/farm/features/_rf2/shared.mjs';
import * as pivot07 from '../fixtures/early-stress-pivot07.mjs';

const frame = { finding, unavailable };
const plus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const heat = (day, value, uncertainty = 0.5, maturity = 'QUALIFIED') => ({ day, value, uncertainty, maturity });
const series = (pairs) => pairs.map(([day, level]) => ({ day, level }));
// Clear greenness every 5 days from `from`, at `level(k)`.
const every5 = (from, n, level) => series(Array.from({ length: n }, (_, k) => [plus(from, 5 * k), level(k)]));
const own = (s) => ({ peers: [], own: s });

describe('checked heat', () => {
  test('only QUALIFIED readings with an uncertainty count; one per day, the newest import last wins', () => {
    const h = checkedHeat([
      heat('2026-07-01', 3), heat('2026-07-02', 3, null), heat('2026-07-03', 3, 0.5, 'RESEARCH_PREVIEW'),
      heat('2026-07-04', 1), heat('2026-07-04', 2.5), { day: 'nope', value: 3, uncertainty: 1, maturity: 'QUALIFIED' },
    ]);
    assert.deepEqual(h.map((x) => [x.day, x.value]), [['2026-07-01', 3], ['2026-07-04', 2.5]]);
  });
  test('warm: at the +2 K mark and warmer than neighbours by more than its uncertainty', () => {
    assert.equal(WARM_K, 2);
    assert.equal(isWarm(heat('d', 2, 0.5)), true);
    assert.equal(isWarm(heat('d', 1.9, 0.5)), false);
    assert.equal(isWarm(heat('d', 2.4, 3)), false, 'within its uncertainty of no difference at all');
  });
  test('a run of warm readings is one episode; a cooler checked reading or a long gap ends it', () => {
    const e = episodes(checkedHeat([heat('2026-07-01', 3), heat('2026-07-05', 2.5), heat('2026-07-09', 0.5), heat('2026-07-13', 3), heat('2026-09-20', 3)]));
    assert.deepEqual(e.map((x) => [x.start, x.end, x.readings.length]), [['2026-07-01', '2026-07-05', 2], ['2026-07-13', '2026-07-13', 1], ['2026-09-20', '2026-09-20', 1]]);
  });
});

describe('greenness, stage-adjusted where the data allows', () => {
  test('a zone minus the middle of the farm\'s other zones of the same kind, on the same day', () => {
    const d = (vals) => new Map(vals.map(([day, v]) => [day, v]));
    const s = greennessSeries([
      { id: 'a', type: 'field', days: d([['2026-07-01', 0.5], ['2026-07-06', 0.4]]) },
      { id: 'b', type: 'Field', days: d([['2026-07-01', 0.7], ['2026-07-06', 0.7]]) },
      { id: 'c', type: 'field', days: d([['2026-07-01', 0.6]]) },
      { id: 'x', type: 'orchard', days: d([['2026-07-01', 0.9]]) },
    ]);
    assert.deepEqual(s.get('a').peers.map((p) => [p.day, Math.round(p.level * 1000) / 1000]), [['2026-07-01', -0.15]], 'a day with one neighbour is not compared');
    assert.equal(s.get('x').peers.length, 0, 'no zone of its kind to compare with');
    assert.equal(s.get('a').own.length, 2);
  });
  test('only clear readings count; several on one day are their median', () => {
    const m = byDay([
      { date: '2026-07-01T10:00:00Z', value: 0.5, status: 'ok' }, { date: '2026-07-01T16:00:00Z', value: 0.7, status: 'ok' },
      { date: '2026-07-02T10:00:00Z', value: 0.1, status: 'unconfirmed' }, { date: '2026-07-03T10:00:00Z', value: null, status: 'ok' },
    ]);
    assert.deepEqual([...m], [['2026-07-01', 0.6]]);
  });
});

describe('what followed the heat', () => {
  const ep = (start) => ({ start, end: start, readings: [heat(start, 3)] });
  test('came before: usual level on or after the warm day, then two low readings within 45 days; lead as a range', () => {
    const s = every5('2026-06-01', 16, (k) => (k >= 9 ? 0.45 : 0.7));   // fell on Jul 16
    const o = outcomeOf(ep('2026-07-03'), s);
    assert.deepEqual([o.state, o.first, o.second, o.last_usual, o.lead_min_days, o.lead_max_days], ['came_before', '2026-07-16', '2026-07-21', '2026-07-11', 8, 13]);
  });
  test('order unclear: the last usual reading was before the heat', () => {
    const s = series([['2026-06-20', 0.7], ['2026-06-25', 0.7], ['2026-07-10', 0.45], ['2026-07-15', 0.45]]);
    assert.equal(outcomeOf(ep('2026-07-01'), s).state, 'order_unclear');
  });
  test('not first: greenness had already fallen before the heat', () => {
    const s = every5('2026-06-01', 12, (k) => (k >= 4 ? 0.45 : 0.7));   // fell on Jun 21
    assert.deepEqual([outcomeOf(ep('2026-07-01'), s).state, outcomeOf(ep('2026-07-01'), s).first], ['not_first', '2026-06-21']);
  });
  test('holding, with a single lower reading waiting for the next pass; then no fall after 45 days', () => {
    const s = every5('2026-06-01', 8, (k) => (k === 7 ? 0.5 : 0.7));
    const o = outcomeOf(ep('2026-06-25'), s);
    assert.deepEqual([o.state, o.pending_low, o.last], ['holding', true, '2026-07-06']);
    const long = every5('2026-06-01', 20, () => 0.7);
    assert.deepEqual([outcomeOf(ep('2026-06-10'), long).state, outcomeOf(ep('2026-06-10'), long).seen_days >= LEAD_MAX_DAYS], ['no_fall', true]);
  });
  test('one low reading is never a fall; two must be close together', () => {
    const one = series([['2026-07-01', 0.7], ['2026-07-03', 0.7], ['2026-07-08', 0.4], ['2026-07-13', 0.7], ['2026-07-18', 0.7]]);
    assert.equal(outcomeOf(ep('2026-07-02'), one).state, 'holding');
    const apart = series([['2026-07-01', 0.7], ['2026-07-03', 0.7], ['2026-07-08', 0.4], ['2026-08-01', 0.4]]);
    assert.notEqual(outcomeOf(ep('2026-07-02'), apart).state, 'came_before');
    assert.equal(FALL, 0.1);
  });
  test('no greenness either side: nothing can be said', () => {
    assert.equal(outcomeOf(ep('2026-07-01'), series([['2026-07-10', 0.7]])).state, 'no_greenness');
  });
  test('stage-adjusted series first; the zone\'s own only when that has nothing either side, and the basis is said', () => {
    const peers = every5('2026-06-01', 16, (k) => (k >= 9 ? -0.25 : 0));
    const ownS = every5('2026-06-01', 16, () => 0.7);
    assert.deepEqual([judgeEpisode(ep('2026-07-03'), { peers, own: ownS }).basis, judgeEpisode(ep('2026-07-03'), { peers, own: ownS }).state], ['peers', 'came_before']);
    assert.equal(judgeEpisode(ep('2026-07-03'), { peers: [], own: ownS }).basis, 'own');
  });
});

describe('one zone', () => {
  const TODAY = '2026-07-25';
  test('no checked heat figure: nothing at all is shown', () => {
    const none = judgeZone('East', [], own(every5('2026-06-01', 10, () => 0.7)), { today: TODAY, frame });
    assert.deepEqual([none.result.state, none.result.reason, none.episodes.length, none.offer], ['unavailable', 'no_data', 0, null]);
    const unchecked = judgeZone('East', [heat('2026-07-01', 3, 0.5, 'DEVELOPMENT_UNVALIDATED')], own([]), { today: TODAY, frame });
    assert.equal(unchecked.result.reason, 'not_qualified');
  });
  test('warm while greenness holds: offered for an inspection, never as a prediction or a reason to water', () => {
    const z = judgeZone('East', [heat('2026-07-10', 1), heat('2026-07-18', 3.1)], own(every5('2026-06-01', 11, () => 0.7)), { today: TODAY, frame });
    assert.equal(z.result.state, 'shown');
    assert.deepEqual([z.offer.state, z.offer.start, z.offer.basis], ['holding', '2026-07-18', 'own']);
    assert.match(z.result.inference, /^Worth an inspection/);
    assert.match(z.result.inference, /does not tell what greenness does next/);
    assert.match(z.result.inference, /not a reason to change watering on its own/);
    assert.match(z.offer.basis_words, /NOT adjusted for crop stage/);
  });
  test('an old episode is history, not an offer', () => {
    const z = judgeZone('East', [heat('2026-05-01', 3)], own(every5('2026-04-01', 25, () => 0.7)), { today: TODAY, frame });
    assert.deepEqual([z.offer, z.episodes[0].state], [null, 'no_fall']);
    assert.equal(z.result.inference, 'Nothing to inspect from this now.');
  });
  test('checked heat below the mark: shown as such, and not called an all-clear', () => {
    const z = judgeZone('East', [heat('2026-07-10', 1)], own(every5('2026-06-01', 11, () => 0.7)), { today: TODAY, frame });
    assert.deepEqual([z.result.state, z.episodes.length, z.offer], ['shown', 0, null]);
    assert.match(z.result.inference, /not an all-clear/);
  });
  test('no word predicts, forecasts or tells anyone to water', () => {
    const cases = [
      judgeZone('East', [heat('2026-07-18', 3.1)], own(every5('2026-06-01', 11, () => 0.7)), { today: TODAY, frame }),
      judgeZone('East', [heat('2026-07-03', 3)], own(every5('2026-06-01', 16, (k) => (k >= 9 ? 0.45 : 0.7))), { today: TODAY, frame }),
    ];
    const words = JSON.stringify(cases);
    for (const bad of [/predict/i, /forecast/i, /will (fall|drop|lose|fail)/i, /irrigat/i, /water (it|now|more)/i, /\byield/i, /\bloss\b/i, /%/]) assert.doesNotMatch(words, bad);
  });
  test('lead times seen so far are listed one by one, never averaged', () => {
    const a = judgeZone('East', [heat('2026-07-03', 3)], own(every5('2026-06-01', 16, (k) => (k >= 9 ? 0.45 : 0.7))), { today: TODAY, frame });
    const b = judgeZone('West', [heat('2026-06-10', 3)], own(every5('2026-06-01', 16, (k) => (k >= 5 ? 0.45 : 0.7))), { today: TODAY, frame });
    const seen = leadSeen([{ name: 'East', episodes: a.episodes }, { name: 'West', episodes: b.episodes }]);
    assert.deepEqual(seen.came_before.map((x) => [x.zone, x.lead_min_days, x.lead_max_days]), [['East', 8, 13], ['West', 11, 16]]);
    assert.ok(!('average' in seen) && !('mean' in seen) && !('median' in seen));
    assert.match(seen.note, /not a forecast/);
  });
});

describe(`${pivot07.LABEL}`, () => {
  test('as stored, the figures carry no uncertainty, so nothing is shown', () => {
    const z = judgeZone('East', pivot07.heatRows(null), own([...byDay(pivot07.greenness())].map(([day, level]) => ({ day, level }))), { today: '2026-09-01', frame });
    assert.deepEqual([z.result.state, z.result.reason], ['unavailable', 'not_qualified']);
  });
  test('with a made-up uncertainty: the heat (Aug 26) came AFTER greenness had already fallen (Aug 14)', () => {
    const z = judgeZone('East', pivot07.heatRows(pivot07.ASSUMED_UNCERTAINTY_K), own([...byDay(pivot07.greenness())].map(([day, level]) => ({ day, level }))), { today: '2026-09-01', frame });
    assert.equal(z.episodes.length, 1);
    assert.deepEqual([z.episodes[0].start, z.episodes[0].end, z.episodes[0].state, z.episodes[0].first], ['2026-08-26', '2026-08-30', 'not_first', '2026-08-14']);
    assert.equal(z.offer, null, 'not offered: the heat did not come first');
  });
});

test('an impossible day is refused, not thrown', () => {
  assert.deepEqual(['2026-13-01', '2026-02-30', 'x', '2026-02-28'].map(isDay), [false, false, false, true]);
  assert.deepEqual(checkedHeat([heat('2026-13-01', 3)]), []);
});

test('the label and the rule', () => {
  assert.equal(NEEDS_CHECKING, 'Needs checking before use: not yet validated against field reports');
  assert.equal(RULE.provisional, true);
});
