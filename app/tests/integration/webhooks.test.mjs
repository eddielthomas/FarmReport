// Webhooks through the API: who may add an address, what is refused, what is sent when
// an alert or report appears, how failures are retried and given up, and when an address
// is switched off. The receiver is a stand-in on this machine (tests/fixtures/webhooks-receiver.mjs),
// reached through WEBHOOKS_TEST_RECEIVER, which works only with NODE_ENV=development.
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startReceiver } from '../fixtures/webhooks-receiver.mjs';

const RECEIVER_PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;   // harness fakePort(1)
process.env.WEBHOOKS_TEST_RECEIVER = `127.0.0.1:${RECEIVER_PORT}`;
process.env.SCAN_WORKER = '0';             // the test runs the worker itself
process.env.EMAIL_DRAIN_DISABLED = '1';
process.env.EMAIL_RESEND_DISABLED = '1';
const harness = await import('./harness.mjs');
const { start, stop, login } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const { dispatch } = await import('../../api/v1/platform/events.mjs');
const feature = (await import('../../api/v1/farm/features/webhooks/feature.mjs')).default;
const { verify, LIMITS, EVENTS } = await import('../../api/v1/farm/features/webhooks/rules.mjs');
const { runWith } = await import('../../api/v1/farm/features/webhooks/deliver.mjs');
const work = feature.workers[0].run;

const URL_A = 'https://hooks.acme.test/in';
const URL_B = 'https://other.acme.test/in';
const NOBODY = '00000000-0000-4000-8000-000000000000';

let migrated; let stateAtStart; let receiver; let owner; let manager; let viewer; let staff; let rival; let farm; let zone;

const state = (s) => db.query(`UPDATE platform.capability SET state = $1 WHERE id = 'webhooks'`, [s]);
const add = async (who, url = URL_A) => who.post('/farm/webhooks', { url });
async function added(url = URL_A) {
  const r = await add(owner, url);
  assert.equal(r.status, 201, r.text);
  return r.data;
}
const messages = (endpoint) => all(
  'SELECT id, type, status, attempts, last_status, last_error, body, event_id FROM farm.webhook_message WHERE endpoint_id = $1 ORDER BY created_at, id', [endpoint]);
const endpointRow = (id) => one('SELECT status, off_reason, given_up FROM farm.webhook_endpoint WHERE id = $1', [id]);
const addAlert = (a = {}) => one(
  `INSERT INTO farm.alert (tenant_id, farm_id, zone_id, severity, category, title, summary, evidence, close_note)
   VALUES ($1, $2, $3, 'high', 'greenness-drop', $4, 'Greenness fell on two passes.', '{"drop":0.2}', 'Dale mowed it') RETURNING id`,
  [a.tenant ?? owner.tenant, a.farm ?? farm, a.zone ?? null, a.title ?? 'North field lost greenness']);
const addReport = (title = 'Field report') => one(
  `INSERT INTO farm.report (tenant_id, farm_id, type, title, status, sections) VALUES ($1, $2, 'on-demand', $3, 'final', '{"version":2,"kind":"field"}') RETURNING id`,
  [owner.tenant, farm, title]);
// Hands every recorded event to the webhooks subscribers. One dispatch() may hand over
// nothing while any transaction on the database server is older than the event (other
// test runs share the server), so this keeps going until the cursors have caught up.
async function handOver() {
  let n = 0;
  for (let i = 0; i < 200; i++) {
    n += await dispatch();
    const { left } = await one(
      `SELECT count(*)::int AS left FROM platform.event e WHERE e.type = ANY($1)
          AND e.id > COALESCE((SELECT last_id FROM platform.event_cursor WHERE subscriber = 'webhooks:' || e.type), 0)`, [EVENTS]);
    if (!left) return n;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  throw new Error('the events were not handed over in 20 seconds');
}
const settle = () => new Promise((r) => { setTimeout(r, 250); });

before(async () => {
  receiver = await startReceiver(RECEIVER_PORT);
  await start();
  [owner, manager, viewer, staff, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'),
    login('viewer', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  ({ id: farm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 ORDER BY created_at LIMIT 1', [owner.tenant]));
  ({ id: zone } = await one('SELECT id FROM farm.zone WHERE farm_id = $1 LIMIT 1', [farm]));
  // Read before anything here changes it.
  ({ state: stateAtStart } = await one(`SELECT state FROM platform.capability WHERE id = 'webhooks'`));
  migrated = await all(`SELECT p.plan_key, p.status FROM platform.plan_capability pc JOIN platform.plan_version p ON p.id = pc.plan_version_id
                          WHERE pc.capability_id = 'webhooks' ORDER BY 1`);
  // In every plan, for the tests only. The migration puts it in two draft plans.
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'webhooks' FROM platform.plan_version ON CONFLICT DO NOTHING`);
  await handOver();   // a subscriber starts from the moment it first runs
});
after(async () => { await stop(); await receiver.close(); });
beforeEach(async () => {
  await state('on');
  await db.query('DELETE FROM farm.webhook_endpoint');
  await db.query('DELETE FROM farm.webhook_try');
  await db.query('DELETE FROM email.outbox');
  await db.query('DELETE FROM farm.alert WHERE tenant_id = ANY($1)', [[owner.tenant, rival.tenant]]);
  await handOver();   // past events are not ours to send
  receiver.reset();
});

describe('the catalogue entry', () => {
  test('is built, not switched on by the migration, and in the draft Business and Buyer plans only', async () => {
    const c = await one(`SELECT kind, name, built FROM platform.capability WHERE id = 'webhooks'`);
    assert.deepEqual(c, { kind: 'feature', name: 'Webhooks', built: true });
    const drafts = await all(`SELECT plan_key FROM platform.plan_version WHERE status = 'draft' AND plan_key IN ('enterprise', 'buyer') ORDER BY 1`);
    assert.deepEqual(migrated, drafts.map((d) => ({ plan_key: d.plan_key, status: 'draft' })));
    assert.ok(migrated.length > 0, 'the draft plans exist');
    assert.equal(stateAtStart, 'planned', 'the migration never sets a state; the test switches it on itself');
  });
});

describe('adding an address', () => {
  test('the owner gets the secret once; the list never shows it again', async () => {
    const { endpoint, secret } = await added();
    assert.match(secret, /^whsec_[A-Za-z0-9_-]{43}$/);
    assert.deepEqual([endpoint.url, endpoint.status, endpoint.secret_hint, endpoint.waiting], [URL_A, 'on', secret.slice(-4), 0]);
    const r = await owner.get('/farm/webhooks');
    assert.equal(r.status, 200);
    assert.equal(r.data.endpoints.length, 1);
    assert.ok(!r.text.includes(secret.slice(6)), 'the secret is not in the list');
    assert.ok(!r.text.includes('secret_sealed') && !r.text.includes('v1.'), 'nor its sealed form');
    const stored = await one('SELECT secret_sealed FROM farm.webhook_endpoint WHERE id = $1', [endpoint.id]);
    assert.ok(!stored.secret_sealed.includes(secret.slice(6)), 'stored unreadable');
    assert.deepEqual(r.data.limits, { endpoints: 5, per_minute: 60, tries: 6, off_after: 3 });
    assert.equal(r.data.ready, true);
  });

  test('each refusal, with its reason, and nothing is stored or sent', async () => {
    const cases = [
      ['http://hooks.acme.test/in', 'https_only'],
      ['https://hooks.acme.test:8443/in', 'port_443_only'],
      ['https://hooks.acme.test:80/in', 'port_443_only'],
      ['https://127.0.0.1/in', 'name_not_number'],
      ['https://10.0.0.5/in', 'name_not_number'],
      ['https://169.254.169.254/latest/meta-data/', 'name_not_number'],
      ['https://100.64.0.1/in', 'name_not_number'],
      ['https://[::1]/in', 'name_not_number'],
      ['https://[fd00:ec2::254]/in', 'name_not_number'],
      ['https://[fe80::1]/in', 'name_not_number'],
      ['https://2130706433/in', 'name_not_number'],
      ['https://user:pw@hooks.acme.test/in', 'no_sign_in_in_address'],
      ['https://localhost/in', 'invalid_address'],
      ['https://hooks.acme.test/in#x', 'invalid_address'],
      ['ftp://hooks.acme.test/', 'https_only'],
      [`https://hooks.acme.test/${'a'.repeat(600)}`, 'invalid_address'],
      ['https://report.farm/api/v1/auth/logout', 'our_own_address'],
      ['https://app.report.farm/in', 'our_own_address'],
      [`https://hooks.acme.test/${'a'.repeat(5000)}`, 'body_too_large'],
    ];
    for (const [url, error] of cases) {
      const r = await add(owner, url);
      assert.deepEqual([r.status, r.json?.error], [400, error], url.slice(0, 60));
    }
    for (const body of [undefined, {}, { url: 5 }, { url: URL_A, secret: 'mine' }, [URL_A], { url: [URL_A] }]) {
      const r = await owner.post('/farm/webhooks', body);
      assert.deepEqual([r.status, r.json?.error], [400, 'invalid_body'], JSON.stringify(body));
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.webhook_endpoint')).n, 0);
    assert.deepEqual(receiver.calls, []);
  });

  test('at most five per account, and the same address once', async () => {
    await added();
    assert.deepEqual([(await add(owner)).status, (await add(owner)).json.error], [400, 'already_added']);
    assert.equal((await add(owner, 'https://HOOKS.acme.test:443/in')).json.error, 'already_added', 'the same address written differently');
    for (let i = 2; i <= LIMITS.endpoints; i++) await added(`https://h${i}.acme.test/in`);
    const r = await add(owner, 'https://h9.acme.test/in');
    assert.deepEqual([r.status, r.json.error], [400, 'too_many_addresses']);
    // Another account has its own five.
    assert.equal((await add(rival, URL_A)).status, 201);
  });
});

describe('who may', () => {
  test('managers and viewers cannot see or change anything', async () => {
    const { endpoint } = await added();
    for (const who of [manager, viewer]) {
      const tries = [await who.get('/farm/webhooks'), await who.post('/farm/webhooks', { url: URL_B }), await who.put(`/farm/webhooks/${endpoint.id}`, { on: false }),
        await who.del(`/farm/webhooks/${endpoint.id}`), await who.post(`/farm/webhooks/${endpoint.id}/test`), await who.get(`/farm/webhooks/${endpoint.id}/messages`)];
      assert.deepEqual(tries.map((r) => r.status), [403, 403, 403, 403, 403, 403]);
    }
    assert.equal((await endpointRow(endpoint.id)).status, 'on');
    assert.deepEqual(receiver.calls, []);
  });

  test('another customer gets 404 on every route with our address, and sees none of ours', async () => {
    const { endpoint } = await added();
    const id = endpoint.id;
    const tries = [await rival.put(`/farm/webhooks/${id}`, { on: false }), await rival.del(`/farm/webhooks/${id}`), await rival.post(`/farm/webhooks/${id}/test`),
      await rival.get(`/farm/webhooks/${id}/messages`), await owner.get(`/farm/webhooks/${NOBODY}/messages`), await owner.post(`/farm/webhooks/${NOBODY}/test`)];
    assert.deepEqual(tries.map((r) => r.status), [404, 404, 404, 404, 404, 404]);
    assert.deepEqual((await rival.get('/farm/webhooks')).data.endpoints, []);
    assert.equal((await endpointRow(id)).status, 'on');
    assert.deepEqual(receiver.calls, []);
  });

  test('staff whose home is this very account still cannot add, change, test or remove', async () => {
    // The admin persona's home account is demo-buyer, the account it works in here.
    const { endpoint } = await added('https://hooks.acme.test/services/T000/B000/TOPSECRET?api_key=QUERYSECRET');
    const list = await staff.get('/farm/webhooks');
    assert.equal(list.status, 200);
    assert.equal(list.data.can_change, false);
    assert.deepEqual(list.data.endpoints.map((e) => e.url), ['https://hooks.acme.test/…'], 'staff see the host only');
    assert.ok(!list.text.includes('TOPSECRET') && !list.text.includes('QUERYSECRET'));
    for (const r of [await staff.post('/farm/webhooks', { url: URL_B }), await staff.put(`/farm/webhooks/${endpoint.id}`, { on: false }),
      await staff.post(`/farm/webhooks/${endpoint.id}/test`), await staff.del(`/farm/webhooks/${endpoint.id}`)]) {
      assert.deepEqual([r.status, r.json?.error], [403, 'own_account_only']);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.webhook_endpoint')).n, 1);
    assert.equal((await endpointRow(endpoint.id)).status, 'on');
    assert.deepEqual(receiver.calls, []);
    // The owner sees the whole address and may change it.
    const mine = await owner.get('/farm/webhooks');
    assert.equal(mine.data.can_change, true);
    assert.equal(mine.data.endpoints[0].url, endpoint.url);
    // The audit log keeps the host and a hash, never the path or query.
    await settle();
    const audit = await all(`SELECT payload::text AS p FROM iam.audit_event WHERE action = 'farm.webhook.add' AND resource_id = $1`, [endpoint.id]);
    assert.equal(audit.length, 1);
    assert.ok(!audit[0].p.includes('TOPSECRET') && !audit[0].p.includes('QUERYSECRET'), audit[0].p);
    assert.match(audit[0].p, /address_sha256/);
  });

  test('staff in a customer\'s account can read but cannot add, change, test or remove', async () => {
    const r0 = await add(rival, URL_A);
    const id = r0.data.endpoint.id;
    const as = (method, path, body) => harness.raw(method, path, { token: staff.token, tenant: rival.tenant, pass: staff.pass, body });
    assert.equal((await as('GET', '/farm/webhooks')).status, 200);
    assert.equal((await as('GET', `/farm/webhooks/${id}/messages`)).status, 200);
    for (const r of [await as('POST', '/farm/webhooks', { url: URL_B }), await as('PUT', `/farm/webhooks/${id}`, { on: false }),
      await as('POST', `/farm/webhooks/${id}/test`), await as('DELETE', `/farm/webhooks/${id}`)]) {
      assert.deepEqual([r.status, r.json?.error], [403, 'own_account_only']);
    }
    assert.deepEqual(receiver.calls, []);
  });
});

describe('switched off or paused', () => {
  test('off: every route is refused, events queue nothing and nothing is sent', async () => {
    const { endpoint } = await added();
    await state('planned');
    const tries = [await owner.get('/farm/webhooks'), await add(owner, URL_B), await owner.post(`/farm/webhooks/${endpoint.id}/test`), await owner.get(`/farm/webhooks/${endpoint.id}/messages`)];
    assert.deepEqual(tries.map((r) => r.status), [403, 403, 403, 403]);
    await addAlert();
    await handOver();
    assert.equal(await work(), 0);
    assert.deepEqual(await messages(endpoint.id), []);
    assert.deepEqual(receiver.calls, []);
  });

  test('paused: the list and the log stay readable; nothing new is added, queued or sent', async () => {
    const { endpoint } = await added();
    await addAlert();
    await handOver();                                    // queued while on
    await state('paused');
    assert.equal((await owner.get('/farm/webhooks')).status, 200);
    assert.equal((await owner.get(`/farm/webhooks/${endpoint.id}/messages`)).data.messages.length, 1);
    assert.equal((await add(owner, URL_B)).status, 403);
    assert.equal((await owner.post(`/farm/webhooks/${endpoint.id}/test`)).status, 403);
    await addAlert({ title: 'Second' });
    await handOver();
    assert.equal((await messages(endpoint.id)).length, 1, 'nothing new queued');
    assert.equal(await work(), 0, 'and the queued one waits');
    assert.deepEqual(receiver.calls, []);
    await state('on');
    assert.equal(await work(), 1);
    assert.equal(receiver.calls.length, 1);
  });
});

describe('what is sent', () => {
  test('a new alert: one signed message per address, with ids and short facts only', async () => {
    const { endpoint, secret } = await added();
    const { secret: secretB } = await added(URL_B);
    const { id: alert } = await addAlert({ zone });
    assert.equal(await handOver(), 1, 'one event');
    assert.equal(await work(), 2);
    assert.equal(receiver.calls.length, 2);
    const byHost = Object.fromEntries(receiver.calls.map((c) => [c.headers.host.split(':')[0], c]));
    for (const [host, s] of [['hooks.acme.test', secret], ['other.acme.test', secretB]]) {
      const c = byHost[host];
      assert.ok(verify({ secret: s, timestamp: c.headers['x-reportfarm-timestamp'], signature: c.headers['x-reportfarm-signature'], body: c.body }), host);
      assert.equal(c.headers['x-reportfarm-event'], 'alert.created.v1');
    }
    const other = byHost['other.acme.test'];
    assert.ok(!verify({ secret, timestamp: other.headers['x-reportfarm-timestamp'], signature: other.headers['x-reportfarm-signature'], body: other.body }), 'each address has its own secret');
    const m = JSON.parse(byHost['hooks.acme.test'].body);
    assert.equal(m.type, 'alert.created.v1');
    assert.equal(m.id, byHost['hooks.acme.test'].headers['x-reportfarm-delivery']);
    assert.deepEqual([m.data.alert_id, m.data.farm_id, m.data.zone_id, m.data.status, m.data.severity, m.data.category, m.data.title],
      [alert, farm, zone, 'open', 'high', 'greenness-drop', 'North field lost greenness']);
    for (const never of ['Dale', '"drop"', owner.tenant, owner.id]) assert.ok(!byHost['hooks.acme.test'].body.includes(never), never);
    const [row] = await messages(endpoint.id);
    assert.deepEqual([row.status, row.attempts, row.last_status], ['sent', 1, 200]);
  });

  test('a changed alert and a new report are sent too; another customer\'s are not', async () => {
    await added();
    const { id: alert } = await addAlert();
    await handOver(); await work();
    await db.query(`UPDATE farm.alert SET status = 'resolved', close_reason = 'false_alarm', closed_at = now() WHERE id = $1`, [alert]);
    const { id: report } = await addReport();
    // The other customer's alert.
    const { id: rivalFarm } = await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [rival.tenant]) ?? {};
    if (rivalFarm) await addAlert({ tenant: rival.tenant, farm: rivalFarm, zone: null, title: 'Theirs' });
    await handOver(); await work();
    // Each kind of event is handed over on its own, so they may arrive in any order.
    const got = receiver.calls.map((c) => JSON.parse(c.body)).sort((a, b) => a.type.localeCompare(b.type));
    assert.deepEqual(got.map((m) => m.type), ['alert.created.v1', 'alert.updated.v1', 'report.created.v1']);
    assert.equal(got[0].data.zone_id, null, 'a missing zone stays missing');
    assert.equal(got[0].data.zone, null);
    assert.deepEqual([got[1].data.status, got[1].data.previous_status, got[1].data.close_reason], ['resolved', 'open', 'false_alarm']);
    assert.deepEqual([got[2].data.report_id, got[2].data.kind, got[2].data.title, got[2].data.period_start], [report, 'field', 'Field report', null]);
    assert.ok(!receiver.calls.some((c) => c.body.includes('Theirs')));
  });

  test('running again changes nothing: an event handed over twice is one message, a sent one is not sent again', async () => {
    const { endpoint } = await added();
    await addAlert();
    await handOver();
    // Hand the same event over again, as the dispatcher may after a crash.
    const [ev] = await all(`SELECT id, type, tenant_id, farm_id, payload, created_at FROM platform.event WHERE type = 'alert.created.v1' ORDER BY id DESC LIMIT 1`);
    await feature.on['alert.created.v1']({ ...ev, id: Number(ev.id) });
    assert.equal((await messages(endpoint.id)).length, 1);
    assert.equal(await work(), 1);
    assert.equal(await work(), 0);
    assert.equal(receiver.calls.length, 1);
  });

  test('an address switched off by its owner gets nothing; switched on, it gets what still waits', async () => {
    const { endpoint } = await added();
    await addAlert();
    await handOver();
    assert.equal((await owner.put(`/farm/webhooks/${endpoint.id}`, { on: false })).data.endpoint.status, 'off');
    assert.equal(await work(), 0);
    await addAlert({ title: 'While off' });
    await handOver();
    assert.equal((await messages(endpoint.id)).length, 1, 'nothing queued while off');
    assert.equal((await owner.put(`/farm/webhooks/${endpoint.id}`, { on: true })).data.endpoint.status, 'on');
    assert.equal(await work(), 1);
    for (const body of [{}, { on: 'yes' }, { on: true, url: URL_B }, undefined]) {
      assert.deepEqual([(await owner.put(`/farm/webhooks/${endpoint.id}`, body)).json?.error], ['on_must_be_true_or_false'], JSON.stringify(body));
    }
  });

  test('removing an address removes its log', async () => {
    const { endpoint } = await added();
    await addAlert(); await handOver();
    assert.equal((await owner.del(`/farm/webhooks/${endpoint.id}`)).status, 200);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.webhook_message')).n, 0);
    assert.equal((await owner.del(`/farm/webhooks/${endpoint.id}`)).status, 404);
    assert.equal(await work(), 0);
  });
});

describe('failures', () => {
  test('a failed try waits, longer each time; after the last it is given up', async () => {
    const { endpoint } = await added();
    receiver.status = 503;
    await addAlert(); await handOver();
    assert.equal(await work(), 1);
    let [m] = await messages(endpoint.id);
    assert.deepEqual([m.status, m.attempts, m.last_status, m.last_error], ['waiting', 1, 503, 'http_503']);
    const wait = await one('SELECT extract(epoch FROM next_try_at - last_try_at)::int AS s FROM farm.webhook_message WHERE id = $1', [m.id]);
    assert.ok(Math.abs(wait.s - 60) <= 1, `${wait.s}`);
    assert.equal(await work(), 0, 'not before its time');
    const waits = [];
    for (let i = 2; i <= 6; i++) {
      await db.query('UPDATE farm.webhook_message SET next_try_at = now(), last_try_at = now() - interval \'2 minutes\' WHERE id = $1', [m.id]);
      assert.equal(await work(), 1);
      [m] = await messages(endpoint.id);
      if (m.status === 'waiting') waits.push((await one('SELECT extract(epoch FROM next_try_at - now())::int AS s FROM farm.webhook_message WHERE id = $1', [m.id])).s);
    }
    assert.deepEqual([m.status, m.attempts], ['failed', 6]);
    for (let i = 1; i < waits.length; i++) assert.ok(waits[i] > waits[i - 1], JSON.stringify(waits));
    assert.equal((await endpointRow(endpoint.id)).given_up, 1);
    assert.equal(receiver.calls.length, 6);
  });

  test('a redirect is a failure and is not followed', async () => {
    await added('https://hooks.acme.test/redirect');
    await addAlert(); await handOver();
    assert.equal(await work(), 1);
    await settle();
    assert.deepEqual(receiver.paths(), ['/redirect']);
    assert.equal((await one('SELECT last_error FROM farm.webhook_message')).last_error, 'redirect');
  });

  test('three messages in a row given up: the address is switched off and the owners are emailed once', async () => {
    const { endpoint } = await added();
    receiver.status = 500;
    for (let i = 0; i < 4; i++) await addAlert({ title: `Alert ${i}` });
    await handOver();
    // Each is on its last try.
    await db.query(`UPDATE farm.webhook_message SET attempts = 5 WHERE endpoint_id = $1`, [endpoint.id]);
    // Two at a time for one account: the fourth may or may not be tried before the third switches the address off.
    assert.ok(await work() >= 3);
    const e = await endpointRow(endpoint.id);
    assert.deepEqual([e.status, e.off_reason], ['off', 'failures']);
    assert.ok(e.given_up >= 3);
    const mail = await all(`SELECT recipient_email, payload FROM email.outbox WHERE payload->>'template_key' = 'webhooksSwitchedOff'`);
    assert.deepEqual(mail.map((r) => r.recipient_email), ['owner@demo-buyer.demo'], 'owners only, once');
    assert.equal(mail[0].payload.vars.url, 'https://hooks.acme.test/…', 'the host only: the path can hold their token');
    const text = feature.emails.webhooksSwitchedOff(mail[0].payload.vars).text;
    assert.match(text, /status 500/);
    assert.match(text, /trying each one 6 times/);
    // Switched back on, the count starts again.
    assert.equal((await owner.put(`/farm/webhooks/${endpoint.id}`, { on: true })).status, 200);
    assert.deepEqual(await endpointRow(endpoint.id), { status: 'on', off_reason: null, given_up: 0 });
  });

  test('a delivery in between starts the count again', async () => {
    const { endpoint } = await added();
    receiver.answer = (call) => (JSON.parse(call.body).data.title === 'Fine' ? 200 : 500);
    const counts = [];
    for (const title of ['Bad 1', 'Bad 2', 'Fine', 'Bad 3']) {
      await addAlert({ title }); await handOver();
      await db.query(`UPDATE farm.webhook_message SET attempts = 5 WHERE endpoint_id = $1 AND status = 'waiting'`, [endpoint.id]);
      assert.equal(await work(), 1);
      counts.push((await endpointRow(endpoint.id)).given_up);
    }
    assert.deepEqual(counts, [1, 2, 0, 1]);
    assert.equal((await endpointRow(endpoint.id)).status, 'on');
    assert.equal((await one(`SELECT count(*)::int AS n FROM email.outbox`)).n, 0);
  });

  test('a try cut off by a restart is tried again; a cut-off test message is not', async () => {
    const { endpoint } = await added();
    await addAlert(); await handOver();
    await db.query(`UPDATE farm.webhook_message SET status = 'sending', attempts = 1, last_try_at = now() - interval '10 minutes' WHERE endpoint_id = $1`, [endpoint.id]);
    await db.query(`INSERT INTO farm.webhook_message (tenant_id, endpoint_id, type, body, status, attempts, last_try_at)
                    VALUES ($1, $2, 'webhook.test.v1', '{}', 'sending', 1, now() - interval '10 minutes')`, [owner.tenant, endpoint.id]);
    assert.equal(await work(), 1);
    const rows = await messages(endpoint.id);
    assert.deepEqual(rows.map((m) => [m.type, m.status, m.attempts, m.last_error]).sort(),
      [['alert.created.v1', 'sent', 2, null], ['webhook.test.v1', 'failed', 1, 'interrupted']]);
    assert.deepEqual(receiver.calls.map((c) => JSON.parse(c.body).type), ['alert.created.v1']);
  });

  test('a message we cannot sign is our fault: nothing is sent, nothing counts against the address, nobody is emailed', async () => {
    const { endpoint } = await added();
    await db.query(`UPDATE farm.webhook_endpoint SET secret_sealed = 'v1.AAAA.AAAA.AAAA' WHERE id = $1`, [endpoint.id]);
    for (let i = 0; i < 4; i++) await addAlert({ title: `Alert ${i}` });
    await handOver();
    assert.equal(await work(), 0, 'no try is made');
    const rows = await messages(endpoint.id);
    assert.deepEqual(rows.map((m) => [m.status, m.attempts, m.last_error]), Array(4).fill(['waiting', 0, 'secret_unreadable']));
    assert.deepEqual(await endpointRow(endpoint.id), { status: 'on', off_reason: null, given_up: 0 });
    assert.equal((await one('SELECT count(*)::int AS n FROM email.outbox')).n, 0);
    assert.equal((await one('SELECT count(*)::int AS n FROM farm.webhook_try')).n, 0, 'no try taken from the allowance');
    // They wait a while before being looked at again.
    assert.equal(await work(), 0);
    // The test button says so too, and is not counted either.
    const r = await owner.post(`/farm/webhooks/${endpoint.id}/test`);
    assert.deepEqual([r.status, r.data.delivered, r.data.error], [200, false, 'secret_unreadable']);
    assert.equal((await endpointRow(endpoint.id)).given_up, 0);
    assert.deepEqual(receiver.calls, []);
  });

  test('a message waiting longer than two days is not sent', async () => {
    const { endpoint } = await added();
    await addAlert(); await handOver();
    await db.query(`UPDATE farm.webhook_message SET created_at = now() - interval '49 hours' WHERE endpoint_id = $1`, [endpoint.id]);
    assert.equal(await work(), 0);
    const [m] = await messages(endpoint.id);
    assert.deepEqual([m.status, m.last_error], ['failed', 'expired']);
    assert.equal((await endpointRow(endpoint.id)).given_up, 0, 'an expired message does not count against the address');
    assert.deepEqual(receiver.calls, []);
  });
});

describe('the test button and the log', () => {
  test('sends one signed test message now and records it', async () => {
    const { endpoint, secret } = await added();
    const r = await owner.post(`/farm/webhooks/${endpoint.id}/test`);
    assert.deepEqual([r.status, r.data], [200, { delivered: true, status: 200, error: null }]);
    const [c] = receiver.calls;
    assert.ok(verify({ secret, timestamp: c.headers['x-reportfarm-timestamp'], signature: c.headers['x-reportfarm-signature'], body: c.body }));
    assert.equal(JSON.parse(c.body).type, 'webhook.test.v1');
    const log = await owner.get(`/farm/webhooks/${endpoint.id}/messages`);
    assert.deepEqual(log.data.messages.map((m) => [m.type, m.status, m.attempts, m.last_status]), [['webhook.test.v1', 'sent', 1, 200]]);
    assert.ok(!log.text.includes(secret.slice(6)));
  });

  test('a delivered test shows the address works: the count of messages given up starts again', async () => {
    const { endpoint } = await added();
    await db.query('UPDATE farm.webhook_endpoint SET given_up = 2 WHERE id = $1', [endpoint.id]);
    assert.equal((await owner.post(`/farm/webhooks/${endpoint.id}/test`)).data.delivered, true);
    assert.equal((await endpointRow(endpoint.id)).given_up, 0);
  });

  test('a failed test says why, is not retried and does not count against the address', async () => {
    const { endpoint } = await added('https://hooks.acme.test/silent');
    const r = await owner.post(`/farm/webhooks/${endpoint.id}/test`);
    assert.equal(r.status, 200);
    assert.equal(r.data.delivered, false);
    assert.equal(r.data.error, 'timeout');
    assert.equal(await work(), 0);
    assert.equal((await endpointRow(endpoint.id)).given_up, 0);
  });

  test('at most sixty tries a minute per account, tests included', async () => {
    const { endpoint } = await added();
    await db.query(`INSERT INTO farm.webhook_try (tenant_id) SELECT $1 FROM generate_series(1, 60)`, [owner.tenant]);
    const r = await owner.post(`/farm/webhooks/${endpoint.id}/test`);
    assert.deepEqual([r.status, r.json.error], [429, 'too_many_messages']);
    await addAlert(); await handOver();
    assert.equal(await work(), 0, 'the worker waits too');
    assert.deepEqual(receiver.calls, []);
    // Another account is not held up by this one.
    const { data } = await add(rival, URL_B);
    assert.equal((await rival.post(`/farm/webhooks/${data.endpoint.id}/test`)).data.delivered, true);
  });

  test('removing an address and adding it again does not give a fresh minute', async () => {
    const { endpoint } = await added();
    for (let i = 0; i < 3; i++) assert.equal((await owner.post(`/farm/webhooks/${endpoint.id}/test`)).status, 200);
    await db.query(`INSERT INTO farm.webhook_try (tenant_id) SELECT $1 FROM generate_series(1, $2::int)`, [owner.tenant, LIMITS.perMinute - 3]);
    assert.equal((await owner.post(`/farm/webhooks/${endpoint.id}/test`)).status, 429);
    assert.equal((await owner.del(`/farm/webhooks/${endpoint.id}`)).status, 200);
    const { endpoint: again } = await added();
    const r = await owner.post(`/farm/webhooks/${again.id}/test`);
    assert.deepEqual([r.status, r.json?.error], [429, 'too_many_messages']);
    assert.equal(receiver.calls.length, 3);
  });

  test('test buttons pressed at the same moment cannot pass the cap together', async () => {
    const ids = [];
    for (let i = 1; i <= 5; i++) ids.push((await added(`https://h${i}.acme.test/in`)).endpoint.id);
    await db.query(`INSERT INTO farm.webhook_try (tenant_id) SELECT $1 FROM generate_series(1, $2::int)`, [owner.tenant, LIMITS.perMinute - 1]);
    const all5 = await Promise.all(ids.map((id) => owner.post(`/farm/webhooks/${id}/test`)));
    assert.deepEqual(all5.map((r) => r.status).sort(), [200, 429, 429, 429, 429]);
    assert.equal(receiver.calls.length, 1);
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.webhook_try WHERE tenant_id = $1 AND at > now() - interval '1 minute'`, [owner.tenant])).n, LIMITS.perMinute);
  });
});

describe('one customer cannot hold up the others', () => {
  test('a receiver that never answers holds two tries at most; another customer\'s message goes at once; a run stops starting tries in time', async () => {
    const { endpoint: slow } = await added('https://slow.acme.test/silent');
    const { data } = await add(rival, URL_B);
    const queue = (tenant, endpoint, n) => db.query(
      `INSERT INTO farm.webhook_message (tenant_id, endpoint_id, type, body) SELECT $1, $2, 'alert.created.v1', '{}' FROM generate_series(1, $3::int)`, [tenant, endpoint, n]);
    await queue(owner.tenant, slow.id, 12);
    await queue(rival.tenant, data.endpoint.id, 1);
    const t0 = Date.now();
    // Each try gives up after 1 s here; a run starts no new try after 1.5 s.
    const n = await runWith({ timeoutMs: 1000, runMs: 1500 });
    const theirs = receiver.calls.find((c) => c.headers.host.startsWith('other.acme.test'));
    assert.ok(theirs, 'the other customer\'s message went');
    assert.ok(theirs.at - t0 < 900, `it went before the slow one's first try ended (${theirs.at - t0} ms)`);
    assert.ok(receiver.mostSilent <= 2, `at most two tries at once for one customer (${receiver.mostSilent})`);
    assert.equal(n, 5, 'one for them, two rounds of two for the slow one');
    const left = await all(`SELECT status, attempts, count(*)::int AS n FROM farm.webhook_message WHERE endpoint_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`, [slow.id]);
    assert.deepEqual(left, [{ status: 'waiting', attempts: 0, n: 8 }, { status: 'waiting', attempts: 1, n: 4 }], 'what was not started waits untouched');
  });
});
