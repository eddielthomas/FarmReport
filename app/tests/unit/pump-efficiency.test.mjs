// pump-efficiency: matching electricity and water meters, totals, cost at the tariff as
// entered, and the rise check. Made-up data only (tests/fixtures/pump-efficiency-data.mjs).
//   node --test tests/unit/pump-efficiency.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const R = await import('../../api/v1/farm/features/pump-efficiency/rules.mjs');
const T = await import('../../api/v1/farm/features/pump-efficiency/tariff.mjs');
const I = await import('../../api/v1/farm/features/pump-efficiency/inputs.mjs');
const { pumpReadings, H, DAY, START } = await import('../fixtures/pump-efficiency-data.mjs');

const day = (t) => new Date(t).toISOString().slice(0, 10);
const rs = (vals, step = H, t0 = START) => vals.map((v, i) => ({ t: t0 + i * step, v, ok: v !== null, day: day(t0 + i * step) }));
const flat = (price = '0.15', from = '2026-01-01', bands = []) => T.compile([{ id: 't1', effective_from: from, price_per_kwh: price, bands }]);
const analyse = (opts, period, versions = flat(), tz = 'UTC', settings = []) => {
  const { energy, water } = pumpReadings(opts);
  return R.analyse({ energy: { mode: opts.energyMode ?? 'total', readings: energy }, waters: [{ mode: opts.waterMode ?? 'total', readings: water }], settings }, period, versions, tz);
};
const LAST = { from: '2026-09-05', to: '2026-09-18' };
const ONE_DAY = { from: '2026-06-02', to: '2026-06-02' };

describe('each meter as a running count', () => {
  test('a register: differences between good readings, bridged over a failed one', () => {
    const s = R.series('total', rs([100, null, 160, 160]));
    assert.deepEqual(s.points.map((p) => [p.cum, p.unk]), [[0, 0], [60, 0], [60, 0]]);
    assert.equal(s.failed, 1);
  });
  test('a register that went down is unknown there, and recorded as a reset', () => {
    const s = R.series('total', rs([100, 150, 20, 70]));
    assert.deepEqual(s.points.map((p) => [p.cum, p.unk]), [[0, 0], [50, 0], [50, 1], [100, 1]]);
    assert.deepEqual(s.resets.map((r) => [r.before, r.after]), [[150, 20]]);
  });
  test('an interval meter: a failed reading is unknown, a real zero stays zero', () => {
    const s = R.series('interval', rs([5, null, 0, 4]));
    assert.deepEqual(s.points.map((p) => [p.cum, p.unk]), [[0, 0], [0, 1], [0, 1], [4, 1]]);
  });
  test('an interval meter with readings missing is unknown across the gap', () => {
    const readings = [0, 1, 2, 3, 6, 7].map((h) => ({ t: START + h * H, v: 10, ok: true, day: '2026-06-01' }));
    const s = R.series('interval', readings);
    assert.deepEqual([s.missing, s.points.map((p) => p.unk)], [1, [0, 0, 0, 0, 1, 1]]);
  });
});

describe('matching the two meters', () => {
  test('readings at the same times give matched periods with exactly what each meter says', () => {
    const r = analyse({ days: 3 }, ONE_DAY);
    assert.deepEqual([r.totals.state, r.totals.m3, r.totals.kwh, r.totals.kwh_per_m3], ['shown', 600, 180, 0.3]);
    assert.equal(r.meters.tolerance_min, 5);
    assert.match(r.totals.observation, /0\.49 acre-feet \(158,503 gallons\) of water and 180\.0 kWh/);
    assert.match(r.totals.observation, /370 kWh per acre-foot/);
  });
  test('a few minutes apart still match; far apart cannot be matched and nothing is shown', () => {
    assert.equal(analyse({ days: 3, waterShiftMin: 3 }, ONE_DAY).totals.m3, 600);
    const r = analyse({ days: 3, waterShiftMin: 7 }, ONE_DAY);
    assert.deepEqual([r.totals.state, r.totals.detail, r.cost.detail, r.trend.detail], ['unavailable', 'meters_not_aligned', 'meters_not_aligned', 'meters_not_aligned']);
  });
  test('a meter that reads more often is matched at the other one\'s times, with a tighter tolerance', () => {
    const e = R.series('total', rs([0, 1, 2, 3, 4, 5, 6, 7, 8], 15 * 60_000));
    const w = R.series('total', rs([0, 100, 200], H));
    const { boundaries, tolerance } = R.align(e, [w]);
    assert.deepEqual([boundaries.map((b) => b.e.cum), tolerance], [[0, 4, 8], 3.75 * 60_000]);
  });
  test('electricity with no water flowing is shown apart and kept out of the intensity', () => {
    const r = analyse({ days: 3, idleKw: 2 }, ONE_DAY);
    assert.deepEqual([r.totals.kwh, r.totals.kwh_flowing, r.totals.kwh_idle, r.totals.kwh_per_m3], [204, 180, 24, 0.3]);
  });
  test('two water meters on one pump are added', () => {
    const a = pumpReadings({ days: 3 }); const b = pumpReadings({ days: 3, flow: () => 25, intensity: () => 0 });
    const r = R.analyse({ energy: { mode: 'total', readings: a.energy }, waters: [{ mode: 'total', readings: a.water }, { mode: 'total', readings: b.water }], settings: [] }, ONE_DAY, flat(), 'UTC');
    assert.deepEqual([r.totals.m3, r.totals.kwh], [900, 180]);
  });
});

describe('gaps, resets and rollovers: abstain, never zero', () => {
  test('a reset in the period leaves totals and cost unknown, with what was readable as "at least"', () => {
    const r = analyse({ days: 3, resetWaterAt: START + DAY + 10 * H }, ONE_DAY);
    assert.deepEqual([r.totals.m3, r.totals.at_least_m3, r.totals.unknown_water, r.totals.kwh], [null, 550, 1, 180]);
    assert.equal(r.totals.kwh_per_m3, null);
    assert.match(r.totals.observation, /could not be read \(water: 1 period\)/);
    assert.match(r.totals.nextCheck, /reset, a rollover/);
    const e = analyse({ days: 3, resetEnergyAt: START + DAY + 10 * H }, ONE_DAY);
    assert.deepEqual([e.totals.kwh, e.cost.state, e.cost.detail, e.cost.at_least], [null, 'unavailable', 'energy_unknown', 24.75]);
  });
  test('a failed interval reading is unknown', () => {
    const r = analyse({ days: 3, energyMode: 'interval', failEnergy: (t) => t === START + DAY + 9 * H }, ONE_DAY);
    assert.deepEqual([r.totals.kwh, r.totals.at_least_kwh, r.totals.m3], [null, 165, 600]);
  });
  test('a long silence of a register meter keeps its total but leaves the period it began in unknown', () => {
    const skip = (t) => t > START + DAY + 2 * H && t < START + 4 * DAY;   // water meter silent for two days
    const r = analyse({ days: 6, skipWater: skip }, { from: '2026-06-03', to: '2026-06-05' });
    assert.equal(r.totals.split_gaps, 1);
    assert.equal(r.totals.m3, null, 'the gap began before the period: it cannot be split');
    const whole = analyse({ days: 6, skipWater: skip }, { from: '2026-06-02', to: '2026-06-05' });
    assert.deepEqual([whole.totals.split_gaps, whole.totals.m3], [0, 2400]);
  });
});

describe('cost at the tariff as entered', () => {
  test('one price: kWh × price, shown line by line', () => {
    const c = analyse({ days: 3 }, ONE_DAY, flat('0.15')).cost;
    assert.deepEqual([c.state, c.exact, c.low, c.high, c.per_m3_low], ['shown', true, 27, 27, 0.045]);
    assert.deepEqual(c.lines.map((l) => [l.label, l.price_text, l.kwh, l.cost]), [['Standard price', '0.15', 180, 27]]);
  });
  test('time-of-use bands split the kWh by price; it stays exact when readings fall inside one price', () => {
    const v = flat('0.15', '2026-01-01', [{ name: null, days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.31' }]);
    const c = analyse({ days: 3 }, ONE_DAY, v).cost;   // 2026-06-02 was a Tuesday
    assert.equal(c.exact, true);
    assert.deepEqual(c.lines.map((l) => [l.label, l.kwh, l.cost]), [['Standard price', 90, 13.5], ['Weekdays 12:00 to 18:00', 90, 27.9]]);
    assert.equal(c.low, 41.4);
  });
  test('a reading that spans two prices is priced as a range, never split by a guess', () => {
    const v = flat('0.15', '2026-01-01', [{ name: 'Peak', days: 'every_day', from: '12:30', to: '18:00', price_per_kwh: '0.31' }]);
    const c = analyse({ days: 3 }, ONE_DAY, v).cost;
    assert.equal(c.exact, false);
    assert.deepEqual([c.crossing.kwh, c.crossing.periods, c.crossing.low, c.crossing.high], [15, 1, 2.25, 4.65]);
    assert.ok(c.high > c.low);
  });
  test('no tariff, or none yet on some days: no cost', () => {
    assert.equal(analyse({ days: 3 }, ONE_DAY, []).cost.detail, 'no_tariff');
    const c = analyse({ days: 3 }, { from: '2026-06-01', to: '2026-06-03' }, flat('0.15', '2026-06-02')).cost;
    assert.deepEqual([c.state, c.detail, c.first_day], ['unavailable', 'tariff_gap', '2026-06-01']);
  });
  test('a newer tariff takes over from its own first day', () => {
    const v = T.compile([{ id: 'a', effective_from: '2026-01-01', price_per_kwh: '0.10', bands: [] }, { id: 'b', effective_from: '2026-06-02', price_per_kwh: '0.20', bands: [] }]);
    const c = analyse({ days: 3 }, { from: '2026-06-01', to: '2026-06-02' }, v).cost;
    assert.deepEqual(c.lines.map((l) => [l.price_text, l.kwh]).sort(), [['0.10', 180], ['0.20', 180]]);
  });
  test('bands follow the farm\'s clock, summer and winter', () => {
    const v = flat('0.15', '2026-01-01', [{ name: 'Peak', days: 'every_day', from: '12:00', to: '18:00', price_per_kwh: '0.31' }]);
    assert.equal(T.priceAt(v, Date.UTC(2026, 6, 1, 17, 30), -300).label, 'Peak');            // 12:30 CDT
    assert.equal(T.priceAt(v, Date.UTC(2026, 0, 15, 17, 30), -360).label, 'Standard price'); // 11:30 CST
    const across = T.pricesOver(v, 'America/Chicago', Date.UTC(2026, 2, 8, 6), Date.UTC(2026, 2, 8, 20));   // clocks went forward
    assert.deepEqual(across.prices.map((p) => p.label).sort(), ['Peak', 'Standard price']);
  });
});

describe('the rise check', () => {
  const rising = (by) => (t) => (t > Date.UTC(2026, 8, 4, 23) ? 0.3 * (1 + by) : 0.3);
  test('15% more electricity for the same water at the same flow is flagged, with the frame filled in', () => {
    const r = analyse({ intensity: rising(0.15) }, LAST);
    assert.deepEqual([r.trend.state, r.trend.flagged, r.trend.direction], ['shown', true, 'rose']);
    assert.ok(Math.abs(r.trend.rise - 0.15) < 1e-9);
    assert.match(r.trend.observation, /426 kWh per acre-foot, 15% more than its own 370 kWh per acre-foot/);
    assert.equal(r.trend.inference, 'The pump is using more electricity for the same water than it did.');
    assert.ok(r.trend.alternatives.some((a) => /water level in the well/.test(a)));
    assert.ok(r.trend.alternatives.some((a) => /No valve setting is recorded/.test(a)));
    assert.match(r.trend.nextCheck, /pump efficiency test/);
    assert.equal(r.trend.provisional, true);
    assert.ok(r.trend.support.compared_periods >= 6 && r.trend.support.baseline_periods >= 12);
  });
  test('a small change is said plainly and not flagged', () => {
    const r = analyse({ intensity: rising(0.05) }, LAST);
    assert.deepEqual([r.trend.flagged, r.trend.direction, r.trend.inference], [false, 'steady', null]);
    assert.match(r.trend.observation, /5% more than/);
    assert.equal(r.trend.nextCheck, null);
  });
  test('a different flow is not compared', () => {
    const r = analyse({ intensity: rising(0.3), flow: (t) => (t > Date.UTC(2026, 8, 4, 23) ? 70 : 50) }, LAST);
    assert.deepEqual([r.trend.state, r.trend.detail], ['unavailable', 'not_enough_comparable']);
  });
  test('a new valve setting is not compared with the old one; the same setting is', () => {
    const settings = [{ fromMs: START, valve: 'Half open', head_m: null }, { fromMs: Date.UTC(2026, 8, 4, 23), valve: 'Fully open', head_m: null }];
    assert.equal(analyse({ intensity: rising(0.3) }, LAST, flat(), 'UTC', settings).trend.detail, 'not_enough_comparable');
    const same = [{ fromMs: START, valve: 'Half open', head_m: null }];
    const r = analyse({ intensity: rising(0.3) }, LAST, flat(), 'UTC', same);
    assert.equal(r.trend.flagged, true);
    assert.ok(!r.trend.alternatives.some((a) => /No valve setting is recorded/.test(a)));
    assert.match(r.trend.observation, /the same valve setting/);
  });
  test('heads more than 10% apart are not compared', () => {
    const settings = [{ fromMs: START, valve: 'Open', head_m: 40 }, { fromMs: Date.UTC(2026, 8, 4, 23), valve: 'Open', head_m: 50 }];
    assert.equal(analyse({ intensity: rising(0.3) }, LAST, flat(), 'UTC', settings).trend.detail, 'not_enough_comparable');
    const close = [{ fromMs: START, valve: 'Open', head_m: 40 }, { fromMs: Date.UTC(2026, 8, 4, 23), valve: 'open', head_m: 42 }];
    assert.equal(analyse({ intensity: rising(0.3) }, LAST, flat(), 'UTC', close).trend.flagged, true);
  });
  test('a reset in the recent days stops the check; an earlier one starts the baseline afresh', () => {
    assert.equal(analyse({ intensity: rising(0.3), resetEnergyAt: Date.UTC(2026, 8, 10, 3) }, LAST).trend.detail, 'meter_reset_recent');
    const r = analyse({ intensity: rising(0.3), resetWaterAt: Date.UTC(2026, 7, 25, 3) }, LAST);
    assert.deepEqual([r.trend.flagged, r.trend.support.baseline_restarted_after_reset], [true, '2026-08-25']);
    assert.equal(r.trend.support.baseline_days, 11, 'Aug 25 to Sep 4 only');
  });
  test('too little recent pumping says so rather than guessing', () => {
    // In the last 14 days the pump ran on one day only.
    const hours = (t) => { const h = new Date(t).getUTCHours(); return h > 6 && h <= 18; };
    const oneDay = (t) => hours(t) && (t < Date.UTC(2026, 8, 5) || day(t) === '2026-09-10');
    const r = analyse({ pumping: oneDay }, LAST);
    assert.deepEqual([r.trend.detail, r.trend.support.compared_days], ['not_enough_comparable', 1]);
    assert.equal(analyse({ pumping: (t) => hours(t) && t < Date.UTC(2026, 8, 5) }, LAST).trend.detail, 'no_recent_pumping');
    const none = analyse({ days: 40 }, { from: '2026-09-01', to: '2026-09-07' });
    assert.equal(none.totals.detail, 'no_matched_readings');
  });
  test('running it twice gives the same answer', () => {
    assert.deepEqual(analyse({ intensity: rising(0.15) }, LAST), analyse({ intensity: rising(0.15) }, LAST));
  });
});

describe('week rows', () => {
  test('Monday to Sunday, cut to the period, each with its own cost', () => {
    const r = analyse({ days: 20 }, { from: '2026-06-03', to: '2026-06-16' });
    assert.deepEqual(r.weeks.map((w) => [w.from, w.to]), [['2026-06-03', '2026-06-07'], ['2026-06-08', '2026-06-14'], ['2026-06-15', '2026-06-16']]);
    assert.deepEqual(r.weeks.map((w) => w.m3), [3000, 4200, 1200]);
    assert.deepEqual(r.weeks.map((w) => w.cost.low), [135, 189, 54]);
  });
});

describe('the tariff a person enters', () => {
  const ok = { effective_from: '2026-06-01', price_per_kwh: '0.1420', source: 'June bill, AG-B schedule' };
  test('kept as typed, with bands', () => {
    const r = T.readTariff({ ...ok, bands: [{ days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: 0.31 }] }, '2026-12-29');
    assert.deepEqual(r.tariff, { effective_from: '2026-06-01', price_per_kwh: '0.1420', source: 'June bill, AG-B schedule', bands: [{ name: null, days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.31' }] });
    assert.equal(T.readTariff({ ...ok, price_per_kwh: 0.142 }, '2026-12-29').tariff.price_per_kwh, '0.142');
    assert.equal(T.readTariff({ ...ok, bands: [{ days: 'every_day', from: '00:00', to: '24:00', price_per_kwh: '0.2' }] }, '2026-12-29').tariff.bands.length, 1);
  });
  test('anything unclear is refused', () => {
    const band = { days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.31' };
    for (const [body, e] of [
      [[], 'invalid_body'], [{ ...ok, tenant_id: 'x' }, 'unknown_field'],
      [{ ...ok, effective_from: '2026-02-30' }, 'invalid_effective_from'], [{ ...ok, effective_from: '2028-06-01' }, 'invalid_effective_from'],
      [{ ...ok, price_per_kwh: 0 }, 'invalid_price_per_kwh'], [{ ...ok, price_per_kwh: '0.1234567' }, 'invalid_price_per_kwh'],
      [{ ...ok, price_per_kwh: 11 }, 'invalid_price_per_kwh'], [{ ...ok, price_per_kwh: '1e-1' }, 'invalid_price_per_kwh'],
      [{ ...ok, bands: {} }, 'invalid_bands'], [{ ...ok, bands: Array(13).fill(band) }, 'too_many_bands'],
      [{ ...ok, bands: [{ ...band, days: 'mondays' }] }, 'invalid_band_days'], [{ ...ok, bands: [{ ...band, from: '12:10' }] }, 'invalid_band_time'],
      [{ ...ok, bands: [{ ...band, from: '22:00', to: '06:00' }] }, 'band_must_end_after_start'],
      [{ ...ok, bands: [{ ...band, price_per_kwh: -1 }] }, 'invalid_band_price'], [{ ...ok, bands: [{ ...band, extra: 1 }] }, 'invalid_bands'],
      [{ ...ok, bands: [band, { ...band, days: 'every_day', from: '17:00', to: '20:00' }] }, 'bands_overlap'],
      [{ ...ok, bands: [{ ...band, name: 'x'.repeat(41) }] }, 'invalid_band_name'],
      [{ ...ok, source: 'x' }, 'invalid_source'], [{ ...ok, source: undefined }, 'invalid_source'],
    ]) assert.equal(T.readTariff(body, '2026-12-29').error, e, JSON.stringify(body).slice(0, 120));
  });
  test('weekday and weekend bands at the same hours do not overlap', () => {
    const r = T.readTariff({ ...ok, bands: [{ days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.31' }, { days: 'weekends', from: '12:00', to: '18:00', price_per_kwh: '0.2' }] }, '2026-12-29');
    assert.equal(r.tariff.bands.length, 2);
  });
});

describe('pumps, settings and periods a person sends', () => {
  test('a pump needs a name, an electricity meter and its water meters', () => {
    assert.deepEqual(I.readPump({ name: ' Well 3 ', energy_meter: 'W3 kWh', water_meters: ['b', 'a'] }).fields, { name: 'Well 3', energy_meter: 'W3 kWh', water_meters: ['a', 'b'] });
    for (const [body, e] of [
      [null, 'invalid_body'], [{ name: 'x', energy_meter: 'e', water_meters: ['w'], tenant_id: 1 }, 'unknown_field'],
      [{ name: '  ', energy_meter: 'e', water_meters: ['w'] }, 'invalid_name'], [{ name: '---', energy_meter: 'e', water_meters: ['w'] }, 'invalid_name'],
      [{ name: 'x'.repeat(61), energy_meter: 'e', water_meters: ['w'] }, 'invalid_name'], [{ name: 'P', energy_meter: '', water_meters: ['w'] }, 'invalid_energy_meter'],
      [{ name: 'P', energy_meter: 'e', water_meters: [] }, 'invalid_water_meters'], [{ name: 'P', energy_meter: 'e', water_meters: ['w', 'w'] }, 'invalid_water_meters'],
      [{ name: 'P', energy_meter: 'e', water_meters: Array.from({ length: 9 }, (_, i) => `w${i}`) }, 'invalid_water_meters'],
      [{ name: 'P', energy_meter: 'e', water_meters: [7] }, 'invalid_water_meters'],
    ]) assert.equal(I.readPump(body).error, e, JSON.stringify(body));
    assert.equal(I.readPump({}, { partial: true }).error, 'nothing_to_change');
    assert.deepEqual(I.readPump({ name: 'New' }, { partial: true }).fields, { name: 'New' });
  });
  test('a valve setting is on the farm\'s clock; a skipped hour is refused; feet become metres', () => {
    const now = Date.UTC(2026, 11, 29);
    const s = I.readSetting({ from: '2026-07-01T06:00', valve: 'Half open', head_ft: 100 }, 'America/Chicago', now).setting;
    assert.deepEqual([s.fromMs, s.valve, Math.round(s.head_m * 1000) / 1000], [Date.UTC(2026, 6, 1, 11), 'Half open', 30.48]);
    assert.equal(I.readSetting({ from: '2026-03-08T02:30', valve: 'Open' }, 'America/Chicago', now).error, 'time_does_not_exist');
    for (const [body, e] of [
      [{ from: 'soon', valve: 'Open' }, 'invalid_from'], [{ from: 5, valve: 'Open' }, 'invalid_from'], [{ from: '2027-06-01T00:00Z', valve: 'Open' }, 'time_in_future'],
      [{ from: '2026-07-01T06:00Z', valve: '' }, 'invalid_valve'], [{ from: '2026-07-01T06:00Z', valve: 'Open', head_ft: 1, head_m: 1 }, 'give_head_ft_or_head_m'],
      [{ from: '2026-07-01T06:00Z', valve: 'Open', head_m: -1 }, 'invalid_head'], [{ from: '2026-07-01T06:00Z', valve: 'Open', head_m: '30' }, 'invalid_head'],
      [{ from: '2026-07-01T06:00Z', valve: 'Open', head_ft: 7000 }, 'invalid_head'], [{ from: '2026-07-01T06:00Z', valve: 'Open', note: 'x' }, 'unknown_field'],
    ]) assert.equal(I.readSetting(body, 'UTC', now).error, e, JSON.stringify(body));
  });
  test('periods as WaterIQ\'s', () => {
    assert.deepEqual(I.period({}, '2026-09-18'), { from: '2026-08-20', to: '2026-09-18' });
    for (const [qy, e] of [[{ from: 'x' }, 'invalid_from'], [{ to: '2026-13-01' }, 'invalid_to'], [{ from: '2026-08-01', to: '2026-07-01' }, 'from_after_to'], [{ from: '2025-01-01', to: '2026-07-01' }, 'period_too_long']]) {
      assert.equal(I.period(qy, '2026-09-18').error, e);
    }
  });
});
