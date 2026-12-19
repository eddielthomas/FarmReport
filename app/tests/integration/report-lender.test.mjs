// The lender field report through the API: what is in it, its fingerprint, who may make
// it, what it costs, and that a shared link shows the same sealed content.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Nothing here may reach the real services: the report reads only what is stored.
Object.assign(process.env, { SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/', NWS_BASE_URL: 'http://127.0.0.1:9', PYTHON_BIN: process.execPath, LAND_READER_SCRIPT: 'missing.mjs' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { fingerprint, verify } = await import('../../api/v1/farm/features/report-lender/rules.mjs');
const MIGRATION = readFileSync(new URL('../../api/v1/db/sql/505_feat_report-lender.sql', import.meta.url), 'utf8');

const NEEDS = ['reports', 'report.lender', 'scan.optical', 'crop-health', 'zone-rules', 'change-alerts', 'scan.land', 'land-profile'];
let owner; let manager; let viewer; let admin; let rival; let farm; let zone; let rivalFarm; let rivalZone; let pass; let shipped;
const state = (s, ids = ['report.lender']) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const YEAR = new Date().getUTCFullYear();
const at = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString();
const readings = async (points) => {
  await db.query('DELETE FROM farm.observation');
  for (const [when, v] of points) await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
    VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [owner.tenant, farm, zone, `l:${when}`, v, when]);
};
// This season: three clear passes this year. Last season: three passes on the same dates a year earlier.
// Early in January there is little "this year" yet: the passes are spread over the time since
// 1 January and never before it, so this works on any day, also on 1 January.
const SEASON = () => {
  const jan1 = Date.UTC(YEAR, 0, 1); const since = Math.min(40 * 86_400_000, Date.now() - jan1);
  const these = [0.9, 0.6, 0.2].map((k) => new Date(Math.max(Date.now() - since * k, jan1 + 60_000)).toISOString());
  return [...these.map((d, i) => [d, [0.6, 0.75, 0.8][i]]), ...these.map((d, i) => [new Date(Date.parse(d) - 365 * 86_400_000).toISOString(), [0.5, 0.6, 0.62][i]])];
};
const LAND = { soil: { data: { soils: [{ name: 'Clarion loam', share: 1, drainage: 'Well drained' }], others: 0, drainage: [{ name: 'Well drained', share: 1 }], mapped: 1 }, at: ago(30) },
  crops: { data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }] }, at: ago(30) }, terrain: { none: 'no_map' } };
const now = () => ({ start: at(YEAR, 1, 1), end: new Date().toISOString() });
const make = (body = {}, who = owner) => who.post('/farm/reports/generate', { farm_id: farm, type: 'lender', input: { zone_id: zone }, period: now(), ...body });
const held = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.lender' ORDER BY created_at DESC LIMIT 1`))[0] ?? null;
const stored = async () => (await all('SELECT count(*)::int AS n FROM farm.report'))[0].n;
const alert = (over = {}) => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, close_reason, close_note, closed_at, created_at, dedup_key)
   VALUES ($1,$2,$3,'medium',$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
  [owner.tenant, farm, over.zone ?? zone, over.category ?? 'greenness-drop', over.title ?? 'Greenness fell', over.summary ?? 'Down 0.12 over two passes.', over.status ?? 'open',
    over.close_reason ?? null, over.close_note ?? null, over.closed_at ?? null, over.created_at ?? ago(1), over.key ?? `k${Math.random()}`]);

before(async () => {
  await start(); pass = await passToken();
  [shipped] = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.lender'`);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  // The other customer gets a farm and a field of its own, to try ours through theirs.
  [{ id: rivalFarm }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, boundaries) VALUES ($1, 'Rival Farm', ST_Multi(ST_MakeEnvelope(-93.5, 41.5, -93.49, 41.51, 4326))::geography) RETURNING id`, [rival.tenant]);
  [{ id: rivalZone }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival Field', 'field', ST_MakeEnvelope(-93.5, 41.5, -93.495, 41.505, 4326)::geography) RETURNING id`, [rival.tenant, rivalFarm]);
});
after(stop);
beforeEach(async () => {
  // In this test database only: switched on, and in every plan.
  await state('on', NEEDS);
  for (const id of NEEDS) await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  await db.query(`UPDATE platform.capability SET credits = NULL, unit = NULL WHERE id = 'report.lender'`);
  for (const t of ['farm.report_schedule', 'farm.report', 'billing.credit_hold', 'farm.alert', 'farm.land_profile']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
  await readings(SEASON());
  // Found earlier, so nothing is looked up during these tests.
  const [{ shape }] = await all(`SELECT md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(geom::geometry, 0.00001)), 3)))) AS shape FROM farm.zone WHERE id = $1`, [zone]);
  await db.query(`INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain, next_try_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '9 days')`,
    [zone, owner.tenant, farm, shape, LAND.soil, LAND.crops, LAND.terrain]);
});

test('the migration ships it built, with its limits said, and switched off; running it again changes nothing', async () => {
  assert.deepEqual([shipped.built, shipped.state], [true, 'planned']);
  assert.match(shipped.limits_text, /Not a valuation/);
  const row = async () => (await all(`SELECT c.built, c.summary, c.limits_text, c.depends_on, c.credits, (SELECT count(*)::int FROM platform.capability_check k WHERE k.capability_id = c.id) AS checks
    FROM platform.capability c WHERE c.id = 'report.lender'`))[0];
  const first = await row(); await db.query(MIGRATION); await db.query(MIGRATION);
  assert.deepEqual(await row(), first);
  assert.equal((await all(`SELECT state FROM platform.capability WHERE id = 'report.lender'`))[0].state, 'on', 'it leaves the switch alone');
});

describe('what is in it', () => {
  test('the field, its land, this season against last, its alerts, what it is not, and a fingerprint', async () => {
    await alert({ status: 'resolved', close_reason: 'harvest', closed_at: ago(0.2), created_at: ago(0.3) });
    await alert({ category: 'frost', title: 'Frost', key: 'frost' });                    // a weather warning is not about the field
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([r.data.title, b.version, b.kind, r.data.farm_id], ['Lender field report: Center Pivot A', 2, 'lender', farm]);
    assert.deepEqual([b.field.name, b.field.farm], ['Center Pivot A', 'Demo Corn Farm']);
    assert.ok(b.field.acres > 0); assert.equal(b.field.shape.type, 'Polygon');
    for (const v of [b.field.near.lat, b.field.near.lon]) assert.equal(v, Number(v.toFixed(2)), 'rounded to two decimals');
    assert.equal(b.season.year, YEAR); assert.equal(b.season.start, at(YEAR, 1, 1));
    assert.equal(b.land.soil.soils[0].name, 'Clarion loam'); assert.equal(b.land.terrain, null);
    assert.ok(b.missing.includes('No slope: the USGS elevation map does not cover this field.'));
    assert.deepEqual(b.greenness.seasons.map((s) => [s.year, s.passes, s.peak.value]), [[YEAR, 3, 0.8], [YEAR - 1, 3, 0.62]]);
    assert.match(b.greenness.comparison[1], /This season's highest is 0\.18 higher\./);
    assert.deepEqual(b.alerts.map((a) => [a.title, a.outcome]), [['Greenness fell', 'Closed by the account holder as harvest, mowing or planned work']]);
    assert.deepEqual(b.checking.length > 0, true, 'how to check a copy is sealed in');
    for (const word of ['valuation', 'yield', 'credit opinion', 'inspection']) assert.ok(b.not.some((s) => s.includes(word)), word);
    assert.match(b.reference, /^LR-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/); assert.notEqual(b.reference, r.data.id); assert.ok(Math.abs(Date.parse(b.made_at) - Date.parse(r.data.created_at)) < 60_000);
    assert.equal(r.data.summary, b.highlights.join(' '));
    // The fingerprint checks against the content as it was stored and read back.
    assert.match(b.seal.sha256, /^[0-9a-f]{64}$/); assert.ok(verify(b)); assert.equal(fingerprint(b), b.seal.sha256);
    const [{ sections }] = await all('SELECT sections FROM farm.report WHERE id = $1', [r.data.id]);
    assert.ok(verify(sections));
    assert.ok(!verify({ ...sections, field: { ...sections.field, acres: sections.field.acres + 1 } }), 'a changed copy does not match');
  });
  test('with no earlier season held, it says so plainly', async () => {
    await readings(SEASON().slice(0, 3));
    const b = (await make()).data.sections;
    assert.equal(b.greenness.seasons.length, 1);
    assert.match(b.greenness.comparison[1], /^We hold no greenness readings for this field from earlier seasons/);
    assert.ok(b.missing.includes('Greenness in earlier seasons: we hold no readings for this field before this season.'));
  });
  test('how an alert was closed says who closed it; a false alarm is the account holder\'s word', async () => {
    await alert({ status: 'resolved', close_reason: 'false_alarm', closed_at: ago(0.2), created_at: ago(0.3) });
    const b = (await make()).data.sections;
    assert.equal(b.alerts[0].outcome, 'Closed by the account holder, who marked it a false alarm');
    assert.ok(!JSON.stringify(b).includes('nothing was wrong'));
  });
  test('more alerts than are listed: the true count, and the cut said', async () => {
    for (let i = 0; i < 105; i++) await alert({ status: 'resolved', close_reason: 'recovered', created_at: new Date(Date.now() - (i + 2) * 60_000).toISOString(), closed_at: new Date(Date.now() - (i + 1) * 60_000).toISOString(), title: `Fell ${i}` });
    const b = (await make()).data.sections;
    assert.equal(b.alerts.length, 100);
    assert.equal(b.alerts.at(-1).title, 'Fell 0', 'the newest are the ones kept');
    assert.ok(b.highlights.includes('105 crop alerts this season. The 100 most recent are listed, all of them closed.'), b.highlights.join(' | '));
    assert.ok(b.missing.includes('Alerts: only the 100 most recent of 105 are listed.'));
  });
  test('earlier years held only after today\'s date are still listed, and never called missing', async (t) => {
    const late = Date.UTC(YEAR - 1, 11, 31, 23, 0);
    const same = new Date(); same.setUTCFullYear(YEAR - 1);
    if (same.getTime() >= late - 3_600_000) return t.skip('too close to the end of the year for this test');
    await readings([...SEASON().slice(0, 3), [new Date(late).toISOString(), 0.7], [new Date(late - 3_600_000).toISOString(), 0.65], [new Date(late - 7_200_000).toISOString(), 0.6]]);
    const b = (await make()).data.sections;
    assert.deepEqual(b.greenness.seasons.map((s) => [s.year, s.passes]), [[YEAR, 3], [YEAR - 1, 0]]);
    assert.equal(b.greenness.seasons[1].whole_year.peak.value, 0.7);
    assert.match(b.greenness.comparison[1], new RegExp(`^${YEAR - 1}: we hold readings for this year, but none before`));
    assert.ok(![...b.greenness.comparison, ...b.missing].some((x) => /we hold no (greenness )?readings for this field (from earlier seasons|before this season)/.test(x)));
  });
  test('no ids, people or notes inside, since outsiders read it', async () => {
    await alert({ status: 'resolved', close_reason: 'other', close_note: 'SECRET NOTE', closed_at: ago(0.2), created_at: ago(0.3) });
    await db.query(`UPDATE farm.zone SET intent = '{"note":"SECRET INTENT"}' WHERE id = $1`, [zone]);
    const r = (await make()).data; const text = JSON.stringify(r.sections);
    for (const no of [farm, zone, owner.tenant, owner.id, r.id, 'SECRET NOTE', 'SECRET INTENT', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('it never changes afterwards', async () => {
    const r = (await make()).data; await readings([[ago(1), 0.1]]); await alert();
    assert.deepEqual((await viewer.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
  test('making it twice says the same thing, with its own number, time and fingerprint, and changes nothing else', async () => {
    const period = now(); const before = await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id');
    const [a, b] = [(await make({ period })).data.sections, (await make({ period })).data.sections];
    // Each is as of its own moment: its number, time, season end and fingerprint differ.
    const strip = ({ reference: _r, made_at: _m, seal: _s, season: { end: _e, ...season }, ...rest }) => ({ ...rest, season });
    assert.deepEqual(strip(a), strip(b)); assert.notEqual(a.reference, b.reference); assert.equal(await stored(), 2);
    assert.deepEqual(await all('SELECT id, value, acquired_at FROM farm.observation ORDER BY id'), before);
    assert.equal((await all('SELECT 1 FROM farm.alert')).length, 0); assert.equal((await all(`SELECT 1 FROM email.outbox WHERE kind = 'farm_report'`)).length, 0);
  });
  test('what the plan does not include is left out, also when staff make it', async () => {
    await alert();
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = ANY($1)`, [['land-profile', 'change-alerts']]);
    const b = (await make({}, admin)).data.sections;
    assert.deepEqual([b.land, b.alerts], [null, null]); assert.ok(b.greenness);
    assert.ok(b.missing.some((m) => /^Soil, drainage, slope and crop history: not part/.test(m)));
  });
});

describe('nothing to say, and paying', () => {
  test('with no land, readings or alerts it is refused, not stored and not charged; with something, it is charged its price', async () => {
    await db.query(`UPDATE platform.capability SET credits = 1490, unit = 'each' WHERE id = 'report.lender'`);
    await db.query('DELETE FROM farm.observation'); await db.query('DELETE FROM farm.land_profile');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.equal(await stored(), 0);
    assert.deepEqual(await held(), { status: 'settled', used: 0 });
    await readings([[ago(1), 0.5]]);
    const one = await make(); assert.equal(one.status, 201, one.text);
    assert.deepEqual(await held(), { status: 'settled', used: 1490 });
  });
});

describe('who may make it', () => {
  test('another customer gets 404 for the farm, the field and the report', async () => {
    const mine = (await make()).data.id;
    assert.equal((await make({}, rival)).status, 404);
    assert.equal((await make({ farm_id: rivalFarm }, rival)).status, 404, 'our field through their farm');
    assert.equal((await make({ input: { zone_id: rivalZone } })).status, 404, 'their field through our farm');
    assert.equal((await rival.get(`/farm/reports/${mine}`)).status, 404);
    assert.equal((await rival.post(`/farm/reports/${mine}/share`, {})).status, 404);
    assert.equal(await stored(), 1);
  });
  test('a viewer can read it and cannot make or share it; a manager can make it', async () => {
    const mine = await make({}, manager); assert.equal(mine.status, 201, mine.text);
    assert.equal((await viewer.get(`/farm/reports/${mine.data.id}`)).status, 200);
    assert.equal((await make({}, viewer)).status, 403);
    assert.equal((await viewer.post(`/farm/reports/${mine.data.id}/share`, {})).status, 403);
    assert.equal(await stored(), 1);
  });
  test('switched off: refused, and nothing is read, stored or charged', async () => {
    await state('planned');
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [403, 'feature_not_available']); assert.equal(await stored(), 0); assert.equal(await held(), null);
    await state('on'); await state('planned', ['crop-health']);
    assert.equal((await make()).status, 403, 'and when what it is built on is off');
  });
  test('paused: no new ones, and the ones already made stay readable', async () => {
    const mine = (await make()).data;
    await state('paused');
    assert.equal((await make()).status, 403); assert.equal(await stored(), 1);
    assert.deepEqual((await viewer.get(`/farm/reports/${mine.id}`)).data.sections, mine.sections);
  });
  test('not in the plan: refused', async () => {
    await db.query(`DELETE FROM platform.plan_capability WHERE capability_id = 'report.lender'`);
    const r = await make(); assert.deepEqual([r.status, r.json.error], [402, 'feature_not_in_plan']); assert.equal(await stored(), 0);
  });
  test('bad input is refused, and nothing is stored or charged', async () => {
    for (const [body, want] of [
      [{ farm_id: undefined }, 400], [{ farm_id: 'not-an-id' }, 400],
      [{ farm_id: '00000000-0000-4000-8000-000000000000' }, 404],
      [{ type: 'Lender' }, 400],
      [{ input: null }, 404], [{ input: {} }, 404], [{ input: { zone_id: 'x' } }, 404], [{ input: { zone_id: 7 } }, 404], [{ input: { zone_id: [zone] } }, 404],
      [{ input: { zone_id: '00000000-0000-4000-8000-000000000000' } }, 404],
      [{ period: { start: ago(1), end: ago(5) } }, 400],
    ]) { const r = await make(body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`); }
    assert.equal(await stored(), 0);
  });
  test('an end in the future or long past is refused, not stored and not charged; no end means now', async () => {
    await db.query(`UPDATE platform.capability SET credits = 1490, unit = 'each' WHERE id = 'report.lender'`);
    for (const period of [{ start: '2030-01-01T00:00:00Z', end: '2030-06-01T00:00:00Z' }, { start: ago(1), end: new Date(Date.now() + 3_600_000).toISOString() },
      { start: ago(30), end: ago(3) }, { start: at(YEAR - 1, 1, 1), end: at(YEAR - 1, 3, 1) }]) {
      const r = await make({ period });
      assert.deepEqual([r.status, r.json?.error], [422, 'nothing_to_report'], JSON.stringify(period));
      assert.deepEqual(await held(), { status: 'settled', used: 0 });
    }
    assert.equal(await stored(), 0);
    const r = await make({ period: { start: at(YEAR, 1, 1) } }); assert.equal(r.status, 201, r.text);
    assert.equal(r.data.sections.season.end, r.data.sections.made_at, 'as of the moment it was made');
    assert.ok(Math.abs(Date.parse(r.data.sections.made_at) - Date.now()) < 60_000);
  });
  test('another customer still gets 404 whatever the period', async () => {
    assert.equal((await make({ period: { start: '2030-01-01T00:00:00Z', end: '2030-06-01T00:00:00Z' }, input: { zone_id: rivalZone } })).status, 404);
    assert.equal((await make({ period: { start: '2030-01-01T00:00:00Z', end: '2030-06-01T00:00:00Z' } }, rival)).status, 404);
  });
});

describe('by link, and not on a schedule', () => {
  test('someone with a link reads the same sealed report without an account', async () => {
    const mine = (await make()).data;
    const s = await owner.post(`/farm/reports/${mine.id}/share`, {}); assert.equal(s.status, 201, s.text);
    const open = await raw('POST', '/shared/report', { pass, body: { token: s.data.token } });
    assert.equal(open.status, 200, open.text); assert.deepEqual(open.data.sections, mine.sections);
    assert.ok(verify(open.data.sections));
  });
  test('a schedule has no field, so it makes nothing and charges nothing', async () => {
    const r = await owner.post('/farm/reports/schedule', { farm_id: farm, report_type: 'lender', cadence: 'weekly' });
    assert.equal(r.status, 201, r.text);   // the platform takes it; making one is what fails
    assert.equal(await runDueSchedules(), 0); assert.equal(await stored(), 0);
    const h = await held(); assert.ok(h === null || h.used === 0, JSON.stringify(h));
    const [{ last_skip_reason: why }] = await all('SELECT last_skip_reason FROM farm.report_schedule WHERE farm_id = $1', [farm]);
    assert.equal(why, 'not_available');
  });
});
