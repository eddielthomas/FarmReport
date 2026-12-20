// The older RWR parts answer only to the roles that use them, and only within the
// caller's own customer: the reports engine, map layers, team rosters, the people
// directory, and the live chat and field rooms (docs/core/inherited-routes.md).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';

// Uploaded layer files go to a temporary folder, never into the repository.
const UPLOADS = await mkdtemp(join(tmpdir(), 'rf-gis-'));
process.env.GIS_UPLOAD_DIR = UPLOADS;
// Live connections recheck their account every half second here, not every minute.
process.env.SOCKET_RECHECK_MS = '500';
const H = await import('./harness.mjs');
const { start, stop, login, raw, PORT, passToken } = H;
const { io: connect } = await import('socket.io-client');

const ORIGIN = `http://127.0.0.1:${PORT}`;
let staff, owner, manager, viewer, ops, analyst, sales, customer, grower, tech, limited, rivalOps, rivalOwner, pass;
const ids = {};
const one = async (sql, params) => (await H.db.query(sql, params)).rows[0];

before(async () => {
  await start();
  pass = await passToken();
  [staff, owner, manager, viewer, ops, analyst, sales, customer, grower, tech, limited, rivalOps, rivalOwner] = await Promise.all([
    login('admin', 'demo-buyer'), login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('ops', 'demo-buyer'), login('analyst', 'demo-buyer'), login('sales', 'demo-buyer'), login('customer', 'demo-buyer'),
    login('grower', 'demo-buyer'), login('field', 'demo-buyer'), login('ops-limited', 'demo-buyer'), login('ops', 'acme-produce'),
    login('owner', 'acme-produce')]);
  const t = owner.tenant;
  const supplier = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Limited supplier') RETURNING id`, [t]);
  await H.db.query('UPDATE iam.user_profile SET supplier_id = $2 WHERE id = $1', [limited.id, supplier.id]);
  ids.report = (await one(`INSERT INTO reports.report (tenant_id, title, report_type) VALUES ($1, 'A only', 'sales') RETURNING id`, [t])).id;
  ids.layer = (await one(`INSERT INTO gis.layer (tenant_id, name, kind, source_format, status) VALUES ($1, 'A only', 'other', 'geojson', 'ready') RETURNING id`, [t])).id;
  // The customer-portal person is a contact of one lead; another lead is not theirs.
  ids.myLead = (await one(`INSERT INTO sales.lead (tenant_id, name) VALUES ($1, 'Mine') RETURNING id`, [t])).id;
  ids.otherLead = (await one(`INSERT INTO sales.lead (tenant_id, name) VALUES ($1, 'Not mine') RETURNING id`, [t])).id;
  const contact = await one(`INSERT INTO sales.contact (tenant_id, first_name, email) VALUES ($1, 'Demo', 'Customer@demo-buyer.demo') RETURNING id`, [t]);
  await H.db.query(`INSERT INTO sales.contact_lead (tenant_id, contact_id, lead_id) VALUES ($1, $2, $3)`, [t, contact.id, ids.myLead]);
  const layerOn = async (lead, name) => (await one(
    `INSERT INTO gis.layer (tenant_id, lead_id, name, kind, source_format, status) VALUES ($1, $2, $3, 'other', 'geojson', 'ready') RETURNING id`, [t, lead, name])).id;
  ids.myLayer = await layerOn(ids.myLead, 'My lead');
  ids.otherLayer = await layerOn(ids.otherLead, 'Not my lead');
  ids.team = (await one(`INSERT INTO iam.team (tenant_id, slug, name) VALUES ($1, 'a-only', 'A only') RETURNING id`, [t])).id;
  await H.db.query(`INSERT INTO iam.team_member (tenant_id, team_id, user_id) VALUES ($1, $2, $3)`, [t, ids.team, ops.id]);
});
after(async () => { await stop(); await rm(UPLOADS, { recursive: true, force: true }); });

// method, path, the people it is for, who must be refused with 403, and what the people
// it is for get (a layer with no stored file has nothing to download: 404 past the gate).
const ROUTES = [
  ['GET', '/reports', () => [ops, analyst, sales, staff], () => [viewer, owner, manager, customer, grower]],
  ['GET', () => `/reports/${ids.report}`, () => [ops, analyst, sales, staff], () => [viewer, owner, manager, customer]],
  ['POST', '/reports/sales', () => [ops, analyst, sales], () => [viewer, owner, manager, customer, grower], 201],
  ['GET', '/gis/layers', () => [customer, grower, ops, sales, staff], () => [viewer, owner, manager, analyst]],
  ['GET', () => `/gis/layers/${ids.layer}`, () => [ops, sales, staff], () => [viewer, owner, manager, analyst]],
  ['GET', () => `/gis/layers/${ids.layer}/features`, () => [ops, sales, staff], () => [viewer, owner, manager, analyst]],
  ['GET', () => `/gis/layers/${ids.layer}/download`, () => [ops, sales, staff], () => [viewer, owner, manager, analyst], 404],
  ['GET', '/iam/teams', () => [ops, staff], () => [viewer, owner, manager]],
  ['GET', () => `/iam/teams/${ids.team}/members`, () => [ops, staff], () => [viewer, owner, manager, sales, customer]],
  ['GET', '/tenants/me/users', () => [owner, manager, ops, sales, staff], () => [viewer, analyst, customer]],
];
const pathOf = (p) => (typeof p === 'function' ? p() : p);

describe('each route answers only to the roles that use it', () => {
  for (const [method, p, allowed, refused, okStatus = 200] of ROUTES) {
    const label = typeof p === 'string' ? p : String(p).replace(/^\(\) => `|`$/g, '').replace(/\$\{ids\.(\w+)\}/g, ':$1');
    test(`${method} ${label}`, async () => {
      const path = pathOf(p);
      assert.equal((await raw(method, path, { pass })).status, 401, 'anonymous');
      for (const who of refused()) {
        const r = await raw(method, path, { token: who.token, pass });
        assert.equal(r.status, 403, `refused ${who.id}: ${r.text.slice(0, 200)}`);
      }
      for (const who of allowed()) {
        const r = await raw(method, path, { token: who.token, pass });
        assert.equal(r.status, okStatus, `allowed ${who.id}: ${r.text.slice(0, 200)}`);
      }
    });
  }
});

describe('another customer never sees this one\'s records', () => {
  test('by id: 404, even with the right role', async () => {
    assert.equal((await rivalOps.get(`/reports/${ids.report}`)).status, 404);
    assert.equal((await rivalOps.get(`/iam/teams/${ids.team}/members`)).status, 404);
    const customerB = await login('customer', 'acme-produce');
    for (const sub of ['', '/features', '/download']) assert.equal((await customerB.get(`/gis/layers/${ids.layer}${sub}`)).status, 404, sub);
    assert.equal((await rivalOps.patch(`/gis/layers/${ids.layer}`, { name: 'taken' })).status, 404);
    assert.equal((await rivalOps.del(`/gis/layers/${ids.layer}`)).status, 404);
    assert.equal((await one('SELECT name FROM gis.layer WHERE id = $1', [ids.layer])).name, 'A only');
  });
  test('lists hold only their own', async () => {
    assert.ok(!(await rivalOps.get('/reports')).data.some((r) => r.id === ids.report));
    assert.ok(!(await rivalOps.get('/iam/teams')).data.some((r) => r.id === ids.team));
    const people = (await rivalOwner.get('/tenants/me/users')).data.map((u) => u.id);
    assert.ok(people.length > 0 && !people.includes(owner.id) && !people.includes(viewer.id));
  });
  test('a token for one customer cannot pick another by header', async () => {
    for (const path of ['/reports', '/gis/layers', '/iam/teams', '/tenants/me/users']) {
      const r = await raw('GET', path, { token: rivalOps.token, tenant: ops.tenant, pass });
      assert.equal(r.status, 403, `${path}: ${r.text.slice(0, 200)}`);
      assert.equal(r.json.error, 'tenant_mismatch', path);
    }
  });
  test('an id that is not an id is 404, not a database error', async () => {
    const bad = '-'.repeat(36);
    for (const path of [`/reports/${bad}`, `/gis/layers/${bad}`, `/gis/layers/${bad}/features`, `/gis/layers/${bad}/download`, `/iam/teams/${bad}/members`]) {
      const r = await ops.get(path);
      assert.equal(r.status, 404, `${path}: ${r.text.slice(0, 200)}`);
    }
    assert.equal((await staff.del(`/iam/teams/${ids.team}/members/${bad}`)).status, 404);
    assert.equal((await staff.get(`/tenants/${bad}`)).status, 404);
  });
});

describe('someone limited to one supplier is refused what reads the whole account', () => {
  for (const [method, path] of [['GET', '/reports'], ['POST', '/reports/sales'], ['GET', '/gis/layers'], ['GET', '/iam/teams'],
    ['GET', () => `/gis/layers/${ids.layer}/download`], ['DELETE', () => `/gis/layers/${ids.layer}`]]) {
    test(`${method} ${typeof path === 'string' ? path : '/gis/layers/:id…'}`, async () => {
      const r = await raw(method, pathOf(path), { token: limited.token, pass, body: method === 'POST' ? {} : undefined });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error, 'whole_account_only');
    });
  }
});

describe('the customer portal reads only the map layers of its own leads, and changes none', () => {
  test('a portal person sees their own lead\'s layer, not another lead\'s or the account\'s', async () => {
    for (const who of [customer, grower]) {
      const listed = (await who.get('/gis/layers')).data.map((l) => l.id);
      assert.ok(!listed.includes(ids.otherLayer) && !listed.includes(ids.layer), `${who.id} sees only their own`);
      const byLead = await who.get(`/gis/layers?lead_id=${ids.otherLead}`);
      assert.equal(byLead.status, 200);
      assert.deepEqual(byLead.data, []);
      for (const sub of ['', '/features', '/download']) {
        assert.equal((await who.get(`/gis/layers/${ids.otherLayer}${sub}`)).status, 404, `other lead ${sub}`);
      }
    }
    // The demo customer is a contact of ids.myLead (by email).
    const mine = (await customer.get('/gis/layers')).data.map((l) => l.id);
    assert.ok(mine.includes(ids.myLayer), 'their own lead\'s layer');
    assert.equal((await customer.get(`/gis/layers/${ids.myLayer}`)).status, 200);
    assert.equal((await customer.get(`/gis/layers/${ids.myLayer}/features`)).status, 200);
    // Staff who may write see the whole account.
    const all = (await ops.get('/gis/layers')).data.map((l) => l.id);
    for (const id of [ids.layer, ids.myLayer, ids.otherLayer]) assert.ok(all.includes(id));
  });
  test('a portal person cannot rename, delete or upload, not even on their own lead', async () => {
    for (const who of [customer, grower]) {
      for (const id of [ids.myLayer, ids.otherLayer]) {
        assert.equal((await who.patch(`/gis/layers/${id}`, { name: 'taken' })).status, 403);
        assert.equal((await who.del(`/gis/layers/${id}`)).status, 403);
      }
    }
    const names = (await H.db.query('SELECT name FROM gis.layer WHERE id = ANY($1::uuid[]) ORDER BY name', [[ids.myLayer, ids.otherLayer]])).rows.map((r) => r.name);
    assert.deepEqual(names, ['My lead', 'Not my lead']);
  });
});

describe('changes', () => {
  test('a viewer cannot make a report; operations can', async () => {
    const before = (await one('SELECT count(*)::int AS n FROM reports.report')).n;
    assert.equal((await viewer.post('/reports/sales', {})).status, 403);
    assert.equal((await owner.post('/reports/exec', {})).status, 403);
    assert.equal((await one('SELECT count(*)::int AS n FROM reports.report')).n, before);
    const made = await ops.post('/reports/investigation', {});
    assert.equal(made.status, 201, made.text);
    assert.equal(made.data.tenant_id, ops.tenant);
  });
  test('report dates that are not dates are refused', async () => {
    for (const body of [{ from: 'yesterday' }, { to: 5 }, { from: '2026-03-01', to: '2026-02-01' }, { title: { x: 1 } }]) {
      const r = await ops.post('/reports/sales', body);
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });
  const upload = (who, fields = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ name: 'Pipes', kind: 'other', ...fields })) fd.append(k, v);
    fd.append('file', new Blob([JSON.stringify({ type: 'Point', coordinates: [-93.6, 42.0] })], { type: 'application/geo+json' }), 'p.geojson');
    return fetch(`${ORIGIN}/api/v1/gis/layers`, { method: 'POST', body: fd, headers: { authorization: `Bearer ${who.token}`, 'x-access-pass': pass } });
  };
  test('only sales, operations and staff upload, change or delete a map layer', async () => {
    const before = (await one('SELECT count(*)::int AS n FROM gis.layer')).n;
    for (const who of [viewer, owner, manager, customer, grower]) {
      assert.equal((await upload(who)).status, 403, who.id);
      assert.equal((await who.patch(`/gis/layers/${ids.layer}`, { name: 'x' })).status, 403);
      assert.equal((await who.del(`/gis/layers/${ids.layer}`)).status, 403);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM gis.layer')).n, before);
    const made = await upload(ops);
    const body = await made.json();
    assert.equal(made.status, 201, JSON.stringify(body));
    const id = body.data.id;
    assert.equal((await sales.patch(`/gis/layers/${id}`, { name: 'Renamed' })).status, 200);
    assert.equal((await ops.del(`/gis/layers/${id}`)).status, 200);
  });
  test('a layer tied to another customer\'s lead, or to nonsense, is refused', async () => {
    const theirLead = await one(`INSERT INTO sales.lead (tenant_id, name) VALUES ($1, 'B') RETURNING id`, [rivalOps.tenant]);
    assert.equal((await upload(ops, { lead_id: theirLead.id })).status, 400);
    assert.equal((await upload(ops, { lead_id: 'not-an-id' })).status, 400);
    assert.equal((await customer.get('/gis/layers?lead_id=nonsense')).status, 400);
  });
  test('team members: only staff add, and nonsense is refused', async () => {
    assert.equal((await ops.post(`/iam/teams/${ids.team}/members`, { user_id: viewer.id })).status, 403);
    assert.equal((await staff.post(`/iam/teams/${ids.team}/members`, { user_id: 'nope' })).status, 400);
    assert.equal((await staff.post(`/iam/teams/${ids.team}/members`, { user_id: viewer.id, role: 'boss' })).status, 400);
    assert.equal((await staff.post(`/iam/teams/${ids.team}/members`, { user_id: rivalOps.id })).status, 404);
    assert.equal((await staff.post(`/iam/teams/${ids.team}/members`, { user_id: viewer.id, role: 'lead' })).status, 201);
  });
});

// ---- live rooms ------------------------------------------------------------------
const open = (who, extra = {}) => new Promise((resolve, reject) => {
  const s = connect(ORIGIN, { auth: { token: who?.token, ...extra }, transports: ['websocket'], reconnection: false, timeout: 10_000 });
  s.once('connect', () => resolve(s));
  s.once('connect_error', (e) => { s.close(); reject(e); });
});
const heard = (s, type, ms = 2500) => new Promise((resolve) => {
  const t = setTimeout(() => { s.off(type, on); resolve(null); }, ms);
  function on(env) { clearTimeout(t); s.off(type, on); resolve(env); }
  s.on(type, on);
});

describe('live chat and field rooms check who may listen', () => {
  test('an anonymous connection is refused', async () => {
    await assert.rejects(open(null), /invalid_token/);
  });
  test('a person cannot connect into another customer', async () => {
    await assert.rejects(open(rivalOps, { tenant_id: ops.tenant }), /tenant_mismatch/);
  });
  test('news of a new conversation, with its subject, reaches only chat administrators', async () => {
    const socks = await Promise.all([staff, viewer, owner, sales, customer, limited, rivalOps].map((w) => open(w)));
    try {
      const [aS, vS, oS, sS, cS, lS, rS] = socks;
      const waits = socks.map((s) => heard(s, 'chat.conversation.created'));
      const made = await staff.post('/chat/conversations', { scope_kind: 'team', scope_id: randomUUID(), subject: 'Internal: room check' });
      assert.equal(made.status, 201, made.text);
      const [a, v, o, s, c, l, r] = await Promise.all(waits);
      assert.equal(a?.payload?.subject, 'Internal: room check', 'staff (chat administrators) hear it');
      // Not members, so REST would not show them this conversation either.
      assert.equal(s, null, 'sales'); assert.equal(c, null, 'the customer portal');
      assert.equal(v, null, 'viewer'); assert.equal(o, null, 'owner'); assert.equal(l, null, 'limited'); assert.equal(r, null, 'other customer');
      void aS; void oS; void cS; void lS; void rS;
      // Joining a conversation room needs chat access too.
      const ack = await vS.timeout(5000).emitWithAck('chat:join', { conversation_id: made.data.id });
      assert.deepEqual(ack, { ok: false, error: 'not_allowed' });
      const ok = await sS.timeout(5000).emitWithAck('chat:join', { conversation_id: made.data.id });
      assert.equal(ok.ok, false, 'sales is not a member of this conversation');
      assert.equal(ok.error, 'not_a_conversation_member');
    } finally { for (const s of socks) s.close(); }
  });
  test('a technician\'s position reaches operations, not viewers or customers', async () => {
    const socks = await Promise.all([ops, viewer, customer, rivalOps].map((w) => open(w)));
    try {
      const waits = socks.map((s) => heard(s, 'field.tech.moved'));
      const moved = await tech.post('/field/location', { lat: 42.0, lon: -93.6 });
      assert.ok([200, 201].includes(moved.status), moved.text);
      const [o, v, c, r] = await Promise.all(waits);
      assert.ok(o, 'operations hears it');
      assert.equal(v, null, 'viewer'); assert.equal(c, null, 'customer portal'); assert.equal(r, null, 'other customer');
    } finally { for (const s of socks) s.close(); }
  });
});

// ---- suspending a customer (the tenant admin page) ----------------------------------
// The page uses POST /farm/customers/:id/suspend and /reactivate. PUT /tenants/:id no
// longer suspends or reactivates: doing so left a closed account half-revived.
describe('suspending and reactivating a customer', () => {
  const dueForErasure = async (id) => (await H.db.query(
    `SELECT 1 FROM iam.tenant WHERE id = $1 AND status = 'suspended' AND deleted_at < now() - make_interval(days => 30)
        AND slug NOT LIKE 'erased-%'`, [id])).rows.length > 0;
  const newCustomer = async (slug) => {
    const r = await staff.post('/tenants', { slug, display_name: `Test ${slug}` });
    assert.equal(r.status, 201, r.text);
    return r.data.id;
  };

  test('PUT /tenants/:id refuses suspending, reactivating and nonsense; only staff may call it', async () => {
    const id = await newCustomer(`ir-put-${Date.now()}`);
    assert.equal((await staff.put(`/tenants/${id}`, { status: 'suspended', reason: 'late payment' })).json.error, 'use_customers_suspend');
    assert.equal((await staff.put(`/tenants/${id}`, { status: 'banana' })).status, 400);
    assert.equal((await staff.put(`/tenants/${id}`, { status: { x: 1 } })).status, 400);
    assert.equal((await staff.put(`/tenants/${id}`, { display_name: 'x'.repeat(201) })).status, 400);
    assert.equal((await staff.put(`/tenants/${id}`, { notes: 'x' })).json.error, 'no_fields_to_update');
    for (const who of [owner, viewer, ops]) assert.equal((await who.put(`/tenants/${id}`, { display_name: 'Mine now' })).status, 403);
    const renamed = await staff.put(`/tenants/${id}`, { display_name: 'Renamed customer' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(renamed.data.display_name, 'Renamed customer');
    // Their own account: refused both ways.
    assert.equal((await staff.put(`/tenants/${staff.tenant}`, { status: 'suspended', reason: 'oops' })).status, 400);
    const own = await staff.post(`/farm/customers/${staff.tenant}/suspend`, { reason: 'oops, my own' });
    assert.equal(own.status, 409, own.text);
    assert.equal(own.json.error, 'your_own_account');
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [staff.tenant])).status, 'active');
  });

  test('suspend needs a reason, records it, and reactivating closes the record', async () => {
    const id = await newCustomer(`ir-sus-${Date.now()}`);
    assert.equal((await staff.post(`/farm/customers/${id}/suspend`, {})).status, 400);
    assert.equal((await owner.post(`/farm/customers/${id}/suspend`, { reason: 'Invoice unpaid' })).status, 403);
    const s = await staff.post(`/farm/customers/${id}/suspend`, { reason: 'Invoice unpaid' });
    assert.equal(s.status, 200, s.text);
    const row = await one('SELECT reason, ended_at FROM iam.tenant_suspension WHERE tenant_id = $1', [id]);
    assert.deepEqual([row.reason, row.ended_at], ['Invoice unpaid', null]);
    assert.equal((await staff.put(`/tenants/${id}`, { status: 'active' })).json.error, 'use_customers_reactivate');
    assert.equal((await staff.post(`/farm/customers/${id}/reactivate`, {})).status, 200);
    assert.ok((await one('SELECT ended_at FROM iam.tenant_suspension WHERE tenant_id = $1', [id])).ended_at);
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [id])).status, 'active');
  });

  test('a closed account reactivated and then suspended again is not due for erasure', async () => {
    const id = await newCustomer(`ir-closed-${Date.now()}`);
    // As close-account.mjs leaves it, 40 days ago.
    await H.db.query(`UPDATE iam.tenant SET status = 'suspended', deleted_at = now() - interval '40 days' WHERE id = $1`, [id]);
    assert.equal(await dueForErasure(id), true, 'closed and past its grace period');
    assert.equal((await staff.put(`/tenants/${id}`, { status: 'active' })).status, 400, 'not through PUT');
    assert.equal((await staff.post(`/farm/customers/${id}/reactivate`, {})).status, 200);
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [id])).deleted_at, null);
    assert.equal((await staff.post(`/farm/customers/${id}/suspend`, { reason: 'late payment, temporary' })).status, 200);
    assert.equal(await dueForErasure(id), false);
  });

  test('a suspended customer\'s open live connections are closed', async () => {
    const slug = `ir-live-${Date.now()}`;
    const id = await newCustomer(slug);
    const s = await open(await login('ops', slug));
    try {
      const gone = new Promise((resolve) => s.once('disconnect', () => resolve(true)));
      assert.equal((await staff.post(`/farm/customers/${id}/suspend`, { reason: 'Invoice unpaid' })).status, 200);
      assert.equal(await Promise.race([gone, new Promise((r) => setTimeout(() => r(false), 5000))]), true, 'disconnected');
    } finally { s.close(); }
  });
});
