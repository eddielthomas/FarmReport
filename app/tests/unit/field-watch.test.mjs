// FieldWatch rules: which readings qualify, gaps in words, nothing filled in.
// Made-up readings only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { watchZone, zoneAnswer, qualified, LONG_GAP_DAYS, STALE_DAYS } from '../../api/v1/farm/features/field-watch/rules.mjs';
import { checkSeries } from '../../api/v1/farm/crop-series.mjs';

const at = (d) => `${d}T17:00:00.000Z`;
const series = (...pts) => checkSeries(pts.map(([d, value]) => ({ date: at(d), value, low: null, high: null })));

test('only trusted readings with a real value qualify', () => {
  assert.equal(qualified({ status: 'ok', value: 0.5 }), true);
  for (const r of [{ status: 'unconfirmed', value: 0.5 }, { status: 'rejected', value: 0.5 }, { status: 'ok', value: null },
    { status: 'ok', value: 1.2 }, { status: 'ok', value: -1.5 }, { status: 'ok', value: Number.NaN }, null]) assert.equal(qualified(r), false, JSON.stringify(r));
});

test('the newest qualified reading, the history with its gaps, and what was set aside', () => {
  const w = watchZone(series(['2026-10-01', 0.7], ['2026-10-06', 0.71], ['2026-11-10', 0.69], ['2026-11-15', 0.4]));
  assert.equal(w.count, 3);
  assert.equal(w.latest.day, '2026-11-10', 'a sharp drop with no later pass is not the newest reading');
  assert.deepEqual(w.history.map((h) => h.gap_days), [null, 5, 35]);
  assert.deepEqual(w.long_gaps, [{ from: '2026-10-06', to: '2026-11-10', days: 35 }]);
  assert.equal(w.longest_gap_days, 35);
  assert.deepEqual(w.set_aside, { unconfirmed: 1, rejected: 0, no_value: 0 });
  assert.equal(w.first, '2026-10-01');
});

test('a gap of exactly the limit is not called long', () => {
  const w = watchZone(series(['2026-10-01', 0.7], [`2026-10-${String(1 + LONG_GAP_DAYS).padStart(2, '0')}`, 0.7]));
  assert.deepEqual(w.long_gaps, []);
});

test('no readings: unavailable, never a zero', () => {
  const w = watchZone([]);
  assert.deepEqual([w.latest, w.count, w.longest_gap_days], [null, 0, null]);
  const a = zoneAnswer(w, { now: at('2026-12-01') });
  assert.deepEqual([a.state, a.reason], ['unavailable', 'no_data']);
  const nothing = zoneAnswer(watchZone([{ date: at('2026-11-01'), value: null, status: 'ok' }]), { now: at('2026-12-01') });
  assert.deepEqual([nothing.state, nothing.set_aside.no_value], ['unavailable', 1]);
});

test('a finding in the RF2 frame, provisional, with no inference drawn', () => {
  const w = watchZone(series(['2026-11-20', 0.6], ['2026-11-25', 0.62]));
  const a = zoneAnswer(w, { now: at('2026-11-30'), stage: { stage: 'mid', set_at: at('2026-11-01') } });
  assert.equal(a.state, 'shown');
  assert.equal(a.provisional, true);
  assert.equal(a.inference, null);
  assert.match(a.observation, /0\.62 on Nov 25, 2026/);
  assert.equal(a.support.readings, 2);
  assert.ok(!a.alternatives.some((x) => /No crop stage/.test(x)));
  assert.match(zoneAnswer(w, { now: at('2026-11-30') }).alternatives.at(-1), /No crop stage/);
});

test('an old newest reading is said to be old', () => {
  const w = watchZone(series(['2026-10-01', 0.6]));
  const a = zoneAnswer(w, { now: new Date(Date.parse(at('2026-10-01')) + (STALE_DAYS + 2) * 86_400_000).toISOString() });
  assert.match(a.nextCheck, /days old/);
});

test('the history limit keeps the newest', () => {
  const pts = Array.from({ length: 30 }, (_, i) => [new Date(Date.UTC(2026, 0, 1 + i * 5)).toISOString().slice(0, 10), 0.5]);
  const w = watchZone(series(...pts), { limit: 10 });
  assert.equal(w.history.length, 10);
  assert.equal(w.more, true);
  assert.equal(w.history.at(-1).day, pts.at(-1)[0]);
  assert.equal(w.count, 30);
});

test('the next check counts only held-back readings newer than the newest clear one', () => {
  // Oct 20 dropped and bounced back (rejected, settled); Nov 01 dropped with no pass for 25 days
  // (held back, but older than the Nov 26 clear reading); Dec 01 dropped with no later pass (pending).
  const w = watchZone(series(['2026-10-01', 0.7], ['2026-10-10', 0.7], ['2026-10-20', 0.4], ['2026-10-25', 0.7],
    ['2026-11-01', 0.4], ['2026-11-26', 0.7], ['2026-12-01', 0.4]));
  assert.deepEqual(w.set_aside, { unconfirmed: 2, rejected: 1, no_value: 0 });
  assert.equal(w.latest.day, '2026-11-26');
  assert.equal(w.pending, 1);
  const a = zoneAnswer(w, { now: at('2026-12-02') });
  assert.match(a.nextCheck, /^1 newer reading was set aside/);
  assert.equal(a.support.set_aside, 3, 'support still counts everything set aside');
  // Only settled or older ones: nothing newer is waiting, so no "set aside" next check.
  const settled = watchZone(series(['2026-10-01', 0.7], ['2026-10-10', 0.7], ['2026-10-20', 0.4], ['2026-10-25', 0.7]));
  assert.deepEqual([settled.set_aside.rejected, settled.pending], [1, 0]);
  assert.match(zoneAnswer(settled, { now: at('2026-10-26') }).nextCheck, /next visit/);
});
