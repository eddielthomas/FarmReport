// The executive summary: made, stored, shared and scheduled; older ones still open; the
// comparison with other farms only with enough of them, and only the customer's own.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';

// Nothing here may reach the real services.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');

const FEATURES = ['reports', 'report.executive', 'buyer-portfolio', 'scan.optical', 'crop-health', 'zone-rules', 'change-alerts', 'scan.weather', 'weather-alerts'];
const TYPE = 'executive-monthly';
let admin; let ops; let grower; let rival; let farm; let zone; let pass;
const ago = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const make = (body = {}, who = admin) => who.post('/farm/reports/generate', { farm_id: farm, type: TYPE, ...body });
const reading = (tenant, farmId, zoneId, n, v) => db.query(`INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
  VALUES ($1,$2,$3,$4,'ndvi',$5,'index','satellite',$6)`, [tenant, farmId, zoneId, `x${zoneId}${n}`, v, ago(n)]);
// Another farm growing these crops, with one field that changed by `change` over the period (null: no readings).
let made = 0;
const otherFarm = async (tenant, crops, change, { open = false, frost = false } = {}) => {
  const lon = -93 + (made++) * 0.01;
  const [{ id }] = await all(`INSERT INTO farm.farm_profile (tenant_id, name, crops) VALUES ($1, $2, $3) RETURNING id`, [tenant, `Other ${made}`, crops]);
  const [{ id: z }] = await all(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1,$2,'Field','crop', ST_MakeEnvelope($3::float8, 42, $3::float8 + 0.004, 42.004, 4326)::geography) RETURNING id`, [tenant, id, lon]);
  // In two steps, so no single pass drops far enough to wait for confirmation.
  if (change !== null) { await reading(tenant, id, z, 20, 0.7); await reading(tenant, id, z, 11, 0.7 + change / 2); await reading(tenant, id, z, 2, 0.7 + change); }
  if (open) await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, status) VALUES ($1,$2,$3,'high','greenness-drop','Other lost greenness','open')`, [tenant, id, z]);
  if (frost) await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title, status) VALUES ($1,$2,'high','frost','Frost tonight','open')`, [tenant, id]);
  return id;
};

before(async () => {
  await start(); pass = await passToken();
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [FEATURES]);
  for (const f of FEATURES) await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING`, [f]);
  [admin, ops, grower, rival] = await Promise.all([login('admin', 'demo-buyer'), login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('admin', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
});
after(stop);
beforeEach(async () => {
  for (const t of ['report', 'report_schedule', 'alert']) await db.query(`DELETE FROM farm.${t}`);
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_report'`);
  await db.query('DELETE FROM farm.observation');
  await db.query(`DELETE FROM farm.farm_profile WHERE name LIKE 'Other %'`);
  await reading(ops.tenant, farm, zone, 25, 0.75); await reading(ops.tenant, farm, zone, 10, 0.72); await reading(ops.tenant, farm, zone, 1, 0.65);
});

describe('what is in it', () => {
  test('the farm, its open alerts, and each field\'s change over the period', async () => {
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, status, close_note) VALUES
      ($1,$2,$3,'high','greenness-drop','Center Pivot A lost greenness','…','open','SECRET NOTE'),
      ($1,$2,$3,'high','greenness-drop','Closed one','…','resolved',NULL)`, [ops.tenant, farm, zone]);
    const r = await make(); assert.equal(r.status, 201, r.text);
    const b = r.data.sections;
    assert.deepEqual([b.version, b.kind, b.farm.name, b.farm.supplier, b.farm.crops], [2, TYPE, 'Demo Corn Farm', 'Prairie Grain Cooperative', ['corn', 'soybean']]);
    assert.ok(b.farm.acres > 2900 && b.farm.acres < 3000, String(b.farm.acres));
    assert.deepEqual([b.zones[0].name, b.zones[0].trend.passes, b.zones[0].trend.change, b.change], ['Center Pivot A', 3, -0.1, -0.1]);
    assert.deepEqual(b.alerts.map((a) => [a.title, a.field]), [['Center Pivot A lost greenness', 'Center Pivot A']]);
    assert.ok(b.highlights.includes('Greenness fell 0.10 across the farm in this period.'), b.highlights.join('|'));
    assert.ok(!/"[a-z_]*(risk|score)[a-z_]*":/i.test(JSON.stringify(b)), 'no scores');
    assert.deepEqual((await grower.get(`/farm/reports/${r.data.id}`)).data.sections, b, 'stored whole');
    const [listed] = (await grower.get(`/farm/reports?farm_id=${farm}`)).data; assert.equal(listed.kind, TYPE);
  });
  test('no ids, people or notes inside, since outsiders may read it', async () => {
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, status, close_note) VALUES ($1,$2,$3,'high','greenness-drop','x','open','SECRET NOTE')`, [ops.tenant, farm, zone]);
    await otherFarm(ops.tenant, ['corn'], -0.1);
    const text = JSON.stringify((await make()).data.sections);
    for (const no of [farm, zone, ops.tenant, ops.id, 'SECRET NOTE', '@demo-buyer']) assert.ok(!text.includes(no), no);
    assert.ok(!/Other \d/.test(text), 'no other farm is named');
  });
  test('nothing about the farm: refused and not charged', async () => {
    await db.query('DELETE FROM farm.observation');
    const r = await make(); assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    const [h] = await all(`SELECT used FROM billing.credit_hold WHERE capability_id = 'report.executive' ORDER BY created_at DESC LIMIT 1`);
    assert.ok(!h || h.used === 0);
  });
  test('viewers and other customers cannot make one', async () => {
    assert.equal((await make({}, grower)).status, 403);
    assert.equal((await make({}, rival)).status, 404);
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
  });
});

describe('the other farms in the account', () => {
  const corn = async (b) => b.portfolio.find((p) => p.crop === 'corn');
  test('four with readings: counted, but too few to compare', async () => {
    for (const c of [-0.2, 0.05, -0.02, 0.1]) await otherFarm(ops.tenant, ['corn'], c);
    await otherFarm(ops.tenant, ['Corn', 'wheat'], null, { open: true });
    await otherFarm(ops.tenant, ['wheat'], -0.3);
    const p = await corn((await make()).data.sections);
    assert.deepEqual([p.others, p.others_with_open_alerts, p.others_with_readings, p.standing], [5, 1, 4, null]);
    assert.match(p.words, /Too few to compare: only 4 of them have readings/);
  });
  test('five with readings: this farm is placed among them', async () => {
    for (const c of [-0.18, 0.05, -0.02, 0.1, -0.15]) await otherFarm(ops.tenant, ['corn'], c);
    const b = (await make()).data.sections; const p = await corn(b);
    assert.deepEqual(p.standing, { direction: 'fall', place: 3, of: 6, fell: 2, rose: 2 });
    assert.equal(p.words, "This farm's change in greenness was the 3rd largest fall of 6 corn farms in your account.");
    assert.ok(b.highlights.includes(p.words));
    assert.equal(b.portfolio.find((x) => x.crop === 'soybean').words, 'No other farm in your account grows soybean.');
  });
  test('only open crop alerts count, not weather warnings', async () => {
    await otherFarm(ops.tenant, ['corn'], -0.1, { frost: true });
    await otherFarm(ops.tenant, ['corn'], -0.1, { open: true });
    const p = await corn((await make()).data.sections);
    assert.deepEqual([p.others, p.others_with_open_alerts], [2, 1]);
  });
  test('crop alerts not in the plan: other farms\' open alerts are unknown, not zero', async () => {
    await otherFarm(ops.tenant, ['corn'], -0.1, { open: true }); await otherFarm(ops.tenant, ['corn'], -0.1, { open: true });
    const removed = await all(`DELETE FROM platform.plan_capability WHERE capability_id = 'change-alerts' RETURNING plan_version_id`);
    try {
      const b = (await make()).data.sections; const p = await corn(b);
      assert.deepEqual([p.others, p.others_with_open_alerts], [2, null]);
      assert.ok(b.missing.includes('Crop alerts are not part of your plan, so open alerts are not shown or counted.'), b.missing.join('|'));
    } finally {
      for (const { plan_version_id: v } of removed) await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) VALUES ($1, 'change-alerts') ON CONFLICT DO NOTHING`, [v]);
    }
  });
  test('a change too small to call a fall is not ranked as one', async () => {
    await db.query('DELETE FROM farm.observation');
    await reading(ops.tenant, farm, zone, 25, 0.70); await reading(ops.tenant, farm, zone, 10, 0.69); await reading(ops.tenant, farm, zone, 1, 0.67);
    for (const c of [0.02, 0.04, 0.06, 0.08, 0.1]) await otherFarm(ops.tenant, ['corn'], c);
    const b = (await make()).data.sections; const p = await corn(b);
    assert.equal(p.standing.direction, 'none'); assert.match(p.words, /held steady\. Of the 5 other corn farms, 0 fell and 3 rose/);
    assert.ok(!b.highlights.some((h) => /largest/.test(h)), b.highlights.join('|'));
  });
  test('weather: no forecast could be read, so it says warnings may be missing', async () => {
    const b = (await make()).data.sections;
    assert.ok(b.missing.includes('Weather: no current forecast for this farm, so warnings may be missing.'), b.missing.join('|'));
    assert.ok(!b.highlights.includes('No weather warnings in this period.'));
  });
  test('another customer\'s farms never count', async () => {
    for (const c of [-0.2, 0.05, -0.02, 0.1]) await otherFarm(ops.tenant, ['corn'], c);
    for (const c of [-0.5, -0.4, 0.3, 0.2, 0.1, -0.3]) await otherFarm(rival.tenant, ['corn'], c, { open: true });
    const p = await corn((await make()).data.sections);
    assert.deepEqual([p.others, p.others_with_open_alerts, p.others_with_readings, p.standing], [4, 0, 4, null]);
    // And the other customer's own report does not see ours.
    const [{ id: theirs }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name LIKE 'Other %' LIMIT 1`, [rival.tenant]);
    const r = await rival.post('/farm/reports/generate', { farm_id: theirs, type: TYPE }); assert.equal(r.status, 201, r.text);
    const q = r.data.sections.portfolio.find((x) => x.crop === 'corn');
    assert.deepEqual([q.others, q.others_with_open_alerts], [5, 5]);
  });
});

describe('older executive reports', () => {
  const OLD = { kind: TYPE, trigger: 'on-demand', data_quality: [], sections: [{ key: 'portfolio', title: 'Supply-Chain Portfolio', data: { avg_risk_score: null } }] };
  test('still open as they were, and are not shared', async () => {
    const [{ id }] = await all(`INSERT INTO farm.report (tenant_id, farm_id, title, summary, sections) VALUES ($1,$2,'Executive Monthly Report — Demo Corn Farm','old',$3) RETURNING id`, [ops.tenant, farm, OLD]);
    const r = await grower.get(`/farm/reports/${id}`); assert.equal(r.status, 200);
    assert.deepEqual(r.data.sections, OLD);
    assert.equal((await admin.post(`/farm/reports/${id}/share`, {})).status, 409);
  });
});

describe('shared and scheduled', () => {
  test('viewers cannot share or schedule one', async () => {
    const id = (await make()).data.id;
    assert.equal((await grower.post(`/farm/reports/${id}/share`, { days: 7 })).status, 403);
    assert.equal((await grower.post('/farm/reports/schedule', { farm_id: farm, report_type: TYPE, cadence: 'monthly', recipients: [] })).status, 403);
  });
  test('a link opens it without an account', async () => {
    const id = (await make()).data.id;
    const { token } = (await admin.post(`/farm/reports/${id}/share`, { days: 7 })).data;
    const r = await raw('POST', '/shared/report', { pass, body: { token } }); assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.sections.version, r.data.sections.kind, r.data.sections.farm.name], [2, TYPE, 'Demo Corn Farm']);
  });
  test('made every month and emailed to the people on the list', async () => {
    const s = await admin.post('/farm/reports/schedule', { farm_id: farm, report_type: TYPE, cadence: 'monthly', recipients: ['ops@demo-buyer.demo'] }); assert.equal(s.status, 201, s.text);
    assert.equal(await runDueSchedules(), 1); assert.equal(await runDueSchedules(), 0);
    const [rep] = await all('SELECT type, title, sections FROM farm.report');
    assert.deepEqual([rep.type, rep.sections.kind, rep.title], ['scheduled', TYPE, 'Executive summary: Demo Corn Farm']);
    const sent = await all(`SELECT recipient_email, payload FROM email.outbox WHERE kind = 'farm_report'`);
    assert.deepEqual(sent.map((e) => e.recipient_email), ['ops@demo-buyer.demo']);
    assert.ok(sent[0].payload.vars.points.some((p) => /Greenness fell/.test(p)));
  });
});
