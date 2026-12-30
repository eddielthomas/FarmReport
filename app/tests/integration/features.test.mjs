// The plug-in system: a feature's routes are gated, its events arrive, its emails and
// reports work, and a bad feature cannot take the API down.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = (n) => fileURLToPath(new URL(`../fixtures/features/${n}`, import.meta.url));
process.env.FARM_FEATURES_EXTRA = ['demo', 'broken', 'shadow'].map(dir).join(',');
// Only the test features: real ones also listen to events and would change the counts here.
process.env.FARM_FEATURES_ONLY = 'demo,broken,shadow';
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { dispatch } = await import('../../api/v1/platform/events.mjs');
const { drainOnce } = await import('../../api/v1/email/drain.mjs');
const { runDueSchedules } = await import('../../api/v1/farm/report-schedule.mjs');

let admin; let ops; let grower; let rival; let farm; let owner;
const state = (s, id = 'demo') => db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', [s, id]);
const seen = async () => (await all('SELECT what FROM public.demo_seen ORDER BY event_id')).map((r) => r.what);

before(async () => {
  await start();
  await db.query(`INSERT INTO platform.capability (id, kind, name, summary, built, state) VALUES ('demo','feature','Demo','For tests.',true,'on')`);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'demo' FROM platform.plan_version`);
  await db.query('CREATE TABLE public.demo_seen (event_id BIGINT, what TEXT)');
  [admin, ops, grower, rival] = await Promise.all([login('admin', 'demo-buyer'), login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('ops', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  owner = await login('owner', 'demo-buyer');
  await dispatch();   // subscribers start from here
});
after(stop);
beforeEach(async () => {
  await state('on'); await db.query(`UPDATE platform.capability SET state = 'on' WHERE id IN ('reports')`);
  for (const t of ['farm.alert', 'farm.report', 'farm.report_schedule', 'public.demo_seen']) await db.query(`DELETE FROM ${t}`);
  await db.query(`DELETE FROM email.outbox`); await db.query(`UPDATE platform.event_cursor SET failures = 0, next_try_at = now(), last_id = (SELECT COALESCE(max(id), 0) FROM platform.event)`);
});

describe('a feature\'s routes', () => {
  test('answer for the customer who owns the farm, and nobody else', async () => {
    assert.deepEqual((await grower.get(`/farm/farms/${farm}/demo`)).data, { farm: 'Demo Corn Farm' });
    assert.equal((await rival.get(`/farm/farms/${farm}/demo`)).status, 404);
    assert.equal((await grower.get('/farm/farms/not-an-id/demo')).status, 404);
  });
  test('are refused while the feature is off, and only readable while it is paused', async () => {
    await state('planned');
    assert.deepEqual([(await grower.get(`/farm/farms/${farm}/demo`)).status, (await ops.post(`/farm/farms/${farm}/demo`, {})).status], [403, 403]);
    await state('paused');
    assert.deepEqual([(await grower.get(`/farm/farms/${farm}/demo`)).status, (await ops.post(`/farm/farms/${farm}/demo`, {})).status], [200, 403]);
  });
  test('check the caller\'s role before the handler runs', async () => {
    assert.equal((await grower.post(`/farm/farms/${farm}/demo`, {})).status, 403);
    assert.equal((await ops.post(`/farm/farms/${farm}/demo`, {})).status, 201);
    assert.deepEqual([(await ops.get('/farm/demo/staff')).status, (await admin.get('/farm/demo/staff')).status], [403, 200]);
    assert.deepEqual([(await grower.get('/farm/demo/things/a.b-c')).status, (await owner.get('/farm/demo/things/a.b-c')).data], [403, { thing: 'a.b-c' }]);
    assert.equal((await owner.get('/farm/demo/things/..%2Fx')).status, 404);
  });
  test('a feature that is wrong is left out; one that copies a platform route does not win', async () => {
    assert.equal((await admin.get('/farm/broken')).status, 404);
    assert.equal((await admin.get('/farm/shadow')).status, 200);
    assert.ok(Array.isArray((await admin.get('/farm/farms')).data));
  });
});

describe('alerts and emails from a feature', () => {
  test('raise once, show in the alert list, and can be closed', async () => {
    assert.deepEqual((await ops.post(`/farm/farms/${farm}/demo`, {})).data, { raised: 1 });
    assert.deepEqual((await ops.post(`/farm/farms/${farm}/demo`, {})).data, { raised: 0 });
    const [a] = (await grower.get('/farm/alerts')).data;
    assert.deepEqual([a.category, a.status], ['demo-note', 'open']);
    assert.equal((await ops.post(`/farm/alerts/${a.id}/resolve`, { reason: 'dealt_with' })).status, 200);
    await state('planned');
    assert.equal((await grower.get('/farm/alerts')).data?.length ?? 0, 0, 'hidden with its feature');
  });
  test('use the feature\'s own templates; mail with no template is set aside, not sent raw', async () => {
    await ops.post(`/farm/farms/${farm}/demo`, {});
    await db.query(`INSERT INTO email.outbox (tenant_id, kind, recipient_email, payload) VALUES ($1, 'x', 'a@example.com', '{"template_key":"nope","vars":{"secret":1}}')`, [ops.tenant]);
    const n = await drainOnce();
    const rows = await all(`SELECT payload->>'template_key' AS k, status, last_error FROM email.outbox`);
    assert.ok(rows.some((r) => r.k === 'demoHello') && rows.some((r) => r.k === 'farmAlert'));
    for (const r of rows) assert.equal(r.status, r.k === 'nope' ? 'dead_letter' : 'sent', r.k);
    assert.equal(rows.find((r) => r.k === 'nope').last_error, 'no_template'); assert.equal(n.sent, rows.length - 1);
  });
});

describe('events', () => {
  const report = (input) => owner.post('/farm/reports/generate', { type: 'demo-note', input });
  test('reach a feature once, in order', async () => {
    await report({ title: 'first' }); await ops.post(`/farm/farms/${farm}/demo`, {}); await report({ title: 'second' });
    assert.equal(await dispatch(), 3);
    assert.deepEqual((await seen()).sort(), ['alert:demo-note', 'report:first', 'report:second']);
    assert.equal(await dispatch(), 0);
  });
  test('nothing is recorded for a change that was rolled back', async () => {
    const c = await harness.db.connect();
    await c.query('BEGIN'); await c.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'medium','demo-note','x')`, [ops.tenant, farm]);
    await c.query('ROLLBACK'); c.release();
    assert.equal(await dispatch(), 0);
  });
  test('a change still being saved is never stepped over', async () => {
    const slow = await harness.db.connect();
    await slow.query('BEGIN'); await slow.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'medium','demo-note','slow')`, [ops.tenant, farm]);
    await db.query(`INSERT INTO farm.alert (tenant_id, farm_id, severity, category, title) VALUES ($1,$2,'medium','demo-note','fast')`, [ops.tenant, farm]);
    assert.equal(await dispatch(), 0, 'waits for the one in flight');
    await slow.query('COMMIT'); slow.release();
    assert.equal(await dispatch(), 2);
  });
  test('a handler that fails is tried again, then that one event is given up on', async () => {
    await report({ title: 'boom' }); await report({ title: 'after' });
    assert.equal(await dispatch(), 0);
    const cursor = async () => (await all(`SELECT failures, next_try_at > now() AS waiting, last_error FROM platform.event_cursor WHERE subscriber = 'demo:report.created.v1'`))[0];
    assert.deepEqual(await cursor(), { failures: 1, waiting: true, last_error: 'cannot handle boom' });
    assert.equal(await dispatch(), 0, 'not before its wait is over');
    await db.query(`UPDATE platform.event_cursor SET failures = 7, next_try_at = now()`);
    assert.equal(await dispatch(), 1);
    assert.deepEqual(await seen(), ['report:after']);
  });
  test('customers cannot read or write events themselves', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    for (const sql of ['SELECT 1 FROM platform.event', `INSERT INTO platform.event (tenant_id, type) VALUES ('${ops.tenant}', 'alert.created.v1')`, `SELECT platform.emit('${ops.tenant}', NULL, 'x', '{}')`]) {
      await assert.rejects(withTenantConn({ tenant: { id: ops.tenant } }, (c) => c.query(sql)), /permission denied/, sql);
    }
  });
});

describe('report kinds from a feature', () => {
  test('a report about the whole account, in the form the report page can show', async () => {
    const r = await owner.post('/farm/reports/generate', { type: 'demo-note', farm_id: farm });
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.farm_id, r.data.sections.version, r.data.sections.kind, r.data.sections.lines], [null, 2, 'demo-note', ['one', 'two']]);
    assert.equal((await grower.get('/farm/reports')).data[0].kind, 'demo-note');
    const s = await owner.post(`/farm/reports/${r.data.id}/share`, {});
    assert.equal((await harness.raw('POST', '/shared/report', { pass: await harness.passToken(), body: { token: s.data.token } })).status, 200);
  });
  test('unknown kinds, empty reports and switched-off kinds are refused', async () => {
    for (const [body, want] of [[{ type: 'nope' }, 400], [{ type: '__proto__' }, 400], [{ type: 'demo-note', input: { empty: true } }, 422]]) {
      const r = await owner.post('/farm/reports/generate', body); assert.equal(r.status, want, `${JSON.stringify(body)} ${r.text}`);
    }
    await state('planned'); assert.equal((await owner.post('/farm/reports/generate', { type: 'demo-note' })).status, 403);
  });
  test('schedules: account reports have no farm, farm reports need one, and both run', async () => {
    const plan = (b) => owner.post('/farm/reports/schedule', { cadence: 'weekly', ...b });
    assert.equal((await plan({ report_type: 'demo-note', farm_id: farm })).status, 400);
    assert.equal((await plan({ report_type: 'field' })).status, 400);
    assert.equal((await plan({ report_type: 'demo-note' })).status, 201); assert.equal((await plan({ report_type: 'demo-note', cadence: 'monthly' })).status, 201);
    assert.equal((await owner.get('/farm/reports/schedules')).data.length, 1);
    assert.equal(await runDueSchedules(), 1);
    assert.equal((await all(`SELECT 1 FROM email.outbox WHERE kind = 'farm_report'`)).length, 1);
  });
});

test('the kit gives features what they need, for the right customer only', async () => {
  const kit = await import('../../api/v1/farm/kit.mjs');
  const me = { tenant: { id: ops.tenant } }; const them = { tenant: { id: rival.tenant } };
  await kit.withTenantConn(me, async (c) => {
    const f = await kit.farmOf(c, farm, ops.tenant);
    assert.deepEqual([f.name, typeof f.acres, String(f.lat).split('.')[1]?.length <= 2, String(f.lon).split('.')[1]?.length <= 2], ['Demo Corn Farm', 'number', true, true]);
    const zones = await kit.zonesOf(c, farm, ops.tenant); assert.equal(zones.length, 1); assert.ok(zones[0].acres > 0);
    assert.equal((await kit.landOf(c, farm, ops.tenant)).length, 1);
    assert.equal(await kit.forecastOf(c, farm, ops.tenant), null);
    assert.equal((await kit.cropHealthByZone(c, { tenantId: ops.tenant, farmId: farm })).length, 1);
    assert.equal(await kit.raiseAlerts(c, { tenantId: ops.tenant, farmId: farm }, [{ category: 'demo-note', severity: 'high', title: 'T', dedupKey: 'k1' }]), 1);
    const { rows: [a] } = await c.query(`SELECT id FROM farm.alert WHERE dedup_key = 'k1'`);
    assert.equal((await kit.closeAlert(c, { tenantId: ops.tenant, alertId: a.id })).rowCount, 1);
    assert.equal((await kit.closeAlert(c, { tenantId: ops.tenant, alertId: a.id })).rowCount, 0);
    assert.ok((await kit.queueEmail(c, ops.tenant, { template: 'demoHello', vars: {}, to: 'owners' })) >= 1);
    assert.equal(await kit.queueEmail(c, ops.tenant, { template: 'demoHello', vars: {}, to: [rival.id] }), 0, 'never someone from another account');
    await assert.rejects(kit.queueEmail(c, ops.tenant, { template: 'x', vars: {}, to: 'a@example.com' }));
  });
  await kit.withTenantConn(them, async (c) => {
    assert.equal(await kit.farmOf(c, farm, rival.tenant), null);
    assert.deepEqual(await kit.zonesOf(c, farm, rival.tenant), []);
  });
  assert.ok((await kit.farmsWith('demo')).some((f) => f.farmId === farm && f.tenantId === ops.tenant));
  await state('planned'); assert.deepEqual(await kit.farmsWith('demo'), []);
});

test('one feature can be loaded on its own, with only its own migrations', async () => {
  const { wantedMigration } = await import('../../api/v1/db/migrate.mjs');
  assert.deepEqual(['347_field_report.sql', '410_feat_action-cards.sql', '411_feat_action-cards__more.sql', '420_feat_cards.sql'].map((f) => wantedMigration(f, ['action-cards'])), [true, true, true, false]);
  assert.equal(wantedMigration('420_feat_cards.sql', null), true);
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const f = await import('./api/v1/farm/features.mjs'); console.log(JSON.stringify((await f.load()).map((x) => x.name)));`],
    { encoding: 'utf8', env: { ...process.env, FARM_FEATURES_ONLY: 'shadow' } });
  assert.equal(r.stdout.trim().split('\n').at(-1), '["shadow"]', r.stderr);
});
