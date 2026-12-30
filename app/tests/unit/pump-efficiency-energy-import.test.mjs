// pump-efficiency: the farm-instruments CSV reader accepts electricity meter readings
// (680_feat_farm-instruments__energy-meters.sql), and the windows it works out ignore them.
// Made-up data only.   node --test tests/unit/pump-efficiency-energy-import.test.mjs
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { readCsv, FORMAT } = await import('../../api/v1/farm/features/farm-instruments/csv.mjs');
const { deriveWindows } = await import('../../api/v1/farm/features/farm-instruments/derive.mjs');

const NOW = Date.UTC(2026, 11, 29, 12);
const Z1 = '11111111-1111-4111-8111-111111111111';
const HEAD = 'instrument,kind,zone_id,depth_cm,observed_at,value,unit';
const read = (...lines) => readCsv([HEAD, ...lines].join('\n'), { tz: 'UTC', now: NOW });

describe('electricity meters in the instrument file', () => {
  test('a register or interval electricity meter is read in kWh, with or without a zone', () => {
    const r = read(
      'Well kWh,energy_total,,,2026-07-01T06:00Z,1200.5,kWh',
      'Well kWh,energy_total,,,2026-07-01T07:00Z,1215.5,kWh',
      `Booster,energy_interval,${Z1},,2026-07-01T07:00Z,2500,Wh`,
      'Big,energy_interval,,,2026-07-01T07:00Z,0.01,MWh',
    );
    assert.deepEqual(r.rejected, []);
    assert.deepEqual(r.records.map((x) => [x.label, x.kind, x.mode, x.zoneId, x.value]), [
      ['Well kWh', 'energy_kwh', 'total', null, 1200.5], ['Well kWh', 'energy_kwh', 'total', null, 1215.5],
      ['Booster', 'energy_kwh', 'interval', Z1, 2.5], ['Big', 'energy_kwh', 'interval', null, 10],
    ]);
    assert.ok(FORMAT.kinds.includes('energy_total') && FORMAT.kinds.includes('energy_interval'));
    assert.deepEqual(FORMAT.units.energy_kwh, ['kwh', 'wh', 'mwh']);
  });
  test('missing stays missing; impossible values are failed readings; wrong units and depths are turned away', () => {
    const r = read(
      'E,energy_interval,,,2026-07-01T06:00Z,,kWh',
      'E,energy_interval,,,2026-07-01T07:00Z,-3,kWh',
      'E,energy_interval,,,2026-07-01T08:00Z,2000000,kWh',
      'E,energy_interval,,,2026-07-01T09:00Z,0,kWh',
      'F,energy_total,,,2026-07-01T09:00Z,5,L',
      'G,energy_total,,30,2026-07-01T09:00Z,5,kWh',
    );
    assert.deepEqual(r.records.map((x) => [x.value, x.qualityOk]), [[null, false], [null, false], [null, false], [0, true]]);
    assert.deepEqual(r.failed.map((x) => x.reason), ['blank', 'out_of_range', 'out_of_range']);
    assert.deepEqual(r.rejected.map((x) => x.reason), ['unknown_unit', 'depth_not_allowed']);
  });
  test('what was there before is unchanged: water meters and probes still need a zone', () => {
    const r = read('M,meter_total,,,2026-07-01T06:00Z,5,L', 'P,probe,,30,2026-07-01T06:00Z,0.2,m3/m3', 'Rain,rain,,,2026-07-01T06:00Z,0,mm');
    assert.deepEqual(r.rejected.map((x) => x.reason), ['missing_zone', 'missing_zone']);
    assert.deepEqual(r.records.map((x) => x.kind), ['rain_mm']);
  });
  test('an electricity meter cannot become a water meter under the same name', () => {
    const r = read('X,energy_total,,,2026-07-01T06:00Z,5,kWh', `X,meter_total,${Z1},,2026-07-01T07:00Z,5,L`);
    assert.deepEqual(r.rejected.map((x) => x.reason), ['instrument_changed']);
  });
  test('irrigation windows ignore electricity meters', () => {
    const H = 3_600_000; const t0 = Date.UTC(2026, 6, 1, 0);
    const instruments = [{ id: 'e', label: 'E', kind: 'energy_kwh', mode: 'total', zoneId: Z1, depthCm: null }];
    const readings = new Map([['e', Array.from({ length: 48 }, (_, i) => ({ t: t0 + i * H, v: i * 10, ok: true }))]]);
    assert.deepEqual(deriveWindows({ instruments, readings, tz: 'UTC' }), []);
  });
});
