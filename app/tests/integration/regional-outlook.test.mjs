// Regional outlook: fetching, sharing out between counties, keeping, and not inventing.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeSources, week, monthName } from '../fixtures/regional-outlook-sources.mjs';

const PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
process.env.USDM_BASE_URL = `http://127.0.0.1:${PORT}/usdm`;
process.env.NOAA_MAPS_BASE_URL = `http://127.0.0.1:${PORT}/noaa`;
const harness = await import('./harness.mjs');
const { start, stop, login, raw } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { refreshRegion, runDue } = await import('../../api/v1/farm/features/regional-outlook/feature.mjs');
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');

const CAP = 'scan.regional';
const WET = [100, 0, 0, 0, 0, 0]; const DRY = [0, 0, 100, 0, 0, 0];
let src; let owner; let manager; let viewer; let rival; let region; let theirs;
const state = (s) => db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, CAP]);
const box = (w, s, e, n) => db.query(
  `UPDATE farm.sourcing_region SET geom = ST_Multi(ST_MakeEnvelope($2, $3, $4, $5, 4326))::geography,
          centroid = ST_SetSRID(ST_MakePoint(($2::float8 + $4) / 2, ($3::float8 + $5) / 2), 4326)::geography WHERE id = $1`, [region, w, s, e, n]);
const due = () => db.query('UPDATE farm.region_outlook SET next_try_at = now()');
const stored = async (id = region) => (await all('SELECT * FROM farm.region_outlook WHERE region_id = $1', [id]))[0];
const look = async (who = viewer) => { const r = await who.get('/farm/regional-outlook'); assert.equal(r.status, 200, r.text); return r.data; };
const mine = async (who = viewer) => (await look(who)).regions.find((x) => x.id === region);

before(async () => {
  src = await startFakeSources(PORT);
  await start();
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING`, [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: region }] = await all(`SELECT id FROM farm.sourcing_region WHERE tenant_id = $1 AND name = 'Central Iowa'`, [owner.tenant]);
  [{ id: theirs }] = await all(
    `INSERT INTO farm.sourcing_region (tenant_id, name, country, geom) VALUES ($1, 'Their region', 'US', ST_Multi(ST_MakeEnvelope(-93.6, 41.9, -93.4, 42.1, 4326))::geography) RETURNING id`, [rival.tenant]);
});
after(async () => { try { await stop(); } finally { await src.close(); } });   // a stand-in left listening would keep the run alive
beforeEach(async () => {
  src.reset(); src.calls.length = 0; src.agents.clear();
  await state('on');
  await db.query('DELETE FROM farm.region_outlook');
  await db.query('DELETE FROM farm.sourcing_region WHERE tenant_id = $1 AND id <> $2', [owner.tenant, region]);
  await box(-93.75, 41.95, -93.55, 42.10);   // as seeded: a quarter in Boone County, the rest in Story
  await db.query(`UPDATE farm.sourcing_region SET country = 'US' WHERE id = $1`, [region]);
});

describe('the first look', () => {
  test('gets everything, and the next look asks nobody', async () => {
    const r = await mine();
    assert.deepEqual([r.status, r.name, r.area, r.counties.count, r.counties.main], ['ok', 'Central Iowa', 'Iowa', 2, [{ name: 'Story', state: 'IA' }, { name: 'Boone', state: 'IA' }]]);
    assert.ok(r.covered > 0.99, `covered ${r.covered}`);
    assert.deepEqual([r.drought.status, r.drought.map_date, r.drought.shares, r.drought.in_drought, r.drought.measured, r.drought.change],
      ['ok', week(0), { none: 100, d0: 0, d1: 0, d2: 0, d3: 0, d4: 0 }, 0, 1, 0]);
    assert.equal(r.drought.before.map_date, week(4));
    assert.deepEqual([r.outlook.status, r.outlook.temp, r.outlook.rain, r.outlook.issued], ['ok', { lean: 'above', prob: 40 }, { lean: 'equal', prob: null }, week(0)]);
    assert.match(r.outlook.month, /^\d{4}-\d{2}$/);
    const n = src.calls.length; assert.equal(n, 4, 'one county lookup, one drought request, two outlook requests');
    assert.deepEqual(await mine(owner), r); assert.deepEqual(await mine(manager), r);
    assert.equal(src.calls.length, n);
  });
  test('only a rounded box, a rounded point and county codes leave us', async () => {
    await mine();
    assert.equal(src.sent('counties')[0].geometry, '-93.75,41.95,-93.55,42.10');
    assert.deepEqual([src.sent('counties')[0].returnGeometry, src.sent('counties')[0].outFields], ['true', 'fips,countyname,state']);
    assert.equal(src.sent('drought')[0].aoi, '19169,19015');
    assert.match(src.sent('drought')[0].startdate, /^\d{1,2}\/\d{1,2}\/\d{4}$/);
    for (const o of src.sent('outlook')) assert.equal(o.geometry, '-93.65,42.03');
    assert.deepEqual([...src.agents], ['ReportFarm']);
    const everything = JSON.stringify(src.calls).toLowerCase();
    for (const secret of [owner.tenant, region, viewer.id, 'central', 'iowa', 'demo', 'authorization', 'cookie', '@']) assert.equal(everything.includes(secret.toLowerCase()), false, secret);
  });
  test('the outline is shared out between its counties by area', async () => {
    src.drought = (fips, k) => (fips === '19015' && k === 0 ? DRY : WET);   // Boone went into drought this week
    const r = await mine();
    assert.ok(r.drought.in_drought > 24 && r.drought.in_drought < 27, `a quarter of the region is in Boone: ${r.drought.in_drought}`);
    assert.deepEqual([r.drought.shares.d1, r.drought.before.in_drought, r.drought.change], [r.drought.in_drought, 0, r.drought.in_drought]);
    const { counties } = await stored();
    assert.deepEqual(counties.map((c) => c.fips), ['19169', '19015']);
    assert.ok(Math.abs(counties[0].share + counties[1].share - 1) < 0.01);
    assert.ok(counties[1].share > 0.24 && counties[1].share < 0.27, `Boone's part: ${counties[1].share}`);
  });
  test('a county the box reaches but the outline does not is left out', async () => {
    // Two small pieces, one in Boone County and one in Hamilton to the north-east. Story lies between them.
    src.counties = [...src.counties, { fips: '19079', countyname: 'Hamilton', state: 'IA', box: [-93.93, 42.21, -93.46, 42.56] }];
    await db.query(`UPDATE farm.sourcing_region SET centroid = NULL, geom = ST_GeogFromText(
      'MULTIPOLYGON(((-93.75 41.95, -93.72 41.95, -93.72 41.98, -93.75 41.98, -93.75 41.95)), ((-93.58 42.25, -93.55 42.25, -93.55 42.28, -93.58 42.28, -93.58 42.25)))') WHERE id = $1`, [region]);
    src.drought = (fips) => (fips === '19169' ? DRY : WET);
    const r = await mine();
    assert.equal(src.sent('counties')[0].geometry, '-93.75,41.95,-93.55,42.28');
    assert.deepEqual((await stored()).counties.map((c) => c.fips).sort(), ['19015', '19079']);
    assert.deepEqual([r.counties.count, r.drought.in_drought, src.sent('drought')[0].aoi.includes('19169')], [2, 0, false]);
  });
  test('a county map that comes in pages is read to the end', async () => {
    src.pageSize = 1;
    assert.equal((await mine()).counties.count, 2);
    assert.deepEqual(src.sent('counties').map((q) => q.resultOffset), ['0', '1']);
  });
});

describe('what is missing stays missing', () => {
  test('a county with no numbers is unmeasured, not drought-free', async () => {
    src.drought = (fips) => (fips === '19015' ? null : DRY);
    const d = (await mine()).drought;
    assert.ok(d.measured > 0.7 && d.measured < 0.8, `measured ${d.measured}`);
    assert.deepEqual([d.status, d.in_drought, d.shares.none], ['ok', 100, 0]);
  });
  test('no map from four weeks ago: no comparison', async () => {
    src.weeks = [0, 1, 2, 3, 5];
    const d = (await mine()).drought;
    assert.deepEqual([d.status, d.before, d.change], ['ok', null, null]);
  });
  test('no numbers at all: unavailable, while the outlook still shows', async () => {
    src.drought = () => null;
    const r = await mine();
    assert.deepEqual([r.status, r.drought, r.outlook.status], ['ok', { status: 'unavailable' }, 'ok']);
    assert.match((await stored()).error, /^drought: /);
  });
  test('where the outlook does not reach, it says so and drought still shows', async () => {
    src.outside = true;
    const r = await mine();
    assert.deepEqual([r.drought.status, r.outlook], ['ok', { status: 'unsupported' }]);
  });
  test('a region outside the United States is told so, and is not asked about again for a week', async () => {
    await box(2.0, 48.8, 2.2, 48.95); await db.query(`UPDATE farm.sourcing_region SET country = 'FR' WHERE id = $1`, [region]);
    const r = await mine();
    assert.deepEqual([r.status, r.drought, r.outlook, r.counties, r.covered], ['unsupported', null, null, null, null]);
    assert.deepEqual(src.calls.map((c) => c.kind), ['counties'], 'nothing else is asked');
    assert.equal(await refreshRegion(owner.tenant, region), 'fresh');
    const [{ days }] = await all(`SELECT extract(epoch FROM next_try_at - now()) / 86400 AS days FROM farm.region_outlook WHERE region_id = $1`, [region]);
    assert.ok(days > 6.9 && days <= 7);
  });
  test('no county found for a region in the United States is a failed lookup, not "outside the United States"', async () => {
    src.counties = [];
    const r = await mine();
    assert.deepEqual([r.status, r.drought, r.outlook], ['unavailable', null, null]);
    const kept = await stored();
    assert.deepEqual(kept.counties, null);
    assert.match(kept.error, /^counties: the county map found no county in a US region/);
    const [{ minutes }] = await all(`SELECT extract(epoch FROM next_try_at - now()) / 60 AS minutes FROM farm.region_outlook WHERE region_id = $1`, [region]);
    assert.ok(minutes > 55 && minutes <= 60, 'tried again in an hour, not in a week');
    src.reset(); await due();
    assert.equal((await mine()).status, 'ok', 'and found once the map answers again');
  });
  test('the part of a region outside US counties is reported, with what was measured', async () => {
    await box(-93.75, 41.95, -92.0, 42.10);   // the stand-in counties stop at -92.767
    src.drought = () => DRY;
    const r = await mine();
    assert.ok(r.covered > 0.5 && r.covered < 0.6, `covered ${r.covered}`);
    assert.deepEqual([r.drought.in_drought, r.drought.measured], [100, 1], 'the shares are of the counted part; the panel scales them by covered');
  });
  test('a county missing only from the newest week: no comparison, and the reason is given', async () => {
    src.drought = (fips, k) => (fips === '19015' && k === 0 ? null : WET);
    const d = (await mine()).drought;
    assert.deepEqual([d.before, d.change, d.no_compare], [null, null, 'part_missing']);
    src.reset(); src.weeks = [0, 1, 2, 3, 5]; await db.query('DELETE FROM farm.region_outlook');
    assert.equal((await mine()).drought.no_compare, 'no_map');
  });
  test('a region with no outline says so, and nobody is asked', async () => {
    await db.query('UPDATE farm.sourcing_region SET geom = NULL WHERE id = $1', [region]);
    assert.equal((await mine()).status, 'no_outline');
    assert.equal(await refreshRegion(owner.tenant, region), 'no_outline');
    assert.deepEqual([src.calls.length, await stored()], [0, undefined]);
  });
});

describe('when a source fails', () => {
  test('the last good numbers stay, with their date, and each part fails on its own', async () => {
    const good = await mine();
    src.down.drought = true; src.temp = [{ cat: 'Below', prob: 50 }]; await due();
    assert.equal(await refreshRegion(owner.tenant, region), 'failed');
    const r = await mine();
    assert.deepEqual(r.drought, good.drought);
    assert.deepEqual(r.outlook.temp, { lean: 'below', prob: 50 }, 'the part that worked is new');
    const [{ minutes }] = await all(`SELECT extract(epoch FROM next_try_at - now()) / 60 AS minutes FROM farm.region_outlook WHERE region_id = $1`, [region]);
    assert.ok(minutes > 55 && minutes <= 60, 'tried again in an hour');
  });
  test('numbers kept too long are marked old, and still carry their date', async () => {
    await mine(); src.down.drought = true; src.down.outlook = true;
    await db.query(`UPDATE farm.region_outlook SET drought = drought || jsonb_build_object('map_date', to_char(now() - interval '20 days', 'YYYY-MM-DD')),
                      outlook = outlook || jsonb_build_object('month', to_char(now() - interval '40 days', 'YYYY-MM')), next_try_at = now()`);
    const r = await mine();
    assert.deepEqual([r.status, r.drought.status, r.outlook.status], ['ok', 'old', 'old']);
    assert.match(r.drought.map_date, /^\d{4}-\d{2}-\d{2}$/); assert.equal(r.drought.in_drought, 0); assert.equal(r.outlook.temp.lean, 'above');
  });
  test('an older answer never replaces a newer one', async () => {
    const good = await mine();
    src.weeks = [1, 2, 3, 4, 5]; src.drought = () => DRY; src.month = monthName(0); src.temp = [{ cat: 'Below', prob: 60 }]; await due();
    assert.equal(await refreshRegion(owner.tenant, region), 'ok');
    assert.deepEqual(await mine(), good);
  });
  test('never reached the county map: unavailable, and nothing is made up', async () => {
    src.down.counties = true;
    const r = await mine();
    assert.deepEqual([r.status, r.drought, r.outlook, r.counties], ['unavailable', null, null, null]);
    assert.deepEqual(src.calls.map((c) => c.kind), ['counties']);
    src.down.counties = false;
    assert.equal((await mine()).status, 'unavailable', 'not asked again straight away');
    await due(); assert.equal((await mine()).status, 'ok');
  });
  test('garbage is a failure, not numbers', async () => {
    src.format = 1; src.temp = [{ cat: 'Warm', prob: 40 }];
    let r = await mine();
    assert.deepEqual([r.drought, r.outlook], [{ status: 'unavailable' }, { status: 'unavailable' }]);
    src.reset(); src.temp = [{ cat: 'Above', prob: 33 }, { cat: 'Above', prob: 40 }, { cat: 'Above', prob: 50 }]; src.drought = () => [50, 0, 0, 0, 0, 0]; await due();
    r = await mine();
    assert.deepEqual([r.drought, r.outlook], [{ status: 'unavailable' }, { status: 'unavailable' }]);
    src.reset(); src.mapError = true; src.counties = [{ fips: 'nope', countyname: 'X', state: 'IA', box: [-94, 41, -93, 43] }];
    await db.query('DELETE FROM farm.region_outlook');
    assert.equal((await mine()).status, 'unavailable');
    src.mapError = false; await due();
    assert.equal((await mine()).status, 'unavailable', 'an answer that is not counties must not read as "no counties here"');
    assert.match((await stored()).error, /^counties: the county map could not be read/);
  });
  test('the outlook for two different months is not stitched together', async () => {
    src.rain = [{ cat: 'Above', prob: 40, valid_seas: monthName(2) }];
    assert.deepEqual((await mine()).outlook, { status: 'unavailable' });
  });
});

describe('doing it once', () => {
  test('two refreshes at once ask once', async () => {
    const r = await Promise.all([refreshRegion(owner.tenant, region), refreshRegion(owner.tenant, region)]);
    assert.deepEqual(r.sort(), ['fresh', 'ok']); assert.equal(src.calls.length, 4);
  });
  test('the worker does every due region once; running it again changes nothing', async () => {
    const first = await runDue();
    assert.deepEqual(first, { ok: 2 }, 'ours and the other customer\'s');
    const kept = await all('SELECT * FROM farm.region_outlook ORDER BY region_id'); const n = src.calls.length;
    assert.deepEqual(await runDue(), {});
    assert.deepEqual(await all('SELECT * FROM farm.region_outlook ORDER BY region_id'), kept); assert.equal(src.calls.length, n);
  });
  test('one region that fails does not stop the next', async () => {
    src.refuse = (kind, q) => kind === 'counties' && q.geometry.startsWith('-93.75');   // ours only
    assert.deepEqual(await runDue(), { failed: 1, ok: 1 });
    assert.deepEqual([(await stored(theirs)).drought.in_drought, (await stored()).drought], [0, null]);
  });
  test('counties are asked for once per outline, the numbers again when due', async () => {
    await mine(); await due(); await mine();
    assert.deepEqual(src.calls.map((c) => c.kind).sort(), ['counties', 'drought', 'drought', 'outlook', 'outlook', 'outlook', 'outlook']);
    await db.query(`UPDATE farm.region_outlook SET located_at = now() - interval '31 days', next_try_at = now()`); await mine();
    assert.equal(src.sent('counties').length, 2, 'and again after a month');
  });
  test('a changed outline is looked up again and never shows the old numbers', async () => {
    src.drought = () => DRY;
    assert.equal((await mine()).drought.in_drought, 100);
    await box(-93.6, 41.95, -93.4, 42.10); src.down = { counties: true, drought: true, outlook: true };
    let r = await mine();
    assert.deepEqual([r.status, r.drought, r.counties], ['unavailable', null, null]);
    src.reset(); src.calls.length = 0; await due();
    r = await mine();
    assert.deepEqual([r.status, r.counties.count, r.counties.main[0].name, r.drought.in_drought], ['ok', 1, 'Story', 0]);
    for (const o of src.sent('outlook')) assert.equal(o.geometry, '-93.50,42.03');
  });
  test('a page waits for three regions at most; the rest say they are on their way', async () => {
    for (const name of ['A', 'B', 'C', 'D']) {
      await db.query(`INSERT INTO farm.sourcing_region (tenant_id, name, country, geom) VALUES ($1, $2, 'US', ST_Multi(ST_MakeEnvelope(-93.6, 41.9, -93.4, 42.1, 4326))::geography)`, [owner.tenant, name]);
    }
    const count = (regions) => regions.reduce((n, r) => ({ ...n, [r.status]: (n[r.status] ?? 0) + 1 }), {});
    let { regions, capped } = await look();
    assert.deepEqual([regions.map((r) => r.name), count(regions), capped], [['A', 'B', 'C', 'Central Iowa', 'D'], { ok: 3, pending: 2 }, false]);
    ({ regions } = await look());
    assert.deepEqual(count(regions), { ok: 5 });
  });
  test('counties found and the rest still on its way: the region says it is being looked up, not that anything failed', async () => {
    // The county map answers at once; drought and outlook are held past the page's wait.
    src.holdKinds = { drought: true, outlook: true }; src.slowKinds = 9_000;
    const t0 = Date.now(); const r = await mine();
    assert.ok(Date.now() - t0 < 8_900, `the page answered after ${Date.now() - t0} ms`);
    assert.ok(Array.isArray((await stored()).counties), 'the counties are stored already');
    assert.deepEqual([r.status, r.drought, r.outlook], ['pending', null, null]);
    for (let i = 0; i < 100 && !(await stored())?.drought; i++) await new Promise((ok) => { setTimeout(ok, 300); });
    assert.equal((await mine()).status, 'ok');
  });
  test('a list of exactly 100 regions is not said to be cut short; 101 is', async () => {
    await db.query(`INSERT INTO farm.sourcing_region (tenant_id, name, country) SELECT $1, 'Region ' || lpad(g::text, 3, '0'), 'US' FROM generate_series(1, 99) g`, [owner.tenant]);
    let a = await look();
    assert.deepEqual([a.regions.length, a.capped], [100, false]);
    await db.query(`INSERT INTO farm.sourcing_region (tenant_id, name, country) VALUES ($1, 'Region 100', 'US')`, [owner.tenant]);
    a = await look();
    assert.deepEqual([a.regions.length, a.capped], [100, true]);
  });
  test('a source that hangs does not hold the page; the lookup finishes behind it', async () => {
    src.slow = 9_000;
    const t0 = Date.now(); const r = await mine();
    assert.ok(Date.now() - t0 < 8_900, `the page answered after ${Date.now() - t0} ms`);
    assert.equal(r.status, 'pending');
    src.slow = 0;   // the county lookup already sent stays slow; what follows it is quick
    for (let i = 0; i < 100 && !(await stored())?.drought; i++) await new Promise((ok) => { setTimeout(ok, 300); });
    assert.equal((await mine()).status, 'ok');
  });
});

describe('who may see it', () => {
  test('one customer never sees another\'s regions or numbers', async () => {
    await mine(); const other = await look(rival);
    assert.deepEqual(other.regions.map((r) => [r.id, r.name, r.status]), [[theirs, 'Their region', 'ok']]);
    assert.deepEqual((await look()).regions.map((r) => r.id), [region]);
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT region_id FROM farm.region_outlook'));
    assert.deepEqual(seen.rows.map((r) => r.region_id), [theirs]);
    await assert.rejects(withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query(
      `INSERT INTO farm.region_outlook (region_id, tenant_id, shape) VALUES ($1, $2, 'x')`, [region, owner.tenant])), /row-level security/);
    assert.equal(await refreshRegion(rival.tenant, region), 'not_found', 'a region id is no use with another customer\'s account');
  });
  test('switched off: refused, and nobody is asked', async () => {
    await state('planned');
    for (const who of [viewer, owner]) assert.equal((await who.get('/farm/regional-outlook')).status, 403);
    assert.equal(await refreshRegion(owner.tenant, region), 'not_released');
    assert.deepEqual(await runDue(), {});
    assert.deepEqual([src.calls.length, await stored()], [0, undefined]);
  });
  test('paused: what was known stays readable, and nobody is asked', async () => {
    const good = await mine();
    await state('paused'); await due(); src.calls.length = 0; src.drought = () => DRY;
    assert.deepEqual(await mine(), good);
    assert.equal(await refreshRegion(owner.tenant, region), 'paused'); assert.deepEqual(await runDue(), {});
    assert.equal(src.calls.length, 0);
  });
  test('not in the plan: refused', async () => {
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1', [CAP]);
    try {
      assert.equal((await viewer.get('/farm/regional-outlook')).status, 402);
      assert.equal(await refreshRegion(owner.tenant, region), 'not_in_plan'); assert.equal(src.calls.length, 0);
    } finally {
      await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING`, [CAP]);
    }
  });
  test('there is nothing to change: reading is all there is, and it needs a sign-in', async () => {
    await mine(); const kept = await stored();
    for (const verb of ['post', 'put', 'del']) for (const who of [viewer, owner]) {
      assert.equal((await who[verb]('/farm/regional-outlook', { drought: { in_drought: 99 } })).status, 404, verb);
      assert.equal((await who[verb](`/farm/regional-outlook/${region}`, {})).status, 404, verb);
    }
    assert.equal((await viewer.get(`/farm/regional-outlook/${region}`)).status, 404);
    assert.deepEqual(await stored(), kept);
    assert.equal((await raw('GET', '/farm/regional-outlook', { pass: viewer.pass })).status, 401);
  });
  test('the catalogue row is marked built, with its limits, and is not switched on by the migration', async () => {
    const [c] = await all('SELECT built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
    assert.equal(c.built, true); assert.match(c.limits_text, /United States only/); assert.match(c.summary, /Drought/);
    assert.deepEqual(await all(`SELECT gate FROM platform.capability_check WHERE capability_id = $1`, [CAP]), [{ gate: 'tests' }]);
    const sql = (await import('node:fs')).readFileSync(new URL('../../api/v1/db/sql/465_feat_regional-outlook.sql', import.meta.url), 'utf8');
    assert.doesNotMatch(sql, /\bstate\s*=/i);
  });
});
