// data-quality-watch: cadence, gaps, stuck probes, resets and clock trouble. Made-up data.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { check, cadence, WORDS, H, MIN, DAY } = await import('../../api/v1/farm/features/data-quality-watch/rules.mjs');

const T = Date.UTC(2026, 6, 1);
const series = (n, f = (i) => 0.2 + (i % 5) * 0.001, step = H, imported = T + 60 * DAY) =>
  Array.from({ length: n }, (_, i) => ({ t: T + i * step, v: f(i), ok: f(i) !== null, importedAt: imported }));
const probe = { kind: 'probe_theta', mode: null };
const codes = (r) => r.issues.map((x) => x.code);
const endOf = (rs) => rs.at(-1).t + H;

describe('a healthy record', () => {
  test('has its cadence and no issues', () => {
    const rs = series(100);
    const r = check(probe, rs, endOf(rs));
    assert.deepEqual([r.cadence_min, r.issues], [60, []]);
    assert.equal(cadence(rs.slice(0, 2)), null);
  });
  test('too short to check, or empty, says so', () => {
    assert.deepEqual(codes(check(probe, series(2), T + 2 * H)), ['too_few_readings']);
    assert.deepEqual(codes(check(probe, [], T)), ['no_readings']);
  });
});

describe('faults', () => {
  test('missing readings: a long gap, with how many were missed', () => {
    const rs = series(60).filter((_, i) => i < 20 || i >= 30);
    const r = check(probe, rs, endOf(rs));
    const gap = r.issues.find((x) => x.code === 'missing_interval');
    assert.deepEqual([gap.count, gap.missed, gap.gaps[0].from], [1, 10, new Date(T + 19 * H).toISOString()]);
  });
  test('failed readings are counted', () => {
    const rs = series(30, (i) => (i % 10 === 0 ? null : 0.2 + i * 0.001));
    assert.equal(check(probe, rs, endOf(rs)).issues.find((x) => x.code === 'failed_readings').count, 3);
  });
  test('stopped: nothing for a day or more before the end', () => {
    const rs = series(30);
    assert.deepEqual(codes(check(probe, rs, rs.at(-1).t + 2 * DAY)), ['stopped']);
    assert.deepEqual(codes(check(probe, rs, rs.at(-1).t + 12 * H)), []);
  });
  test('a stuck probe: one value 12 readings or more over a day; a meter or gauge may sit still', () => {
    const rs = series(60, (i) => (i >= 10 && i < 40 ? 0.25 : 0.2 + (i % 5) * 0.001));
    const r = check(probe, rs, endOf(rs));
    assert.deepEqual(r.issues.find((x) => x.code === 'stuck').runs[0].readings, 30);
    assert.deepEqual(codes(check(probe, series(60, (i) => (i < 12 ? 0.25 : 0.2 + (i % 5) * 0.001)), T + 61 * H)), [], 'eleven hours is not a day');
    assert.deepEqual(codes(check({ kind: 'rain_mm', mode: null }, series(60, () => 0), T + 61 * H)), []);
  });
  test('a register meter that goes backwards', () => {
    const rs = series(20, (i) => (i < 10 ? 1000 + i : 5 + i));
    const r = check({ kind: 'meter_litres', mode: 'total' }, rs, endOf(rs));
    assert.deepEqual(r.issues.find((x) => x.code === 'meter_reset').resets, [{ at: new Date(T + 10 * H).toISOString(), before: 1009, after: 15 }]);
    assert.deepEqual(codes(check({ kind: 'meter_litres', mode: 'interval' }, rs, endOf(rs))), [], 'an interval meter may read less than before');
  });
  test('a clock ahead of the time the record was brought in', () => {
    const rs = series(30, undefined, H, T + 20 * H);
    const r = check(probe, rs, endOf(rs));
    assert.deepEqual([r.issues.find((x) => x.code === 'clock_ahead').count, r.issues.find((x) => x.code === 'clock_ahead').by_min], [9, 540]);
  });
  test('a clock that drifts against its schedule; a steady offset does not count', () => {
    const drifting = Array.from({ length: 200 }, (_, i) => ({ t: T + i * H + i * 6_000, v: 0.2 + (i % 5) * 0.001, ok: true, importedAt: T + 60 * DAY }));
    const r = check(probe, drifting, endOf(drifting));
    assert.ok(r.issues.find((x) => x.code === 'clock_drift').by_min >= 10, JSON.stringify(r.issues));
    const offset = series(200).map((x) => ({ ...x, t: x.t + 7 * MIN }));
    assert.deepEqual(codes(check(probe, offset, endOf(offset))), []);
    const wrap = Array.from({ length: 200 }, (_, i) => ({ t: T + i * H + (i % 2 ? 59 * MIN : 0) - (i % 2 ? H : 0), v: 0.2, ok: true, importedAt: null }));
    assert.ok(!codes(check({ kind: 'rain_mm' }, wrap, endOf(wrap))).includes('clock_drift'), 'one minute either side of the hour is not drift');
  });
  test('every code has words and a check', () => {
    for (const w of Object.values(WORDS)) assert.ok(w.title && w.check);
    assert.doesNotMatch(JSON.stringify(WORDS), /alarm|urgent|leak|wast/i);
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and the handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/data-quality-watch/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    let status = null;
    await mod.ROUTES[0].handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (s) => { status = s; }, end: () => {} }, {});
    assert.equal(status, 404);
  });
});
