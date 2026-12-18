import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSeries, summarize } from '../../api/v1/farm/crop-series.mjs';

const s = (...pairs) => pairs.map(([date, value]) => ({ date, value }));
const statuses = (rows) => checkSeries(rows).map((r) => r.status);

test('the real haze case from the December probe is rejected', () => {
  // 16 ha Iowa zone, June 2026: 83% of pixels were marked clear, and it was still wrong.
  const rows = checkSeries(s(['2026-06-12', 0.72], ['2026-06-14', 0.76], ['2026-06-19', 0.541], ['2026-06-24', 0.822]));
  assert.deepEqual(rows.map((r) => r.status), ['ok', 'ok', 'rejected', 'ok']);
  assert.equal(summarize(rows).latest.value, 0.822);
});
test('a harvest is believed once a second pass agrees', () => {
  assert.deepEqual(statuses(s(['2026-09-01', 0.8], ['2026-09-06', 0.25], ['2026-09-11', 0.22])), ['ok', 'ok', 'ok']);
});
test('a drop on the newest pass waits', () => {
  const rows = checkSeries(s(['2026-09-01', 0.8], ['2026-09-06', 0.25]));
  assert.equal(rows[1].status, 'unconfirmed');
  const h = summarize(rows);
  assert.equal(h.latest.value, 0.8);
  assert.equal(h.unconfirmed, true);
});
test('a pass weeks later cannot confirm or reject', () => {
  assert.equal(statuses(s(['2026-06-01', 0.8], ['2026-06-05', 0.3], ['2026-08-01', 0.8]))[1], 'unconfirmed');
});
test('known limit: two hazy passes in a row are believed until the next clear one', () => {
  const rows = checkSeries(s(['2026-07-01', 0.85], ['2026-07-06', 0.6], ['2026-07-11', 0.58], ['2026-07-16', 0.86]));
  assert.equal(rows[1].status, 'ok');
  assert.equal(summarize(rows).latest.value, 0.86);
});
test('normal noise and slow decline are left alone', () => {
  assert.ok(statuses(s(['2026-08-01', 0.80], ['2026-08-02', 0.78], ['2026-08-10', 0.71], ['2026-08-20', 0.63])).every((x) => x === 'ok'));
});
test('input order does not matter, and nothing in gives nothing out', () => {
  assert.deepEqual(statuses(s(['2026-09-06', 0.25], ['2026-09-01', 0.8])), ['ok', 'unconfirmed']);
  assert.deepEqual(summarize(checkSeries([])), { latest: null, change: null, since: null, unconfirmed: false });
});
test('change is measured against a reading about a month back, or not at all', () => {
  const h = summarize(checkSeries(s(['2026-06-01', 0.5], ['2026-06-28', 0.7], ['2026-07-01', 0.72])));
  assert.deepEqual([h.change, h.since], [0.22, '2026-06-01']);
  assert.equal(summarize(checkSeries(s(['2026-06-28', 0.7], ['2026-07-01', 0.72]))).change, null);
});
