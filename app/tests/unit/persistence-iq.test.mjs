// PersistenceIQ rules: the kit's 4-of-5 rule, the peer, and what stays unavailable.
// Made-up readings only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { byDay, deficits, judge, answer, median, isDay, DEFICIT, WINDOW_N, MIN_PEERS } from '../../api/v1/farm/features/persistence-iq/rules.mjs';
import { finding, unavailable } from '../../api/v1/farm/features/_rf2/shared.mjs';

const ok = (day, value, status = 'ok') => ({ date: `${day}T17:00:00.000Z`, value, status });
const days = ['2026-11-01', '2026-11-06', '2026-11-11', '2026-11-16', '2026-11-21', '2026-11-26'];
// target values per day, and three neighbours at 0.70
const farm = (target, { peers = 3, type = 'field' } = {}) => [
  { id: 't', type, days: byDay(days.map((d, i) => ok(d, target[i])).filter((r) => r.value !== undefined)) },
  ...Array.from({ length: peers }, (_, k) => ({ id: `p${k}`, type: 'field', days: byDay(days.map((d) => ok(d, 0.7))) })),
];

test('median and days', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 2.5);
  assert.equal(median([]), null);
  assert.equal(isDay('2026-02-29'), false);
  assert.equal(isDay('2026-12-01'), true);
});

test('the peer is the median of the other zones of the same kind, never the zone itself', () => {
  const zones = [
    { id: 'a', type: 'Field', days: new Map([['2026-11-01', 0.5]]) },
    { id: 'b', type: 'field', days: new Map([['2026-11-01', 0.6]]) },
    { id: 'c', type: 'field ', days: new Map([['2026-11-01', 0.8]]) },
    { id: 'w', type: 'pond', days: new Map([['2026-11-01', 0.0]]) },
  ];
  const s = deficits(zones);
  assert.deepEqual(s.get('a')[0], { day: '2026-11-01', value: 0.5, peer: 0.7, peers: 2, deficit: -0.2 });
  assert.equal(s.get('w')[0].peer, null, 'a pond has no peer among fields');
  assert.equal(s.get('w')[0].peers, 0);
});

test(`fewer than ${MIN_PEERS} neighbours: no reference`, () => {
  const s = deficits(farm([0.5, 0.5, 0.5, 0.5, 0.5, 0.5], { peers: 1 }));
  assert.ok(s.get('t').every((x) => x.deficit === null));
  const j = judge(s.get('t'), '2026-11-27');
  assert.equal(j.state, 'no_reference');
  const a = answer('North', j, { finding, unavailable });
  assert.deepEqual([a.state, a.reason], ['unavailable', 'no_reference']);
});

test('four of the last five at -0.10 or lower is flagged', () => {
  const s = deficits(farm([0.7, 0.55, 0.55, 0.65, 0.55, 0.55])).get('t');
  const j = judge(s, '2026-11-27');
  assert.equal(j.state, 'judged');
  assert.equal(j.window.length, WINDOW_N);
  assert.deepEqual(j.window.map((w) => w.below), [true, true, false, true, true]);
  assert.equal(j.flag, true);
  const a = answer('North', j, { finding, unavailable });
  assert.equal(a.state, 'shown');
  assert.equal(a.provisional, true);
  assert.match(a.observation, /In 4 of the last 5/);
  assert.ok(a.alternatives.length >= 3);
  assert.ok(a.nextCheck && a.inference);
  assert.deepEqual([a.support.below, a.support.window], [4, 5]);
});

test('three of five is not flagged, and says so', () => {
  const j = judge(deficits(farm([0.7, 0.55, 0.55, 0.65, 0.65, 0.55])).get('t'), '2026-11-27');
  assert.deepEqual([j.state, j.flag, j.counts.below], ['judged', false, 3]);
  const a = answer('North', j, { finding, unavailable });
  assert.match(a.inference, /not flagged/);
  assert.deepEqual(a.alternatives, []);
});

test('fewer than five comparable readings in 45 days: not judged', () => {
  const j = judge(deficits(farm([0.5, 0.5, 0.5])).get('t'), '2026-11-12');
  assert.equal(j.state, 'too_few');
  assert.equal(answer('North', j, { finding, unavailable }).reason, 'no_data');
});

test('readings older than 45 days before the newest fall out of the window', () => {
  const zones = [
    { id: 't', type: 'f', days: new Map([['2026-09-01', 0.5], ['2026-11-10', 0.5], ['2026-11-15', 0.5], ['2026-11-20', 0.5], ['2026-11-25', 0.5]]) },
    ...['p', 'q'].map((id) => ({ id, type: 'f', days: new Map([['2026-09-01', 0.7], ['2026-11-10', 0.7], ['2026-11-15', 0.7], ['2026-11-20', 0.7], ['2026-11-25', 0.7]]) })),
  ];
  const j = judge(deficits(zones).get('t'), '2026-11-26');
  assert.deepEqual([j.state, j.window.length], ['too_few', 4]);
});

test('stale: the last comparable day more than 14 days back', () => {
  const s = deficits(farm([0.5, 0.5, 0.5, 0.5, 0.5, 0.5])).get('t');
  assert.equal(judge(s, '2026-12-10').state, 'judged');
  const j = judge(s, '2026-12-11');
  assert.equal(j.state, 'stale');
  assert.equal(answer('North', j, { finding, unavailable }).reason, 'stale');
});

test('as of an earlier day, later readings do not count', () => {
  const zones = farm([0.5, 0.5, 0.5, 0.5, 0.7, 0.7]).map((z) => ({ ...z, days: new Map([...z.days].filter(([d]) => d <= '2026-11-16')) }));
  const j = judge(deficits(zones).get('t'), '2026-11-16');
  assert.equal(j.state, 'too_few');
  assert.equal(byDay([ok('2026-11-01', 0.5), ok('2026-11-30', 0.6)], '2026-11-15').size, 1);
});

test('readings set aside, or with no value, are never used; no data stays no data', () => {
  const d = byDay([ok('2026-11-01', 0.5, 'unconfirmed'), ok('2026-11-02', null), ok('2026-11-03', 0.5, 'rejected'), ok('2026-11-04', 3)]);
  assert.equal(d.size, 0);
  const j = judge([], '2026-11-27');
  assert.equal(j.state, 'no_data');
  assert.equal(answer('North', j, { finding, unavailable }).reason, 'no_data');
  assert.equal(DEFICIT, -0.1);
});

test('two readings of one zone on one day are taken as their median', () => {
  assert.deepEqual([...byDay([ok('2026-11-01', 0.4), { date: '2026-11-01T18:00:00Z', value: 0.6, status: 'ok' }])], [['2026-11-01', 0.5]]);
});

test('judged on the unrounded gap, as the kit does: 0.60 against 0.70 is just short of -0.10', () => {
  // In floating point 0.6 - 0.7 is -0.09999999999999998; the kit's x <= -0.10 says no, and so do we.
  const s = deficits(farm([0.7, 0.6, 0.6, 0.6, 0.6, 0.6])).get('t');
  const j = judge(s, '2026-11-27');
  assert.equal(j.state, 'judged');
  assert.deepEqual(j.window.map((w) => w.below), [false, false, false, false, false]);
  assert.equal(j.flag, false);
  assert.equal(j.window[0].deficit, -0.1); // still shown rounded
  assert.equal('raw' in j.window[0], false);
  // A gap of -0.0996 rounds to -0.100 for showing but does not count.
  const t = deficits(farm([0.7, 0.6004, 0.6004, 0.6004, 0.6004, 0.6004])).get('t');
  assert.equal(judge(t, '2026-11-27').flag, false);
});
