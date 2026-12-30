// irrigation-recovery: before/after a repair, nearby unchanged blocks, placebo dates, follow-up.
// Made-up data only.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const R = await import('../../api/v1/farm/features/irrigation-recovery/rules.mjs');
const RIQ = await import('../../api/v1/farm/features/response-iq/rules.mjs');
const { responds, series, assessDepth, assess, followUp, readRepair, headline } = R;

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 3, 1, 6);
const at = (d) => new Date(T0 + d * DAY).toISOString();
// A watering on day d in a zone; `wet` says which depths respond (all three probes rise).
const ev = (zone, d, wet = { 30: true, 60: true }, { rain = 0, overlapped = false, origin = 'observed' } = {}) => ({
  id: `${zone}-${d}`, zone_id: zone, kind: 'event', starts_at: at(d), rain_mm: rain, overlapped, origin,
  probes: Object.entries(wet).flatMap(([depth, yes]) => [1, 2, 3].map((i) => ({ probe_label: `P${depth}-${i}`, depth_cm: Number(depth), rise: yes ? 0.01 : 0 }))),
});
// Days 0, 2, 4, ... with a pattern per watering index.
const block = (zone, n, pattern, opts) => Array.from({ length: n }, (_, k) => ev(zone, 2 * k, pattern(k), opts));
const repair = (over = {}) => ({ id: 'r1', zone_id: 'A', origin: 'observed', found_at: at(29), fixed_at: at(29.5), withdrawn_at: null, ...over });
const now = T0 + 100 * DAY;
// Block A: responds for waterings 0-9 (days 0-18), not for 10-14 (days 20-28), then after the
// repair (found day 29, fixed half a day later) waterings 15-19 (days 30-38) as `after` says.
const A = (after = () => true) => block('A', 20, (k) => ({ 30: k < 10 || (k >= 15 && after(k)), 60: true }));
const B = (pattern = () => true) => block('B', 20, (k) => ({ 30: pattern(k), 60: true }));
const run = (windows, { rep = repair(), repairs = [rep], neighbours = ['B', 'C'], t = now } = {}) => assess(rep, { series: series(windows), neighbours, repairs, now: t });
const d30 = (a) => a.depths.find((d) => d.depth_cm === 30);

describe('the response rule is response-iq\'s', () => {
  test('two of three at 0.003 or more; not three probes or a missing one: not judged', () => {
    const ps = (...r) => r.map((rise, i) => ({ probe_label: `P${i}`, depth_cm: 30, rise, onset_h: null, post_minus_pre: null }));
    for (const set of [[0.003, 0.003, 0], [0.003, 0.0029, 0], [0.01, 0.02, 0.05], [0, 0, 0], [0.01, 0.01]]) {
      const m = RIQ.majority(ps(...set), { depthCm: 30, kind: 'event' });
      assert.equal(responds(ps(...set)), m.state === 'shown' ? m.responds : null, JSON.stringify(set));
    }
    assert.equal(responds(ps(0.01, null, 0.01)), null);
    assert.deepEqual([R.RISE, R.DEEP_FROM_CM], [RIQ.RISE, RIQ.DEEP_FROM_CM]);
  });
  test('only waterings response-iq counts: rain-free, no other inside, depth judged', () => {
    const s = series([ev('A', 0), ev('A', 2, undefined, { rain: 3 }), ev('A', 4, undefined, { rain: null }), ev('A', 6, undefined, { overlapped: true }), { ...ev('A', 8), kind: 'control' }]);
    assert.deepEqual(s.get('observed|A').get(30).map((x) => x.at), [T0]);
  });
});

describe('a repaired block', () => {
  test('restored: back after the repair, beyond the unchanged neighbour and every placebo date', () => {
    const a = run([...A(), ...B()]);
    assert.deepEqual([a.state, a.partial], ['restored', false]);
    const d = d30(a);
    assert.deepEqual([d.state, d.before, d.after], ['restored', { responded: 0, of: 5 }, { responded: 5, of: 5 }]);
    assert.deepEqual([d.comparison.blocks.map((b) => b.zone_id), d.comparison.change, d.gain], [['B'], 0, 1]);
    assert.ok(d.placebo.dates >= 3 && d.placebo.largest_gain < 1);
    assert.match(d.observation, /At 11\.8 in, the probes rose after 5 of 5 rain-free waterings since the repair \(before it 0 of 5\)/);
    assert.match(d.observation, /Over the same dates the nearest block with no repair went from 5 of 5 to 5 of 5\./);
    assert.equal(d.provisional, true);
    assert.equal(a.depths.find((x) => x.depth_cm === 60).state, 'was_responding', 'the deep probes never lost their response');
    assert.equal(a.follow_up, null);
    assert.match(a.headline, /^Restored/);
  });
  test('not restored: the response has not come back, with a visit as the next check', () => {
    const a = run([...A((k) => k === 16), ...B()]);
    assert.equal(a.state, 'not_restored');
    const d = d30(a);
    assert.deepEqual([d.state, d.after], ['not_restored', { responded: 1, of: 5 }]);
    assert.match(d.inference, /has not come back/);
    assert.match(d.nextCheck, /Visit the block/);
    assert.equal(a.follow_up.due, new Date(now).toISOString());
    assert.match(a.headline, /Not restored at 11\.8 in/);
  });
  test('too early: fewer than three waterings since the repair, with a follow-up date', () => {
    const t = T0 + 33 * DAY;   // waterings on days 30 and 32 so far
    const a = run([...A(), ...B()].filter((w) => new Date(w.starts_at).getTime() <= t), { t });
    assert.equal(a.state, 'too_early');
    const d = d30(a);
    assert.deepEqual([d.after, d.follow_up.waterings_needed], [{ responded: 2, of: 2 }, 1]);
    assert.equal(d.follow_up.due, at(34), 'one more watering, two days after the last');
    assert.equal(a.follow_up.basis, 'estimated from how often this block was watered before the repair');
    assert.match(d.observation, /^At 11\.8 in, 2 rain-free waterings have been judged since the repair, and the probes rose after 2 \(before it 0 of 5\)\. At least 3 are needed\.$/);
    assert.match(d.nextCheck, /Look again on or after May 5, 2026, after about 1 more rain-free watering\./);
  });
  test('a farm-wide change is not put down to the repair', () => {
    const a = run([...A(), ...B((k) => k < 10 || k >= 15)]);
    const d = d30(a);
    assert.deepEqual([d.state, d.detail, d.gain], ['not_enough_data', 'change_not_beyond_comparison', 0]);
    assert.match(d.inference, /cannot be put down to the repair/);
  });
  test('no neighbour, or only one that had its own repair over the same dates: no comparison', () => {
    assert.equal(d30(run(A(), { neighbours: [] })).detail, 'no_comparison_block');
    const theirs = { id: 'r2', zone_id: 'B', origin: 'observed', found_at: at(25), fixed_at: at(26), withdrawn_at: null };
    assert.equal(d30(run([...A(), ...B()], { repairs: [repair(), theirs] })).detail, 'no_comparison_block');
    assert.equal(d30(run([...A(), ...B()], { repairs: [repair(), { ...theirs, withdrawn_at: at(27) }] })).state, 'restored', 'a withdrawn repair is left out');
  });
  test('too little history: few before, few placebo dates, few after once the 60 days are over', () => {
    const short = block('A', 20, (k) => ({ 30: k >= 15 }), {}).filter((w, k) => k >= 13);
    assert.equal(d30(run([...short, ...B()])).detail, 'few_before');
    const noPlacebo = A().filter((w, k) => k >= 10);
    assert.equal(d30(run([...noPlacebo, ...B()])).detail, 'few_placebo_dates');
    const fewAfter = A().filter((w, k) => k < 16);
    assert.equal(d30(run([...fewAfter, ...B()])).detail, 'few_after');
  });
  test('was responding before the problem was found: nothing to restore', () => {
    const fine = block('A', 20, () => ({ 30: true, 60: true }));
    const a = run([...fine, ...B()]);
    assert.deepEqual([a.state, a.detail], ['not_enough_data', 'was_responding']);
    assert.match(a.headline, /already rising/);
  });
  test('a block with no judged depth: says so', () => {
    const a = run(B());
    assert.deepEqual([a.state, a.detail, a.depths], ['not_enough_data', 'no_probes', []]);
  });
  test('waterings while the work order was open are left out; an earlier repair cuts the before period', () => {
    const during = [...A(), ...B(), ev('A', 29.5, { 30: true, 60: true })];
    assert.deepEqual(d30(run(during, { rep: repair({ found_at: at(29), fixed_at: at(29.9) }) })).after, { responded: 5, of: 5 });
    const earlier = { id: 'r0', zone_id: 'A', origin: 'observed', found_at: at(23), fixed_at: at(24), withdrawn_at: null };
    const d = d30(run([...A(), ...B()], { repairs: [repair(), earlier] }));
    assert.deepEqual(d.before, { responded: 0, of: 2 }, 'only days 26 and 28 are after the earlier repair');
    assert.equal(d.detail, 'few_before');
  });
  test('origins never mix: a simulated block does not compare with a real one', () => {
    const a = run([...A(), ...B(undefined).map((w) => ({ ...w, origin: 'simulated' }))]);
    assert.equal(d30(a).detail, 'no_comparison_block');
  });
  test('overall: partly restored, and any depth not restored wins', () => {
    const mix = block('A', 20, (k) => ({ 30: k < 10 || k >= 15, 60: k < 10 })).concat(block('B', 20, () => ({ 30: true })));
    const a = run(mix);
    assert.deepEqual([a.state, a.depths.map((d) => [d.depth_cm, d.state])], ['not_restored', [[30, 'restored'], [60, 'not_restored']]]);
    const partly = block('A', 20, (k) => ({ 30: k < 10 || k >= 15, 60: k < 10 || k >= 15 })).concat(block('B', 20, () => ({ 30: true })));
    const b = run(partly);
    assert.deepEqual([b.state, b.partial, b.depths.map((d) => d.state)], ['restored', true, ['restored', 'not_enough_data']]);
    assert.match(b.headline, /Restored at 11\.8 in; not yet clear/);
  });
  test('no claim of cause, loss or savings in any words', () => {
    const all = [run([...A(), ...B()]), run([...A(() => false), ...B()]), run([...A(), ...B((k) => k < 10 || k >= 15)])];
    assert.doesNotMatch(JSON.stringify(all), /wast|leak|lost|saving|yield|guarante/i);
  });
});

describe('follow-up date', () => {
  test('never before today, never past the 60 days; a block with no pattern gets two weeks', () => {
    const list = [{ at: T0 }, { at: T0 + 2 * DAY }, { at: T0 + 4 * DAY }];
    const f = followUp(list, { found: T0 + 5 * DAY, fixed: T0 + 6 * DAY, post: [], now: T0 + 50 * DAY });
    assert.equal(f.due, new Date(T0 + 50 * DAY).toISOString());
    const g = followUp([], { found: T0, fixed: T0 + DAY, post: [], now: T0 + DAY });
    assert.equal(g.due, new Date(T0 + 15 * DAY).toISOString());
    assert.match(g.basis, /14 days after the repair/);
    const late = followUp([{ at: T0 - 200 * DAY }, { at: T0 - 100 * DAY }], { found: T0, fixed: T0 + DAY, post: [], now: T0 + DAY });
    assert.equal(late.due, new Date(T0 + 61 * DAY).toISOString());
  });
});

describe('reading a repair', () => {
  const t = Date.UTC(2026, 11, 29, 12);
  const id = '11111111-2222-4333-8444-555555555555';
  const ok = { client_id: id, zone_id: id, found_at: '2026-12-20T08:00:00-06:00', fixed_at: '2026-12-21T15:30:00Z' };
  test('both work-order times are required, with their zone, and in order', () => {
    assert.deepEqual(readRepair(ok, t).input, { clientId: id, zoneId: id, visitId: null, foundAt: '2026-12-20T14:00:00.000Z', fixedAt: '2026-12-21T15:30:00.000Z', workOrder: null, what: null });
    for (const [body, error] of [
      [{ ...ok, found_at: undefined }, 'found_at_must_be_a_time_with_its_zone'],
      [{ ...ok, fixed_at: '2026-12-21 15:30' }, 'fixed_at_must_be_a_time_with_its_zone'],
      [{ ...ok, fixed_at: '2026-12-21T15:30:00' }, 'fixed_at_must_be_a_time_with_its_zone'],
      [{ ...ok, found_at: '2026-12-22T00:00:00Z' }, 'found_at_after_fixed_at'],
      [{ ...ok, fixed_at: '2026-12-30T00:00:00Z' }, 'fixed_at_is_in_the_future'],
      [{ ...ok, found_at: '2025-01-01T00:00:00Z' }, 'work_order_longer_than_a_year'],
      [{ ...ok, found_at: '2010-01-01T00:00:00Z', fixed_at: '2010-01-02T00:00:00Z' }, 'found_at_too_old'],
      [{ ...ok, client_id: 'x' }, 'client_id_must_be_an_id'],
      [{ ...ok, zone_id: 5 }, 'zone_id_must_be_an_id'],
      [{ ...ok, visit_id: 'v' }, 'visit_id_must_be_an_id_or_null'],
      [{ ...ok, work_order: 'x'.repeat(65) }, 'work_order_too_long'],
      [{ ...ok, what: 7 }, 'what_must_be_text'],
      [{ ...ok, extra: 1 }, 'unknown_field'],
      [[], 'invalid_body'], [null, 'invalid_body'],
    ]) assert.equal(readRepair(body, t).error, error, JSON.stringify(body));
  });
  test('words are tidied: control characters and runs of spaces go; empty is none', () => {
    const r = readRepair({ ...ok, work_order: '  WO-1\t17 ', what: 'Replaced\nthe   filter\u0007', visit_id: id.toUpperCase() }, t).input;
    assert.deepEqual([r.workOrder, r.what, r.visitId], ['WO-1 17', 'Replaced the filter', id]);
    assert.equal(readRepair({ ...ok, what: '   ' }, t).input.what, null);
  });
  test('headline words for each state', () => {
    assert.match(headline('too_early'), /Too early to tell/);
    assert.match(headline('not_enough_data', { detail: 'few_after' }), /^Not enough data to tell\. Fewer than 3/);
  });
});
