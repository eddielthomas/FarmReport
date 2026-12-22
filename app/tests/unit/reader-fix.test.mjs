// A reader that goes silent is stopped; NDVI that cannot be NDVI is never passed on
// (docs/core/reader-fix.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { runReader, opticalRow, IDLE_LIMIT_MS, clearer, keepClearest } from '../../api/v1/farm/scans/adapters.mjs';

const run = async (code, idleMs) => {
  const rows = [];
  await runReader(process.execPath, ['-e', code], {}, (r) => { rows.push(r); }, idleMs ? { idleMs } : undefined);
  return rows;
};
const say = (o) => `console.log(${JSON.stringify(JSON.stringify(o))});`;

test('the idle limit is minutes, well under the 45-minute run limit', () => {
  assert.ok(IDLE_LIMIT_MS >= 5 * 60_000 && IDLE_LIMIT_MS <= 15 * 60_000, String(IDLE_LIMIT_MS));
});

test('a reader that goes silent is stopped and the run fails, saying why', { timeout: 15_000 }, async () => {
  const t = Date.now();
  await assert.rejects(run(`${say({ type: 'x' })} setInterval(() => {}, 1000);`, 400), /reader_stalled: no output for \d+ s, stopped/);
  assert.ok(Date.now() - t < 5_000);
});

test('only the silent reader is stopped; one that keeps talking finishes', { timeout: 15_000 }, async () => {
  const silent = run('setInterval(() => {}, 1000);', 500);
  // Prints progress every 100 ms for 1.2 s: longer than the idle limit, never silent for it.
  const busy = run(`let n = 0; const t = setInterval(() => {
      ${say({ type: 'progress' })}
      if (++n === 12) { clearInterval(t); ${say({ type: 'x' })} ${say({ type: 'done' })} }
    }, 100);`, 500);
  const [s, b] = await Promise.allSettled([silent, busy]);
  assert.equal(s.status, 'rejected');
  assert.match(s.reason.message, /reader_stalled/);
  assert.equal(b.status, 'fulfilled');
  assert.deepEqual(b.value, [{ type: 'x' }], 'progress lines are not passed on');
});

test('a reader that has said it is done is not counted as stalled', { timeout: 15_000 }, async () => {
  assert.deepEqual(await run(`${say({ type: 'x' })} ${say({ type: 'done' })} setInterval(() => {}, 1000);`, 300), [{ type: 'x' }]);
});

const reading = (over = {}) => ({
  type: 'reading', zone_id: 'z', date: '2025-02-22', acquired_at: '2025-02-22T19:00:00Z', scene_id: 'S2B_10SEH_20250222_0_L2A',
  ndvi_mean: 0.42, ndvi_median: 0.4, ndvi_p10: 0.2, ndvi_p90: 0.6, pixels: 118, clear_fraction: 0.84, ...over,
});

test('a valid crop reading is passed on as NDVI', () => {
  const r = opticalRow(reading());
  assert.equal(r.type, 'reading');
  assert.deepEqual(r.values, [{ measurement: 'ndvi', value: 0.42, unit: 'index', detail: { median: 0.4, p10: 0.2, p90: 0.6, pixels: 118 } }]);
  for (const v of [-1, 1]) assert.equal(opticalRow(reading({ ndvi_mean: v })).type, 'reading');
});

test('NDVI outside -1..1, or not a number, is withheld, never passed on', () => {
  // 97705212254824.69 is a value the old reader really stored (farm_demo_test, February 2025).
  for (const v of [97705212254824.69, 1.0001, -1.2, NaN, null, undefined]) {
    const r = opticalRow(reading({ ndvi_mean: v }));
    assert.deepEqual([r.type, r.reason, r.zone_id, r.date], ['withheld', 'invalid_ndvi', 'z', '2025-02-22'], String(v));
    assert.equal(r.values, undefined);
  }
});

test('fewer than 25 pixels is withheld', () => {
  for (const pixels of [24, 0, undefined]) {
    assert.deepEqual([opticalRow(reading({ pixels })).type, opticalRow(reading({ pixels })).reason], ['withheld', 'too_few_pixels']);
  }
  assert.equal(opticalRow(reading({ pixels: 25 })).type, 'reading');
});

test('rows that are not readings pass through as they are', () => {
  for (const r of [{ type: 'withheld', zone_id: 'z', reason: 'invalid_reflectance' }, { type: 'error', zone_id: 'z', message: 'x' }]) {
    assert.equal(opticalRow(r), r);
  }
});

// More than one image of a zone on one day: the clearest is kept (owner, 2026-12-22).
test('the clearest reading of a day wins: most pixels, then the lowest scene id', () => {
  const r = (scene_id, pixels) => opticalRow(reading({ scene_id, pixels }));
  assert.equal(clearer(r('S2B_b', 120), r('S2A_a', 119)), true);
  assert.equal(clearer(r('S2A_a', 119), r('S2B_b', 120)), false);
  assert.equal(clearer(r('S2A_a', 120), r('S2B_b', 120)), true);
  assert.equal(clearer(r('S2B_b', 120), r('S2A_a', 120)), false);
});

test('a run passes on a day again only when the new reading is clearer', () => {
  const passed = [];
  const pass = keepClearest((row) => { passed.push(row); return 'stored'; });
  const r = (scene_id, pixels, over = {}) => opticalRow(reading({ scene_id, pixels, ...over }));
  assert.equal(pass(r('S2B_x', 100)), 'stored');
  assert.equal(pass(r('S2A_y', 90)), undefined);                      // less clear: dropped
  assert.equal(pass(r('S2C_z', 100)), undefined);                     // as clear, higher id: dropped
  assert.equal(pass(r('S2A_w', 100)), 'stored');                      // as clear, lower id: replaces
  assert.equal(pass(r('S2A_v', 130)), 'stored');                      // clearer: replaces
  assert.equal(pass(r('S2A_u', 10, { date: '2025-02-23' })), 'stored'); // another day: its own
  assert.equal(pass(r('S2A_t', 10, { zone_id: 'other' })), 'stored');  // another zone: its own
  const w = { type: 'withheld', zone_id: 'z', date: '2025-02-22', reason: 'not_clear' };
  assert.equal(pass(w), 'stored');                                    // not a reading: untouched
  assert.deepEqual(passed.map((x) => x.scene_id ?? x.reason), ['S2B_x', 'S2A_w', 'S2A_v', 'S2A_u', 'S2A_t', 'not_clear']);
});

test('one image a day passes through unchanged', () => {
  const passed = [];
  const pass = keepClearest((row) => { passed.push(row); });
  const one = opticalRow(reading());
  pass(one);
  assert.equal(passed[0], one);
  assert.equal(passed[0].values[0].value, 0.42);
});
