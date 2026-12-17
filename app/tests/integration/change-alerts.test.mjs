// Zone rules and change alerts, from stored readings to the email queue.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODE = join(tmpdir(), `fake-reader-alerts-${process.pid}`);
process.env.PYTHON_BIN = process.execPath;
process.env.CROP_READER_SCRIPT = fileURLToPath(new URL('../fixtures/fake-reader.mjs', import.meta.url));
process.env.FAKE_READER_MODE_FILE = MODE;
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const { checkFarm } = await import('../../api/v1/farm/change-alerts.mjs');

let ops; let grower; let admin; let rival; let farm; let zone; let scan;
const readings = async (...points) => {
  await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [zone]);
  for (const [ago, value] of points) {
    const at = new Date(Date.now() - ago * 86_400_000);
    await db.query(
      `INSERT INTO farm.observation (tenant_id, scan_id, farm_id, zone_id, external_id, measurement, value, unit, source_type, acquired_at)
       VALUES ($1,$2,$3,$4,$5,'ndvi',$6,'index','satellite',$7)`, [ops.tenant, scan, farm, zone, `ndvi:${ago}`, value, at]);
  }
};
const DROP = [[20, 0.74], [12, 0.75], [6, 0.5], [1, 0.51]];
const alerts = () => all('SELECT * FROM farm.alert WHERE farm_id = $1 ORDER BY created_at', [farm]);
const emails = () => all(`SELECT recipient_email, payload FROM email.outbox WHERE kind = 'farm_alert' ORDER BY recipient_email`);
const check = () => checkFarm(ops.tenant, farm);
const state = (s) => db.query(`UPDATE platform.capability SET state = $1 WHERE id IN ('zone-rules', 'change-alerts')`, [s]);

before(async () => {
  writeFileSync(MODE, 'ok');
  await start();
  [ops, grower, admin, rival] = await Promise.all([login('ops', 'demo-buyer'), login('grower', 'demo-buyer'), login('admin', 'demo-buyer'), login('ops', 'acme-produce')]);
  [{ id: farm }] = await all('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [ops.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: scan }] = await all(`INSERT INTO farm.scan (tenant_id, farm_id, source, status) VALUES ($1, $2, 'scan.optical', 'complete') RETURNING id`, [ops.tenant, farm]);
});
after(async () => { await stop(); rmSync(MODE, { force: true }); });
beforeEach(async () => {
  await state('on');
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id IN ('scan.optical', 'crop-health')`);
  await db.query('DELETE FROM farm.alert'); await db.query('DELETE FROM farm.zone_rule');
  await db.query(`DELETE FROM email.outbox WHERE kind = 'farm_alert'`); await db.query(`DELETE FROM iam.user_email_pref WHERE kind = 'farm_alert'`);
});

describe('raising an alert', () => {
  test('a confirmed drop makes one alert and tells the people who handle alerts', async () => {
    await readings(...DROP);
    assert.deepEqual(await check(), { opened: 1, recovered: 0 });
    const [a] = await alerts();
    assert.deepEqual([a.status, a.category, a.zone_id, a.confidence], ['open', 'greenness-drop', zone, null]);
    const sent = await emails();
    assert.ok(sent.some((e) => e.recipient_email === 'ops@demo-buyer.demo'));
    for (const no of ['grower@', 'admin@', 'acme']) assert.ok(!sent.some((e) => e.recipient_email.includes(no)), `${no} was emailed`);
    const { farmAlert } = await import('../../api/v1/email/templates.mjs');
    const mail = farmAlert(sent[0].payload.vars);
    assert.match(mail.subject, /lost greenness/); assert.match(mail.text, /ripening at the end/); assert.match(mail.html, new RegExp(`farm=${farm}`));
  });
  test('checking again, even twice at once, changes nothing', async () => {
    await readings(...DROP);
    await Promise.all([check(), check(), check()]);
    await check();
    assert.equal((await alerts()).length, 1);
    const sent = await emails();
    assert.equal(new Set(sent.map((e) => e.recipient_email)).size, sent.length);
  });
  test('one low pass raises nothing', async () => {
    await readings([12, 0.75], [6, 0.74], [1, 0.3]);
    assert.deepEqual(await check(), { opened: 0, recovered: 0 });
  });
  test('switched off, paused or out of plan: nothing', async () => {
    await readings(...DROP);
    for (const [s, reason] of [['planned', 'not_released'], ['paused', 'paused']]) { await state(s); assert.deepEqual(await check(), { skipped: reason }); }
    await state('on');
    await db.query(`UPDATE platform.capability SET state = 'paused' WHERE id = 'crop-health'`);
    assert.deepEqual(await check(), { skipped: 'paused' });
    assert.equal((await alerts()).length, 0);
  });
  test('a real scan run raises it by itself', async () => {
    await db.query('DELETE FROM farm.observation WHERE zone_id = $1', [zone]);
    writeFileSync(MODE, 'drop');
    const { startScan } = await import('../../api/v1/farm/scans/engine.mjs');
    const run = await startScan({ tenant: { id: ops.tenant } }, 'scan.optical', farm);
    assert.equal(run.state, 'started');
    assert.equal((await run.done).status, 'complete');
    assert.equal((await alerts()).length, 1);
  });
});

describe('after the alert', () => {
  test('it closes itself once the zone is back, and a new drop is a new alert', async () => {
    await readings([30, 0.74], [26, 0.75], [20, 0.5], [17, 0.5]);
    await check();
    await readings([30, 0.74], [26, 0.75], [20, 0.5], [17, 0.5], [13, 0.72], [10, 0.74]);
    assert.deepEqual(await check(), { opened: 0, recovered: 1 });
    assert.deepEqual((await alerts()).map((a) => [a.status, a.close_reason]), [['resolved', 'recovered']]);
    await readings([30, 0.74], [26, 0.75], [20, 0.5], [17, 0.5], [13, 0.72], [10, 0.74], [5, 0.45], [1, 0.46]);
    assert.deepEqual(await check(), { opened: 1, recovered: 0 });
  });
  test('a person closes it, says why, and the same drop does not come back', async () => {
    await readings(...DROP); await check();
    const [a] = await alerts();
    assert.equal((await ops.post(`/farm/alerts/${a.id}/ack`)).data.status, 'ack');
    assert.deepEqual(await check(), { opened: 0, recovered: 0 });
    for (const body of [{}, { reason: 'because' }, { reason: 'harvest', note: 5 }]) assert.equal((await ops.post(`/farm/alerts/${a.id}/resolve`, body)).status, 400);
    const r = await ops.post(`/farm/alerts/${a.id}/resolve`, { reason: 'harvest', note: ' Cut on Tuesday ' });
    assert.deepEqual([r.data.status, r.data.close_reason], ['resolved', 'harvest'], r.text);
    assert.equal((await ops.post(`/farm/alerts/${a.id}/resolve`, { reason: 'other' })).status, 409);
    assert.equal((await ops.post(`/farm/alerts/${a.id}/ack`)).status, 409);
    assert.deepEqual(await check(), { opened: 0, recovered: 0 });
    const [seen] = (await grower.get(`/farm/alerts?farm_id=${farm}`)).data;
    assert.deepEqual([seen.close_note, seen.zone_id, typeof seen.farm_name], ['Cut on Tuesday', zone, 'string']);
  });
  test('viewers can look but not touch; another customer sees nothing', async () => {
    await readings(...DROP); await check();
    const [a] = await alerts();
    assert.equal((await grower.get('/farm/alerts')).data.length, 1);
    assert.equal((await grower.post(`/farm/alerts/${a.id}/resolve`, { reason: 'other' })).status, 403);
    assert.equal((await rival.get('/farm/alerts')).data.length, 0);
    assert.equal((await rival.post(`/farm/alerts/${a.id}/resolve`, { reason: 'other' })).status, 404);
  });
  test('while paused, old alerts can still be read and closed', async () => {
    await readings(...DROP); await check(); await state('paused');
    const [a] = (await ops.get('/farm/alerts')).data;
    assert.equal((await ops.post(`/farm/alerts/${a.id}/resolve`, { reason: 'dealt_with' })).status, 200);
  });
});

describe('zone rules', () => {
  const put = (body, who = ops, z = zone) => who.put(`/farm/farms/${farm}/zone-rules/${z}`, body);
  const rule = async () => (await grower.get(`/farm/farms/${farm}/zone-rules`)).data.find((r) => r.zone_id === zone);
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  test('start from the zone\'s own setting, then remember the rule', async () => {
    assert.equal((await rule()).is_default, true);
    assert.equal((await put({ level: 'big', minimum: 0.4, quiet_until: day(10) })).status, 200);
    const r = await rule();
    assert.deepEqual([r.level, r.minimum, r.quiet_until, r.is_default], ['big', 0.4, day(10), false]);
  });
  test('off and bigger levels are respected', async () => {
    await readings([12, 0.75], [6, 0.55], [1, 0.55]);
    for (const level of ['off', 'big']) { await put({ level }); assert.equal((await check()).opened, 0); }
    await put({ level: 'normal' });
    assert.equal((await check()).opened, 1);
  });
  test('a harvest during the quiet period is never an alert, also not afterwards', async () => {
    await readings(...DROP);
    await put({ level: 'normal', quiet_until: day(0) });
    assert.equal((await check()).opened, 0);
    assert.deepEqual(await checkFarm(ops.tenant, farm, new Date(Date.now() + 2 * 86_400_000)), { opened: 0, recovered: 0 });
  });
  test('nonsense is refused', async () => {
    for (const body of [{}, { level: 'constructor' }, { level: 'big', minimum: 2 }, { level: 'big', minimum: '0.4' }, { level: 'big', minimum: 0 },
      { level: 'big', quiet_until: 'soon' }, { level: 'big', quiet_until: '2026-02-31' }, { level: 'big', quiet_until: day(400) }]) {
      assert.equal((await put(body)).status, 400, JSON.stringify(body));
    }
  });
  test('viewers and other customers cannot change them', async () => {
    assert.equal((await put({ level: 'off' }, grower)).status, 403);
    assert.equal((await put({ level: 'off' }, rival)).status, 404);
    assert.equal((await rival.get(`/farm/farms/${farm}/zone-rules`)).status, 404);
  });
});

describe('who gets emails', () => {
  test('each person can turn them on or off for themselves', async () => {
    assert.equal((await ops.get('/farm/alert-emails')).data.enabled, true);
    assert.equal((await grower.get('/farm/alert-emails')).data.enabled, false);
    await ops.put('/farm/alert-emails', { enabled: false });
    await grower.put('/farm/alert-emails', { enabled: true });
    assert.equal((await ops.put('/farm/alert-emails', { enabled: 'yes' })).status, 400);
    await readings(...DROP); await check();
    const to = (await emails()).map((e) => e.recipient_email);
    assert.ok(to.includes('grower@demo-buyer.demo') && !to.includes('ops@demo-buyer.demo'), to.join());
  });
  test('people who were removed get nothing', async () => {
    await db.query(`UPDATE iam.user_profile SET status = 'inactive' WHERE id = $1`, [ops.id]);
    await readings(...DROP); await check();
    await db.query(`UPDATE iam.user_profile SET status = 'active' WHERE id = $1`, [ops.id]);
    assert.ok(!(await emails()).some((e) => e.recipient_email === 'ops@demo-buyer.demo'));
  });
});

test('both features are built but not switched on by the migration', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../../api/v1/db/sql/344_zone_rules_and_alerts.sql', import.meta.url), 'utf8');
  assert.ok(!/state\s*=/.test(src));
  const r = await admin.get('/platform/catalogue');
  assert.equal(r.status, 200);
});
