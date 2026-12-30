// drainage-watch rules: wettings, recessions, peers on similar soil, the flag and its words.
// Made-up records only (tests/fixtures/drainage-watch-data.mjs).
//   node --test tests/unit/drainage-watch.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
// The feature module imports the database pool; it is never used here (as response-iq's test).
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const R = await import('../../api/v1/farm/features/drainage-watch/rules.mjs');
const { H, DAY, START, series, gauge, rainsEvery, RAMP_H } = await import('../fixtures/drainage-watch-data.mjs');

const wet = (s, hours = 3) => ({ start: s, end: s + hours * H, kinds: ['rain'] });
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg ?? ''} ${a} vs ${b}`);

describe('rain from the farm\'s own gauge', () => {
  test('a rain of 0.25 in or more counts; a small one does not; a dry spell longer than 6 hours ends it', () => {
    const rains = [[START + 2 * DAY, 4, 3], [START + 5 * DAY, 1, 3], [START + 9 * DAY, 2, 2], [START + 9 * DAY + 10 * H, 2, 2]];
    const got = R.rainWettings(gauge({ days: 12, rains }));
    assert.deepEqual(got.map((w) => [w.start, w.end, w.mm, w.at_least]), [
      [START + 2 * DAY, START + 2 * DAY + 3 * H, 12, false],
    ], 'the 3 mm rain is too small; the two 4 mm halves 8 hours apart are two small rains, not one of 8 mm');
  });
  test('rain with dry hours of 6 or fewer between is one rain', () => {
    const rains = [[START + 2 * DAY, 2, 2], [START + 2 * DAY + 6 * H, 2, 2]];
    const [w] = R.rainWettings(gauge({ days: 4, rains }));
    assert.deepEqual([w.mm, w.start, w.end], [8, START + 2 * DAY, START + 2 * DAY + 8 * H]);
  });
  test('a failed reading inside a rain makes its total "at least"; a failed reading is never zero rain', () => {
    const s = START + 2 * DAY;
    const [w] = R.rainWettings(gauge({ days: 4, rains: [[s, 4, 3]], failed: (t) => t === s + 2 * H }));
    assert.deepEqual([w.mm, w.at_least], [8, true]);
    assert.deepEqual(R.rainWettings(gauge({ days: 4, failed: () => true })), []);
  });
  test('a once-a-day gauge: the rain fell since the reading before, at most a day back', () => {
    const t0 = START + 8 * H;
    const got = R.rainWettings([{ t: t0, v: 0, ok: true }, { t: t0 + DAY, v: 15, ok: true }, { t: t0 + 2 * DAY, v: 0, ok: true }]);
    assert.deepEqual(got.map((w) => [w.start, w.end, w.mm]), [[t0, t0 + DAY, 15]]);
  });
  test('rains and waterings within a day of each other are one wetting', () => {
    const s = START + 2 * DAY;
    const got = R.mergeWettings([
      { kind: 'rain', start: s, end: s + 3 * H, mm: 12, at_least: false },
      { kind: 'watering', start: s + 20 * H, end: s + 23 * H },
      { kind: 'watering', start: s + 5 * DAY, end: s + 5 * DAY + 2 * H },
    ]);
    assert.deepEqual(got.map((w) => [w.kinds, w.rain_mm, w.end]), [[['rain', 'watering'], 12, s + 23 * H], [['watering'], null, s + 5 * DAY + 2 * H]]);
  });
});

describe('one probe after one wetting', () => {
  const s = START + 2 * DAY;
  test('the hours from the peak until it is half-way back to the baseline', () => {
    for (const half of [12, 30, 70]) {
      const r = R.recession(series({ days: 12, half, wettings: [s] }), wet(s), null, 'shallow');
      assert.equal(r.state, 'measured');
      near(r.hours, half, 1, `half ${half}`);
      near(r.rise, 0.06, 1e-6);
    }
  });
  test('a deep probe still climbing when the window closes is followed to its top', () => {
    // A slow 60 cm probe: it climbs for 30 hours, past the 24-hour window after the rain ended.
    const pts = []; const peakAt = s + 30 * H;
    for (let t = START; t < START + 12 * DAY; t += H) {
      const v = t < s ? 0.3 : t < peakAt ? 0.3 + (0.03 * (t - s)) / (30 * H) : 0.3 + 0.03 * 0.5 ** ((t - peakAt) / (40 * H));
      pts.push({ t, v: Math.round(v * 1e6) / 1e6 });
    }
    const r = R.recession(pts, wet(s), null, 'deep');
    assert.equal(r.state, 'measured');
    near(r.hours, 40, 1);
  });
  test('wetted again before half-way: "at least" the hours it had been drying', () => {
    const next = s + 30 * H;
    const r = R.recession(series({ days: 12, half: 60, wettings: [s, next] }), wet(s), next, 'shallow');
    assert.deepEqual([r.state, r.why], ['at_least', 'next_wetting']);
    near(r.hours, 30 - RAMP_H - 1, 1);
    // Water the probe saw that no record shows (a shower the gauge missed) also stops it.
    const unseen = R.recession(series({ days: 12, half: 60, wettings: [s, next] }), wet(s), null, 'shallow');
    assert.deepEqual([unseen.state, unseen.why], ['at_least', 'rewetted']);
  });
  test('not half-way back within a week: "more than" a week, not a number made up', () => {
    const r = R.recession(series({ days: 14, half: 400, wettings: [s] }), wet(s), null, 'shallow');
    assert.deepEqual([r.state, r.why], ['at_least', 'week']);
    near(r.hours, 168, 1);
  });
  test('the records end first: "at least" up to the last reading', () => {
    const r = R.recession(series({ days: 4, half: 100, wettings: [s] }), wet(s), null, 'shallow');
    assert.deepEqual([r.state, r.why], ['at_least', 'records_end']);
  });
  test('a gap of more than 6 hours breaks it: no answer, never a guess', () => {
    const gap = (t) => t > s + 10 * H && t < s + 18 * H;
    const r = R.recession(series({ days: 12, half: 30, wettings: [s], gap }), wet(s), null, 'shallow');
    assert.deepEqual([r.state, r.why], ['unavailable', 'gap']);
    const short = (t) => t > s + 10 * H && t < s + 14 * H;   // 4 hours missing: bridged
    assert.equal(R.recession(series({ days: 12, half: 30, wettings: [s], gap: short }), wet(s), null, 'shallow').state, 'measured');
    const atPeak = (t) => t > s - H && t < s + 20 * H;
    assert.deepEqual(R.recession(series({ days: 12, half: 30, wettings: [s], gap: atPeak }), wet(s), null, 'shallow').why, 'gap');
  });
  test('a rise under 0.6 percentage points is not a wetting at this depth; no baseline, no answer', () => {
    const small = R.recession(series({ days: 12, half: 30, rise: 0.005, wettings: [s] }), wet(s), null, 'shallow');
    assert.deepEqual([small.state, small.why], ['unavailable', 'small_rise']);
    const late = R.recession(series({ start: s, days: 10, half: 30, wettings: [s] }), wet(s), null, 'shallow');
    assert.deepEqual([late.state, late.why], ['unavailable', 'no_baseline']);
  });
});

describe('middles and verdicts', () => {
  test('a median is "at least" only when a lower bound sits at or below its middle', () => {
    assert.deepEqual(R.medianBounded([{ h: 10, atLeast: false }, { h: 30, atLeast: false }, { h: 200, atLeast: true }]), { h: 30, atLeast: false });
    assert.deepEqual(R.medianBounded([{ h: 10, atLeast: true }, { h: 30, atLeast: false }, { h: 40, atLeast: false }]), { h: 30, atLeast: true });
    assert.deepEqual(R.medianBounded([{ h: 10, atLeast: false }, { h: 30, atLeast: false }]), { h: 20, atLeast: false });
    assert.equal(R.medianBounded([]), null);
  });
  test('slower means half again as long and 12 hours more; a lower bound decides only what it can', () => {
    const x = (h, atLeast = false) => ({ h, atLeast });
    assert.equal(R.verdict(x(60), x(30)), 'slower');
    assert.equal(R.verdict(x(40), x(30)), 'not_slower', '1.33 times');
    assert.equal(R.verdict(x(15), x(6)), 'not_slower', '2.5 times but only 9 hours more');
    assert.equal(R.verdict(x(100, true), x(30)), 'slower', 'more than 100 against 30');
    assert.equal(R.verdict(x(20, true), x(30)), 'undecided', 'more than 20 could be anything');
    assert.equal(R.verdict(x(20), x(30, true)), 'not_slower', 'peers took more than 30: 20 is not slower');
    assert.equal(R.verdict(x(90), x(30, true)), 'undecided');
    assert.equal(R.verdict(x(90, true), x(30, true)), 'undecided');
  });
  test('flagged: at least 3 of the last 6 decided and two thirds of them; fewer than 3 decided says nothing', () => {
    const c = (verdict, i) => ({ start: 100 - i, verdict });
    const of = (...v) => v.map(c);
    assert.equal(R.judge(of('slower', 'slower', 'slower')).flagged, true);
    assert.equal(R.judge(of('slower', 'slower', 'slower', 'not_slower', 'slower', 'not_slower')).flagged, true, '4 of 6');
    assert.equal(R.judge(of('slower', 'slower', 'slower', 'not_slower', 'not_slower', 'not_slower')).flagged, false, '3 of 6');
    assert.equal(R.judge(of('slower', 'slower', 'undecided', 'undecided')).flagged, null, 'two decided');
    const j = R.judge(of('undecided', 'slower', 'not_slower', 'slower', 'slower', 'slower', 'slower', 'not_slower'));
    assert.deepEqual([j.judged, j.slower], [6, 5], 'the newest six decided, undecided ones skipped');
  });
});

describe('soil, height and greenness', () => {
  const soil = (soils, drainage) => ({ data: { soils, drainage, others: 0, mapped: 1 } });
  test('the soil covering half or more names the zone; else its drainage class; else none', () => {
    assert.deepEqual(R.soilOf(soil([{ name: 'Clarion loam', share: 0.7 }], [{ name: 'Well drained', share: 0.9 }])),
      { state: 'known', unit: 'Clarion loam', unit_share: 0.7, drainage: 'Well drained', drainage_share: 0.9 });
    assert.deepEqual(R.soilOf(soil([{ name: 'A', share: 0.4 }, { name: 'B', share: 0.35 }], [{ name: 'Poorly drained', share: 0.75 }])),
      { state: 'known', unit: null, unit_share: null, drainage: 'Poorly drained', drainage_share: 0.75 });
    assert.equal(R.soilOf(soil([{ name: 'A', share: 0.4 }], [{ name: 'Not rated', share: 0.8 }])).why, 'mixed');
    assert.deepEqual([R.soilOf(null).why, R.soilOf({ failed: true }).why, R.soilOf({ none: 'no_map' }).why, R.soilOf(soil([], []), { access: false }).why],
      ['not_looked_up', 'failed', 'no_map', 'no_access']);
  });
  test('low ground as the orchard\'s rule: within 10 ft of the lowest zone\'s middle height; too level to tell', () => {
    const t = new Map([['a', { low_ft: 900, high_ft: 904, slope_shares: [0.9, 0.1, 0, 0, 0] }], ['b', { low_ft: 915, high_ft: 925 }], ['c', { low_ft: 906, high_ft: 908 }]]);
    const h = R.heights(['a', 'b', 'c', 'd'], t);
    assert.deepEqual(h.get('a'), { low_ground: 'low', above_lowest_ft: 0, level_share: 0.9 });
    assert.deepEqual([h.get('b').low_ground, h.get('b').above_lowest_ft], ['not_low', 18]);
    assert.deepEqual([h.get('c').low_ground, h.get('d').low_ground], ['low', 'unknown']);
    const flat = R.heights(['a', 'c'], t);
    assert.deepEqual([flat.get('a').low_ground, flat.get('c').low_ground], ['level', 'level']);
    assert.equal(R.heights(['a', 'b'], t, { access: false }).get('a').low_ground, 'unknown');
  });
  test('greenness after a slow wetting: the first day 5 to 30 days on with the zone and two peers read', () => {
    const s = START;
    const day = (n) => new Date(s + n * DAY).toISOString().slice(0, 10);
    const zone = new Map([[day(3), 0.5], [day(8), 0.55], [day(40), 0.5]]);
    const p1 = new Map([[day(8), 0.7], [day(40), 0.7]]);
    const p2 = new Map([[day(8), 0.72]]);
    assert.deepEqual(R.greenAfter([s], zone, [p1, p2]), { spells: 1, compared: 1, behind: 1, dates: [day(8)] });
    assert.deepEqual(R.greenAfter([s], zone, [p1]), { spells: 1, compared: 0, behind: 0, dates: [] }, 'one peer is not enough');
    const close = new Map([[day(8), 0.65]]);
    assert.equal(R.greenAfter([s], close, [p1, p2]).behind, 0, '0.06 below is not behind');
    const days = R.greenByDay([{ date: `${day(8)}T17:00:00Z`, value: 0.6, status: 'ok' }, { date: `${day(9)}T17:00:00Z`, value: 0.3, status: 'unconfirmed' }]);
    assert.deepEqual([...days], [[day(8), 0.6]], 'only trusted readings');
  });
});

// A whole farm: zones [id, name, half] on one soil, one farm-wide gauge, probes at 30 cm.
function farm({ zones, rains = rainsEvery(), days = 40, soil = () => ({ state: 'known', unit: 'Clarion loam', unit_share: 0.7, drainage: 'Well drained', drainage_share: 1 }), gap = () => () => false, height = new Map(), green = null, depth = 30 }) {
  const wettings = rains.map(([s]) => s);
  return R.analyse({
    tz: 'America/Chicago',
    zones: zones.map(([id, name]) => ({ id, name })),
    probes: zones.map(([id, , half]) => ({ id: `p-${id}`, zone_id: id, depth_cm: depth, origin: 'observed', series: series({ days, half, wettings, gap: gap(id) }) })),
    gauges: [{ id: 'g', zone_id: null, origin: 'observed', readings: gauge({ days, rains }) }],
    waterings: [],
    soil: new Map(zones.map(([id]) => [id, soil(id)])),
    height, green,
  });
}
const FOUR = [['n', 'North', 60], ['s', 'South', 20], ['e', 'East', 22], ['w', 'West', 18]];

describe('the RF2 switch', () => {
  test('off: no routes, and the handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/drainage-watch/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    assert.deepEqual(mod.ROUTES.map((r) => [r.method, r.path, r.capability, r.reading, r.needs]),
      [['GET', '/farm/farms/:farmId/drainage-watch', 'drainage-watch', true, 'view']]);
    let status = null;
    await mod.ROUTES[0].handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (code) => { status = code; }, end: () => {} }, {});
    assert.equal(status, 404);
  });
});

describe('the whole farm', () => {
  test('a zone that dries slower than its same-soil peers after every rain heads the list, with its evidence', () => {
    const height = R.heights(['n', 's', 'e', 'w'], new Map([['n', { low_ft: 900, high_ft: 902 }], ['s', { low_ft: 915, high_ft: 925 }], ['e', { low_ft: 914, high_ft: 920 }], ['w', { low_ft: 918, high_ft: 926 }]]));
    const out = farm({ zones: FOUR, height });
    assert.equal(out.check.length, 1);
    const [top] = out.check;
    assert.deepEqual([top.rank, top.zone_name, top.low_ground, top.soil.unit, top.bands], [1, 'North', 'low', 'Clarion loam', ['shallow']]);
    const north = out.units.find((u) => u.zone_id === 'n');
    assert.deepEqual([north.flagged, north.judged, north.slower, north.peer_basis, north.peer_zones.length], [true, 4, 4, 'same_soil', 3]);
    const r = north.result;
    assert.equal(r.state, 'shown');
    assert.match(r.observation, /After each of the last 4 rains we could compare, the soil at 12 in took longer to dry half-way back than in 3 zones on the same soil \(Clarion loam\): typically [23]\.\d times as long, about 2\.\d days against about 20 hours\.$/);
    assert.match(r.uncertainty, /^Based on 4 comparisons, each against 3 zones, from one probe in this zone at this depth\. A probe reads a small patch of soil\. The settings are provisional/);
    assert.match(r.inference, /does not say why/);
    assert.match(r.nextCheck, /lowest part of this zone/);
    assert.ok(r.alternatives.length >= 3 && r.provisional === true);
    assert.equal(r.support.judged, 4);
    assert.ok(north.compared.every((c) => c.verdict === 'slower' && c.peers === 3 && /^2026-07-/.test(c.day) && c.kinds[0] === 'rain'));
    for (const id of ['s', 'e', 'w']) {
      const u = out.units.find((x) => x.zone_id === id);
      assert.deepEqual([u.flagged, u.result.state], [false, 'shown'], id);
      assert.match(u.result.observation, /dried about as fast as in 3 zones on the same soil/);
    }
    const words = JSON.stringify(out);
    assert.doesNotMatch(words, /tile damage|broken tile|damaged|wasted|leak|clogged|blocked drain/i);
  });
  test('fewer than two other zones on the same or similar soil: no comparison, said plainly', () => {
    const out = farm({ zones: FOUR.slice(0, 2) });
    assert.equal(out.check.length, 0);
    for (const u of out.units) assert.deepEqual([u.result.state, u.result.detail, u.flagged], ['unavailable', 'no_similar_soil', null]);
    assert.match(out.units[0].result.say, /Fewer than 2 other zones/);
  });
  test('similar soil by drainage class when too few share the soil itself', () => {
    const units = { n: 'A loam', s: 'B loam', e: 'C loam', w: 'D loam' };
    const out = farm({ zones: FOUR, soil: (id) => ({ state: 'known', unit: units[id], unit_share: 0.6, drainage: 'Poorly drained', drainage_share: 0.8 }) });
    const north = out.units.find((u) => u.zone_id === 'n');
    assert.deepEqual([north.flagged, north.peer_basis], [true, 'similar_soil']);
    assert.match(north.result.observation, /similar soil \(poorly drained\)/);
  });
  test('no soil map: not compared with zones of unknown soil', () => {
    const out = farm({ zones: FOUR, soil: () => ({ state: 'none', why: 'not_looked_up' }) });
    assert.deepEqual(out.units.map((u) => u.result.detail), ['not_looked_up', 'not_looked_up', 'not_looked_up', 'not_looked_up']);
    const none = farm({ zones: FOUR, soil: () => ({ state: 'none', why: 'no_access' }) });
    assert.match(none.units[0].result.say, /soil and land profile/);
  });
  test('too few rains: no answer yet', () => {
    const out = farm({ zones: FOUR, rains: rainsEvery({ count: 2 }) });
    const north = out.units.find((u) => u.zone_id === 'n');
    assert.deepEqual([north.result.detail, north.result.judged, north.flagged], ['too_few_events', 2, null]);
    assert.match(north.result.say, /only 2 rains or waterings could be compared/);
  });
  test('probe gaps after most rains: no answer, and the gaps are not read as dry soil', () => {
    const rains = rainsEvery();
    const gap = (id) => (id === 'n' ? (t) => rains.some(([s]) => t > s + 8 * H && t < s + 20 * H) : () => false);
    const out = farm({ zones: FOUR, gap });
    const north = out.units.find((u) => u.zone_id === 'n');
    assert.deepEqual([north.result.detail, north.counts.gaps, north.flagged], ['probe_gaps', 4, null]);
    assert.match(north.result.say, /not counted as dry/);
    assert.equal(out.check.length, 0);
  });
  test('no rain on record: said so; zones without probes and probes without a zone are counted, not judged', () => {
    const out = R.analyse({
      zones: [{ id: 'n', name: 'North' }, { id: 'x', name: 'Empty' }],
      probes: [{ id: 'p', zone_id: 'n', depth_cm: 30, origin: 'observed', series: series({ days: 10 }) }, { id: 'q', zone_id: null, depth_cm: 30, origin: 'observed', series: [] }],
      gauges: [], waterings: [], soil: new Map(), height: new Map(),
    });
    assert.deepEqual([out.units[0].result.detail, out.zones_without_probes, out.unzoned_probes], ['no_wetting', 1, 1]);
  });
  test('greenness behind its peers after the slow wettings is shown beside the flag, not in it', () => {
    const rains = rainsEvery();
    const day = (t, n) => new Date(t + n * DAY).toISOString().slice(0, 10);
    const green = new Map(FOUR.map(([id]) => [id, new Map(rains.map(([s]) => [day(s, 6), id === 'n' ? 0.55 : 0.72]))]));
    const out = farm({ zones: FOUR, green });
    assert.deepEqual(out.check[0].greenness, { spells: 4, compared: 4, behind: 4, dates: rains.map(([s]) => day(s, 6)) });
    const without = farm({ zones: FOUR });
    assert.equal(without.check[0].greenness, null);
    assert.equal(without.units.find((u) => u.zone_id === 'n').slower, out.units.find((u) => u.zone_id === 'n').slower);
  });
  test('ranked by how often slower, then by how much', () => {
    const zones = [['n', 'North', 70], ['m', 'Middle', 45], ['s', 'South', 18], ['e', 'East', 20], ['w', 'West', 19], ['v', 'Vale', 21]];
    const out = farm({ zones });
    assert.deepEqual(out.check.map((c) => [c.rank, c.zone_name]), [[1, 'North'], [2, 'Middle']]);
  });
  test('the same input gives the same answer', () => {
    assert.deepEqual(farm({ zones: FOUR }), farm({ zones: FOUR }));
  });
  test('a deep band is judged on its own, against deep probes only', () => {
    const out = farm({ zones: FOUR, depth: 60 });
    assert.deepEqual(out.units.map((u) => u.band), ['deep', 'deep', 'deep', 'deep']);
    assert.match(out.units.find((u) => u.zone_id === 'n').result.observation, /at 24 in/);
  });
  test('slower some of the time: the typical figures are said to be for those times only', () => {
    const c = (verdict, i, zoneH, peerH) => ({ start: START + i * 8 * DAY, kinds: ['rain'], verdict, zone_h: zoneH, zone_at_least: false, peer_h: peerH, peer_at_least: false, ratio: Math.round((zoneH / peerH) * 10) / 10 });
    const window = [c('slower', 5, 50, 20), c('slower', 4, 60, 20), c('not_slower', 3, 22, 20), c('slower', 2, 48, 20), c('slower', 1, 170, 20, true)];
    const unit = { depths: [30], probes: [{}, {}], soil: { state: 'known', unit: 'Clarion loam', drainage: 'Well drained' } };
    const r = R.answer(unit, { judged: 5, slower: 4, flagged: true, window }, { basis: 'same_soil', peers: [{}, {}] }, { wettings: 5, covered: 5, rose: 5, followed: 5, gaps: 0 });
    assert.match(r.observation, /^After 4 of the last 5 rains we could compare, the soil at 12 in took longer to dry half-way back than in 2 zones on the same soil \(Clarion loam\)\. Those 4 times it typically took 2\.\d times as long, about 2\.\d days against about 20 hours\.$/);
    assert.match(r.uncertainty, /from 2 probes in this zone/);
  });
  test('no similar soil because the others\' soil is not known yet: said so', () => {
    const units = FOUR.map(([id]) => ({ zone_id: id, band: 'shallow', origin: 'observed', soil: id === 'n' ? { state: 'known', unit: 'Clarion loam', drainage: 'Well drained' } : { state: 'none', why: 'not_looked_up' } }));
    const info = R.peersOf(units[0], units);
    assert.deepEqual([info.basis, info.why, info.unknown], [null, 'no_similar_soil', 3]);
    const r = R.answer({ ...units[0], depths: [30] }, { judged: 0, slower: 0, flagged: null, window: [] }, info, { wettings: 4, covered: 4, rose: 4, followed: 4, gaps: 0 });
    assert.match(r.say, /The soil of 3 other zones with probes here is not known yet\.$/);
  });
  test('the wording speaks of hours and days, never a cause', () => {
    assert.equal(R.hoursWords(20.4), 'about 20 hours');
    assert.equal(R.hoursWords(1), 'about 1 hour');
    assert.equal(R.hoursWords(60), 'about 2.5 days');
    assert.equal(R.hoursWords(168, true), 'more than 7 days');
  });
});

// The drainage report's "Measured on your farm" section (water-map's report.drainage).
describe('the report section', () => {
  const route = (out, extra = {}) => ({ state: 'shown', has: { soil: true, greenness: true }, ...out, ...extra });
  test('nothing from the route: no section', () => {
    assert.equal(R.reportSection(null), null);
  });
  test('a listed zone: the same words as the screen, the check to make, and separate facts beside it', () => {
    const height = R.heights(['n', 's', 'e', 'w'], new Map([['n', { low_ft: 900, high_ft: 902 }], ['s', { low_ft: 915, high_ft: 925 }], ['e', { low_ft: 914, high_ft: 920 }], ['w', { low_ft: 918, high_ft: 926 }]]));
    const out = farm({ zones: FOUR, height });
    const s = R.reportSection(route(out));
    assert.deepEqual([s.title, s.state, s.zones.length, s.steady, s.not_judged], ['Measured on your farm', 'shown', 1, 3, 0]);
    const [z] = s.zones;
    const north = out.units.find((u) => u.zone_id === 'n').result;
    assert.deepEqual([z.rank, z.zone, z.observations, z.inference, z.next_check, z.uncertainty], [1, 'North', [north.observation], north.inference, north.nextCheck, [north.uncertainty]]);
    assert.equal(z.example, null, 'observed records carry no example label');
    assert.match(z.low_ground, /lowest zones/);
    assert.match(z.greenness, /not known/);
    assert.match(s.said, /^One zone to check in person/);
  });
  test('kept apart from the maps: no score, said in words, and nothing about why', () => {
    const s = R.reportSection(route(farm({ zones: FOUR })));
    assert.match(s.apart, /never combined into a score/);
    assert.match(s.source, /provisional/);
    const words = JSON.stringify(s);
    assert.doesNotMatch(words, /"score"|risk score|\bscore":/i);
    assert.doesNotMatch(words, /tile damage|broken tile|damaged|clogged|blocked drain/i);
    assert.ok(!('score' in s) && s.zones.every((z) => !('score' in z)));
  });
  test('greenness is left out when crop health is not available; it never changes the list', () => {
    const out = farm({ zones: FOUR });
    const without = R.reportSection(route(out, { has: { soil: true, greenness: false } }));
    assert.equal(without.zones[0].greenness, null);
    assert.equal(R.reportSection(route(out)).zones.length, without.zones.length);
  });
  test('nobody listed, or nothing to compare: said plainly', () => {
    const none = R.reportSection(route(farm({ zones: FOUR.slice(0, 2) })));
    assert.deepEqual([none.state, none.zones, none.not_judged], ['shown', [], 2]);
    assert.match(none.said, /No zone dried more slowly/);
    assert.match(R.reportSection({ state: 'unavailable', reason: 'no_consent' }).said, /has not agreed/);
    assert.match(R.reportSection({ state: 'unavailable', reason: 'no_instrument' }).said, /no soil probe records/);
    assert.equal(R.reportSection({ state: 'unavailable', reason: 'no_instrument' }).state, 'none');
  });
  test('example records are labelled when they are shown', () => {
    const out = farm({ zones: FOUR });
    const sim = { ...out, units: out.units.map((u) => ({ ...u, origin: 'simulated' })), check: out.check.map((c) => ({ ...c, origin: 'simulated' })) };
    assert.match(R.reportSection(route(sim)).zones[0].example, /Simulated example/);
  });
  test('the section is offered only while RF2 is on', async () => {
    const mod = await import('../../api/v1/farm/features/drainage-watch/feature.mjs');
    assert.equal(await mod.measuredSection({ tenant: { id: 'x' } }, 'f'), null);
  });
});
