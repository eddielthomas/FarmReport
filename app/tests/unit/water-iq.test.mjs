// water-iq: delivery from meter readings, rain, probes and applied depth. Made-up data.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { intervals, delivered, rain, probes, applied, period, gallons, inches, M2_PER_ACRE } = await import('../../api/v1/farm/features/water-iq/rules.mjs');

const H = 3_600_000;
const T = Date.UTC(2026, 6, 10, 0);
const rs = (vals, day = (i) => `2026-07-${String(10 + Math.floor(i / 24)).padStart(2, '0')}`) =>
  vals.map((v, i) => ({ t: T + i * H, v, ok: v !== null, day: day(i) }));

describe('delivery', () => {
  test('a register meter: differences between good readings, bridged over a failed one', () => {
    assert.deepEqual(intervals('total', rs([100, null, 160, 160])).map((x) => x.litres), [60, 0]);
    const d = delivered([{ mode: 'total', readings: rs([100, 150, 200, 200]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([d.state, d.litres, d.at_least_litres, d.unknown_intervals], ['shown', 100, null, 0]);
    assert.match(d.observation, /26\.4 gallons/);
  });
  test('a reset leaves the total unknown, with what could be read as "at least"', () => {
    const d = delivered([{ mode: 'total', readings: rs([100, 150, 20, 70]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([d.litres, d.at_least_litres, d.unknown_intervals], [null, 100, 1]);
    assert.match(d.observation, /could not be read, so the total is not known/);
    assert.match(d.nextCheck, /reset, a rollover/);
    assert.deepEqual(d.days, [{ day: '2026-07-10', litres: null, at_least_litres: 100 }]);
  });
  test('an interval meter: a failed reading is unknown, never zero', () => {
    assert.deepEqual(intervals('interval', rs([5, null, 0])).map((x) => x.litres), [5, null, 0]);
    const d = delivered([{ mode: 'interval', readings: rs([5, null, 0]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([d.litres, d.at_least_litres], [null, 5]);
  });
  test('only the period counts; no meter or no reading says so', () => {
    const readings = rs(Array.from({ length: 48 }, (_, i) => 1000 + i * 10));
    assert.equal(delivered([{ mode: 'total', readings }], '2026-07-11', '2026-07-11').litres, 240);
    assert.deepEqual(delivered([], '2026-07-10', '2026-07-10'), { state: 'unavailable', reason: 'no_instrument', note: 'No meter or probe records for this farm.' });
    assert.equal(delivered([{ mode: 'total', readings }], '2026-08-01', '2026-08-02').reason, 'no_data');
  });
  test('a measured zero is zero', () => {
    const d = delivered([{ mode: 'total', readings: rs([100, 100, 100]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([d.state, d.litres], ['shown', 0]);
  });
});

describe('rain and probes', () => {
  test('the zone\'s own gauge first; a failed reading leaves the total unknown', () => {
    const farmWide = { zoneId: null, readings: rs([1, 1, 1]) };
    const own = { zoneId: 'z', readings: rs([0, 2, 0]) };
    assert.equal(rain([farmWide, own], '2026-07-10', '2026-07-10').mm, 2);
    assert.equal(rain([farmWide], '2026-07-10', '2026-07-10').mm, 3);
    const failed = rain([{ zoneId: null, readings: rs([1, null, 1]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([failed.mm, failed.at_least_mm], [null, 2]);
    assert.equal(rain([], '2026-07-10', '2026-07-10').reason, 'no_instrument');
  });
  test('probes: newest good reading, low and high, failed counted', () => {
    const [p] = probes([{ label: 'P', depthCm: 30, readings: rs([0.2, 0.25, null]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([p.readings, p.failed, p.latest.theta, p.low, p.high], [3, 1, 0.25, 0.2, 0.25]);
    const [none] = probes([{ label: 'P', depthCm: 30, readings: rs([null]) }], '2026-07-10', '2026-07-10');
    assert.deepEqual([none.latest, none.low, none.high], [null, null, null]);
  });
});

describe('applied depth', () => {
  const d = { state: 'shown', litres: 25_400, observedAt: null };
  test('only with a verified wetted area, and only when delivery is known', () => {
    assert.deepEqual(applied(d, null), { state: 'unavailable', reason: 'no_data', note: 'No usable reading for this period.', detail: 'no_verified_wetted_area' });
    assert.equal(applied({ ...d, litres: null }, { area_m2: 1000, method: 'walked' }).detail, 'delivery_unknown');
    const a = applied(d, { area_m2: 1000, method: 'walked the wetted edge' });
    assert.deepEqual([a.state, a.mm], ['shown', 25.4]);
    assert.match(a.observation, /that is 1 inch on average/);
  });
  test('units', () => {
    assert.deepEqual([gallons(3.785411784), inches(25.4), gallons(null), inches(null)], [1, 1, null, null]);
    assert.ok(Math.abs(M2_PER_ACRE - 4046.86) < 0.01);
  });
});

describe('period', () => {
  test('defaults to 30 days to today; checks what it is given', () => {
    assert.deepEqual(period({}, '2026-12-23'), { from: '2026-11-24', to: '2026-12-23' });
    assert.deepEqual(period({ from: '2026-07-01', to: '2026-07-31' }, '2026-12-23'), { from: '2026-07-01', to: '2026-07-31' });
    for (const [qy, e] of [[{ to: 'x' }, 'invalid_to'], [{ from: '2026-02-30' }, 'invalid_from'], [{ from: '2026-08-01', to: '2026-07-01' }, 'from_after_to'], [{ from: '2025-01-01', to: '2026-07-01' }, 'period_too_long']]) {
      assert.equal(period(qy, '2026-12-23').error, e);
    }
  });
});

describe('the RF2 switch', () => {
  test('off: no routes, and every handler answers 404', async () => {
    const mod = await import('../../api/v1/farm/features/water-iq/feature.mjs');
    assert.deepEqual(mod.default.routes, []);
    for (const r of mod.ROUTES) {
      let status = null;
      await r.handler({ tenant: { id: 'x' }, url: '/' }, { req: {}, writeHead: (s) => { status = s; }, end: () => {} }, {});
      assert.equal(status, 404, r.path);
    }
  });
});
