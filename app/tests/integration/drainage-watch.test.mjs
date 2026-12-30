// drainage-watch through the API: the ranked list, abstentions, consent, origins, the switch.
// Made-up records only (tests/fixtures/drainage-watch-data.mjs), brought in through the
// farm-instruments import as a person would.
//   node scripts/dev/test.mjs --features farm-consent,farm-instruments,response-iq,drainage-watch tests/integration/drainage-watch.test.mjs
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { setup, switchOn, state, agree, clean, upload } = await import('../fixtures/farm-instruments-setup.mjs');
const { csv, rainsEvery, H, DAY } = await import('../fixtures/drainage-watch-data.mjs');

const CAP = 'drainage-watch';
const NEEDED = ['farm-consent', 'farm-instruments', 'response-iq', CAP, 'scan.land', 'land-profile', 'scan.optical', 'crop-health'];
const RAINS = rainsEvery();
let s; let fresh; let z;
const path = (f = s.farm, qy = '') => `/farm/farms/${f}/drainage-watch${qy}`;
const page = async (who = s.viewer) => { const r = await who.get(path()); assert.equal(r.status, 200, r.text); return r.data; };

// North dries half-way back in 60 hours, the other three zones in about 20.
const records = ({ rains = RAINS, blank = {} } = {}) => csv({
  rains,
  zones: [
    { zone: z.north, label: 'Probe North', half: 60, blank: blank.north },
    { zone: s.zone, label: 'Probe Pivot', half: 20 },
    { zone: z.east, label: 'Probe East', half: 22 },
    { zone: z.west, label: 'Probe West', half: 18 },
  ],
});

const SHAPE = 'md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(z.geom::geometry, 0.00001)), 3))))';
async function land(zoneId, { unit = 'Clarion loam', drainage = 'Well drained', low = 920, high = 926 } = {}) {
  await harness.db.query(
    `INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain, next_try_at)
     SELECT z.id, z.tenant_id, z.farm_id, ${SHAPE}, $2::jsonb, NULL, $3::jsonb, now() + interval '30 days' FROM farm.zone z WHERE z.id = $1
     ON CONFLICT (outline_id) DO UPDATE SET soil = EXCLUDED.soil, terrain = EXCLUDED.terrain, shape = EXCLUDED.shape`,
    [zoneId,
      JSON.stringify({ data: { soils: [{ name: unit, share: 0.72, drainage }], others: 0, drainage: [{ name: drainage, share: 1 }], mapped: 1 } }),
      JSON.stringify({ data: { low_ft: low, high_ft: high, slope_mean_pct: 1.2, slope_shares: [0.8, 0.2, 0, 0, 0] } })]);
}
const sameSoil = async () => {
  await land(z.north, { low: 900, high: 903 });
  for (const id of [s.zone, z.east, z.west]) await land(id);
};

before(async () => {
  await harness.start();
  s = await setup(harness);
  const add = async (name, lon) => (await s.all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
    [s.manager.tenant, s.farm, name, JSON.stringify(harness.square(lon, 42.01))]))[0].id;
  z = { north: await add('North', -93.61), east: await add('East', -93.605), west: await add('West', -93.6) };
  [fresh] = await s.all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
});
after(harness.stop);
beforeEach(async () => {
  await switchOn(harness, NEEDED);
  await clean(harness);
  await harness.db.query('DELETE FROM farm.observation');
  await sameSoil();
  await agree(harness, s.farm, s.manager.tenant);
});

describe('the list to check in person', () => {
  test('the zone that dries slower than its same-soil peers after each rain heads it, with its evidence', async () => {
    await upload(harness, s.manager, s.farm, records());
    const p = await page();
    assert.deepEqual([p.consent, p.state, p.provisional, p.origins, p.gauges], [true, 'shown', true, ['observed'], 1]);
    assert.equal(p.check.length, 1);
    const [c] = p.check;
    assert.deepEqual([c.rank, c.zone_name, c.low_ground, c.soil.unit, c.bands, c.level_share], [1, 'North', 'low', 'Clarion loam', ['shallow'], 0.8]);
    const north = p.units.find((u) => u.zone_id === z.north);
    assert.deepEqual([north.flagged, north.judged, north.slower, north.peer_basis, north.depths], [true, 4, 4, 'same_soil', [30]]);
    assert.match(north.result.observation, /After each of the last 4 rains we could compare, the soil at 12 in took longer to dry half-way back than in 3 zones on the same soil \(Clarion loam\)/);
    assert.match(north.result.nextCheck, /lowest part of this zone/);
    assert.ok(north.compared.length === 4 && north.compared.every((x) => x.verdict === 'slower' && x.rain_mm === 12 && /^2026-07-/.test(x.day)));
    for (const id of [s.zone, z.east, z.west]) assert.equal(p.units.find((u) => u.zone_id === id).flagged, false);
    assert.equal(p.zones_without_probes, 0);
    assert.doesNotMatch(JSON.stringify(p), /tile damage|damaged|broken|wasted|leak|clogged|saving|yield/i);
  });
  test('greenness after the slow-drying rains sits beside the flag; without crop health it is not used', async () => {
    await upload(harness, s.manager, s.farm, records());
    for (const [start] of RAINS) {
      for (const [zone, value] of [[z.north, 0.55], [s.zone, 0.72], [z.east, 0.71], [z.west, 0.73]]) {
        await harness.db.query(
          `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
           VALUES ($1, $2, $3, $4, 'ndvi', $5, 'index', 'satellite', $6)`,
          [s.manager.tenant, s.farm, zone, `dw:${zone}:${start}`, value, new Date(start + 6 * DAY + 11 * H).toISOString()]);
      }
    }
    const p = await page();
    assert.deepEqual([p.has.greenness, p.check[0].greenness.spells, p.check[0].greenness.compared, p.check[0].greenness.behind], [true, 4, 4, 4]);
    await state(harness, 'planned', ['crop-health']);
    const q = await page();
    assert.deepEqual([q.has.greenness, q.check[0].greenness, q.check[0].zone_name], [false, null, 'North']);
  });
});

describe('says plainly when it cannot tell', () => {
  test('too few rains', async () => {
    await upload(harness, s.manager, s.farm, records({ rains: rainsEvery({ count: 2 }) }));
    const p = await page();
    assert.deepEqual(p.check, []);
    const north = p.units.find((u) => u.zone_id === z.north);
    assert.deepEqual([north.flagged, north.result.state, north.result.detail], [null, 'unavailable', 'too_few_events']);
    assert.match(north.result.say, /at least 3 are needed/);
  });
  test('no other zones on the same or similar soil', async () => {
    const soils = [['A silt loam', 'Poorly drained'], ['B sandy loam', 'Well drained'], ['C clay', 'Very poorly drained'], ['D loam', 'Moderately well drained']];
    for (const [i, id] of [z.north, s.zone, z.east, z.west].entries()) await land(id, { unit: soils[i][0], drainage: soils[i][1] });
    await upload(harness, s.manager, s.farm, records());
    const p = await page();
    assert.deepEqual(p.check, []);
    assert.ok(p.units.every((u) => u.result.detail === 'no_similar_soil' && u.flagged === null));
  });
  test('probe gaps after the rains: no answer, and missing readings are not dry soil', async () => {
    const blank = (t) => RAINS.some(([start]) => t > start + 8 * H && t < start + 20 * H);
    await upload(harness, s.manager, s.farm, records({ blank: { north: blank } }));
    const p = await page();
    const north = p.units.find((u) => u.zone_id === z.north);
    assert.deepEqual([north.result.detail, north.counts.gaps, north.flagged], ['probe_gaps', 4, null]);
    const [{ failed }] = await s.all(`SELECT count(*)::int AS failed FROM farm.instrument_reading WHERE value IS NULL AND NOT quality_ok`);
    assert.ok(failed > 0, 'the blanks were kept as failed readings, not zeros');
    assert.deepEqual(p.check, []);
  });
  test('it needs the soil and land profile: with that off it is refused (depends_on, 691)', async () => {
    await upload(harness, s.manager, s.farm, records());
    await state(harness, 'planned', ['land-profile']);
    assert.equal((await s.viewer.get(path())).status, 403);
    const [d] = await s.all(`SELECT depends_on FROM platform.capability WHERE id = $1`, [CAP]);
    assert.deepEqual(d.depends_on.slice().sort(), ['land-profile', 'response-iq']);
  });
  test('no probe records: said so, not zero', async () => {
    const p = await page();
    assert.deepEqual([p.state, p.reason, p.check, p.units], ['unavailable', 'no_instrument', [], []]);
  });
});

describe('consent and origins', () => {
  test('without the data agreement nothing of the farm\'s own is used', async () => {
    await upload(harness, s.manager, s.farm, records());
    await harness.db.query('DELETE FROM farm.farm_consent');
    const p = await page();
    assert.deepEqual([p.consent, p.state, p.reason, p.check, p.units], [false, 'unavailable', 'no_consent', [], []]);
  });
  test('simulated records: a customer never sees them; a demo account sees them, labelled', async () => {
    await upload(harness, s.manager, s.farm, records());
    for (const t of ['farm.instrument', 'farm.instrument_reading', 'farm.irrigation_window']) await harness.db.query(`UPDATE ${t} SET origin = 'simulated'`);
    const customer = await page();
    assert.deepEqual([customer.reason, customer.units], ['no_instrument', []]);
    await harness.db.query('DELETE FROM farm.farm_consent');
    await harness.db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [s.manager.tenant]);
    const demo = await page();
    assert.deepEqual([demo.consent, demo.origins, demo.check[0].origin, demo.check[0].zone_name], [false, ['simulated'], 'simulated', 'North']);
    assert.ok(demo.units.every((u) => u.origin === 'simulated'));
  });
});

describe('who may do what', () => {
  test('another customer gets 404; a viewer reads; nothing can be changed; bad input refused', async () => {
    await upload(harness, s.manager, s.farm, records());
    assert.equal((await s.rival.get(path())).status, 404);
    assert.equal((await s.manager.get(path(s.rivalFarm))).status, 404);
    assert.equal((await s.rival.get(path(s.rivalFarm))).status, 200, 'the rival\'s own farm, with nothing of ours');
    assert.deepEqual((await s.rival.get(path(s.rivalFarm))).data.units, []);
    for (const m of ['post', 'put', 'del']) assert.equal((await s.manager[m](path(), {})).status, 404, m);
    for (const qy of ['?zone_id=x', '?as_of=2026-01-01']) assert.equal((await s.viewer.get(path(s.farm, qy))).status, 400, qy);
    assert.equal((await harness.raw('GET', path())).status, 401);
  });
  test('off refuses, paused reads, response-iq off refuses', async () => {
    await upload(harness, s.manager, s.farm, records());
    await state(harness, 'planned', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 403);
    await state(harness, 'paused', [CAP]);
    assert.equal((await s.viewer.get(path())).status, 200);
    await state(harness, 'on', [CAP]);
    await state(harness, 'planned', ['response-iq']);
    assert.equal((await s.viewer.get(path())).status, 403);
  });
  test('reading twice gives the same and writes nothing: no alerts, no emails, nothing stored', async () => {
    await upload(harness, s.manager, s.farm, records());
    const count = async () => s.all(`SELECT (SELECT count(*) FROM farm.alert)::int AS alerts, (SELECT count(*) FROM email.outbox)::int AS emails,
      (SELECT count(*) FROM farm.instrument_reading)::int AS readings, (SELECT count(*) FROM farm.irrigation_window)::int AS windows,
      (SELECT count(*) FROM farm.land_profile)::int AS land, (SELECT count(*) FROM platform.capability WHERE state = 'on')::int AS on`);
    const before = await count();
    assert.deepEqual(await page(), await page());
    assert.deepEqual(await count(), before);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /provisional/);
    assert.match(fresh.limits_text, /does not say why/);
    assert.match(fresh.limits_text, /never decides that tile lines/);
    assert.match(fresh.summary, /same or similar soil/);
  });
});

// The drainage report's "Measured on your farm" section (water-map's report.drainage, 2026-12-29).
describe('the drainage report section', () => {
  const section = async () => {
    const { measuredSection } = await import('../../api/v1/farm/features/drainage-watch/feature.mjs');
    return measuredSection({ tenant: { id: s.manager.tenant } }, s.farm);
  };
  test('usable: the same check list, in words, kept apart from the maps', async () => {
    await upload(harness, s.manager, s.farm, records());
    const m = await section();
    assert.deepEqual([m.title, m.state, m.zones.length, m.zones[0].zone, m.steady], ['Measured on your farm', 'shown', 1, 'North', 3]);
    assert.match(m.zones[0].observations[0], /took longer to dry half-way back than in 3 zones on the same soil/);
    assert.match(m.apart, /never combined into a score/);
    assert.equal(m.zones[0].example, null);
  });
  test('not usable for this customer: no section', async () => {
    await upload(harness, s.manager, s.farm, records());
    await state(harness, 'planned', [CAP]);
    assert.equal(await section(), null, 'not released');
    await switchOn(harness, NEEDED);
    const { rows: had } = await harness.db.query(`DELETE FROM platform.plan_capability WHERE capability_id = $1 RETURNING plan_version_id`, [CAP]);
    try {
      assert.equal(await section(), null, 'not in the plan');
    } finally {
      for (const { plan_version_id: p } of had) await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [p, CAP]);
    }
    process.env.FARM_RF2 = '0';
    try { assert.equal(await section(), null, 'RF2 off'); } finally { process.env.FARM_RF2 = '1'; }
  });
  test('another customer\'s farm: no section', async () => {
    const { measuredSection } = await import('../../api/v1/farm/features/drainage-watch/feature.mjs');
    await upload(harness, s.manager, s.farm, records());
    const m = await measuredSection({ tenant: { id: s.rival.tenant } }, s.farm);
    assert.ok(m === null || m.zones.length === 0, 'nothing of this farm reaches them');
  });
});
