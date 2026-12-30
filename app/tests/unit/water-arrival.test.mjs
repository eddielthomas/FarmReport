// water-arrival: the arrival clock per probe, each watering judged against earlier ones only,
// coverage, notices and when they close. Made-up data only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const R = await import('../../api/v1/farm/features/water-arrival/rules.mjs');
const D = await import('../../api/v1/farm/features/farm-instruments/derive.mjs');
const { duration, excluded, timing, coveredTo, clockFrom, judge, replay, blocks, headline, notices, toClose } = R;

const H = 3_600_000;
const T0 = Date.UTC(2026, 6, 1, 6);
const day = (k) => new Date(T0 + k * 86_400_000).toISOString();
// A derived watering with one probe; cov defaults to hourly readings all through the period.
const hourly = (horizon = 12) => ({ n: horizon, last_h: horizon, gap_from_h: null, onset_gap_h: 1 });
const win = (k, { onset = 0.5, rise = 0.01, depth = 30, rain = 0, overlapped = false, unc = 1, derived = 'readings', origin = 'observed', cov = undefined, zone = 'z1', label = 'P1' } = {}) => ({
  id: `w${k}`, zone_id: zone, kind: 'event', starts_at: day(k), day: day(k).slice(0, 10), rain_mm: rain, litres: 1000, origin,
  derived_from: derived, overlapped, start_uncertainty_h: derived === 'readings' ? unc : null, source_id: `src:${zone}:${k}`,
  probes: [{ probe_label: label, depth_cm: depth, rise, onset_h: onset, coverage: cov === undefined ? (derived === 'readings' ? hourly(depth >= 45 ? 24 : 12) : null) : cov }],
});
const lagsHistory = (lags, depth = 30) => lags.map((lag, i) => ({ at: T0 + i * 86_400_000, timing: lag === null ? { state: 'no_rise', covered_to_h: depth >= 45 ? 24 : 12 } : { state: 'arrived', lag_h: lag, resolution_h: null } }));

describe('settings agree with farm-instruments', () => {
  test('response periods, the start-time limit, the shallow/deep line and the rise are derive.mjs\'s', () => {
    assert.deepEqual(R.HORIZON_H, { shallow: D.HORIZON.shallow / H, deep: D.HORIZON.deep / H });
    assert.equal(R.MAX_START_UNCERTAINTY_H, D.MAX_START_UNCERTAINTY_H);
    assert.equal(R.DEEP_FROM_CM, D.DEEP_FROM_CM);
    assert.equal(R.RISE, D.RISE);
  });
});

describe('words', () => {
  test('durations as people say them', () => {
    assert.deepEqual([duration(0.25), duration(1), duration(1.6667), duration(0), duration(null)], ['15 min', '1 h', '1 h 40 min', '0 min', null]);
  });
});

describe('which waterings can teach and be judged', () => {
  test('rain, no gauge, an unusable reading, another watering inside, an untimed meter start', () => {
    assert.equal(excluded(win(0)), null);
    assert.equal(excluded(win(0, { rain: 2 })), 'rain');
    assert.equal(excluded(win(0, { rain: null })), 'no_rain_gauge');
    assert.equal(excluded(win(0, { rain: -1 })), 'rain_unusable');
    assert.equal(excluded(win(0, { overlapped: true })), 'other_watering');
    assert.equal(excluded(win(0, { unc: null })), 'no_meter_start');
    assert.equal(excluded(win(0, { unc: 2.5 })), 'no_meter_start');
    assert.equal(excluded(win(0, { unc: 2 })), null, 'two hours is the limit, as derive.mjs');
    assert.equal(excluded(win(0, { derived: 'imported' })), null, 'an imported start is taken as the source gave it');
  });
});

describe('coverage', () => {
  const w = win(0);
  test('arrived, with the gap before the onset reading and the meter start as its resolution', () => {
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.01, onset_h: 3, coverage: { n: 12, last_h: 12, gap_from_h: null, onset_gap_h: 1 } }, w),
      { state: 'arrived', lag_h: 3, resolution_h: 2 });
  });
  test('a gap longer than two hours before the rise: the arrival time is not known', () => {
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.01, onset_h: 5, coverage: { n: 6, last_h: 12, gap_from_h: 1, onset_gap_h: 4 } }, w), { state: 'gap', detail: 'gap_before_rise' });
    assert.equal(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.01, onset_h: 0.5, coverage: { n: 6, last_h: 12, gap_from_h: 1, onset_gap_h: 0.5 } }, w).state, 'arrived', 'a gap after the rise does not matter');
  });
  test('no rise: watched to the end, to the first long gap, or to where readings stop', () => {
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.001, onset_h: null, coverage: hourly() }, w), { state: 'no_rise', covered_to_h: 12, gap: false });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.001, onset_h: null, coverage: { n: 3, last_h: 9, gap_from_h: 3, onset_gap_h: null } }, w), { state: 'no_rise', covered_to_h: 3, gap: true });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.001, onset_h: null, coverage: { n: 2, last_h: 2, gap_from_h: null, onset_gap_h: null } }, w), { state: 'no_rise', covered_to_h: 2, gap: false });
  });
  test('a short gap at the end of the period counts as covered, like one inside it', () => {
    assert.equal(coveredTo({ last_h: 10.5, gap_from_h: null }, 12), 12);
    assert.equal(coveredTo({ last_h: 9.5, gap_from_h: null }, 12), 9.5);
    assert.equal(coveredTo({ last_h: 12, gap_from_h: 0 }, 12), 0, 'the first reading came more than two hours after the start');
  });
  test('no baseline, no good readings, an onset outside the period: cannot be timed', () => {
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: null, onset_h: null, coverage: null }, w), { state: 'gap', detail: 'not_timed' });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.01, onset_h: 1, coverage: { n: 0, last_h: null, gap_from_h: null, onset_gap_h: null } }, w), { state: 'gap', detail: 'no_readings' });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: 0.01, onset_h: 13, coverage: hourly() }, w), { state: 'gap', detail: 'not_timed' });
  });
  test('imported windows: rise and onset as the source gave them; no rise means watched to the end', () => {
    const imp = win(0, { derived: 'imported' });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 60, rise: 0.02, onset_h: 5.25 }, imp), { state: 'arrived', lag_h: 5.25, resolution_h: null });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 60, rise: 0, onset_h: null }, imp), { state: 'no_rise', covered_to_h: 24 });
    assert.deepEqual(timing({ probe_label: 'P1', depth_cm: 30, rise: null, onset_h: null }, imp), { state: 'gap', detail: 'not_timed' }, 'a simulated example with only before and after readings');
  });
});

describe('the clock', () => {
  test('fewer than eight arrivals: still learning, and says how many it has', () => {
    assert.deepEqual(clockFrom(lagsHistory([1, 1, 1, 1, 1, 1, 1]), 30), { state: 'learning', arrivals: 7, judged: 7, needed: 8 });
    assert.equal(R.MIN_ARRIVALS, 8);
  });
  test('median and 1.4826 x MAD; window is the middle +/- 3 spreads, from the meter start at the earliest', () => {
    const c = clockFrom(lagsHistory([1, 1.5, 2, 2, 2, 2.5, 3, 2]), 30);
    assert.equal(c.state, 'learned');
    assert.equal(c.middle_h, 2);
    assert.equal(c.spread_h, Math.round(1.4826 * 0.25 * 1000) / 1000);   // |x - 2| = 1, .5, 0, 0, 0, .5, 1, 0 → median 0.25
    assert.equal(c.half_h, Math.round(3 * 1.4826 * 0.25 * 1000) / 1000);
    assert.deepEqual([c.early_h, c.late_h], [Math.round((2 - c.half_h) * 1000) / 1000, Math.round((2 + c.half_h) * 1000) / 1000]);
    assert.deepEqual([c.arrivals, c.judged, c.share], [8, 8, 1]);
  });
  test('never narrower than +/- 30 minutes or the record\'s own step; never past the end of the period', () => {
    const same = clockFrom(lagsHistory([0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25]), 30);
    assert.deepEqual([same.spread_h, same.half_h, same.early_h, same.late_h], [0, 0.5, 0, 0.75]);
    const coarse = clockFrom(lagsHistory([2, 2, 2, 2, 2, 2, 2, 4]), 30);
    assert.deepEqual([coarse.half_h, coarse.resolution_h], [2, 2], 'a record timed in two-hour steps');
    const late = clockFrom(lagsHistory([10, 11, 12, 9, 10, 11, 12, 6]), 30);
    assert.equal(late.late_h, 12, 'capped at the 12-hour shallow period');
  });
  test('no-rises count in the share only when watched to the end of the period', () => {
    const h = [...lagsHistory([1, 1, 1, 1, 1, 1, 1, 1]), { at: T0 + 9e9, timing: { state: 'no_rise', covered_to_h: 12 } }, { at: T0 + 9.1e9, timing: { state: 'no_rise', covered_to_h: 4 } }];
    const c = clockFrom(h, 30);
    assert.deepEqual([c.arrivals, c.judged, c.share], [8, 9, 0.889]);
  });
});

describe('judging one watering', () => {
  const clock = clockFrom(lagsHistory([1, 1.5, 2, 2, 2, 2.5, 3, 2]), 30);   // about 0.9 to 3.1 h
  const now = T0 + 30 * 86_400_000;
  const p = { probe_label: 'P1', depth_cm: 30 };
  const j = (t, w = win(20)) => judge(w, p, t, clock, now);
  test('on time, early, later than usual: each with its observation, basis and uncertainty', () => {
    const on = j({ state: 'arrived', lag_h: 2, resolution_h: 1 });
    assert.deepEqual([on.status, on.detail, on.lag_h, on.provisional], ['on_time', null, 2, true]);
    assert.match(on.observation, /P1 at 11\.8 in rose 2 h after the meter started/);
    assert.match(on.inference, /^On time\. Usually .+ from 8 past waterings/);
    assert.deepEqual([on.support.resolution_h, on.support.coverage], [1, 'checked against the probe readings']);
    assert.equal(j({ state: 'arrived', lag_h: 0.25, resolution_h: 1 }).status, 'early');
    const late = j({ state: 'arrived', lag_h: 6, resolution_h: 1 });
    assert.deepEqual([late.status, late.detail], ['delayed', 'arrived_late']);
    assert.match(late.nextCheck, /valve opened on time/);
    assert.ok(late.alternatives.length >= 3);
  });
  test('no rise watched past the usual window: later than usual, for a probe that usually rises', () => {
    const d = j({ state: 'no_rise', covered_to_h: 12 });
    assert.deepEqual([d.status, d.detail], ['delayed', 'no_rise']);
    assert.match(d.observation, /did not rise within .+ with readings throughout/);
  });
  test('a probe that rose after fewer than 4 of 5 waterings: a missing rise is not called late', () => {
    const often = clockFrom(lagsHistory([1, 1, 1, 1, 1, 1, 1, 1, null, null, null]), 30);
    const d = judge(win(20), p, { state: 'no_rise', covered_to_h: 12 }, often, now);
    assert.deepEqual([d.status, d.detail], ['unknown', 'often_no_rise']);
    assert.match(d.inference, /rose after 8 of its last 11 waterings/);
  });
  test('the window still open: waiting; closed with readings missing: cannot tell, and why', () => {
    const w = win(20);
    const start = new Date(w.starts_at).getTime();
    const wait = judge(w, p, { state: 'no_rise', covered_to_h: 0.5, gap: false }, clock, start + 0.6 * H);
    assert.equal(wait.status, 'waiting');
    assert.equal(wait.expected_by, new Date(start + clock.late_h * H).toISOString());
    assert.equal(j({ state: 'no_rise', covered_to_h: 0.5, gap: false }).detail, 'readings_end');
    assert.equal(j({ state: 'no_rise', covered_to_h: 0.5, gap: true }).detail, 'sensor_gap');
    assert.equal(j({ state: 'gap', detail: 'gap_before_rise' }).detail, 'gap_before_rise');
  });
  test('rain, no gauge, no meter start, too little history: cannot tell, never a guess', () => {
    assert.equal(j({ state: 'arrived', lag_h: 2 }, win(20, { rain: 3 })).detail, 'rain');
    assert.equal(j({ state: 'arrived', lag_h: 2 }, win(20, { rain: null })).detail, 'no_rain_gauge');
    assert.equal(j({ state: 'arrived', lag_h: 2 }, win(20, { unc: null })).detail, 'no_meter_start');
    const young = judge(win(20), p, { state: 'arrived', lag_h: 2 }, clockFrom(lagsHistory([1, 2]), 30), now);
    assert.deepEqual([young.status, young.detail, young.lag_h, young.expected], ['unknown', 'not_enough_history', 2, null]);
    assert.equal(young.why, R.WHY.not_enough_history, 'the reason in plain words, for the screen');
  });
  test('headline: the worst status first, unknown only when nothing else', () => {
    assert.equal(headline([{ status: 'on_time' }, { status: 'delayed' }]), 'delayed');
    assert.equal(headline([{ status: 'unknown' }, { status: 'on_time' }]), 'on_time');
    assert.equal(headline([{ status: 'unknown' }]), 'unknown');
  });
});

describe('replay', () => {
  test('each watering is judged only against the waterings before it', () => {
    const ws = [...Array.from({ length: 8 }, (_, k) => win(k, { onset: 1 + (k % 3) * 0.25 })), win(8, { onset: 1.25 }), win(9, { onset: 7 })];
    const { waterings, clocks } = replay(ws, T0 + 40 * 86_400_000);
    const byDay = [...waterings].reverse();
    assert.ok(byDay.slice(0, 8).every((w) => w.probes[0].detail === 'not_enough_history'));
    assert.deepEqual([byDay[8].probes[0].status, byDay[9].probes[0].status], ['on_time', 'delayed']);
    assert.equal(clocks[0].clock.arrivals, 10, 'the clock now has learned from all ten');
    // Adding a later watering never changes how an earlier one was judged.
    const more = replay([...ws, win(10, { onset: 0.1 })], T0 + 40 * 86_400_000).waterings.reverse();
    assert.deepEqual(more.slice(0, 10).map((w) => w.probes[0].status), byDay.map((w) => w.probes[0].status));
  });
  test('rainy and untimed waterings teach nothing; origins and blocks never mix', () => {
    const ws = [
      ...Array.from({ length: 8 }, (_, k) => win(k, { onset: 1 })),
      ...Array.from({ length: 8 }, (_, k) => win(k, { onset: 9, origin: 'simulated', derived: 'imported' })),
      ...Array.from({ length: 8 }, (_, k) => win(k, { onset: 9, zone: 'z2' })),
      win(8, { onset: 9, rain: 4 }), win(9, { onset: 9, unc: null }),
    ];
    const { clocks, waterings } = replay(ws, T0 + 40 * 86_400_000);
    const z1 = clocks.find((c) => c.origin === 'observed' && c.zone_id === 'z1').clock;
    assert.deepEqual([z1.arrivals, z1.middle_h], [8, 1]);
    assert.equal(clocks.find((c) => c.origin === 'simulated').clock.middle_h, 9);
    assert.equal(clocks.find((c) => c.zone_id === 'z2' && c.origin === 'observed').clock.middle_h, 9);
    assert.equal(waterings.find((w) => w.id === 'w8' && w.origin === 'observed' && w.zone_id === 'z1' && w.rain_mm === 4).probes[0].detail, 'rain');
  });
  test('a probe never timed still gets a row, learning from nothing', () => {
    const { clocks } = replay([win(0, { rise: null, onset: null, derived: 'imported', origin: 'simulated' })], Date.now());
    assert.deepEqual(clocks.map((c) => [c.probe_label, c.clock.state, c.clock.arrivals]), [['P1', 'learning', 0]]);
    const b = blocks(clocks, new Map());
    assert.deepEqual([b[0].origin, b[0].depths[0].probes[0].clock.state, b[0].depths[0].probes[0].clock.detail], ['simulated', 'unavailable', 'not_enough_history']);
  });
  test('the Gallipoli-like pattern: a probe that rose after 9 of 10 waterings, then did not', () => {
    const lags = [0.25, 0.25, 0.5, 1.25, 1.25, 1, 1, 0.5, 0.5, 0.25];
    const ws = [...lags.map((l, k) => win(k, { onset: l, derived: 'imported', origin: 'public_reference' })), win(10, { onset: null, rise: 0, derived: 'imported', origin: 'public_reference' })];
    const last = replay(ws, Date.now()).waterings[0].probes[0];
    assert.deepEqual([last.status, last.detail], ['delayed', 'no_rise']);
    assert.equal(last.support.coverage, 'as recorded by the source');
  });
});

describe('notices', () => {
  const now = T0 + 20 * 86_400_000;
  const zones = new Map([['z1', 'North block']]);
  const when = (iso) => new Date(iso).toISOString().slice(0, 16);
  const judged = (k, status, { origin = 'observed', detail = 'no_rise', lag = null } = {}) => ({
    id: `w${k}`, zone_id: 'z1', origin, starts_at: day(k), source_id: `src:z1:${k}`,
    probes: [{ probe_label: 'P1', depth_cm: 30, status, detail: status === 'delayed' ? detail : null, lag_h: lag, expected: { early_h: 0, late_h: 1.5, middle_h: 0.5 } }],
  });
  test('one per watering with a late probe, on the farm\'s own records, in the last 14 days', () => {
    const out = notices([judged(19, 'delayed'), judged(18, 'on_time'), judged(2, 'delayed'), judged(17, 'delayed', { origin: 'simulated' }), judged(16, 'delayed', { detail: 'arrived_late', lag: 4 })], { now, zoneNames: zones, when });
    assert.deepEqual(out.map((n) => n.dedupKey), ['water-late:src:z1:19', 'water-late:src:z1:16']);
    const [a, b] = out;
    assert.deepEqual([a.category, a.severity, a.zoneId, a.evidence.origin, a.evidence.provisional], ['water-late', 'medium', 'z1', 'observed', true]);
    assert.match(a.title, /later than usual reaching the probes in North block/);
    assert.match(a.summary, /P1 at 11\.8 in \(usually within 1 h 30 min after the meter starts; no rise seen\)/);
    assert.match(b.summary, /this time 4 h/);
    assert.match(a.summary, /reason to check, not a diagnosis/);
    const words = out.map((n) => `${n.title} ${n.summary}`).join(' ');
    assert.doesNotMatch(words, /wast|leak|lost|saving|yield/i);
    assert.doesNotMatch(words, /°|\blat(itude)?\b|\blon(gitude)?\b|-?\d{1,3}\.\d{3,}/i, 'no coordinates in a notice');
    assert.deepEqual(Object.keys(a.evidence).sort(), ['basis', 'origin', 'probes', 'provisional', 'starts_at', 'window_source_id']);
  });
  test('closing: gone or no longer late → data changed; a later watering on time at those probes → passed', () => {
    const open = [
      { id: 'a1', evidence: { window_source_id: 'src:z1:5', probes: [{ label: 'P1', depth_cm: 30 }] } },
      { id: 'a2', evidence: { window_source_id: 'src:z1:6', probes: [{ label: 'P1', depth_cm: 30 }] } },
      { id: 'a3', evidence: { window_source_id: 'src:z1:7', probes: [{ label: 'P1', depth_cm: 30 }] } },
      { id: 'a4', evidence: { window_source_id: 'src:z1:1', probes: [{ label: 'P1', depth_cm: 30 }] } },
      { id: 'a5', evidence: { window_source_id: 'src:z1:9', probes: [{ label: 'P1', depth_cm: 30 }] } },
    ];
    const ws = [judged(9, 'delayed'), judged(8, 'on_time'), judged(7, 'delayed'), judged(6, 'on_time'), judged(4, 'delayed')];
    assert.deepEqual(toClose(open, ws, new Set(['src:z1:1'])), [
      { alertId: 'a1', reason: 'data_changed' }, { alertId: 'a2', reason: 'data_changed' }, { alertId: 'a3', reason: 'passed' },
    ], 'a4 is stored but older than the waterings read: left alone; a5 is still the newest and late');
  });
});
