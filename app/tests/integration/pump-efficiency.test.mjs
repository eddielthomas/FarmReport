// pump-efficiency: pumps linked to their electricity and water meters, the tariff as
// entered, valve settings, and the figures through the API. Made-up data only.
//   node scripts/dev/test.mjs --features farm-consent,farm-instruments,water-iq,pump-efficiency tests/integration/pump-efficiency.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { setup, switchOn, state, agree, clean, upload } = await import('../fixtures/farm-instruments-setup.mjs');
const { pumpCsv } = await import('../fixtures/pump-efficiency-data.mjs');

const CAP = 'pump-efficiency';
const NEEDED = ['farm-consent', 'farm-instruments', 'water-iq', CAP];
const LAST = '?from=2026-09-05&to=2026-09-18';
const RECENT = Date.UTC(2026, 8, 4, 23);
const rising = (by) => (t) => (t > RECENT ? 0.3 * (1 + by) : 0.3);
const PUMP = { name: 'Well 1', energy_meter: 'Well 1 kWh', water_meters: ['Well 1 flow'] };
const TARIFF = { effective_from: '2026-01-01', price_per_kwh: '0.1500', source: 'Our June bill, flat rate' };
let s; let fresh;
const base = (f = s.farm) => `/farm/farms/${f}/pump-efficiency`;
const pumpUrl = (id, f) => `${base(f)}/pumps/${id}`;
const count = async (t) => (await s.all(`SELECT count(*)::int AS n FROM ${t}`))[0].n;
const bringIn = (opts = {}, labels = {}) => upload(harness, s.manager, s.farm, pumpCsv(s.zone, opts, labels));
const addPump = async (body = PUMP, who = s.manager) => {
  const r = await who.post(`${base()}/pumps`, body);
  assert.ok([200, 201].includes(r.status), r.text);
  return r.data;
};
const page = async (qy = LAST, who = s.viewer) => {
  const r = await who.get(`${base()}${qy}`);
  assert.equal(r.status, 200, r.text);
  return r.data;
};

before(async () => {
  await harness.start();
  s = await setup(harness);
  [fresh] = await s.all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await harness.db.query('DELETE FROM farm.pump');
  await clean(harness);
  await agree(harness, s.farm, s.manager.tenant);
});

describe('electricity meters come in through Farm instruments', () => {
  test('an electricity register is kept as kWh with no zone; the water meter beside it as before', async () => {
    const imp = await bringIn({ days: 3 });
    assert.equal(imp.rejected, 0);
    const list = (await s.viewer.get(`/farm/farms/${s.farm}/instruments`)).data.instruments;
    const e = list.find((i) => i.label === 'Well 1 kWh');
    assert.deepEqual([e.kind, e.meter_mode, e.zone_id, e.readings], ['energy_kwh', 'total', null, 73]);
    assert.equal(list.find((i) => i.label === 'Well 1 flow').kind, 'meter_litres');
    // WaterIQ still adds up the water meter and leaves the electricity meter alone.
    const w = (await s.viewer.get(`/farm/farms/${s.farm}/water-iq?from=2026-06-02&to=2026-06-02`)).data;
    assert.equal(w.zones.find((z) => z.zone_id === s.zone).delivered.litres, 600_000);
  });
});

describe('a pump and its figures', () => {
  test('linked meters give water, electricity and kWh per acre-foot; the rise is flagged', async () => {
    await bringIn({ intensity: rising(0.15) });
    const made = await addPump();
    assert.deepEqual([made.name, made.energy_meter, made.water_meters], ['Well 1', 'Well 1 kWh', ['Well 1 flow']]);
    const p = (await page()).pumps[0];
    assert.equal(p.state, 'shown');
    assert.deepEqual([p.links.energy_meter.found, p.links.water_meters[0].found, p.origins], [true, true, ['observed']]);
    assert.deepEqual([p.totals.state, p.totals.m3, p.totals.unknown_energy], ['shown', 8400, 0]);
    assert.equal(p.totals.kwh, 2898);
    assert.match(p.totals.observation, /kWh per acre-foot while water was flowing/);
    assert.deepEqual([p.trend.state, p.trend.flagged, p.trend.direction], ['shown', true, 'rose']);
    assert.match(p.trend.observation, /15% more than its own 370 kWh per acre-foot/);
    assert.match(p.trend.nextCheck, /before changing anything/);
    // No tariff yet: no cost, said plainly.
    assert.deepEqual([p.cost.state, p.cost.detail], ['unavailable', 'no_tariff']);
    assert.equal(p.weeks.length, 3);
  });
  test('the cost follows the tariff as entered, line by line', async () => {
    await bringIn({ days: 20 });
    const made = await addPump();
    const t = await s.manager.post(`${pumpUrl(made.id)}/tariffs`, { ...TARIFF, bands: [{ name: 'Afternoon', days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.31' }] });
    assert.equal(t.status, 201, t.text);
    assert.deepEqual([t.data.price_per_kwh, t.data.as_entered, t.data.bands[0].label], ['0.1500', true, 'Afternoon']);
    const p = (await page('?from=2026-06-09&to=2026-06-09')).pumps[0];   // a Tuesday
    assert.deepEqual([p.cost.state, p.cost.exact], ['shown', true]);
    // Pumping 06:00 to 18:00 UTC is 01:00 to 13:00 in Chicago: one hour falls in the afternoon band.
    assert.deepEqual(p.cost.lines.map((l) => [l.label, l.price_text, l.kwh, l.cost]), [['Standard price', '0.1500', 165, 24.75], ['Afternoon', '0.31', 15, 4.65]]);
    assert.equal(p.cost.low, 29.4);
    assert.equal(p.tariffs[0].source, 'Our June bill, flat rate');
  });
  test('a reset or rollover leaves the totals unknown, never zero', async () => {
    await bringIn({ days: 20, resetWaterAt: Date.UTC(2026, 5, 9, 10) });
    await addPump();
    const p = (await page('?from=2026-06-09&to=2026-06-09')).pumps[0];
    assert.deepEqual([p.totals.m3, p.totals.at_least_m3, p.totals.unknown_water, p.totals.kwh_per_m3], [null, 550, 1, null]);
    assert.match(p.totals.observation, /could not be read/);
  });
  test('meters that never read at the same times are not matched', async () => {
    await bringIn({ days: 3, waterShiftMin: 20 });
    await addPump();
    const p = (await page('?from=2026-06-02&to=2026-06-02')).pumps[0];
    assert.deepEqual([p.totals.detail, p.cost.detail], ['meters_not_aligned', 'meters_not_aligned']);
  });
  test('taking the file out keeps the pump; bringing it in again shows the figures again', async () => {
    const imp = await bringIn({ days: 3 });
    await addPump();
    assert.equal((await s.manager.del(`/farm/farms/${s.farm}/instruments/imports/${imp.id}`)).status, 200);
    const gone = (await page('?from=2026-06-02&to=2026-06-02')).pumps[0];
    assert.deepEqual([gone.state, gone.detail, gone.links.energy_meter.found], ['unavailable', 'energy_meter_missing', false]);
    await bringIn({ days: 3 });
    assert.equal((await page('?from=2026-06-02&to=2026-06-02')).pumps[0].totals.m3, 600);
  });
  test('reading twice gives the same answer', async () => {
    await bringIn({ days: 20 });
    await addPump();
    const a = await page('?from=2026-06-03&to=2026-06-16'); const b = await page('?from=2026-06-03&to=2026-06-16');
    assert.deepEqual(a.pumps, b.pumps);
  });
});

describe('setting a pump up', () => {
  test('meters must be this farm\'s, of the right kind, and in one pump only', async () => {
    await bringIn({ days: 3 });
    await bringIn({ days: 3 }, { energyLabel: 'Well 2 kWh', waterLabel: 'Well 2 flow' });
    const first = await s.manager.post(`${base()}/pumps`, PUMP);
    assert.equal(first.status, 201);
    const again = await s.manager.post(`${base()}/pumps`, { ...PUMP, name: 'well 1' });
    assert.deepEqual([again.status, again.data.again, again.data.id], [200, true, first.data.id], 'the same again changes nothing');
    for (const [body, status, e] of [
      [{ ...PUMP, name: 'Well 1', energy_meter: 'Well 2 kWh' }, 409, 'name_taken'],
      [{ ...PUMP, name: 'Well 2' }, 409, 'meter_in_another_pump'],
      [{ name: 'Well 2', energy_meter: 'Well 2 kWh', water_meters: ['Well 1 flow'] }, 409, 'meter_in_another_pump'],
      [{ name: 'Well 2', energy_meter: 'Nope', water_meters: ['Well 2 flow'] }, 400, 'unknown_meter'],
      [{ name: 'Well 2', energy_meter: 'Well 2 flow', water_meters: ['Well 2 flow'] }, 400, 'not_an_electricity_meter'],
      [{ name: 'Well 2', energy_meter: 'Well 2 kWh', water_meters: ['Well 2 kWh'] }, 400, 'not_a_water_meter'],
    ]) {
      const r = await s.manager.post(`${base()}/pumps`, body);
      assert.deepEqual([r.status, r.json.error], [status, e], JSON.stringify(body));
    }
    assert.equal(await count('farm.pump'), 1);
    const two = await s.owner.post(`${base()}/pumps`, { name: 'Well 2', energy_meter: 'Well 2 kWh', water_meters: ['Well 2 flow'] });
    assert.equal(two.status, 201);
    // Changing: a new name, then the same again; a meter of another pump is refused.
    const renamed = await s.manager.put(pumpUrl(two.data.id), { name: 'North well' });
    assert.deepEqual([renamed.status, renamed.data.changed], [200, ['name']]);
    assert.deepEqual((await s.manager.put(pumpUrl(two.data.id), { name: 'North well' })).data.changed, []);
    const taken = await s.manager.put(pumpUrl(two.data.id), { water_meters: ['Well 1 flow'] });
    assert.deepEqual([taken.status, taken.json.error], [409, 'meter_in_another_pump']);
    // Removing takes its tariffs and settings with it; twice is 404 and changes nothing.
    await s.manager.post(`${pumpUrl(two.data.id)}/tariffs`, TARIFF);
    assert.equal((await s.manager.del(pumpUrl(two.data.id))).status, 200);
    assert.equal((await s.manager.del(pumpUrl(two.data.id))).status, 404);
    assert.deepEqual([await count('farm.pump'), await count('farm.pump_tariff')], [1, 0]);
  });
  test('the tariff: as entered; the same again changes nothing; the same first day replaces it', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    const url = `${pumpUrl(p.id)}/tariffs`;
    const a = await s.manager.post(url, TARIFF);
    assert.equal(a.status, 201, a.text);
    const b = await s.manager.post(url, { ...TARIFF, price_per_kwh: 0.15 });
    assert.deepEqual([b.status, b.data.again, b.data.price_per_kwh], [200, true, '0.1500'], 'the same price written differently is the same');
    const c = await s.manager.post(url, { ...TARIFF, price_per_kwh: '0.162' });
    assert.deepEqual([c.status, c.data.replaced, c.data.price_per_kwh, c.data.id], [200, true, '0.162', a.data.id]);
    assert.equal(await count('farm.pump_tariff'), 1);
    const later = await s.manager.post(url, { ...TARIFF, effective_from: '2026-10-01', price_per_kwh: '0.18' });
    assert.equal(later.status, 201);
    const shown = (await page('?from=2026-06-02&to=2026-06-02')).pumps[0].tariffs;
    assert.deepEqual(shown.map((t) => [t.effective_from, t.price_per_kwh]), [['2026-01-01', '0.162'], ['2026-10-01', '0.18']]);
    assert.equal((await s.manager.del(`${url}/${later.data.id}`)).status, 200);
    assert.equal((await s.manager.del(`${url}/${later.data.id}`)).status, 404);
  });
  test('valve settings are on the farm\'s clock, and a new one is not compared with the old', async () => {
    await bringIn({ intensity: rising(0.3) });
    const p = await addPump();
    const url = `${pumpUrl(p.id)}/settings`;
    const a = await s.manager.post(url, { from: '2026-06-01T00:00', valve: 'Half open', head_ft: 120 });
    assert.equal(a.status, 201, a.text);
    assert.deepEqual([a.data.from_local, a.data.from_at, a.data.head_ft], ['2026-06-01 00:00', '2026-06-01T05:00:00.000Z', 120]);
    assert.equal((await s.manager.post(url, { from: '2026-06-01T00:00', valve: 'Half open', head_ft: 120 })).data.again, true);
    assert.equal((await page()).pumps[0].trend.flagged, true, 'one setting throughout: compared');
    const b = await s.manager.post(url, { from: '2026-09-04T18:00-05:00', valve: 'Fully open' });
    assert.equal(b.status, 201, b.text);
    const t = (await page()).pumps[0].trend;
    assert.deepEqual([t.state, t.detail], ['unavailable', 'not_enough_comparable']);
    assert.equal((await s.manager.del(`${url}/${b.data.id}`)).status, 200);
    assert.equal((await page()).pumps[0].trend.flagged, true);
  });
});

describe('bad input is refused', () => {
  test('on every route', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    for (const [qy, e] of [['?from=x', 'invalid_from'], ['?from=2026-08-01&to=2026-07-01', 'from_after_to'], ['?from=2025-01-01&to=2026-07-01', 'period_too_long'], ['?pump=1', 'unknown_parameter']]) {
      const r = await s.viewer.get(`${base()}${qy}`);
      assert.deepEqual([r.status, r.json.error], [400, e], qy);
    }
    for (const [body, e] of [[[], 'invalid_body'], [{ ...PUMP, tenant_id: s.rival.tenant }, 'unknown_field'], [{ ...PUMP, name: '' }, 'invalid_name'], [{ ...PUMP, water_meters: 'Well 1 flow' }, 'invalid_water_meters']]) {
      const r = await s.manager.post(`${base()}/pumps`, body);
      assert.deepEqual([r.status, r.json.error], [400, e], JSON.stringify(body));
    }
    assert.equal((await s.manager.put(pumpUrl(p.id), {})).json.error, 'nothing_to_change');
    for (const [body, e] of [[{ ...TARIFF, price_per_kwh: -1 }, 'invalid_price_per_kwh'], [{ ...TARIFF, source: '' }, 'invalid_source'],
      [{ ...TARIFF, bands: [{ days: 'weekdays', from: '12:00', to: '18:00', price_per_kwh: '0.3' }, { days: 'every_day', from: '17:00', to: '19:00', price_per_kwh: '0.4' }] }, 'bands_overlap']]) {
      const r = await s.manager.post(`${pumpUrl(p.id)}/tariffs`, body);
      assert.deepEqual([r.status, r.json.error], [400, e], JSON.stringify(body));
    }
    for (const [body, e] of [[{ from: '2026-03-08T02:30', valve: 'Open' }, 'time_does_not_exist'], [{ from: '2026-06-01T00:00Z', valve: '' }, 'invalid_valve'], [{ from: '2026-06-01T00:00Z', valve: 'Open', head_m: 0 }, 'invalid_head']]) {
      const r = await s.manager.post(`${pumpUrl(p.id)}/settings`, body);
      assert.deepEqual([r.status, r.json.error], [400, e], JSON.stringify(body));
    }
    assert.deepEqual([await count('farm.pump_tariff'), await count('farm.pump_setting')], [0, 0]);
  });
});

describe('who may do what', () => {
  test('without the data agreement: names only, no numbers, no linking', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    await s.manager.post(`${pumpUrl(p.id)}/tariffs`, TARIFF);
    await harness.db.query('DELETE FROM farm.farm_consent');
    const r = await page('');
    assert.deepEqual([r.consent, r.reason, r.meters, r.pumps.map((x) => [x.name, x.reason])], [false, 'no_consent', { energy: [], water: [] }, [['Well 1', 'no_consent']]]);
    assert.ok(!JSON.stringify(r).includes('Well 1 kWh') && !JSON.stringify(r).includes('0.1500'));
    assert.ok(r.period.to >= '2026-12-01', 'the period does not reveal the newest reading day');
    const no = await s.manager.post(`${base()}/pumps`, { ...PUMP, name: 'Other' });
    assert.deepEqual([no.status, no.json.error], [409, 'no_consent']);
    assert.equal((await s.manager.put(pumpUrl(p.id), { water_meters: ['Well 1 flow', 'x'] })).json.error, 'no_consent');
    assert.equal((await s.manager.put(pumpUrl(p.id), { name: 'Renamed' })).status, 200, 'a new name reads no records');
  });
  test('another customer gets 404 on every route, and nothing changes', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    const t = (await s.manager.post(`${pumpUrl(p.id)}/tariffs`, TARIFF)).data;
    const st = (await s.manager.post(`${pumpUrl(p.id)}/settings`, { from: '2026-06-01T00:00Z', valve: 'Open' })).data;
    const R = s.rival;
    for (const f of [s.farm, s.rivalFarm]) {
      assert.equal((await R.get(`${base(f)}${LAST}`)).status, f === s.farm ? 404 : 200);
      assert.equal((await R.post(`${base(f)}/pumps`, PUMP)).status, f === s.farm ? 404 : 409);
    }
    assert.equal((await R.put(pumpUrl(p.id), { name: 'Mine' })).status, 404);
    assert.equal((await R.put(pumpUrl(p.id, s.rivalFarm), { name: 'Mine' })).status, 404);
    assert.equal((await R.del(pumpUrl(p.id))).status, 404);
    assert.equal((await R.post(`${pumpUrl(p.id)}/tariffs`, TARIFF)).status, 404);
    assert.equal((await R.del(`${pumpUrl(p.id)}/tariffs/${t.id}`)).status, 404);
    assert.equal((await R.post(`${pumpUrl(p.id)}/settings`, { from: '2026-06-02T00:00Z', valve: 'Open' })).status, 404);
    assert.equal((await R.del(`${pumpUrl(p.id)}/settings/${st.id}`)).status, 404);
    // A pump of this customer under its other farm, or one that does not exist, is 404 too.
    assert.equal((await s.manager.post(`${pumpUrl(p.id, s.otherFarm)}/tariffs`, TARIFF)).status, 404);
    assert.equal((await s.manager.del(pumpUrl(randomUUID()))).status, 404);
    assert.deepEqual([await count('farm.pump'), await count('farm.pump_tariff'), await count('farm.pump_setting')], [1, 1, 1]);
    assert.equal((await s.all('SELECT name FROM farm.pump'))[0].name, 'Well 1');
  });
  test('a viewer reads and cannot change anything', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    assert.equal((await s.viewer.get(`${base()}${LAST}`)).status, 200);
    assert.equal((await s.viewer.post(`${base()}/pumps`, { ...PUMP, name: 'V' })).status, 403);
    assert.equal((await s.viewer.put(pumpUrl(p.id), { name: 'V' })).status, 403);
    assert.equal((await s.viewer.del(pumpUrl(p.id))).status, 403);
    assert.equal((await s.viewer.post(`${pumpUrl(p.id)}/tariffs`, TARIFF)).status, 403);
    assert.equal((await s.viewer.post(`${pumpUrl(p.id)}/settings`, { from: '2026-06-01T00:00Z', valve: 'Open' })).status, 403);
    assert.equal(await count('farm.pump_tariff'), 0);
  });
  test('a customer cannot link a simulated meter; a demo account sees and links it, labelled', async () => {
    const [{ id }] = await s.all(`INSERT INTO farm.instrument (tenant_id, farm_id, label, kind, meter_mode, origin) VALUES ($1, $2, 'Sim kWh', 'energy_kwh', 'total', 'simulated') RETURNING id`, [s.manager.tenant, s.farm]);
    await bringIn({ days: 3 });
    const body = { name: 'Sim', energy_meter: 'Sim kWh', water_meters: ['Well 1 flow'] };
    assert.equal((await s.manager.post(`${base()}/pumps`, body)).json.error, 'unknown_meter');
    assert.ok(!(await page('')).meters.energy.some((m) => m.label === 'Sim kWh'));
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    assert.equal((await s.manager.post(`${base()}/pumps`, body)).status, 201);
    assert.deepEqual((await page('')).meters.energy.find((m) => m.label === 'Sim kWh').origin, 'simulated');
    assert.ok(id);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: refused, nothing read or written', async () => {
    for (const st of ['planned', 'retired']) {
      await state(harness, st, [CAP]);
      assert.deepEqual([(await s.viewer.get(`${base()}${LAST}`)).status, (await s.manager.post(`${base()}/pumps`, PUMP)).status], [403, 403], st);
    }
    assert.equal(await count('farm.pump'), 0);
  });
  test('paused: readable; nothing changes', async () => {
    await bringIn({ days: 3 });
    const p = await addPump();
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(`${base()}${LAST}`)).status, 200);
    assert.equal((await s.manager.put(pumpUrl(p.id), { name: 'Paused' })).status, 403);
    assert.equal((await s.manager.post(`${pumpUrl(p.id)}/tariffs`, TARIFF)).status, 403);
    assert.equal((await s.manager.del(pumpUrl(p.id))).status, 403);
  });
  test('WaterIQ switched off refuses it', async () => {
    await state(harness, 'planned', ['water-iq']);
    assert.equal((await s.viewer.get(`${base()}${LAST}`)).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /never zero/);
    assert.match(fresh.limits_text, /as you entered it/);
    assert.match(fresh.limits_text, /never changes a pump or valve/);
    assert.match(fresh.summary, /acre-foot/);
  });
});
