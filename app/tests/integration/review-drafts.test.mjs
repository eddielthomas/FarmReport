// Notification drafts held for review: built from open alerts with the kit's rehearsal
// suppression, decided by owners and managers, and never sent.
//
// The app runs in this process (as in relay.test.mjs), so FARM_RF2 can be switched off
// for one test. Made-up alerts only.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

process.env.FARM_RF2 = '1';
const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, square } = harness;
const APP_PORT = fakePort(2);
process.env.EMAIL_DRAIN_DISABLED = '1';
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
let handleV1; let runAll;

const CAP = 'review-drafts';
const NOW = Date.now();
const at = (ago) => new Date(NOW - ago * 86_400_000);

const appServer = http.createServer(async (req, res) => {
  try { if (!(await handleV1(req, res))) { res.writeHead(404); res.end(); } }
  catch (err) { res.writeHead(500); res.end(String(err)); }
});
async function call(who, method, path, body, { rawBody } = {}) {
  const headers = { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass };
  if (body !== undefined || rawBody !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${APP_PORT}/api/v1${path}`, {
    method, headers, body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)), signal: AbortSignal.timeout(15_000),
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch { /* */ }
  return { status: r.status, json, data: json?.data, text };
}

let owner; let manager; let viewer; let rival; let farm; let zone; let rivalFarm;
const base = (f = farm) => `/farm/farms/${f}/review-drafts`;
const refresh = (who = manager, f = farm) => call(who, 'POST', `${base(f)}/refresh`);
const listOf = async (who = viewer, f = farm) => (await call(who, 'GET', base(f))).data;
const decide = (id, status, who = manager, f = farm) => call(who, 'POST', `${base(f)}/${id}`, { status });
const raise = async ({ ago = 1, category = 'greenness-drop', z = zone, title = 'Center Pivot A lost greenness', summary = 'Greenness fell by 0.12.', evidence = {}, status = 'open', f = farm, tenant = manager.tenant } = {}) => (await all(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, status, created_at)
   VALUES ($1, $2, $3, 'medium', $4, $5, $6, $7::jsonb, $8, $9) RETURNING id`,
  [tenant, f, z, category, title, summary, JSON.stringify(evidence), status, at(ago)]))[0].id;
const snapshot = async () => ({
  drafts: await all('SELECT id, draft_key, status, decided_at, title, body FROM farm.review_draft ORDER BY id'),
  state: await all('SELECT tenant_id, farm_id, zone_key, rule, last_day::text FROM farm.review_draft_state ORDER BY zone_key, rule'),
});
const outbox = async () => (await all('SELECT count(*)::int AS n FROM email.outbox'))[0].n;
const listen = (s, p) => new Promise((r) => { s.listen(p, '127.0.0.1', r); });
const close = (s) => new Promise((r) => { s.closeAllConnections(); s.close(r); });

before(async () => {
  await start();
  ({ handleV1 } = await import('../../api/v1/index.mjs'));
  ({ runAll } = await import('../../api/v1/farm/features/review-drafts/feature.mjs'));
  await listen(appServer, APP_PORT);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  [{ id: rivalFarm }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [rival.tenant, 'Rival farm']);
  await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Rival zone', 'field', ST_GeomFromGeoJSON($3)::geography)`,
    [rival.tenant, rivalFarm, JSON.stringify(square(-93.7, 42))]);
});
after(async () => { await close(appServer); await stop(); });
beforeEach(async () => {
  process.env.FARM_RF2 = '1';
  await db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', ['on', CAP]);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [CAP]);
  for (const t of ['farm.review_draft', 'farm.review_draft_state', 'farm.alert']) await db.query(`DELETE FROM ${t}`);
  await db.query('DELETE FROM platform.demo_account WHERE tenant_id = $1', [manager.tenant]);
});

describe('the catalogue row', () => {
  test('is marked built with honest words, and its state is left alone', async () => {
    const [c] = await all('SELECT built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
    assert.equal(c.built, true);
    assert.match(c.summary, /Nothing is sent/);
    assert.match(c.limits_text, /14 days/); assert.match(c.limits_text, /7 days/); assert.match(c.limits_text, /starting points/);
  });
});

describe('building drafts', () => {
  test('an open alert becomes one draft, with no coordinates, and nothing is sent', async () => {
    await raise({ summary: 'Greenness fell at 41.58731, -93.62501 near the pivot.' });
    const mails = await outbox();
    const r = await refresh();
    assert.deepEqual([r.status, r.data.added, r.data.sent], [200, 1, false], r.text);
    const page = await listOf();
    assert.equal(page.sent, false);
    assert.deepEqual([page.rehearsal.staleDays, page.rehearsal.cooldownDays], [14, 7]);
    assert.match(page.rehearsal.note, /Nothing is sent/);
    assert.equal(page.drafts.length, 1);
    const [d] = page.drafts;
    assert.deepEqual([d.zone_id, d.zone_name, d.rule, d.status, d.origin, d.decided_at], [zone, 'Center Pivot A', 'greenness-drop', 'draft', 'observed', null]);
    assert.doesNotMatch(d.body, /41\.5|93\.6/);
    assert.match(d.body, /location left out/);
    assert.ok(!JSON.stringify(d).includes(manager.id) && !JSON.stringify(d).includes(manager.tenant), 'no people or customer ids');
    assert.equal(await outbox(), mails, 'no email was queued');
  });
  test('an alert older than 14 days, or closed, is left out', async () => {
    await raise({ ago: 20 });
    await raise({ ago: 1, category: 'heat', status: 'resolved' });
    assert.equal((await refresh()).data.added, 0);
    assert.equal((await listOf()).drafts.length, 0);
  });
  test('the same rule and zone is drafted once in 7 days, kept per customer and farm', async () => {
    // (greenness-drop allows one live alert per zone, so a rule that may repeat is used here)
    await raise({ ago: 8, category: 'probe-check' });
    assert.equal((await refresh()).data.added, 1);
    await raise({ ago: 3, category: 'probe-check' });
    assert.equal((await refresh()).data.added, 0, 'five days later: suppressed');
    await raise({ ago: 0, category: 'probe-check' });
    assert.equal((await refresh()).data.added, 1, 'eight days later: drafted');
    await raise({ ago: 0, category: 'heat' });
    assert.equal((await refresh()).data.added, 1, 'another rule is its own');
    const state = await all('SELECT tenant_id, farm_id, zone_key, rule FROM farm.review_draft_state ORDER BY rule');
    assert.deepEqual(state.map((s) => [s.tenant_id, s.farm_id, s.zone_key, s.rule]), [[manager.tenant, farm, zone, 'heat'], [manager.tenant, farm, zone, 'probe-check']]);
  });
  test('running again changes nothing, by the route or by the worker', async () => {
    await raise(); await raise({ category: 'heat', z: null });
    await refresh();
    const once = await snapshot();
    assert.equal(once.drafts.length, 2);
    assert.equal((await refresh()).data.added, 0);
    const n = await runAll();
    assert.equal(n.added, 0); assert.equal(n.failed, 0);
    assert.deepEqual(await snapshot(), once);
  });
  test('the worker drafts every farm that may use it, and stops with FARM_RF2 off', async () => {
    await raise();
    process.env.FARM_RF2 = '0';
    assert.deepEqual(await runAll(), { farms: 0, added: 0, failed: 0 });
    process.env.FARM_RF2 = '1';
    const n = await runAll();
    assert.equal(n.added, 1);
    assert.equal((await listOf()).drafts.length, 1);
  });
  test('missing data stays missing: a farm-wide alert with no summary', async () => {
    await raise({ z: null, summary: null, title: 'Whole farm check' });
    await refresh();
    const [d] = (await listOf()).drafts;
    assert.deepEqual([d.zone_id, d.zone_name], [null, null]);
    assert.equal(d.body, 'Whole farm check (Demo Corn Farm). Open Report.Farm to see the details.');
    assert.doesNotMatch(JSON.stringify(d), /undefined|"null"|NaN/);
  });
});

describe('deciding', () => {
  test('a manager accepts, which records the decision and sends nothing; again changes nothing', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    const mails = await outbox();
    const a = await decide(d.id, 'accepted');
    assert.deepEqual([a.status, a.data.status, a.data.sent], [200, 'accepted', false], a.text);
    const [row] = await all('SELECT status, decided_by, decided_at FROM farm.review_draft WHERE id = $1', [d.id]);
    assert.deepEqual([row.status, row.decided_by], ['accepted', manager.id]);
    const before = await snapshot();
    assert.equal((await decide(d.id, 'accepted')).status, 200);
    assert.deepEqual(await snapshot(), before);
    const b = await decide(d.id, 'dismissed');
    assert.deepEqual([b.status, b.json?.error], [409, 'already_decided']);
    assert.equal(await outbox(), mails);
  });
  test('an owner dismisses', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    assert.equal((await decide(d.id, 'dismissed', owner)).data.status, 'dismissed');
  });
  test('a viewer can read but cannot change anything', async () => {
    await raise(); await refresh();
    const [d] = (await listOf(viewer)).drafts;
    const before = await snapshot();
    assert.equal((await decide(d.id, 'accepted', viewer)).status, 403);
    assert.equal((await refresh(viewer)).status, 403);
    assert.deepEqual(await snapshot(), before);
  });
  test('bad input is refused and nothing changes', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    const before = await snapshot();
    for (const body of [{ status: 'sent' }, { status: 'draft' }, { status: 'ACCEPTED' }, { status: ['accepted'] }, { status: null }, {}]) {
      const r = await call(manager, 'POST', `${base()}/${d.id}`, body);
      assert.deepEqual([r.status, r.json?.error], [400, 'invalid_status'], JSON.stringify(body));
    }
    for (const body of [[], 'accepted', null]) assert.equal((await call(manager, 'POST', `${base()}/${d.id}`, body)).status, 400, JSON.stringify(body));
    assert.equal((await call(manager, 'POST', `${base()}/${d.id}`, undefined, { rawBody: '{nope' })).status, 400);
    assert.equal((await call(manager, 'POST', `${base()}/${d.id}`)).status, 400, 'no body');
    assert.equal((await decide('00000000-0000-4000-8000-000000000000', 'accepted')).status, 404);
    assert.equal((await call(manager, 'POST', `${base()}/not-an-id`, { status: 'accepted' })).status, 404);
    assert.equal((await call(manager, 'POST', `${base()}/${d.id}`, { status: 'accepted', tenant_id: rival.tenant })).data.status, 'accepted', 'a tenant id in the body is ignored');
    const after = await snapshot();
    assert.deepEqual(after.drafts.map((x) => x.status), ['accepted']);
    assert.deepEqual(after.state, before.state);
  });
});

describe('who sees what', () => {
  test('another customer gets 404 on every route, and nothing changes', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    const before = await snapshot();
    for (const r of [
      await call(rival, 'GET', base()), await refresh(rival), await decide(d.id, 'accepted', rival),
      await decide(d.id, 'accepted', rival, rivalFarm),
    ]) assert.equal(r.status, 404, r.text);
    assert.deepEqual((await call(rival, 'GET', base(rivalFarm))).data.drafts, []);
    assert.deepEqual(await snapshot(), before);
  });
  test('a customer never sees public reference or simulated drafts; a demo account sees them, labelled', async () => {
    await raise({ category: 'seen' });
    await raise({ category: 'sim', evidence: { origin: 'simulated' } });
    await raise({ category: 'ref', evidence: { origin: 'public_reference' } });
    await refresh();
    assert.deepEqual((await all('SELECT origin FROM farm.review_draft')).map((r) => r.origin), ['observed'],
      'a customer\'s drafts are made from observed alerts only');
    assert.deepEqual((await all('SELECT rule FROM farm.review_draft_state ORDER BY rule')).map((r) => r.rule), ['seen'],
      'other origins do not move the cooldown either');
    const customer = (await listOf()).drafts;
    assert.deepEqual(customer.map((d) => [d.rule, d.origin]), [['seen', 'observed']]);
    // A draft of another origin stored some other way is still hidden and cannot be decided.
    const [{ id: hidden }] = await all(
      `INSERT INTO farm.review_draft (tenant_id, farm_id, draft_key, rule, day, title, body, origin)
       VALUES ($1, $2, $3, 'sim-old', CURRENT_DATE, 'Simulated', 'Simulated.', 'simulated') RETURNING id`, [manager.tenant, farm, 'e'.repeat(64)]);
    assert.equal((await decide(hidden, 'accepted')).status, 404, 'a hidden draft cannot be decided');
    await db.query('DELETE FROM farm.review_draft WHERE id = $1', [hidden]);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'buyer') ON CONFLICT DO NOTHING`, [manager.tenant]);
    assert.equal((await refresh()).status, 200);
    const demo = (await listOf()).drafts;
    assert.deepEqual(demo.map((d) => d.origin).sort(), ['observed', 'public_reference', 'simulated']);
  });
  test('a customer: a newer simulated alert on the same zone and rule does not take the observed one\'s draft', async () => {
    await raise({ ago: 1, category: 'probe-check', title: 'Observed probe check' });
    await raise({ ago: 0, category: 'probe-check', title: 'Simulated probe check', evidence: { origin: 'simulated' } });
    assert.equal((await refresh()).data.added, 1);
    const drafts = (await listOf()).drafts;
    assert.deepEqual(drafts.map((d) => [d.zone_id, d.rule, d.origin]), [[zone, 'probe-check', 'observed']]);
    assert.match(drafts[0].title, /Observed probe check/);
    assert.deepEqual((await all('SELECT rule, last_day::text AS day FROM farm.review_draft_state')).map((r) => r.rule), ['probe-check']);
  });
  test('FARM_RF2 off: every route answers 404', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    process.env.FARM_RF2 = '0';
    for (const r of [await call(viewer, 'GET', base()), await refresh(), await decide(d.id, 'accepted')]) assert.equal(r.status, 404, r.text);
    delete process.env.FARM_RF2;
    assert.equal((await call(viewer, 'GET', base())).status, 404);
    process.env.FARM_RF2 = '1';
    assert.equal((await decide(d.id, 'accepted')).data.status, 'accepted');
  });
  test('switched off: refused, and nothing is drafted', async () => {
    await raise();
    await db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', ['planned', CAP]);
    for (const r of [await call(viewer, 'GET', base()), await refresh()]) assert.deepEqual([r.status, r.json?.error], [403, 'feature_not_available'], r.text);
    assert.deepEqual((await runAll()).added, 0);
    assert.equal((await all('SELECT count(*)::int AS n FROM farm.review_draft'))[0].n, 0);
  });
  test('paused: reading still works, deciding does not', async () => {
    await raise(); await refresh();
    const [d] = (await listOf()).drafts;
    await db.query('UPDATE platform.capability SET state = $1 WHERE id = $2', ['paused', CAP]);
    const r = await call(viewer, 'GET', base());
    if (r.status === 200) {
      assert.equal(r.data.drafts.length, 1);
      assert.notEqual((await decide(d.id, 'accepted')).status, 200);
    } else {
      assert.fail(`paused reading answered ${r.status}: ${r.text}`);
    }
  });
});
