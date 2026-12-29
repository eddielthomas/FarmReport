// The land report: what is in it, what is refused, who may make and read it, and who pays.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeUsda } from '../fixtures/report-land-usda.mjs';

// The maps are stand-ins. Set before the API starts, so nothing here can reach the real ones.
const USDA_PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;   // fakePort(1)
const MODE = join(tmpdir(), `report-land-reader-${process.pid}`);
Object.assign(process.env, {
  SOIL_DATA_URL: `http://127.0.0.1:${USDA_PORT}/soil`, CROP_MAP_URL: `http://127.0.0.1:${USDA_PORT}/crops`, PYTHON_BIN: process.execPath,
  LAND_READER_SCRIPT: fileURLToPath(new URL('../fixtures/fake-land-reader.mjs', import.meta.url)), FAKE_LAND_MODE_FILE: MODE });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { lookUp } = await import('../../api/v1/farm/features/report-land/feature.mjs');
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { MAX_POINTS } = await import('../../api/v1/farm/features/report-land/rules.mjs');

const CAPS = ['report.land', 'reports', 'land-profile', 'scan.land'];   // the report and what it depends on
const LAND = square(-93.503, 42.002, 0.01);                            // about 227 acres in Iowa
const ASKS = 14;                                                       // soil 3, crop years 1 + 10; slope is read, not asked

let usda; let owner; let manager; let viewer; let rival; let shipped;
const mode = (m) => writeFileSync(MODE, m);
const state = (s, ids = CAPS) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const make = (input = { name: 'Miller place', outline: LAND }, who = owner) => who.post('/farm/reports/generate', { type: 'land', input });
const check = (outline, who = owner) => who.post('/farm/report-land/check', { outline });
const reports = () => all('SELECT id, tenant_id FROM farm.report');
const lastHold = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.land' ORDER BY created_at DESC LIMIT 1`))[0];
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

before(async () => {
  assert.equal(harness.fakePort(1), USDA_PORT);
  usda = await startFakeUsda(USDA_PORT);
  mode('ok'); await start();
  [shipped] = await all(`SELECT built, state FROM platform.capability WHERE id = 'report.land'`);
  // The test only: switched on and in every plan. The migration never does this.
  for (const id of CAPS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
});
// Whatever went wrong, the stand-in is closed: a run that cannot reach the database must end, not sit on a test place.
after(async () => { try { await stop(); } finally { await usda?.close(); rmSync(MODE, { force: true }); } });
beforeEach(async () => {
  usda.reset(); mode('ok'); await state('on');
  for (const t of ['farm.report_schedule', 'farm.report', 'farm.report_land_lookup']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM billing.credit_hold WHERE capability_id = 'report.land'`);
});

describe('a land report', () => {
  test('holds soil, drainage, crop history and slope for the outline, and the outline itself', async () => {
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.farm_id, r.data.title, b.version, b.kind, b.name], [null, 'Miller place: soil and land profile', 2, 'land', 'Miller place']);
    assert.ok(b.acres > 220 && b.acres < 232, `acres ${b.acres}`);
    assert.deepEqual([b.near, b.shape.type, b.shape.coordinates[0].length], [{ lat: 42.01, lon: -93.5 }, 'Polygon', 5]);
    assert.deepEqual(b.soil.soils.map((s) => [s.name, s.share, s.drainage]), [['Clarion loam', 0.65, 'Well drained'], ['Coland clay loam', 0.3, 'Poorly drained']]);
    assert.deepEqual(b.soil.drainage, [{ name: 'Well drained', share: 0.65 }, { name: 'Poorly drained', share: 0.3 }]);
    assert.deepEqual([b.crops.years.length, b.crops.years[0]], [10, { year: 2025, cover: [{ name: 'Soybeans', share: 0.9 }, { name: 'Grass or pasture', share: 0.1 }] }]);
    assert.deepEqual([b.terrain.low_ft, b.terrain.high_ft, b.terrain.slope_mean_pct, b.terrain.slopes[0]], [984, 1017, 3.1, { label: 'Nearly level, under 2%', share: 0.4 }]);
    assert.deepEqual(b.missing, ['Soil: the survey covers 95% of this outline. The rest is not mapped.']);
    assert.equal(b.charged, true);
    assert.equal(b.sources.length, 3);
    assert.match(r.data.summary, /^Main soil: Clarion loam, 65% of the outline\./);
    assert.deepEqual(await lastHold(), { status: 'settled', used: 190 });
    assert.equal((await viewer.get('/farm/reports')).data[0].kind, 'land', 'everyone in the account can find it');
  });
  test('a manager can make one too, and it never changes afterwards', async () => {
    const r = await make(undefined, manager); assert.equal(r.status, 201, r.text);
    usda.soilDown = true; mode('fail'); await db.query('DELETE FROM farm.report_land_lookup');
    assert.deepEqual((await viewer.get(`/farm/reports/${r.data.id}`)).data.sections, r.data.sections);
  });
  test('only the outline leaves us: not the name, not the customer', async () => {
    await make();
    const sent = usda.bodies.join('\n');
    assert.match(sent, /MULTIPOLYGON\(\(\(/); assert.ok(sent.includes('-93.503 42.002'), 'the outline itself');
    for (const no of [owner.tenant, owner.id, 'Miller', 'demo-buyer', 'owner@']) assert.ok(!sent.includes(no), no);
    assert.deepEqual([...usda.agents], ['ReportFarm']);
  });
  test('holds no ids and no people, since outsiders may read it through a link', async () => {
    const r = await make();
    const text = JSON.stringify(r.data.sections);
    for (const no of [owner.tenant, owner.id, r.data.id, '@demo-buyer']) assert.ok(!text.includes(no), no);
    const link = await owner.post(`/farm/reports/${r.data.id}/share`, {}); assert.equal(link.status, 201, link.text);
    const seen = await raw('POST', '/shared/report', { pass: await passToken(), body: { token: link.data.token } });
    assert.equal(seen.status, 200, seen.text); assert.deepEqual(seen.data.sections, r.data.sections);
  });
});

describe('what the maps cannot give', () => {
  test('a map that does not cover the place, or cannot be reached, is named as missing', async () => {
    usda.soilDown = true; mode('nomap');
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([b.soil, b.terrain, b.crops.years.length, b.sources.length], [null, null, 10, 1]);
    assert.deepEqual(b.missing, ['No soil and drainage: the USDA soil survey could not be reached when this report was made.', 'No slope and height: the USGS elevation map does not cover this place.']);
    assert.match(b.highlights.at(-2), /^Not in this report: soil and drainage; slope and height\./);
  });
  test('a part that could not be reached: the report is made, says so, and costs nothing', async () => {
    usda.soilDown = true;   // the soil survey's nightly two hours
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([b.soil, b.crops.years.length, b.terrain.slope_mean_pct, b.charged], [null, 10, 3.1, false]);
    assert.ok(b.missing.includes('No soil and drainage: the USDA soil survey could not be reached when this report was made.'), b.missing.join(' / '));
    assert.equal(b.highlights.at(-1), 'Not charged: soil and drainage could not be reached, so this report cost no credits. Make it again later for the whole report.');
    assert.match(r.data.summary, /Not charged: soil and drainage could not be reached/);
    assert.ok(!('free' in r.data), 'nothing extra in the answer');
    assert.deepEqual(await lastHold(), { status: 'settled', used: 0 }, 'the hold was let go, not taken');
    assert.deepEqual((await viewer.get(`/farm/reports/${r.data.id}`)).data.sections, b, 'stored and readable like any other');
    usda.soilDown = false;
    const whole = await make(); assert.equal(whole.status, 201, whole.text);
    assert.deepEqual([whole.data.sections.charged, await lastHold()], [true, { status: 'settled', used: 190 }], 'made again with every part: charged');
  });
  test('a map that answers it does not cover the place is a part that came back: charged', async () => {
    mode('nomap');
    const r = await make(); assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.sections.terrain, r.data.sections.charged, await lastHold()], [null, true, { status: 'settled', used: 190 }]);
  });
  test('numbers the survey left blank stay blank, and short crop history says so', async () => {
    usda.years = [2023, 2024, 2025];
    const b = (await make()).data.sections;
    assert.deepEqual([b.soil.soils[1].clay_pct, b.soil.soils[1].sand_pct, b.soil.soils[0].flooding], [null, 22, null]);
    assert.ok(b.missing.includes('Crop history: 3 of the last 10 mapped years could be read for this outline.'), b.missing.join());
  });
  test('an outline too small for the crop map gets no crop history, and is told why', async () => {
    for (const y of usda.years) usda.counts[y] = { 1: 9 };
    const b = (await make()).data.sections;
    assert.equal(b.crops, null); assert.ok(b.missing.includes('No crop history: we do not read it for an outline this small.'), b.missing.join());
  });
  test('when nothing at all comes back there is no report and no charge', async () => {
    usda.empty = true; mode('nomap');
    let r = await make(); assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    assert.deepEqual([(await reports()).length, await lastHold()], [0, { status: 'settled', used: 0 }]);
    usda.empty = false; usda.soilDown = true; usda.cropsDown = true; mode('fail');
    r = await make({ name: 'Elsewhere', outline: square(-93.6, 42.1, 0.01) }); assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    assert.deepEqual([(await reports()).length, await lastHold()], [0, { status: 'settled', used: 0 }]);
  });
});

describe('asking the maps', () => {
  test('the same outline is asked for once; making it again makes a second report from what we kept', async () => {
    assert.equal((await make()).status, 201); assert.equal(usda.calls.length, ASKS);
    const again = await make({ name: 'Miller place, again', outline: LAND }); assert.equal(again.status, 201, again.text);
    assert.equal(usda.calls.length, ASKS, 'not asked again');
    assert.deepEqual([(await reports()).length, (await all('SELECT 1 FROM farm.report_land_lookup')).length], [2, 1]);
    assert.ok(again.data.sections.soil && again.data.sections.crops && again.data.sections.terrain);
  });
  test('only the part that failed is asked for again', async () => {
    usda.soilDown = true;
    assert.equal((await make()).data.sections.soil, null); assert.equal(usda.calls.length, ASKS - 2, 'the soil survey was tried once');
    usda.soilDown = false;
    const b = (await make()).data.sections;
    assert.equal(b.soil.soils[0].name, 'Clarion loam'); assert.equal(usda.calls.length, ASKS - 2 + 3, 'crop history was not asked for again');
  });
  test('after 180 days it is asked for again; if the map is down then, the old answer is used and dated', async () => {
    await make();
    const old = daysAgo(200);
    await db.query(`UPDATE farm.report_land_lookup SET soil = jsonb_set(soil, '{at}', to_jsonb($1::text)), crops = jsonb_set(crops, '{at}', to_jsonb($1::text))`, [old]);
    usda.calls.length = 0; usda.soilDown = true;
    const b = (await make()).data.sections;
    assert.equal(usda.calls.length, 1 + 11, 'soil tried, crop history read again, slope still new');
    const day = new Date(old).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    assert.equal(b.soil.soils[0].name, 'Clarion loam');
    assert.ok(b.missing.includes(`Soil and drainage: the USDA soil survey could not be reached for this report, so this is what it said on ${day}.`), b.missing.join());
    assert.ok(b.sources[0].includes(`read ${day}`) && !b.sources[1].includes(`read ${day}`));
    assert.deepEqual([b.charged, await lastHold()], [true, { status: 'settled', used: 190 }], 'an earlier answer, dated, is the part: charged');
  });
  test('an old "does not cover this place" stays that when the map cannot be reached later', async () => {
    mode('nomap');
    assert.ok((await make()).data.sections.missing.includes('No slope and height: the USGS elevation map does not cover this place.'));
    const old = daysAgo(200);
    await db.query(`UPDATE farm.report_land_lookup SET terrain = jsonb_set(terrain, '{at}', to_jsonb($1::text))`, [old]);
    mode('fail');
    const day = new Date(old).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const b = (await make()).data.sections;
    assert.ok(b.missing.includes(`No slope and height: the USGS elevation map could not be reached for this report. When we last asked, on ${day}, it did not cover this place.`), b.missing.join(' / '));
  });
  test('a slow map does not hold the report up, and its late answer is kept for next time', async () => {
    usda.slowSoilMs = 2500;   // three questions: seven seconds and more
    const o = { wkt: 'POLYGON((-93.2 42.2,-93.19 42.2,-93.19 42.21,-93.2 42.21,-93.2 42.2))', geojson: square(-93.2, 42.2, 0.01), fingerprint: 'slow' };
    const kept = async () => (await all(`SELECT soil, crops FROM farm.report_land_lookup WHERE tenant_id = $1 AND shape = 'slow'`, [owner.tenant]))[0];
    const first = await lookUp(owner.tenant, o, { waitMs: 2000 });
    assert.deepEqual(first.soil, { failed: true }); assert.equal(first.crops.data.years.length, 10);
    assert.equal((await kept()).soil, null, 'it did not wait for the soil survey');
    for (let i = 0; i < 300 && !(await kept()).soil; i++) await new Promise((r) => { setTimeout(r, 100); });
    assert.equal((await kept()).soil.data.soils[0].name, 'Clarion loam');
    const asked = usda.calls.length;
    const second = await lookUp(owner.tenant, o, { waitMs: 2000 });
    assert.equal(second.soil.data.soils[0].name, 'Clarion loam'); assert.equal(usda.calls.length, asked, 'answered from what was kept');
  });
});

describe('outlines we refuse', () => {
  const ring = LAND.coordinates[0];
  const many = (n) => { const around = Array.from({ length: n - 1 }, (_, i) => [-93.5 + 0.05 * Math.cos((2 * Math.PI * i) / n), 42 + 0.05 * Math.sin((2 * Math.PI * i) / n)]); return [...around, around[0]]; };
  const BAD = [
    [undefined, 'outline_required'], ['POLYGON((0 0,1 0,1 1,0 0))', 'outline_required'],
    [{ type: 'Point', coordinates: [-93.5, 42] }, 'outline_not_polygon'], [{ type: 'Feature', geometry: LAND }, 'outline_not_polygon'],
    [{ type: 'Polygon', coordinates: [[[-93.5, 42], ['-93.49', 42], [-93.49, 42.01], [-93.5, 42]]] }, 'outline_bad_coordinates'],
    [{ type: 'Polygon', coordinates: [ring.slice(0, 4)] }, 'outline_ring_open'],
    [square(-93.5, 95), 'outline_off_the_map'], [{ type: 'Polygon', coordinates: [ring.map(([x, y]) => [y, x])] }, 'outline_off_the_map'],
    [square(-93.5, 42, 0.6), 'outline_too_spread_out'],
    [{ type: 'Polygon', coordinates: [many(MAX_POINTS + 1)] }, 'outline_too_many_points'],
    [{ type: 'Polygon', coordinates: [[[-93.5, 42], [-93.49, 42.01], [-93.49, 42], [-93.5, 42.01], [-93.5, 42]]] }, 'outline_not_valid'],                      // crosses itself
    [{ type: 'Polygon', coordinates: [ring, square(-93.4, 42.2, 0.001).coordinates[0]] }, 'outline_not_valid'],                                              // a hole outside it
    [{ type: 'Polygon', coordinates: [[[-93.5, 42], [-93.5, 42], [-93.5, 42], [-93.5, 42]]] }, 'outline_not_valid'],                                         // a single spot
    [{ type: 'MultiPolygon', coordinates: [[ring], [[[-93.45, 42], [-93.44, 42.01], [-93.44, 42], [-93.45, 42.01], [-93.45, 42]]]] }, 'outline_not_valid'],  // one piece crosses itself
    [square(2.35, 48.85, 0.01), 'outline_outside_us'],                                                                                                       // Paris
    [square(-93.5, 42, 0.4), 'outline_too_spread_out'],                                                                                                      // wider than slope is read
    [square(-93.5, 42, 0.00001), 'outline_too_small'],
    [square(-93.5, 42, 0.3), 'outline_too_large'],
  ];
  test('each with its reason, and nothing is looked up', async () => {
    for (const [outline, reason] of BAD) {
      const r = await check(outline);
      assert.deepEqual([r.status, r.json?.error], [400, reason], `${reason}: ${r.text.slice(0, 200)}`);
    }
    assert.equal(usda.calls.length, 0);
  });
  test('sent straight to the report maker they make nothing and cost nothing', async () => {
    const tried = [...BAD.map(([outline]) => ({ name: 'Miller place', outline })), { name: '', outline: LAND }, { name: 'x'.repeat(81), outline: LAND }, { outline: LAND }, null, 'land', [LAND],
      { name: '\u200b', outline: LAND }, { name: '\u202e', outline: LAND }];
    for (const input of tried) {
      const r = await make(input);
      assert.deepEqual([r.status, r.json?.error], [422, 'nothing_to_report'], JSON.stringify(input)?.slice(0, 120));
      assert.deepEqual(await lastHold(), { status: 'settled', used: 0 });
    }
    assert.deepEqual([(await reports()).length, usda.calls.length, (await all('SELECT 1 FROM farm.report_land_lookup')).length], [0, 0, 0]);
  });
  test('a good outline is measured, and asking twice changes nothing', async () => {
    const a = await check(LAND); const b = await check({ ...LAND, coordinates: [ring.map(([x, y]) => [x, y, 300])] });
    assert.equal(a.status, 200, a.text); assert.deepEqual(a.data, b.data);
    assert.deepEqual([a.data.points, a.data.acres > 220 && a.data.acres < 232, a.data.joined, Object.keys(a.data).sort()], [5, true, false, ['acres', 'joined', 'points']]);
    assert.equal((await check(square(-93.5, 42, 0.14))).status, 200, 'about 44,000 acres is allowed');
    assert.deepEqual([usda.calls.length, (await reports()).length, (await all('SELECT 1 FROM farm.report_land_lookup')).length], [0, 0, 0]);
  });
});

describe('fields that touch', () => {
  // Two neighbouring fields that share a fence line, as a boundary file gives them.
  const west = square(-93.5, 42, 0.005); const east = square(-93.495, 42, 0.005);
  const both = { type: 'MultiPolygon', coordinates: [west.coordinates, east.coordinates] };
  test('are joined into one outline and measured once, not refused', async () => {
    const one = await check(west); const two = await check(both);
    assert.equal(two.status, 200, two.text);
    assert.equal(two.data.joined, true);
    assert.ok(Math.abs(two.data.acres - 2 * one.data.acres) < 0.3, `${two.data.acres} is the two fields together`);
    const r = await make({ name: 'Two fields', outline: both }); assert.equal(r.status, 201, r.text);
    assert.equal(r.data.sections.acres, two.data.acres);
  });
  test('pieces that overlap count the shared ground once', async () => {
    const r = await check({ type: 'MultiPolygon', coordinates: [LAND.coordinates, LAND.coordinates] });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.joined, r.data.acres], [true, (await check(LAND)).data.acres]);
  });
});

describe('two reports for the same outline at once', () => {
  test('ask the maps once, and both are made', async () => {
    const [a, b] = await Promise.all([make(), make({ name: 'Miller place, other tab', outline: LAND })]);
    assert.deepEqual([a.status, b.status], [201, 201], `${a.text} ${b.text}`);
    assert.equal(usda.calls.length, ASKS, 'one set of questions');
    for (const r of [a, b]) assert.ok(r.data.sections.soil && r.data.sections.crops && r.data.sections.terrain, 'the second used the first one\'s answers');
    assert.equal((await all('SELECT working_since FROM farm.report_land_lookup'))[0].working_since, null, 'and the outline is let go');
  });
});

describe('who may', () => {
  test('a viewer can read a report but cannot check an outline or make one', async () => {
    const id = (await make()).data.id; usda.calls.length = 0;
    assert.deepEqual([(await check(LAND, viewer)).status, (await make(undefined, viewer)).status], [403, 403]);
    assert.equal((await viewer.get(`/farm/reports/${id}`)).status, 200);
    assert.deepEqual([usda.calls.length, (await reports()).length], [0, 1]);
  });
  test('another customer cannot read, list or share it, and nothing we kept is shared with them', async () => {
    const id = (await make()).data.id;
    assert.deepEqual([(await rival.get(`/farm/reports/${id}`)).status, (await rival.post(`/farm/reports/${id}/share`, {})).status], [404, 404]);
    assert.deepEqual((await rival.get('/farm/reports')).data, []);
    const theirs = await make({ name: 'Same land', outline: LAND }, rival); assert.equal(theirs.status, 201, theirs.text);
    assert.equal(usda.calls.length, 2 * ASKS, 'asked again for them');
    assert.deepEqual((await all('SELECT tenant_id FROM farm.report_land_lookup ORDER BY 1')).map((r) => r.tenant_id).sort(), [owner.tenant, rival.tenant].sort());
    assert.equal((await owner.get(`/farm/reports/${theirs.data.id}`)).status, 404);
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT tenant_id FROM farm.report_land_lookup'));
    assert.deepEqual(seen.rows.map((r) => r.tenant_id), [rival.tenant], 'the database itself keeps them apart');
  });
});

describe('switched off or paused', () => {
  test('it ships built and switched off', () => {
    assert.deepEqual(shipped, { built: true, state: 'planned' });
  });
  test('off means refused, and nothing is asked', async () => {
    for (const off of [['report.land'], ['land-profile'], ['scan.land'], ['reports']]) {
      await state('on'); await state('planned', off);
      assert.deepEqual([(await check(LAND)).status, (await make()).status], [403, 403], off[0]);
    }
    assert.deepEqual([usda.calls.length, (await reports()).length], [0, 0]);
  });
  test('paused makes nothing new, and reports made before stay readable', async () => {
    const id = (await make()).data.id; usda.calls.length = 0;
    await state('paused', ['report.land']);
    assert.deepEqual([(await check(LAND)).status, (await make()).status], [403, 403]);
    assert.equal((await viewer.get(`/farm/reports/${id}`)).data.sections.kind, 'land');
    assert.equal((await viewer.get('/farm/reports')).data.length, 1);
    assert.equal(usda.calls.length, 0);
  });
  test('not in the plan is refused too', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.land'`);
    const r = await make();
    await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'report.land' FROM platform.plan_version ON CONFLICT DO NOTHING`);
    assert.deepEqual([r.status, r.json.error, usda.calls.length], [402, 'feature_not_in_plan', 0]);
  });
});

describe('running things twice', () => {
  test('a schedule has no outline, so it makes nothing, asks nothing and costs nothing', async () => {
    const s = await owner.post('/farm/reports/schedule', { report_type: 'land', cadence: 'weekly' }); assert.equal(s.status, 201, s.text);
    assert.equal(await runDueSchedules(), 0);
    assert.deepEqual((await all('SELECT last_skip_reason FROM farm.report_schedule')).map((r) => r.last_skip_reason), ['nothing_to_report']);
    assert.deepEqual([(await reports()).length, usda.calls.length, await lastHold()], [0, 0, { status: 'settled', used: 0 }]);
  });
  test('the migration can run again without changing anything', async () => {
    const sql = readFileSync(new URL('../../api/v1/db/sql/455_feat_report-land.sql', import.meta.url), 'utf8');
    await make();
    const seen = async () => JSON.stringify([await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.land'`),
      await all(`SELECT gate, evidence FROM platform.capability_check WHERE capability_id = 'report.land'`), await all('SELECT shape, soil FROM farm.report_land_lookup')]);
    const was = await seen();
    await db.query(sql); await db.query(sql);
    assert.equal(await seen(), was);
    assert.match(was, /"built":true,"state":"on"/, 'and it never switches anything');
  });
});
