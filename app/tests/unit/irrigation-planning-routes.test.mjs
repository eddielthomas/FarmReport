// Irrigation planning: the two routes, run against a stand-in kit with no database.
// What the real database, the catalogue gate and the role check do is in
// tests/integration/irrigation-planning.test.mjs.
import test, { beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { handlers } from '../../api/v1/farm/features/irrigation-planning/handlers.mjs';
import { hourly } from '../fixtures/irrigation-planning-forecast.mjs';

const US = 'aaaaaaaa-0000-4000-8000-000000000001'; const THEM = 'bbbbbbbb-0000-4000-8000-000000000002';
const FARM = 'f0000000-0000-4000-8000-000000000001'; const THEIR_FARM = 'f0000000-0000-4000-8000-000000000002';
const NORTH = 'c0000000-0000-4000-8000-000000000001'; const SOUTH = 'c0000000-0000-4000-8000-000000000002'; const THEIR_ZONE = 'c0000000-0000-4000-8000-000000000003';
const NOW = Date.UTC(2026, 6, 14, 18);   // 14 July 2026, 1 PM in Chicago; tomorrow is day 196, as in FAO-56 Example 20
// Example 20's temperatures every day: 26.6 °C at the warmest hour, 14.8 °C otherwise.
const lyon = () => ({ tz: 'America/Chicago', lat: 45.72, lon: -93, issued_at: '2026-07-14T17:00:00.000Z', hours: hourly(NOW, 200, (_i, t) => ({ temp_c: new Date(t).getUTCHours() === 21 ? 26.6 : 14.8 })) });

let w; let show; let choose;
beforeEach(() => {
  w = {
    farms: [{ id: FARM, tenant: US }, { id: THEIR_FARM, tenant: THEM }],
    zones: [{ id: NORTH, farm: FARM, tenant: US, name: 'North', acres: 40.26 }, { id: SOUTH, farm: FARM, tenant: US, name: 'South', acres: 12 }, { id: THEIR_ZONE, farm: THEIR_FARM, tenant: THEM, name: 'Theirs', acres: 5 }],
    rows: new Map(), forecast: null, land: [], landAccess: 'not_released', landBroken: false, audits: [], asked: [], clock: 0,
  };
  // A connection that sees only its own customer's rows, as the row-level rules make it.
  const conn = (tenant) => ({
    async query(sql, params) {
      assert.match(sql, /tenant_id/, 'every query names the customer');
      assert.ok(params.includes(tenant), 'and carries the caller\'s own id');
      const mine = (r) => r && r.tenant_id === tenant;
      if (sql.startsWith('SELECT zone_id, crop, stage, updated_at FROM')) return { rows: [...w.rows.values()].filter((r) => mine(r) && r.farm_id === params[0]) };
      if (sql.startsWith('DELETE')) { const had = mine(w.rows.get(params[0])); if (had) w.rows.delete(params[0]); return { rowCount: had ? 1 : 0 }; }
      if (sql.startsWith('SELECT zone_id, crop, stage, updated_at AS chosen_at')) { const r = w.rows.get(params[0]); return { rows: mine(r) ? [{ zone_id: r.zone_id, crop: r.crop, stage: r.stage, chosen_at: r.updated_at }] : [] }; }
      if (sql.startsWith('INSERT')) {
        const [zone_id, tenant_id, farm_id, crop, stage, updated_by] = params; const old = w.rows.get(zone_id);
        if (old && (!mine(old) || (old.crop === crop && old.stage === stage))) return { rows: [] };
        const row = { zone_id, tenant_id, farm_id, crop, stage, updated_by, updated_at: `t${++w.clock}` }; w.rows.set(zone_id, row);
        return { rows: [{ zone_id, crop, stage, chosen_at: row.updated_at }] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  });
  ({ show, choose } = handlers({
    ok: (res, data) => Object.assign(res, { status: 200, data }),
    badReq: (res, error) => Object.assign(res, { status: 400, error }),
    notFound: (res) => Object.assign(res, { status: 404 }),
    readBody: async (req) => { if (req.broken) throw new Error('invalid_json'); return req.body ?? null; },
    withTenantConn: (req, fn) => fn(conn(req.tenant.id)),
    recordAudit: (a) => w.audits.push([a.action, a.resourceId, a.payload]),
    access: async (_req, capability, opts) => { w.asked.push([capability, opts]); return w.landAccess; },
    actor: (req) => req.user?.sub ?? null,
    farmOf: async (_c, farmId, tenantId) => w.farms.find((f) => f.id === farmId && f.tenant === tenantId) ?? null,
    zonesOf: async (_c, farmId, tenantId) => w.zones.filter((z) => z.farm === farmId && z.tenant === tenantId).map(({ id, name, acres }) => ({ id, name, acres })),
    forecastOf: async () => w.forecast,
    landOf: async () => { if (w.landBroken) throw new Error('map is down'); return w.land; },
  }, { now: () => NOW }));
});

const as = (tenant, extra = {}) => ({ tenant: { id: tenant }, user: { sub: `user-of-${tenant.slice(0, 1)}` }, ...extra });
const page = async (tenant = US, farmId = FARM) => { const res = {}; await show(as(tenant), res, { farmId }); return res; };
const put = async (body, { tenant = US, farmId = FARM, zoneId = NORTH, broken = false } = {}) => { const res = {}; await choose(as(tenant, { body, broken }), res, { farmId, zoneId }); return res; };

describe('looking at the week', () => {
  test('another customer\'s farm is not found', async () => {
    assert.equal((await page(THEM, FARM)).status, 404);
    assert.equal((await page(US, THEIR_FARM)).status, 404);
  });
  test('no forecast: the zones and the choices, and not one number', async () => {
    const r = await page();
    assert.deepEqual([r.status, r.data.status, r.data.days, r.data.tz, r.data.issued_at], [200, 'no_forecast', [], null, null]);
    assert.deepEqual(r.data.zones, [
      { id: NORTH, name: 'North', acres: 40.3, crop: null, stage: null, chosen_at: null, coefficient: null, caution: null, soil_water: null, days: [], total: null },
      { id: SOUTH, name: 'South', acres: 12, crop: null, stage: null, chosen_at: null, coefficient: null, caution: null, soil_water: null, days: [], total: null },
    ]);
    assert.equal(r.data.crops.length, 28); assert.equal(r.data.stages.length, 4);
    assert.equal(r.data.coefficients_from, 'FAO Irrigation and Drainage Paper 56, Table 12');
  });
  test('FAO-56 Example 20 all week, corn at full cover in one zone and nothing chosen in the other', async () => {
    w.forecast = lyon(); await put({ crop: 'corn-grain', stage: 'mid' });
    const r = (await page()).data; const [north, south] = r.zones;
    assert.deepEqual([r.status, r.tz, r.issued_at], ['ok', 'America/Chicago', '2026-07-14T17:00:00.000Z']);
    assert.deepEqual(r.days[0], { date: '2026-07-15', complete: true, low_f: 59, high_f: 80, reference_in: 0.2, rain_in: 0, rain_chance: 0, rain_counted_in: 0, rain: 'none' });
    assert.deepEqual(r.days.map((d) => d.date), ['2026-07-15', '2026-07-16', '2026-07-17', '2026-07-18', '2026-07-19', '2026-07-20', '2026-07-21']);
    assert.deepEqual([north.crop, north.stage, north.chosen_at, north.coefficient], ['corn-grain', 'mid', 't1', { value: 1.2, low: 1.2, high: 1.2 }]);
    assert.deepEqual(north.days[0], { date: '2026-07-15', use_in: 0.24, rain_off_in: 0, need_in: 0.24 });   // 5.0 mm x 1.20
    assert.ok(north.days.every((d) => d.use_in === 0.24 || d.use_in === 0.23), 'the sun weakens a little through the week');
    assert.deepEqual([north.total.days, north.total.of, north.total.rain_off_in, north.total.need_in], [7, 7, 0, north.total.use_in]);
    assert.equal(north.total.use_in, Math.round(north.days.reduce((a, d) => a + d.use_in, 0) * 100) / 100);
    assert.deepEqual([south.crop, south.coefficient, south.total], [null, null, null]);
    assert.ok(south.days.length === 7 && south.days.every((d) => d.use_in === null && d.need_in === null));
  });
  test('just planted: the zone carries the frequent-wetting warning; at full cover it does not', async () => {
    w.forecast = lyon(); await put({ crop: 'corn-grain', stage: 'initial' }); await put({ crop: 'corn-grain', stage: 'mid' }, { zoneId: SOUTH });
    const [north, south] = (await page()).data.zones;
    assert.deepEqual([north.coefficient.value, north.caution], [0.3, { used: 0.3, may_reach: [1.0, 1.2] }]);
    assert.equal(south.caution, null);
    w.forecast = null;
    assert.deepEqual((await page()).data.zones[0].caution, { used: 0.3, may_reach: [1.0, 1.2] }, 'also with no forecast');
  });
  test('a crop that is no longer in the list counts as not chosen', async () => {
    w.forecast = lyon(); w.rows.set(NORTH, { zone_id: NORTH, tenant_id: US, farm_id: FARM, crop: 'hemp', stage: 'mid', updated_at: 't0' });
    const [north] = (await page()).data.zones;
    assert.deepEqual([north.crop, north.stage, north.chosen_at, north.coefficient, north.total], [null, null, null, null, null]);
  });
  test('the soil figure is shown only with the land profile, and never changes the estimate', async () => {
    w.forecast = lyon(); await put({ crop: 'soybeans', stage: 'late' });
    w.land = [{ id: NORTH, soil: { data: { soils: [{ name: 'A', share: 0.65, water_in: 7.1 }, { name: 'B', share: 0.3, water_in: 8 }] } } }, { id: SOUTH, soil: { none: 'no_map' } }];
    const without = (await page()).data.zones;
    assert.deepEqual(without.map((z) => z.soil_water), [null, null]);
    assert.deepEqual(w.asked.at(-1), ['land-profile', { farmId: FARM, reading: true }]);
    w.landAccess = 'ok';
    const withSoil = (await page()).data.zones;
    assert.deepEqual(withSoil.map((z) => z.soil_water), [{ inches: 7.4, share: 0.95 }, null]);
    assert.deepEqual(withSoil.map((z) => [z.days, z.total]), without.map((z) => [z.days, z.total]));
    w.landBroken = true;
    const r = await page();
    assert.deepEqual([r.status, r.data.zones.map((z) => z.soil_water), r.data.zones[0].total], [200, [null, null], without[0].total], 'a land profile that cannot be read costs only the soil line');
  });
});

describe('choosing a crop and stage', () => {
  test('what is not understood is refused, with nothing stored and nothing logged', async () => {
    const cases = [
      [undefined, 'invalid_body'], [null, 'invalid_body'], ['corn-grain', 'invalid_body'], [7, 'invalid_body'], [[], 'invalid_body'], [Buffer.from('{}'), 'invalid_body'],
      [{}, 'crop_and_stage_required'], [{ crop: 'corn-grain' }, 'crop_and_stage_required'], [{ stage: 'mid' }, 'crop_and_stage_required'],
      [{ crop: 'corn-grain', stage: 'mid', kc: 2 }, 'unknown_field'], [{ crop: 'corn-grain', stage: 'mid', tenant_id: THEM }, 'unknown_field'],
      [{ crop: 'hemp', stage: 'mid' }, 'invalid_crop'], [{ crop: 'CORN-GRAIN', stage: 'mid' }, 'invalid_crop'], [{ crop: 7, stage: 'mid' }, 'invalid_crop'], [{ crop: ['corn-grain'], stage: 'mid' }, 'invalid_crop'],
      [{ crop: '__proto__', stage: 'mid' }, 'invalid_crop'], [{ crop: 'constructor', stage: 'mid' }, 'invalid_crop'], [{ crop: null, stage: 'mid' }, 'invalid_crop'], [{ crop: 'x'.repeat(5000), stage: 'mid' }, 'invalid_crop'],
      [{ crop: 'corn-grain', stage: 'flowering' }, 'invalid_stage'], [{ crop: 'corn-grain', stage: null }, 'invalid_stage'], [{ crop: 'corn-grain', stage: ['mid'] }, 'invalid_stage'], [{ crop: 'corn-grain', stage: 'toString' }, 'invalid_stage'],
    ];
    for (const [body, why] of cases) { const r = await put(body); assert.deepEqual([r.status, r.error], [400, why], JSON.stringify(body)?.slice(0, 60)); }
    assert.deepEqual([(await put({ crop: 'corn-grain', stage: 'mid' }, { broken: true })).error], ['invalid_body'], 'a body that is not JSON');
    assert.deepEqual([w.rows.size, w.audits.length], [0, 0]);
  });
  test('a farm or zone that is not the caller\'s is not found, and nothing is stored', async () => {
    const body = { crop: 'corn-grain', stage: 'mid' };
    for (const where of [{ tenant: THEM }, { farmId: THEIR_FARM }, { zoneId: THEIR_ZONE }, { tenant: THEM, farmId: THEIR_FARM, zoneId: NORTH }, { zoneId: 'c0000000-0000-4000-8000-00000000ffff' }]) {
      assert.equal((await put(body, where)).status, 404, JSON.stringify(where));
    }
    assert.equal((await put({ crop: null, stage: null }, { tenant: THEM })).status, 404);
    assert.deepEqual([w.rows.size, w.audits.length], [0, 0]);
  });
  test('a choice is stored once: the same again changes nothing, another replaces it, clearing removes it', async () => {
    const first = await put({ crop: 'potatoes', stage: 'initial' });
    assert.deepEqual([first.status, first.data], [200, { zone_id: NORTH, crop: 'potatoes', stage: 'initial', chosen_at: 't1', coefficient: { value: 0.5, low: 0.5, high: 0.5 } }]);
    assert.deepEqual(w.rows.get(NORTH), { zone_id: NORTH, tenant_id: US, farm_id: FARM, crop: 'potatoes', stage: 'initial', updated_by: 'user-of-a', updated_at: 't1' });
    const again = await put({ crop: 'potatoes', stage: 'initial' });
    assert.deepEqual([again.status, again.data.chosen_at, w.rows.get(NORTH).updated_at, w.audits.length], [200, 't1', 't1', 1], 'not even the date moves');
    const next = await put({ crop: 'potatoes', stage: 'development' });
    assert.deepEqual([next.data.chosen_at, next.data.coefficient, w.audits.length], ['t2', { value: 0.83, low: 0.5, high: 1.15 }, 2]);
    await put({ crop: 'rice', stage: 'mid' }, { zoneId: SOUTH });
    const cleared = await put({ crop: null, stage: null });
    assert.deepEqual([cleared.status, cleared.data], [200, { zone_id: NORTH, crop: null, stage: null, chosen_at: null, coefficient: null }]);
    assert.deepEqual([...w.rows.keys()], [SOUTH], 'only the zone that was asked for');
    assert.equal((await put({ crop: null, stage: null })).status, 200);
    assert.deepEqual(w.audits, [
      ['farm.irrigation_zone.set', NORTH, { crop: 'potatoes', stage: 'initial' }], ['farm.irrigation_zone.set', NORTH, { crop: 'potatoes', stage: 'development' }],
      ['farm.irrigation_zone.set', SOUTH, { crop: 'rice', stage: 'mid' }], ['farm.irrigation_zone.set', NORTH, { crop: null, stage: null }],
    ], 'one entry per real change');
  });
});
