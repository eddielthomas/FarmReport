// pivot-coverage: the rules (pure) and the pass document check. Every number is made up.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  polar, shapeOf, place, readPass, judgePart, judgePivot, checksOf, spread, partFits, median, medianWithout,
  WARM_K, NEED, WINDOW_N, MIN_PIXELS, NEEDS_CHECKING, RULE,
} from '../../api/v1/farm/features/pivot-coverage/rules.mjs';
import { cleanLayout, checkPass, digestOf, isDay, ACCEPTS_QUALIFIED, MAX_PIXELS } from '../../api/v1/farm/features/pivot-coverage/contract.mjs';
import { finding, unavailable } from '../../api/v1/farm/features/_rf2/shared.mjs';
import { LAYOUT, CENTER, makePass, weekly, passDocument } from '../fixtures/pivot-coverage-passes.mjs';

const frame = { finding, unavailable };
const shape = () => shapeOf(LAYOUT).shape;
const LAST = '2026-08-30';
const TODAY = '2026-09-02';
// Ring 4 (165 to 220 m from the centre) runs 3 K warm all the way round.
const ring4 = (d) => (d >= 170 && d < 215 ? 3 : 0);
// Sector 4 (90° to 120°) runs 3 K warm from the centre out.
const sector4 = (_d, b) => (b > 92 && b < 118 ? 3 : 0);
const passes = (days, warmOn, opts = {}) => days.map((day, k) => makePass({ day, warm: warmOn(k), ...opts, bearing: opts.bearings?.[k] ?? null }));

describe('placing pixels under the pivot', () => {
  test('distance and bearing from the centre', () => {
    const east = polar(CENTER, CENTER[0] + 100 / (111_320 * Math.cos((CENTER[1] * Math.PI) / 180)), CENTER[1]);
    assert.ok(Math.abs(east.d - 100) < 0.01 && Math.abs(east.b - 90) < 0.01);
    const south = polar(CENTER, CENTER[0], CENTER[1] - 50 / 110_540);
    assert.ok(Math.abs(south.d - 50) < 0.01 && Math.abs(south.b - 180) < 0.01);
  });
  test('rings follow the towers unless rings are given; a part circle has its own sectors', () => {
    const s = shape();
    assert.deepEqual([s.rings, s.sectors, s.edges], [8, 12, [0, 55, 110, 165, 220, 275, 330, 385, 400]]);
    const part = shapeOf({ ...LAYOUT, arc_from_deg: 300, arc_to_deg: 60, rings_m: [200] }).shape;
    assert.deepEqual([part.span, part.sectors, part.rings, part.edges], [120, 4, 2, [0, 200, 400]]);
  });
  test('no centre or radius: missing geometry, said so', () => {
    assert.deepEqual(shapeOf({ ...LAYOUT, center: null }), { ok: false, missing: 'geometry' });
    assert.deepEqual(shapeOf({ ...LAYOUT, radius_m: null }), { ok: false, missing: 'geometry' });
    const r = judgePivot({ ...LAYOUT, center: null }, [], { today: TODAY, frame });
    assert.deepEqual([r.result.state, r.result.missing, r.checks.length], ['unavailable', 'geometry', 0]);
  });
  test('pixels are set aside: outside, outside the arc, masked, wheel tracks, the outer edge, no value', () => {
    const s = shape();
    const at = (d, b, extra = {}) => {
      const dx = d * Math.sin((b * Math.PI) / 180); const dy = d * Math.cos((b * Math.PI) / 180);
      return { lng: CENTER[0] + dx / (111_320 * Math.cos((CENTER[1] * Math.PI) / 180)), lat: CENTER[1] + dy / 110_540, residual_k: 1, uncertainty_k: 0.5, mask: null, ...extra };
    };
    assert.deepEqual(place(s, 30, at(410, 10)), { aside: 'outside' });
    assert.deepEqual(place(s, 30, at(200, 10, { mask: 'shadow' })), { aside: 'masked' });
    assert.deepEqual(place(s, 30, at(110 + 3, 10)), { aside: 'track' }, 'within the 5 m track buffer of the second tower');
    assert.deepEqual(place(s, 30, at(392, 10)), { aside: 'edge' }, 'within half a pixel of the outer edge');
    assert.deepEqual(place(s, 30, at(200, 10, { residual_k: null })), { aside: 'no_value' });
    assert.deepEqual(place(s, 30, at(200, 10, { uncertainty_k: null })), { aside: 'no_value' });
    assert.deepEqual(place(s, 30, at(200, 100)), { ring: 3, sector: 3 });
    const part = shapeOf({ ...LAYOUT, arc_from_deg: 300, arc_to_deg: 60 }).shape;
    assert.deepEqual(place(part, 30, at(200, 100)), { aside: 'outside' }, 'outside the swept arc');
    assert.deepEqual(place(part, 30, at(200, 10)), { ring: 3, sector: 2 });
  });
  test('a part smaller than a pixel is never read', () => {
    const s = shape();
    assert.equal(partFits(s, 0, 0, 30), false, 'the first ring is 55 m long but only about 14 m wide at its middle');
    assert.equal(partFits(s, 3, 0, 30), true);
    assert.equal(partFits(s, 3, 0, 70), false, '55 m rings cannot be read with 70 m pixels');
  });
});

describe('one pass', () => {
  test('a part reads against the rest of the same pivot on the same pass', () => {
    const s = shape();
    const p = readPass(s, makePass({ day: LAST, warm: ring4, base: 7 }));
    assert.equal(p.comparable, true);
    const inRing = p.parts.get('3:5'); const outside = p.parts.get('5:5');
    assert.ok(inRing.warm && inRing.excess_k > WARM_K, 'a warm ring stands out, whatever the whole field reads');
    assert.ok(!outside.warm && Math.abs(outside.excess_k) < 1);
    assert.ok(inRing.pixels >= MIN_PIXELS);
  });
  test('warm only when also warmer than the pixels\' own uncertainty', () => {
    const s = shape();
    const p = readPass(s, makePass({ day: LAST, warm: ring4, uncertainty: 4 }));
    assert.equal(p.parts.get('3:5').warm, false);
  });
  test('the rest of the pivot: the median once a part\'s own pixels are taken out', () => {
    assert.equal(medianWithout([1, 2, 3, 4, 5], [5]), 2.5);
    assert.equal(medianWithout([1, 2, 2, 9], [2]), 2);
    assert.equal(medianWithout([1, 2], [1, 2]), null);
  });
  test('a pass that sees under half of what it could read is not comparable', () => {
    const s = shape();
    const p = readPass(s, makePass({ day: LAST, mask: (_d, b) => (b < 220 ? 'cloud' : null) }));
    assert.equal(p.comparable, false);
    assert.ok(p.aside.masked > 0);
  });
});

describe('repeats over passes', () => {
  const s = shape();
  test('flagged when warm in 3 of the last 5 comparable passes', () => {
    const read = passes(weekly(LAST, 5), (k) => (k % 2 === 0 ? ring4 : () => 0)).map((p) => readPass(s, p));
    const j = judgePart(read, 3, 5);
    assert.deepEqual([j.state, j.flagged, j.warm, j.window.length], ['judged', true, 3, WINDOW_N]);
  });
  test('two of five is not a flag; four passes are too few to judge', () => {
    const two = passes(weekly(LAST, 5), (k) => (k < 2 ? ring4 : () => 0)).map((p) => readPass(s, p));
    assert.deepEqual([judgePart(two, 3, 5).state, judgePart(two, 3, 5).flagged], ['judged', false]);
    const four = passes(weekly(LAST, 4), () => ring4).map((p) => readPass(s, p));
    assert.equal(judgePart(four, 3, 5).state, 'too_few');
  });
  test('held back when the arm stood in much the same place at every warm pass', () => {
    const days = weekly(LAST, 5);
    const clustered = passes(days, () => ring4, { bearings: [10, 20, 30, 40, 50] }).map((p) => readPass(s, p));
    const j = judgePart(clustered, 3, 5);
    assert.deepEqual([j.flagged, j.held, j.order_checked], [false, true, true]);
    const spreadOut = passes(days, () => ring4, { bearings: [10, 100, 190, 280, 20] }).map((p) => readPass(s, p));
    assert.deepEqual([judgePart(spreadOut, 3, 5).flagged, judgePart(spreadOut, 3, 5).held], [true, false]);
    const unknown = passes(days, () => ring4).map((p) => readPass(s, p));
    assert.deepEqual([judgePart(unknown, 3, 5).flagged, judgePart(unknown, 3, 5).order_checked], [true, false]);
    assert.equal(spread([350, 10]), 20);
    assert.equal(spread([0, 90, 180, 270]), 270);
  });
});

describe('checks', () => {
  const s = shape();
  const judgeAll = (ps) => {
    const read = ps.map((p) => readPass(s, p));
    const out = [];
    for (let r = 0; r < s.rings; r += 1) for (let c = 0; c < s.sectors; c += 1) out.push(judgePart(read, r, c));
    return out;
  };
  test('a ring warm all the way round is one check: the nozzles along that stretch of the arm', () => {
    const checks = checksOf(s, judgeAll(passes(weekly(LAST, 5), () => ring4)));
    assert.equal(checks.length, 1);
    assert.deepEqual([checks[0].key, checks[0].kind, checks[0].from_m, checks[0].to_m], ['ring:4', 'ring', 165, 220]);
    assert.match(checks[0].title, /541 to 722 ft from the centre/);
    assert.match(checks[0].check, /nozzles/);
    assert.ok(checks[0].parts.every((p) => p.passes.length === WINDOW_N && p.warm >= NEED));
  });
  test('a wedge warm across the rings is one check: that sector\'s settings', () => {
    const checks = checksOf(s, judgeAll(passes(weekly(LAST, 5), () => sector4)));
    assert.equal(checks.length, 1);
    assert.deepEqual([checks[0].key, checks[0].kind, checks[0].from_deg, checks[0].to_deg], ['sector:4', 'sector', 90, 120]);
    assert.match(checks[0].title, /east to south-east/);
    assert.match(checks[0].check, /speed or depth setting/);
  });
  test('one warm part on its own is a check of its own', () => {
    const spot = (d, b) => (d > 230 && d < 270 && b > 32 && b < 58 ? 3 : 0);
    const checks = checksOf(s, judgeAll(passes(weekly(LAST, 5), () => spot)));
    assert.deepEqual(checks.map((c) => c.key), ['part:5:2']);
  });
});

describe('the whole answer', () => {
  test('no checked passes: nothing at all is shown', () => {
    const r = judgePivot(LAYOUT, [], { today: TODAY, frame });
    assert.deepEqual([r.result.state, r.result.reason, r.parts.length, r.checks.length], ['unavailable', 'no_data', 0, 0]);
    assert.match(r.result.note, /not an all-clear/);
  });
  test('too few passes: not judged, and said how many there are', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 3), () => ring4), { today: TODAY, frame });
    assert.deepEqual([r.result.state, r.checks.length, r.parts.length], ['unavailable', 0, 0]);
    assert.match(r.result.note, /3 so far/);
  });
  test('old passes are stale', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 5), () => ring4), { today: '2026-10-15', frame });
    assert.deepEqual([r.result.reason, r.result.judged_on], ['stale', LAST]);
  });
  test('pixels larger than every part: nothing judged, and said why', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 5), () => ring4, { pixel_m: 100 }), { today: TODAY, frame });
    assert.equal(r.result.state, 'unavailable');
    assert.match(r.result.note, /pixels are larger than its parts/);
  });
  test('passes that do not cover the pivot at all: said so', () => {
    const r = judgePivot({ ...LAYOUT, center: [-96.4, 41.0] }, passes(weekly(LAST, 5), () => ring4), { today: TODAY, frame });
    assert.equal(r.result.state, 'unavailable');
    assert.match(r.result.note, /no pixel fell under it/);
    assert.equal(r.parts.length, 0, 'nothing is drawn while nothing is judged');
  });
  test('a finding in the RF2 frame: provisional, with alternatives and a next check', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 5), () => ring4), { today: TODAY, frame });
    assert.equal(r.result.state, 'shown');
    assert.equal(r.result.provisional, true);
    assert.ok(r.result.alternatives.length >= 5 && r.result.nextCheck && r.result.support.judged_parts > 0);
    assert.ok(r.result.alternatives.some((a) => /arm was at each pass is not known/.test(a)));
    assert.equal(r.checks.length, 1);
    assert.equal(r.parts.length, 8 * 12);
    assert.ok(r.parts.some((p) => p.state === 'flagged') && r.parts.some((p) => p.state === 'unseen'));
  });
  test('nothing flagged is not called an all-clear', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 5), () => () => 0), { today: TODAY, frame });
    assert.deepEqual([r.result.state, r.checks.length], ['shown', 0]);
    assert.match(r.result.inference, /not an all-clear/);
  });
  test('no word claims a cause, a loss or a prediction', () => {
    const r = judgePivot(LAYOUT, passes(weekly(LAST, 5), () => ring4), { today: TODAY, frame });
    const words = JSON.stringify([r.result, r.checks]);
    for (const bad of [/\bleak/i, /\bloss\b/i, /\byield/i, /\bsaving/i, /\bwaste/i, /predict/i, /will (fail|fall|drop)/i, /\bis blocked\b/i, /%/]) assert.doesNotMatch(words, bad);
    assert.match(r.result.inference, /does not say what is wrong/);
  });
  test('the label and the rule say "needs checking" and "provisional"', () => {
    assert.equal(NEEDS_CHECKING, 'Needs checking before use: not yet validated against field reports');
    assert.equal(RULE.provisional, true);
    assert.equal(median([3, 1, 2]), 2);
  });
});

describe('what may come in', () => {
  const ok = { name: 'North pivot', center: { lng: -96.5, lat: 41 }, radius_m: 400, towers_m: [55, 110] };
  test('a pivot entered by hand, or linked to a studio pivot', () => {
    const a = cleanLayout(ok);
    assert.deepEqual([a.value.center, a.value.sector_deg, a.value.track_buffer_m, a.value.arc_from_deg], [[-96.5, 41], 30, 10, null]);
    const b = cleanLayout({ name: 'P', twin_id: 'pivot-1', towers_m: [50] });
    assert.deepEqual([b.value.twin_id, b.value.center, b.value.radius_m], ['pivot-1', null, null]);
  });
  test('bad pivots are refused with a reason', () => {
    const bad = (over, error) => assert.equal(cleanLayout({ ...ok, ...over }).error, error, JSON.stringify(over));
    bad({ name: '' }, 'invalid_name');
    bad({ name: 'x'.repeat(81) }, 'invalid_name');
    bad({ center: { lng: 200, lat: 0 } }, 'invalid_center');
    bad({ radius_m: 5 }, 'invalid_radius');
    bad({ towers_m: [] }, 'invalid_towers');
    bad({ towers_m: [110, 55] }, 'invalid_towers');
    bad({ towers_m: [55, 500] }, 'invalid_towers');
    bad({ arc_from_deg: 10 }, 'invalid_arc');
    bad({ arc_from_deg: 10, arc_to_deg: 12 }, 'invalid_arc');
    bad({ sector_deg: 5 }, 'invalid_sector');
    bad({ rings_m: [300, 100] }, 'invalid_rings');
    bad({ track_buffer_m: 99 }, 'invalid_track_buffer');
    bad({ twin_id: 'Bad Id' }, 'invalid_twin_id');
    bad({ twin_id: 'p1' }, 'twin_or_center');
    bad({ zone_id: 'nope' }, 'invalid_zone_id');
    bad({ colour: 'red' }, 'unknown_field');
    assert.equal(cleanLayout([]).error, 'invalid_body');
  });
  test('a pass document is checked field by field; missing values carry a reason', () => {
    const doc = passDocument(makePass({ day: LAST }));
    assert.deepEqual(checkPass(doc), { ok: true });
    const with_ = (f) => { const d = structuredClone(doc); f(d); return checkPass(d); };
    assert.deepEqual(with_((d) => { d.contract = 'zone_science'; }), { ok: false, error: 'wrong_contract', at: '$.contract' });
    assert.deepEqual(with_((d) => { d.version = '2.0.0'; }), { ok: false, error: 'unsupported_version', at: '$.version' });
    assert.deepEqual(with_((d) => { d.extra = 1; }), { ok: false, error: 'unexpected_field', at: '$.extra' });
    assert.deepEqual(with_((d) => { d.pixels[0].residual_k = null; }), { ok: false, error: 'missing_null_reason', at: '$.pixels[0].null_reason' });
    assert.deepEqual(with_((d) => { d.pixels[0].residual_k = null; d.pixels[0].null_reason = 'CLOUD'; }), { ok: true });
    assert.deepEqual(with_((d) => { d.pixels[0].mask = 'hedge'; }), { ok: false, error: 'invalid_value', at: '$.pixels[0].mask' });
    assert.deepEqual(with_((d) => { d.pass.pixel_m = 0; }), { ok: false, error: 'invalid_value', at: '$.pass.pixel_m' });
    assert.deepEqual(with_((d) => { d.pass.day = '2026-02-30'; }), { ok: false, error: 'invalid_value', at: '$.pass.day' });
    assert.deepEqual(with_((d) => { d.pass.observed_at = '2026-08-29T17:00:00Z'; }), { ok: true });
    assert.deepEqual(with_((d) => { d.pass.observed_at = '2026-08-20T17:00:00Z'; }), { ok: false, error: 'invalid_value', at: '$.pass.observed_at' });
    assert.deepEqual(with_((d) => { d.pixels = []; }), { ok: false, error: 'invalid_value', at: '$.pixels' });
    assert.deepEqual(with_((d) => { d.pixels = Array.from({ length: MAX_PIXELS + 1 }, () => d.pixels[0]); }), { ok: false, error: 'too_many_pixels', at: '$.pixels' });
  });
  test('a document that calls itself QUALIFIED is refused until the contract is agreed', () => {
    assert.equal(ACCEPTS_QUALIFIED, false);
    const doc = passDocument(makePass({ day: LAST }), { maturity: 'QUALIFIED', development_only: false });
    assert.deepEqual(checkPass(doc), { ok: false, error: 'qualified_needs_agreement', at: '$.maturity' });
  });
  test('an impossible day is refused, not thrown', () => {
    assert.deepEqual(['2026-13-01', '2026-02-30', '2026-00-10', 'x', '2026-02-28'].map(isDay), [false, false, false, false, true]);
    const doc = passDocument(makePass({ day: LAST }));
    doc.pass.day = '2026-13-01';
    assert.deepEqual(checkPass(doc), { ok: false, error: 'invalid_value', at: '$.pass.day' });
  });
  test('the digest does not depend on key order', () => {
    const doc = passDocument(makePass({ day: LAST }));
    const shuffled = Object.fromEntries(Object.entries(doc).reverse());
    assert.equal(digestOf(doc), digestOf(shuffled));
    assert.match(digestOf(doc), /^[0-9a-f]{64}$/);
  });
});
