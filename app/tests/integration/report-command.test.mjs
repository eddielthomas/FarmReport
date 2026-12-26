// The morning view through the API: what it lists and in what order, who sees it, the
// report, and a daily schedule made with the platform's own report schedules.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// This feature calls no outside service. Nothing else here may reach one either.
Object.assign(process.env, { NWS_BASE_URL: 'http://127.0.0.1:9', SOIL_DATA_URL: 'http://127.0.0.1:9/', CROP_MAP_URL: 'http://127.0.0.1:9/' });
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');
const { previousMorning } = await import('../../api/v1/farm/features/report-command/rules.mjs');
const MIGRATION = fileURLToPath(new URL('../../api/v1/db/sql/520_feat_report-command.sql', import.meta.url));

// What the feature builds on, and what those depend on. Switched on here only.
const NEEDED = ['report.command', 'reports', 'buyer-portfolio', 'change-alerts', 'zone-rules', 'crop-health', 'scan.optical', 'weather-alerts', 'scan.weather'];
let owner; let manager; let viewer; let admin; let rival;
let home; let pivot; let river; let east; let bare;

const state = (s, ids) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, [].concat(ids)]);
const HOUR = 3_600_000;
const ago = (h) => new Date(Date.now() - h * HOUR);
const reading = (farm, zone, h) => db.query(
  `INSERT INTO farm.observation (tenant_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
   VALUES ($1,$2,$3,$4,'ndvi',0.6,'index','satellite',$5)`, [owner.tenant, farm, zone, `${zone}:${h}`, ago(h)]);
const alert = (farm, over = {}) => db.query(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, status, close_note, created_at)
   VALUES ($1,$2,$3,$4,$5,$6,'…',$7::jsonb,$8,'SECRET NOTE',$9)`,
  [over.tenant ?? owner.tenant, farm, over.zone ?? null, over.severity ?? 'medium', over.category ?? 'greenness-drop', over.title ?? 'A field lost greenness',
    JSON.stringify(over.evidence ?? {}), over.status ?? 'open', over.created_at ?? ago(1)]);
const failedScan = (farm, h) => db.query(
  `INSERT INTO farm.scan (tenant_id, farm_id, source, status, error, started_at, completed_at) VALUES ($1,$2,'scan.optical','failed','boom',$3,$3)`, [owner.tenant, farm, ago(h)]);
const forecast = (farm, h) => db.query(
  `INSERT INTO farm.weather_forecast (farm_id, tenant_id, source, lat, lon, fetched_at) VALUES ($1,$2,'nws',42,-93.5,$3)
   ON CONFLICT (farm_id) DO UPDATE SET fetched_at = EXCLUDED.fetched_at`, [farm, owner.tenant, ago(h)]);
const view = async (who = viewer) => { const r = await who.get('/farm/command'); assert.equal(r.status, 200, r.text); return r.data; };
const make = (who = owner, body = {}) => who.post('/farm/reports/generate', { type: 'command', ...body });

before(async () => {
  await start();
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  [owner, manager, viewer, admin, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: home }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [owner.tenant]);
  [{ id: pivot }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [home]);
  await db.query(`UPDATE farm.farm_profile SET timezone = 'America/Chicago' WHERE id = $1`, [home]);
  const farm = async (name) => (await all(
    `INSERT INTO farm.farm_profile (tenant_id, name, boundaries) VALUES ($1, $2, ST_Multi(ST_MakeEnvelope(-93.5, 41.9, -93.4, 42.0, 4326))::geography) RETURNING id`,
    [owner.tenant, name]))[0].id;
  river = await farm('River Farm'); bare = await farm('Bare Farm');
  [{ id: east }] = await all(
    `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'East Field', 'field', ST_MakeEnvelope(-93.49, 41.91, -93.48, 41.92, 4326)::geography) RETURNING id`, [owner.tenant, river]);
});
after(stop);
beforeEach(async () => {
  await state('on', NEEDED);
  for (const t of ['farm.alert', 'farm.observation', 'farm.report', 'farm.report_schedule', 'farm.scan', 'email.outbox', 'farm.weather_forecast']) await db.query(`DELETE FROM ${t}`);
  await reading(home, pivot, 72);
});

describe('the morning view', () => {
  test('counts at the top, each list in order, each line with its farm', async () => {
    await alert(home, { zone: pivot, title: 'Center Pivot A lost greenness', created_at: ago(1) });
    await alert(river, { zone: east, severity: 'high', title: 'East Field below its minimum', category: 'below-minimum', created_at: ago(240) });
    await alert(home, { status: 'resolved', title: 'Closed since', created_at: ago(3) });
    await alert(home, { status: 'ack', title: 'Seen already', created_at: ago(60) });
    await alert(home, { category: 'frost', title: 'Frost forecast, tomorrow', created_at: ago(50), evidence: { start: ago(-20), end: ago(-26) } });
    await alert(river, { category: 'wind', title: 'Gusts next week', created_at: ago(50), evidence: { start: ago(-120), end: ago(-130) } });
    await failedScan(river, 2); await failedScan(home, 30);
    await reading(river, east, 30 * 24);

    const d = await view();
    assert.deepEqual([d.tz, d.tz_from], ['America/Chicago', 'farms'], 'the only farm with a time zone set');
    assert.match(d.zone_words, /^Central (Standard|Daylight) Time, the time zone of 1 of your \d+ farms \(\d+ farms have no time zone set\)$/);
    assert.equal(d.since, previousMorning(new Date(d.as_of), 'America/Chicago').toISOString());
    assert.deepEqual(d.counts, { new_alerts: 2, weather: 1, open_alerts: 3, failed_scans: 1, no_recent_reading: 1, no_zones: 1 });
    assert.deepEqual(d.new_alerts.map((a) => [a.title, a.status, a.farm_id]), [['Center Pivot A lost greenness', 'open', home], ['Closed since', 'resolved', home]]);
    assert.deepEqual(d.open_alerts.map((g) => [g.age, g.alerts.map((a) => a.title)]),
      [['over_week', ['East Field below its minimum']], ['over_day', ['Seen already']], ['under_day', ['Center Pivot A lost greenness']]]);
    assert.deepEqual(d.weather.map((w) => [w.farm, w.farm_id, w.warnings.map((x) => x.title)]), [['Demo Corn Farm', home, ['Frost forecast, tomorrow']]]);
    assert.deepEqual(d.failed_scans.map((s) => [s.farm, s.scan, s.farm_id]), [['River Farm', 'Crop-health scan', river]]);
    assert.deepEqual(d.no_recent_reading.map((f) => [f.farm, f.days, f.farm_id]), [['River Farm', 30, river]]);
    assert.deepEqual(d.no_zones.map((f) => [f.farm, f.farm_id]), [['Bare Farm', bare]]);
    assert.ok(!JSON.stringify(d).includes('SECRET NOTE'));
  });
  test('nothing is said to be nothing, and a farm never read stays unread', async () => {
    await db.query('DELETE FROM farm.observation');
    const d = await view();
    assert.deepEqual(d.counts, { new_alerts: 0, weather: null, open_alerts: 0, failed_scans: 0, no_recent_reading: 2, no_zones: 1 }, 'no forecast held: weather not checked, not zero');
    assert.deepEqual(d.no_recent_reading.map((f) => [f.farm, f.newest, f.days]), [['Demo Corn Farm', null, null], ['River Farm', null, null]]);
    assert.match(d.highlights.join(' '), /No new crop or weather alerts since .* Weather warnings are not checked: we hold no current forecast for any of your farms\. No crop alerts are open\. No scans failed in the last day\./);
    assert.ok(!d.highlights.join(' ').includes('No weather warnings'), 'unknown is never said to be none');
    assert.ok(d.missing.some((m) => m.startsWith('We have no forecast yet for')), 'no forecast is held: said, not hidden');
    assert.ok(!d.missing.some((m) => m.startsWith('Weather warnings have stopped')), 'nothing had started');
  });
  test('with no time zone on any farm, mornings are counted in UTC, and it says so', async () => {
    await db.query(`UPDATE farm.farm_profile SET timezone = 'UTC' WHERE id = $1`, [home]);
    try {
      const d = await view();
      assert.deepEqual([d.tz, d.tz_from], ['UTC', 'utc']);
      assert.match(d.method[0], /UTC, because none of your farms has a time zone set/);
    } finally { await db.query(`UPDATE farm.farm_profile SET timezone = 'America/Chicago' WHERE id = $1`, [home]); }
  });
  test('another customer sees only its own farms; staff see what the plan gives', async () => {
    await alert(home, { title: 'Demo only' });
    const r = await rival.get('/farm/command'); assert.equal(r.status, 200, r.text);
    for (const no of ['Demo Corn Farm', 'River Farm', 'Bare Farm', 'Demo only', home, river]) assert.ok(!r.text.includes(no), no);
    // Out of the customer's plan but switched on: staff (operators pass every plan check)
    // must still see only what the plan gives.
    await forecast(home, 1);
    await alert(home, { category: 'frost', title: 'Frost', evidence: { start: ago(-5), end: ago(-8) } });
    assert.equal((await view(admin)).counts.weather, 1, 'in the plan: listed');
    await db.query('DELETE FROM platform.plan_capability WHERE capability_id = $1 AND plan_version_id = platform.plan_for($2)', ['weather-alerts', owner.tenant]);
    try {
      const s = await view(admin);
      assert.equal(s.counts.weather, null, 'weather warnings are not in the customer\'s plan, so not shown to staff looking at it');
      assert.ok(!JSON.stringify(s.weather).includes('Frost'));
      assert.ok(s.missing.some((m) => m.startsWith('Weather warnings are not part of your plan for Demo Corn Farm')));
      assert.equal(s.highlights[1], 'Weather warnings are not checked: they are not part of your plan.');
    } finally {
      await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', ['weather-alerts']);
    }
  });
  test('weather: "no warnings" only for farms with a current forecast; the others named', async () => {
    await forecast(home, 1); await forecast(river, 20);
    const d = await view();
    assert.equal(d.counts.weather, 0);
    assert.equal(d.highlights[1], 'No weather warnings for the next 3 days on the 1 farm with a current forecast; not checked for River Farm, Bare Farm.');
    assert.ok(d.missing.some((m) => m.startsWith('Weather warnings have stopped for River Farm')));
    assert.ok(d.missing.some((m) => m.startsWith('We have no forecast yet for Bare Farm')));
  });
  test('alerts from other features are not counted, and the words do not claim they are', async () => {
    await alert(home, { category: 'livestock-heat', title: 'Cattle heat stress' });
    const d = await view();
    assert.equal(d.counts.open_alerts, 0);
    assert.equal(d.highlights[2], 'No crop alerts are open.');
    assert.ok(!d.highlights.includes('No alerts are open.'));
    assert.ok(d.missing.some((m) => m.startsWith('Alerts made by other features')));
  });
  test('running twice changes nothing, the migration included', async () => {
    await alert(home);
    const a = await view(); const b = await view();
    assert.deepEqual({ ...a, as_of: null }, { ...b, as_of: null });
    const before = await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.command'`);
    const sql = await readFile(MIGRATION, 'utf8');
    await db.query(sql); await db.query(sql);
    assert.deepEqual(await all(`SELECT built, state, summary, limits_text FROM platform.capability WHERE id = 'report.command'`), before);
    assert.equal(before[0].built, true);
    assert.equal((await all(`SELECT 1 FROM platform.capability_check WHERE capability_id = 'report.command'`)).length, 1);
  });
});

describe('switches and roles', () => {
  test('off, or without what it depends on: refused', async () => {
    for (const id of ['report.command', 'change-alerts', 'buyer-portfolio']) {
      await state('planned', id);
      assert.equal((await viewer.get('/farm/command')).status, 403, id);
      assert.equal((await make()).status, 403, id);
      await state('on', id);
    }
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
  });
  test('paused: the view and old reports stay readable, no new report', async () => {
    const old = await make(); assert.equal(old.status, 201, old.text);
    await state('paused', 'report.command');
    assert.equal((await viewer.get('/farm/command')).status, 200);
    assert.equal((await make()).status, 403);
    assert.equal((await viewer.get(`/farm/reports/${old.data.id}`)).data.sections.kind, 'command');
  });
  test('a viewer reads but cannot make or schedule', async () => {
    assert.equal((await viewer.get('/farm/command')).status, 200);
    assert.equal((await make(viewer)).status, 403);
    assert.equal((await viewer.post('/farm/reports/schedule', { report_type: 'command', cadence: 'daily' })).status, 403);
    assert.equal((await all('SELECT 1 FROM farm.report_schedule')).length, 0);
  });
  test('signed out: refused', async () => {
    assert.equal((await raw('GET', '/farm/command', { pass: await passToken() })).status, 401);
  });
});

describe('the report', () => {
  test('stored whole, with no ids, people or notes, and a shared link opens it', async () => {
    await alert(home, { zone: pivot, title: 'Center Pivot A lost greenness' });
    await failedScan(river, 1);
    const r = await make(manager); assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.farm_id, r.data.title, r.data.sections.kind, r.data.sections.version], [null, 'Operations command center', 'command', 2]);
    assert.equal(r.data.sections.counts.new_alerts, 1);
    const text = JSON.stringify(r.data.sections);
    for (const no of [home, river, bare, pivot, east, owner.tenant, manager.id, 'SECRET NOTE', '@demo-buyer', 'farm_id']) assert.ok(!text.includes(no), no);
    const s = await owner.post(`/farm/reports/${r.data.id}/share`, {}); assert.ok(s.data?.token, s.text);
    const open = await raw('POST', '/shared/report', { pass: await passToken(), body: { token: s.data.token } });
    assert.deepEqual([open.status, open.data.sections.kind], [200, 'command']);
    assert.equal((await rival.get(`/farm/reports/${r.data.id}`)).status, 404, 'another customer');
  });
  test('bad input is refused; a past period is refused, not answered with today', async () => {
    assert.equal((await make(owner, { period: { start: ago(24).toISOString(), end: ago(120).toISOString() } })).status, 400);
    const past = await make(owner, { period: { start: ago(24 * 40).toISOString(), end: ago(24 * 10).toISOString() } });
    assert.deepEqual([past.status, past.json.error], [422, 'nothing_to_report']);
    assert.equal((await owner.post('/farm/reports/schedule', { report_type: 'command', cadence: 'daily', farm_id: home })).status, 400, 'it is about the whole account');
    assert.equal((await owner.post('/farm/reports/schedule', { report_type: 'command', cadence: 'hourly' })).status, 400);
    const odd = await make(owner, { input: { tenant_id: rival.tenant, since: '2000-01-01' }, farm_id: river });
    assert.deepEqual([odd.status, odd.data.farm_id], [201, null], 'nothing in the request changes what it covers');
    assert.equal(odd.data.sections.since, previousMorning(new Date(odd.data.sections.as_of), 'America/Chicago').toISOString());
  });
  test('an account with no farms gets no report and pays nothing', async () => {
    assert.equal((await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [rival.tenant])).length, 0, 'the other demo customer has no farms');
    const r = await make(rival);
    assert.deepEqual([r.status, r.json.error], [422, 'nothing_to_report']);
    assert.equal((await all('SELECT 1 FROM farm.report WHERE tenant_id = $1', [rival.tenant])).length, 0);
    assert.deepEqual((await rival.get('/farm/command')).data, { empty: true });
  });
});

describe('every morning', () => {
  test('a daily schedule makes it with nobody signed in, emails the team member, and comes back a day later', async () => {
    await alert(home, { title: 'Overnight drop' });
    const plan = await owner.post('/farm/reports/schedule', { report_type: 'command', cadence: 'daily' });
    assert.equal(plan.status, 201, plan.text);
    assert.deepEqual([plan.data.farm_id, plan.data.cadence], [null, 'daily']);

    assert.equal(await runDueSchedules(), 1);
    const made = await all(`SELECT farm_id, type, title, sections FROM farm.report WHERE tenant_id = $1`, [owner.tenant]);
    assert.equal(made.length, 1);
    assert.deepEqual([made[0].farm_id, made[0].type, made[0].sections.kind, made[0].sections.new_alerts[0].title], [null, 'scheduled', 'command', 'Overnight drop']);
    const mail = await all(`SELECT recipient_email, payload FROM email.outbox WHERE tenant_id = $1 AND kind = 'farm_report'`, [owner.tenant]);
    assert.equal(mail.length, 1);
    assert.equal(mail[0].recipient_email.toLowerCase(), 'owner@demo-buyer.demo');
    assert.deepEqual(mail[0].payload.vars.points, made[0].sections.highlights, 'the email carries the counts in words');

    const [s] = await all('SELECT next_run_at, last_run_at, last_skip_reason FROM farm.report_schedule WHERE tenant_id = $1', [owner.tenant]);
    const ahead = (Date.parse(s.next_run_at) - Date.now()) / HOUR;
    assert.ok(ahead > 23 && ahead <= 24, `next run in ${ahead} hours`);
    assert.ok(s.last_run_at && s.last_skip_reason === null);

    assert.equal(await runDueSchedules(), 0, 'not again the same day');
    await db.query(`UPDATE farm.report_schedule SET next_run_at = now() - interval '1 minute' WHERE tenant_id = $1`, [owner.tenant]);
    assert.equal(await runDueSchedules(), 1, 'the next morning');
    assert.equal((await all('SELECT 1 FROM farm.report WHERE tenant_id = $1', [owner.tenant])).length, 2);
  });
  test('a schedule that ran before 6:00 AM: the next report starts where it ended, so nothing falls between', async () => {
    assert.equal((await owner.post('/farm/reports/schedule', { report_type: 'command', cadence: 'daily' })).status, 201);
    assert.equal(await runDueSchedules(), 1);
    // Make that first run look as if it happened an hour before yesterday's 6:00 AM.
    const morning = previousMorning(new Date(), 'America/Chicago');
    const ran = new Date(morning.getTime() - HOUR);
    await db.query(`UPDATE farm.report SET created_at = $2, sections = jsonb_set(sections, '{as_of}', to_jsonb($3::text)) WHERE tenant_id = $1`, [owner.tenant, ran, ran.toISOString()]);
    await alert(home, { title: 'Opened before the morning, after the last report', created_at: new Date(morning.getTime() - HOUR / 2) });
    await db.query(`UPDATE farm.report_schedule SET next_run_at = now() - interval '1 minute' WHERE tenant_id = $1`, [owner.tenant]);
    assert.equal(await runDueSchedules(), 1);
    const [r] = await all(`SELECT sections FROM farm.report WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`, [owner.tenant]);
    assert.deepEqual([r.sections.since, r.sections.since_from], [ran.toISOString(), 'last_report']);
    assert.ok(r.sections.new_alerts.some((a) => a.title === 'Opened before the morning, after the last report'));
    // Made by hand, the report keeps the previous morning.
    const byHand = await make(); assert.equal(byHand.status, 201, byHand.text);
    assert.deepEqual([byHand.data.sections.since, byHand.data.sections.since_from], [morning.toISOString(), 'morning']);
  });
  test('switched off after it was scheduled: skipped and said why, nothing made', async () => {
    assert.equal((await owner.post('/farm/reports/schedule', { report_type: 'command', cadence: 'daily' })).status, 201);
    await state('paused', 'report.command');
    assert.equal(await runDueSchedules(), 0);
    const [s] = await all('SELECT last_skip_reason FROM farm.report_schedule WHERE tenant_id = $1', [owner.tenant]);
    assert.equal(s.last_skip_reason, 'paused');
    assert.equal((await all('SELECT 1 FROM farm.report')).length, 0);
  });
});
