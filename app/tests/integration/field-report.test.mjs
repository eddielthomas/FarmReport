// The field report: what is in it, what is not, who gets it, and who pays.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach the real services.
Object.assign(process.env, { SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/', NWS_BASE_URL: 'http://127.0.0.1:9', PYTHON_BIN: process.execPath, LAND_READER_SCRIPT: 'missing.mjs' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { compose } = await import('../../api/v1/farm/report-field.mjs');

const FEATURES = ['reports', 'report.field', 'scan.optical', 'crop-health', 'zone-rules', 'change-alerts', 'scan.weather', 'weather-alerts', 'scan.land', 'land-profile'];
let admin; let ops; let grower; let rival; let farm; let zone; let pass;
const state = (s, ids) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const readings = async (...points) => {
  await db.query('DELETE FROM farm.observation');
  for (const [n, v] of points) await db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
    VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [ops.tenant, farm, zone, `n${n}`, v, ago(n)]);
};
const make = (body = {}, who = admin) => who.post('/farm/reports/generate', { farm_id: farm, type: 'field', ...body });
const LAND = { soil: { data: { soils: [{ name: 'Clarion loam', share: 1, drainage: 'Well drained' }], others: 0, drainage: [{ name: 'Well drained', share: 1 }], mapped: 1 } }, crops: { data: { years: [{ year: 2025, cover: [{ name: 'Corn', share: 0.9 }] }] } }, terrain: { none: 'no_map' } };

before(async () => {
  await start(); pass = await passToken();
  [admin, ops, grower, rival] = await Promise.all([login('admin', 'demo-buyer'), login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('admin', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(stop);
beforeEach(async () => {
  await state('on', FEATURES);
  for (const t of ['report', 'report_schedule', 'alert', 'land_profile', 'weather_forecast']) await db.query(`DELETE FROM farm.${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
  await readings([40, 0.7], [33, 0.74], [12, 0.75], [4, 0.6], [1, 0.5]);
  // Found earlier, so nothing is looked up during these tests.
  const [{ shape }] = await all(`SELECT md5(ST_AsBinary(ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(geom::geometry, 0.00001)), 3)))) AS shape FROM farm.zone WHERE id = $1`, [zone]);
  await db.query(`INSERT INTO farm.land_profile (outline_id, tenant_id, farm_id, shape, soil, crops, terrain, next_try_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '9 days')`,
    [zone, ops.tenant, farm, shape, LAND.soil, LAND.crops, LAND.terrain]);
});

describe('what is in it', () => {
  test('greenness, alerts, soil and crops for each field, and what is missing', async () => {
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, close_reason, close_note, closed_at)
      VALUES ($1,$2,$3,'high','greenness-drop','Center Pivot A lost greenness','…','resolved','harvest','SECRET NOTE', now())`, [ops.tenant, farm, zone]);
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections; const [f] = b.fields;
    assert.deepEqual([b.version, b.fields.length, f.crop.series.length, f.soil.soils[0].name, f.crops.years[0].year, f.terrain], [2, 1, 5, 'Clarion loam', 2025, null]);
    assert.deepEqual(f.alerts.map((a) => [a.title, a.outcome]), [['Center Pivot A lost greenness', 'Harvest, mowing or planned work']]);
    assert.ok(b.missing.some((m) => /no slope.*does not cover/.test(m)), b.missing.join()); assert.ok(b.missing.some((m) => /^Weather/.test(m)));
    assert.ok(b.highlights.some((h) => /1 crop alert, all closed/.test(h)), b.highlights.join());
    assert.ok(b.sources.some((s) => /Sentinel-2/.test(s)) && !b.sources.some((s) => /elevation/.test(s)), 'only sources that were used');
    const years = [...new Set(f.crop.series.map((r) => r.date.slice(0, 4)))].sort().join(', ');
    assert.ok(b.sources.some((s) => /^Crop health/.test(s) && s.endsWith(`Contains modified Copernicus Sentinel data ${years}.`)), b.sources.join());
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, status, close_reason, close_note, closed_at) VALUES ($1,$2,$3,'high','greenness-drop','x','resolved','other','SECRET NOTE', now())`, [ops.tenant, farm, zone]);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, zone, ops.tenant, ops.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
  });
  test('nothing from features the customer does not have, even when staff make it', async () => {
    await state('planned', ['land-profile', 'change-alerts']);
    const b = (await make()).data.sections;
    assert.deepEqual([b.fields[0].soil, b.fields[0].crops], [null, null]); assert.ok(!b.highlights.some((h) => /alert/.test(h))); assert.ok(!b.missing.some((m) => /soil|slope/.test(m)));
  });
  test('an unconfirmed drop is not a headline', async () => {
    await readings([40, 0.7], [33, 0.74], [5, 0.75], [1, 0.3]);
    const b = (await make()).data.sections;
    assert.equal(b.fields[0].crop.latest, 0.75); assert.equal(b.fields[0].crop.unconfirmed, true); assert.ok(!b.highlights.join().includes('0.30'));
  });
  test('it never changes afterwards', async () => {
    const r = (await make()).data; await readings([1, 0.9]);
    assert.deepEqual((await grower.get(`/farm/reports/${r.id}`)).data.sections, r.sections);
  });
  test('a farm with no zones is described as a whole', () => {
    const b = compose({ farmId: 'f', farm: { name: 'Home', crops: null, account: 'A', shape: { type: 'Polygon' }, acres: 80.4, ha: null }, zones: [], crop: [], alerts: [], landBy: [{ id: 'f', ...LAND }], w: null,
      has: { 'crop-health': true, 'land-profile': true }, start: ago(30), end: ago(0), now: Date.now() });
    assert.deepEqual([b.fields[0].name, b.farm.acres, b.fields[0].soil.mapped], ['Home', 80, 1]); assert.ok(b.missing.some((m) => /no zones yet/.test(m)));
  });
});

describe('paying', () => {
  test('a report with nothing in it is refused and not charged', async () => {
    await db.query('DELETE FROM farm.observation'); await db.query(`UPDATE farm.land_profile SET soil = '{"none":"no_map"}', crops = '{"none":"no_map"}'`);
    const last = async () => (await all(`SELECT status, used FROM billing.credit_hold WHERE capability_id = 'report.field' ORDER BY created_at DESC LIMIT 1`))[0];
    const r = await make();
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']); assert.deepEqual(await last(), { status: 'settled', used: 0 });
    await readings([3, 0.6]); assert.equal((await make()).status, 201); assert.deepEqual(await last(), { status: 'settled', used: 90 });
    await db.query('DELETE FROM farm.report');
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
  });
  test('backwards or endless periods are refused', async () => {
    for (const period of [{ start: ago(1), end: ago(5) }, { start: ago(900), end: ago(0) }]) assert.equal((await make({ period })).status, 400);
  });
});

describe('sharing by link', () => {
  const open = (token) => raw('POST', '/shared/report', { pass, body: { token } });
  const share = async (body = {}) => { const id = (await make()).data.id; const { id: link, token } = (await admin.post(`/farm/reports/${id}/share`, body)).data; return { id, link, token }; };
  test('anyone with the link can read that report and nothing else', async () => {
    const s = await share({ days: 7 });
    const r = await open(s.token); assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.data).sort(), ['created_at', 'period_end', 'period_start', 'sections', 'title']);
    assert.equal((await raw('GET', `/farm/reports/${s.id}`, { pass })).status, 401);
    await new Promise((x) => setTimeout(x, 100));
    const [l] = (await admin.get(`/farm/reports/${s.id}/share`)).data; assert.equal(l.views, 1); assert.ok(!JSON.stringify(l).includes(s.token));
    assert.equal((await all('SELECT 1 FROM farm.report_share WHERE token_hash = $1', [s.token])).length, 0, 'only a hash is stored');
  });
  test('a stopped, expired or invented link all look the same', async () => {
    const s = await share(); const gone = (r) => assert.deepEqual([r.status, r.json.error], [404, 'link_not_valid']);
    assert.equal((await rival.del(`/farm/reports/share/${s.link}`)).status, 404);
    assert.equal((await open(s.token)).status, 200);
    assert.equal((await admin.del(`/farm/reports/share/${s.link}`)).status, 200); gone(await open(s.token));
    const e = await share(); await db.query(`UPDATE farm.report_share SET expires_at = now() WHERE revoked_at IS NULL`); gone(await open(e.token));
    for (const t of ['A'.repeat(43), '', null, { a: 1 }, "' OR 1=1 --"]) gone(await open(t));
  });
  test('a suspended customer\'s links stop working', async () => {
    const s = await share(); await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [ops.tenant]);
    const r = await open(s.token); await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = $1`, [ops.tenant]); assert.equal(r.status, 404);
  });
  test('viewers, other customers, odd lengths and old reports are refused', async () => {
    const id = (await make()).data.id;
    assert.equal((await grower.post(`/farm/reports/${id}/share`, {})).status, 403); assert.equal((await rival.post(`/farm/reports/${id}/share`, {})).status, 404);
    for (const days of [0, 365, '30']) assert.equal((await admin.post(`/farm/reports/${id}/share`, { days })).status, 400);
    const [{ id: old }] = await all(`INSERT INTO farm.report (tenant_id, farm_id, title, sections) VALUES ($1,$2,'old','{"sections":[]}') RETURNING id`, [ops.tenant, farm]);
    assert.equal((await admin.post(`/farm/reports/${old}/share`, {})).status, 409);
  });
});

describe('on a schedule', () => {
  const plan = (body, who = admin) => who.post('/farm/reports/schedule', { farm_id: farm, report_type: 'field', cadence: 'weekly', ...body });
  const emails = () => all(`SELECT recipient_email, payload FROM email.outbox WHERE kind = 'farm_report' ORDER BY 1`);
  test('it is made, covers a week, and is emailed once to each person', async () => {
    const r = await plan({ recipients: ['ops@demo-buyer.demo', 'Grower@demo-buyer.demo', 'ops@demo-buyer.demo'] }); assert.equal(r.status, 201, r.text);
    assert.equal(await runDueSchedules(), 1); assert.equal(await runDueSchedules(), 0);
    const [rep] = await all('SELECT * FROM farm.report'); assert.equal(Math.round((rep.period_end - rep.period_start) / 86_400_000), 7);
    const sent = await emails(); assert.deepEqual(sent.map((e) => e.recipient_email), ['grower@demo-buyer.demo', 'ops@demo-buyer.demo']);
    const { farmReport } = await import('../../api/v1/email/templates.mjs'); const m = farmReport(sent[0].payload.vars);
    assert.match(m.subject, /^Field report: /); assert.match(m.html, new RegExp(`report=${rep.id}`)); assert.match(m.text, /greenness/);
  });
  test('strangers cannot be put on the list, and people who left get nothing', async () => {
    const r = await plan({ recipients: ['ops@demo-buyer.demo', 'lender@bank.example'] });
    assert.deepEqual([r.status, r.json.error], [400, 'not_on_the_team']);
    await plan({ recipients: ['ops@demo-buyer.demo'] }); await db.query(`UPDATE farm.report_schedule SET recipients = '{ops@demo-buyer.demo,lender@bank.example}'`);
    await db.query(`UPDATE iam.user_profile SET status = 'inactive' WHERE id = $1`, [ops.id]); await runDueSchedules();
    await db.query(`UPDATE iam.user_profile SET status = 'active' WHERE id = $1`, [ops.id]);
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 1); assert.deepEqual(await emails(), []);
  });
  test('saving again changes the one schedule; it never makes two', async () => {
    await Promise.all([plan({}), plan({ cadence: 'monthly' }), plan({})]); await plan({ cadence: 'monthly' });
    const list = (await admin.get('/farm/reports/schedules')).data; assert.deepEqual(list.map((s) => s.cadence), ['monthly']);
    assert.equal((await admin.del(`/farm/reports/schedule/${list[0].id}`)).status, 200); assert.equal((await plan({})).status, 201);
  });
  test('nothing to report: skipped, said so, not charged, not emailed', async () => {
    await plan({ recipients: ['ops@demo-buyer.demo'] }); await db.query('DELETE FROM farm.observation'); await db.query(`UPDATE farm.land_profile SET soil = '{"none":"no_map"}', crops = '{"none":"no_map"}'`);
    assert.equal(await runDueSchedules(), 0);
    assert.equal((await admin.get('/farm/reports/schedules')).data[0].last_skip_reason, 'nothing_to_report'); assert.deepEqual(await emails(), []);
  });
});
