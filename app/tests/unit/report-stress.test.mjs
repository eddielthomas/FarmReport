// The heat and crop stress report's rules (features/report-stress/rules.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { compose, STRESS_MARK, WINDOW_DAYS, WATERING } from '../../api/v1/farm/features/report-stress/rules.mjs';

const DAY = 86_400_000;
const end = new Date().toISOString();
const start = new Date(Date.now() - 7 * DAY).toISOString();
const r = (measurement, value, { daysAgo = 3, ...detail } = {}) => ({ measurement, value, acquired_at: new Date(Date.now() - daysAgo * DAY).toISOString(),
  props: { uncertainty: 0.3, qualification: 'T1_F', sensor: 'landsat-9-tirs2', native_resolution_m: 100, origin: 'observed', ...detail } });
const g = (by) => ({
  farm: { name: 'Home farm', acres: 160.4 },
  zones: Object.keys(by).map((name) => ({ id: name, name, acres: 40 })),
  byZone: new Map(Object.entries(by).map(([name, rows]) => [name, new Map(rows.map((x) => [x.measurement, x]))])),
});

test('nothing in the window: empty, so nobody is charged', () => {
  assert.deepEqual(compose(g({ A: [], B: [r('heat_contrast', 4, { daysAgo: WINDOW_DAYS + 2 })] }), { start, end }), { empty: true });
});

test('a zone is under stress at the provisional heat or shortfall mark; others are below them, not "healthy"', () => {
  const out = compose(g({
    Hot: [r('heat_contrast', 2.4)], Short: [r('water_stress_index', STRESS_MARK)], Fine: [r('heat_contrast', 0.5), r('water_stress_index', 0.1)],
    Unchecked: [r('heat_contrast', 6, { qualification: 'UNQUALIFIED' })], Never: [],
  }), { start, end });
  const by = Object.fromEntries(out.body.zones.map((z) => [z.name, z]));
  assert.equal(by.Hot.status, 'under_stress'); assert.equal(by.Short.status, 'under_stress');
  assert.equal(by.Fine.status, 'below_marks'); assert.equal(by.Unchecked.status, 'not_shown'); assert.equal(by.Never.status, 'no_reading');
  assert.match(out.summary, /2 zones were at or past a provisional stress mark: Hot, Short/);
  assert.ok(!/healthy|no stress/i.test(JSON.stringify(out)));
  assert.equal(by.Hot.alternatives.length > 0, true);
  assert.equal(out.body.marks.provisional, true);
});

test('below T1 never decides and carries no number; missing zones are listed', () => {
  const out = compose(g({ Unchecked: [r('heat_contrast', 6, { qualification: 'UNQUALIFIED' })], Never: [] }), { start, end });
  const z = out.body.zones.find((x) => x.name === 'Unchecked');
  assert.equal(z.items[0].label, 'Not yet qualified'); assert.equal(z.items[0].value_k, null); assert.equal(z.items[0].review, false);
  assert.match(out.body.missing.join(' '), /Never/); assert.match(out.body.missing.join(' '), /Not yet qualified, so not counted: Unchecked/);
  assert.match(out.summary, /not an all-clear/);
});

test('no ids, and never an instruction to water', () => {
  const out = compose(g({ Hot: [r('heat_contrast', 5), r('water_stress_index', 0.9)] }), { start, end });
  const text = JSON.stringify(out);
  assert.ok(!/"(zone_id|id|farm_id|tenant_id)"/.test(text));
  assert.ok(!/\b(irrigate|water now|start watering|apply \d|turn on)\b/i.test(text));
  assert.equal(out.body.watering, WATERING);
  assert.match(WATERING, /never starts, stops or changes watering/);
});

test('a public research example is labelled; an observed reading is not', () => {
  const out = compose(g({ A: [r('heat_contrast', 1, { origin: 'public_reference' })], B: [r('heat_contrast', 1)] }), { start, end });
  assert.equal(out.body.zones[0].items[0].origin, 'public_reference');
  assert.equal(out.body.zones[1].items[0].origin, null);
});
