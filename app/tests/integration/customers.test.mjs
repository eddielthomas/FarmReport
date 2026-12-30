// The staff Customers page: who may use it, what the list says, opening an account the
// way scripts/grant-access.mjs does, and suspending and reactivating one.
// Keycloak is a stand-in (tests/fixtures/fake-keycloak.mjs). Nothing uses the network.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, fakePort, PORT } = harness;
const KC_PORT = fakePort(1);
// Set before start(): the API process is started with the same settings.
Object.assign(process.env, {
  OIDC_ISSUER_URL: `http://127.0.0.1:${KC_PORT}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN: 'http://localhost:5275',
});
const { TEAM_ROLES } = await import('../../api/v1/iam/team.mjs');
const feature = (await import('../../api/v1/farm/features/customers/feature.mjs')).default;

const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;
const one = async (sql, p) => (await all(sql, p))[0];
const API = `http://127.0.0.1:${PORT}/api/v1`;

// A browser: keeps cookies, does not follow redirects on its own (as in sign-in.test.mjs).
class Browser {
  jar = new Map();
  async get(path) {
    const r = await fetch(API + path, { redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-report-farm': '1' } });
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      if (/max-age=0/i.test(c)) this.jar.delete(pair.slice(0, i)); else this.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* a redirect */ }
    return { status: r.status, location: r.headers.get('location'), json, data: json?.data };
  }
  // All the way through Keycloak. → where the app sent the person
  async signIn(user) {
    const ok = await kc.approve((await this.get('/auth/oidc/login')).location, user);
    return (await this.get(`/auth/oidc/callback?code=${ok.code}&state=${ok.state}`)).location;
  }
}

let kc; let staff; let owner; let manager; let viewer; let rival;
let demo; let acme;   // account ids
let n = 0;
const form = (change = {}) => { n += 1; return { name: `Green Acres ${n}`, slug: `green-acres-${n}`, plan: 'starter', owner_name: 'Olive Owner', owner_email: `olive${n}@example.com`, ...change }; };
// Opens an account and returns what the page is told, with the form that made it.
async function opened(change) {
  const f = form(change);
  const r = await staff.post('/farm/customers', f);
  assert.equal(r.status, 201, r.text);
  return { ...r.data, form: f };
}
const listing = async () => { const r = await staff.get('/farm/customers'); assert.equal(r.status, 200, r.text); return r.data; };
const listed = async (id) => (await listing()).accounts.find((a) => a.id === id);
const kcUser = (email) => [...kc.users.values()].find((u) => u.email === email);
const signedIn = async (email) => { const b = new Browser(); assert.equal(await b.signIn(kcUser(email)), '/login.html'); return b; };
const suspend = (id, reason = 'Invoice 12 unpaid') => staff.post(`/farm/customers/${id}/suspend`, { reason });
const reactivate = (id) => staff.post(`/farm/customers/${id}/reactivate`, {});
const resend = (id) => staff.post(`/farm/customers/${id}/setup-email`, {});
const refused = (r, status, error) => assert.deepEqual([r.status, r.json?.error, r.data], [status, error, undefined], r.text);
// Everything a refused request must leave alone.
const world = async () => ({
  ...(await one(`SELECT (SELECT count(*)::int FROM iam.tenant) AS accounts, (SELECT count(*)::int FROM iam.tenant WHERE status <> 'active') AS not_active,
                        (SELECT count(*)::int FROM iam.user_profile) AS people, (SELECT count(*)::int FROM iam.tenant_suspension) AS suspensions,
                        (SELECT count(*)::int FROM farm.customers_setup) AS setups`)),
  sign_ins: kc.users.size, emails: kc.emails.length,
});
// The record is written just after the answer is sent, so wait a moment for it.
async function audited(account, action, tries = 40) {
  for (let i = 0; i < tries; i++) {
    const rows = await all(`SELECT actor_id, actor_email, resource, resource_id, payload FROM iam.audit_event WHERE tenant_id = $1 AND action = $2 ORDER BY created_at`, [account, action]);
    if (rows.length) return rows;
    await new Promise((r) => { setTimeout(r, 100); });
  }
  return [];
}

before(async () => {
  kc = await startFakeKeycloak(KC_PORT);
  await start();
  [staff, owner, manager, viewer, rival] = await Promise.all([login('admin', 'demo-buyer'), login('owner', 'demo-buyer'),
    login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  demo = staff.tenant; acme = rival.tenant;
});
// The stand-in is closed whatever else fails, or the run would never end.
after(async () => { try { await stop(); } finally { await kc?.close(); } });

describe('who may use it', () => {
  test('staff may; customers of any role, and people not signed in, may not, and nothing changes', async () => {
    const calls = [['get', '/farm/customers'], ['post', '/farm/customers', form()], ['post', `/farm/customers/${acme}/suspend`, { reason: 'Because I can' }],
      ['post', `/farm/customers/${demo}/suspend`, { reason: 'Because I can' }], ['post', `/farm/customers/${acme}/reactivate`, {}], ['post', `/farm/customers/${acme}/setup-email`, {}]];
    const was = await world();
    for (const [method, path, body] of calls) {
      for (const [who, name] of [[owner, 'owner'], [manager, 'manager'], [viewer, 'viewer'], [rival, 'another customer\'s owner']]) {
        const r = await who[method](path, body);
        assert.deepEqual([r.status, r.json.error, r.data], [403, 'operator_required', undefined], `${name} ${method} ${path}`);
      }
      assert.equal((await raw(method.toUpperCase(), path, { body })).status, 401, `signed out ${method} ${path}`);
    }
    assert.deepEqual(await world(), was);
    assert.equal((await staff.get('/farm/customers')).status, 200);
  });
  test('an account can be opened, suspended or reactivated; never deleted or rewritten', async () => {
    for (const method of ['put', 'del']) for (const path of ['/farm/customers', `/farm/customers/${acme}`, `/farm/customers/${acme}/suspend`]) {
      assert.equal((await staff[method](path, {})).status, 404, `${method} ${path}`);
    }
    assert.equal((await staff.get(`/farm/customers/${acme}`)).status, 404);
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [acme])).status, 'active');
  });
});

describe('the list', () => {
  test('a new account: its name, short name, plan and status, one person, no farms, nobody signed in yet', async () => {
    const a = await opened();
    const row = await listed(a.id);
    assert.deepEqual([row.name, row.slug, row.status, row.plan, row.people, row.farms, row.last_sign_in, row.suspended, row.yours, row.can_suspend, row.can_reactivate],
      [a.form.name, a.form.slug, 'active', { key: 'starter', name: 'Basic', draft: true }, 1, 0, null, null, false, true, false]);
    assert.ok(Math.abs(Date.now() - Date.parse(row.created_at)) < 60_000);
  });
  test('people and last sign-in are the customer\'s own: staff and removed people are not counted', async () => {
    const a = await opened();
    const add = async (email, roles, status = 'active') => (await one(
      `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status) VALUES ($1, $2, $2, $3, $4) RETURNING id`, [a.id, email, roles, status])).id;
    const helper = await add('helper@report.example', ['platform:admin']);
    await db.query(`UPDATE iam.user_profile SET last_login_at = now() WHERE id = $1`, [helper]);
    assert.deepEqual([(await listed(a.id)).people, (await listed(a.id)).last_sign_in], [1, null], 'one of us in the account is not their person, and our sign-in is not theirs');
    const second = await add('second@example.com', ['farm:view']);
    const gone = await add('gone@example.com', ['farm:view'], 'inactive');
    await db.query(`UPDATE iam.user_profile SET last_login_at = now() WHERE id = $1`, [gone]);
    assert.deepEqual([(await listed(a.id)).people, (await listed(a.id)).last_sign_in], [2, null], 'someone who was removed is not counted, nor their sign-in');
    await db.query(`UPDATE iam.user_profile SET last_login_at = '2026-12-10T08:00:00Z' WHERE id = $1`, [second]);
    assert.equal((await listed(a.id)).last_sign_in, '2026-12-10T08:00:00.000Z');
  });
  test('farms are counted per account', async () => {
    const a = await opened(); const b = await opened();
    await db.query(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'North'), ($1, 'South'), ($2, 'Other')`, [a.id, b.id]);
    assert.deepEqual([(await listed(a.id)).farms, (await listed(b.id)).farms], [2, 1]);
  });
  test('an account with no plan we know says so, and one that was removed is not listed', async () => {
    const old = (await one(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ('old-style', 'Old Style', 'mvp') RETURNING id`)).id;
    const removed = (await one(`INSERT INTO iam.tenant (slug, display_name, plan, deleted_at) VALUES ('long-gone', 'Long Gone', 'starter', now()) RETURNING id`)).id;
    const d = await listing();
    assert.equal(d.accounts.find((x) => x.id === old).plan, null);
    assert.equal(d.accounts.find((x) => x.id === removed), undefined);
    assert.equal((await suspend(removed)).status, 404, 'and cannot be acted on');
  });
  test('the staff member\'s own account is marked, the demo customers are on the buyer plan, and names are in order', async () => {
    const d = await listing();
    const mine = d.accounts.find((x) => x.id === demo); const theirs = d.accounts.find((x) => x.id === acme);
    assert.deepEqual([mine.slug, mine.yours, mine.can_suspend, mine.plan], ['demo-buyer', true, false, { key: 'buyer', name: 'Buyer portfolio', draft: true }]);
    assert.deepEqual([theirs.slug, theirs.yours, theirs.can_suspend], ['acme-produce', false, true]);
    const inOrder = await all(`SELECT id FROM iam.tenant WHERE deleted_at IS NULL ORDER BY lower(display_name), id`);
    assert.deepEqual(d.accounts.map((x) => x.id), inOrder.map((x) => x.id));
    assert.deepEqual([d.more, d.can_create], [false, true]);
  });
  test('the plans on offer are the versions a new customer would get: approved first, else the draft', async () => {
    assert.deepEqual((await listing()).plans.map((p) => [p.key, p.name, p.draft]),
      [['trial', 'Free trial', true], ['starter', 'Basic', true], ['growth', 'Pro', true], ['enterprise', 'Business', true], ['buyer', 'Buyer portfolio', true]]);
    try {
      await db.query(`UPDATE platform.plan_version SET status = 'approved' WHERE plan_key = 'growth' AND version = 1`);
      await db.query(`INSERT INTO platform.plan_version (plan_key, version, status, name, audience, price, limits, credits, sort)
                      SELECT plan_key, 2, 'draft', 'Pro, next year', audience, price, limits, credits, sort FROM platform.plan_version WHERE plan_key = 'growth' AND version = 1`);
      await db.query(`UPDATE platform.plan_version SET status = 'superseded' WHERE plan_key = 'enterprise'`);
      const d = await listing();
      assert.deepEqual(d.plans.map((p) => [p.key, p.name, p.draft]),
        [['trial', 'Free trial', true], ['starter', 'Basic', true], ['growth', 'Pro', false], ['buyer', 'Buyer portfolio', true]]);
      const a = await opened({ plan: 'growth' });
      assert.deepEqual((await listed(a.id)).plan, { key: 'growth', name: 'Pro', draft: false });
      refused(await staff.post('/farm/customers', form({ plan: 'enterprise' })), 400, 'unknown_plan');
    } finally {
      await db.query(`DELETE FROM platform.plan_version WHERE plan_key = 'growth' AND version = 2`);
      await db.query(`UPDATE platform.plan_version SET status = 'draft' WHERE plan_key IN ('growth', 'enterprise') AND version = 1`);
    }
  });
});

describe('opening an account', () => {
  test('makes the account on the chosen plan, its owner with the owner role, their sign-in, and sends the set-up email', async () => {
    const emails = kc.emails.length;
    const f = form({ name: '  Blue  Barn Farms ', slug: 'Blue-Barn', owner_name: 'Dana Lee', owner_email: ' Dana.Lee@Example.com ' });
    const r = await staff.post('/farm/customers', f);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.name, r.data.slug, r.data.plan, r.data.owner, r.data.setup],
      ['Blue Barn Farms', 'blue-barn', { key: 'starter', name: 'Basic', draft: true }, { name: 'Dana Lee', email: 'dana.lee@example.com' }, 'sent']);

    const t = await one(`SELECT id, slug, display_name, status, plan, platform.plan_for(id) AS version FROM iam.tenant WHERE slug = 'blue-barn'`);
    const draft = await one(`SELECT id FROM platform.plan_version WHERE plan_key = 'starter' AND status = 'draft'`);
    assert.deepEqual([t.id, t.display_name, t.status, t.plan, t.version], [r.data.id, 'Blue Barn Farms', 'active', 'starter', draft.id], 'the plan is set the way platform.plan_for reads it');
    assert.equal((await one('SELECT count(*)::int AS n FROM billing.subscription WHERE tenant_id = $1', [t.id])).n, 0);

    const who = kcUser('dana.lee@example.com');
    const people = await all(`SELECT email, display_name, roles, status, keycloak_user_id, invited_by, invited_at IS NOT NULL AS invited FROM iam.user_profile WHERE tenant_id = $1`, [t.id]);
    assert.deepEqual(people, [{ email: 'dana.lee@example.com', display_name: 'Dana Lee', roles: TEAM_ROLES.owner, status: 'active', keycloak_user_id: who.id, invited_by: staff.id, invited: true }]);
    assert.deepEqual(kc.emails.slice(emails), [{ to: 'dana.lee@example.com', actions: ['UPDATE_PASSWORD'] }]);

    const row = await listed(t.id);
    assert.deepEqual([row.setup.state, row.setup.name, row.setup.email], ['sent', 'Dana Lee', 'dana.lee@example.com']);
    assert.ok(Math.abs(Date.now() - Date.parse(row.setup.at)) < 60_000);

    const [rec, ...more] = await audited(t.id, 'customers.create');
    assert.deepEqual(more, []);
    assert.deepEqual([rec.actor_id, rec.actor_email, rec.resource, rec.resource_id], [staff.id, 'admin@demo-buyer.demo', 'iam.tenant', t.id]);
    assert.deepEqual([rec.payload.name, rec.payload.slug, rec.payload.plan, rec.payload.owner_email, rec.payload.setup], ['Blue Barn Farms', 'blue-barn', 'starter', 'dana.lee@example.com', 'sent']);

    // The owner follows the link, and is in: an owner of this account and no other.
    const b = await signedIn('dana.lee@example.com');
    const s = (await b.get('/auth/session')).data;
    assert.deepEqual([s.authenticated, s.user.tenant_slug, s.user.tenant_name, s.user.roles, s.accounts.map((x) => x.slug)],
      [true, 'blue-barn', 'Blue Barn Farms', TEAM_ROLES.owner, ['blue-barn']]);
    const team = await b.get('/team');
    assert.deepEqual([team.status, team.data.people.map((p) => [p.email, p.role])], [200, [['dana.lee@example.com', 'owner']]]);
    const after = await listed(t.id);
    assert.deepEqual([after.setup, after.last_sign_in !== null], [null, true], 'once they are in, the set-up email no longer matters');
  });
  test('an owner who already has a sign-in is added without another email', async () => {
    kc.addUser('known@example.com');
    const emails = kc.emails.length;
    const a = await opened({ owner_email: 'known@example.com' });
    assert.deepEqual([a.setup, kc.emails.length, (await listed(a.id)).setup], ['not_needed', emails, null]);
    refused(await resend(a.id), 409, 'already_set_up');
    assert.equal((await (await signedIn('known@example.com')).get('/team')).status, 200);
  });
  test('when the email cannot be sent the account still exists, the page is told, and it can be sent again', async () => {
    kc.mailWorks = false;
    try {
      const a = await opened();
      assert.equal(a.setup, 'not_sent');
      assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [a.id])).status, 'active');
      assert.deepEqual((await listed(a.id)).setup, { state: 'not_sent', name: 'Olive Owner', email: a.form.owner_email, at: null });
      assert.equal((await audited(a.id, 'customers.create'))[0].payload.setup, 'not_sent');

      refused(await resend(a.id), 502, 'email_not_sent');
      assert.equal((await listed(a.id)).setup.state, 'not_sent');
      assert.deepEqual(await audited(a.id, 'customers.setup_email', 5), [], 'nothing was sent, so nothing is recorded as sent');

      kc.mailWorks = true;
      const emails = kc.emails.length;
      const r = await resend(a.id);
      assert.deepEqual([r.status, r.data], [200, { id: a.id, setup: 'sent', to: a.form.owner_email }], r.text);
      assert.deepEqual(kc.emails.slice(emails), [{ to: a.form.owner_email, actions: ['UPDATE_PASSWORD'] }]);
      assert.equal((await listed(a.id)).setup.state, 'sent');
      const [rec] = await audited(a.id, 'customers.setup_email');
      assert.deepEqual([rec.actor_id, rec.payload.to], [staff.id, a.form.owner_email]);

      // Pressed again at once: it may still be on its way, so nothing more is sent.
      const sentSoFar = kc.emails.length;
      for (let i = 0; i < 3; i++) refused(await resend(a.id), 429, 'sent_recently');
      assert.equal(kc.emails.length, sentSoFar);
      assert.equal((await audited(a.id, 'customers.setup_email')).length, 1);
      await db.query(`UPDATE farm.customers_setup SET email_at = now() - interval '6 minutes' WHERE tenant_id = $1`, [a.id]);

      // A later failure does not unsay the email that did go out.
      kc.mailWorks = false;
      refused(await resend(a.id), 502, 'email_not_sent');
      assert.equal((await listed(a.id)).setup.state, 'sent');

      // Once they have chosen a password there is nothing to send.
      kc.mailWorks = true;
      await db.query(`UPDATE farm.customers_setup SET email_at = now() - interval '6 minutes' WHERE tenant_id = $1`, [a.id]);
      kcUser(a.form.owner_email).password = true;
      const sent = kc.emails.length;
      refused(await resend(a.id), 409, 'already_set_up');
      assert.deepEqual([kc.emails.length, (await listed(a.id)).setup], [sent, null]);
    } finally { kc.mailWorks = true; }
  });
  test('when Keycloak is down nothing is half-done, here or there', async () => {
    const was = await world();
    kc.down = true;
    try {
      refused(await staff.post('/farm/customers', form()), 502, 'sign_in_service_unavailable');
    } finally { kc.down = false; }
    assert.deepEqual(await world(), was);
  });
  test('when Keycloak fails after the account is made, the account stands and the email can be sent later', async () => {
    const a = await opened();
    await db.query(`UPDATE farm.customers_setup SET email_state = 'not_sent', email_at = NULL WHERE tenant_id = $1`, [a.id]);
    kc.down = true;
    try {
      refused(await resend(a.id), 502, 'sign_in_service_unavailable');
    } finally { kc.down = false; }
    assert.equal((await listed(a.id)).setup.state, 'not_sent');
    assert.equal((await resend(a.id)).status, 200);
  });
  test('a form that is wrong is refused, saying which part, and makes nothing', async () => {
    const was = await world();
    const bad = [
      [{ name: '' }, 'name_required'], [{ name: 'x'.repeat(121) }, 'name_too_long'],
      [{ slug: '' }, 'slug_required'], [{ slug: 'has spaces' }, 'slug_format'], [{ slug: 'ab' }, 'slug_format'], [{ slug: 'x'.repeat(41) }, 'slug_format'],
      [{ slug: '../etc' }, 'slug_format'], [{ slug: 'x\'; DROP TABLE iam.tenant; --' }, 'slug_format'], [{ slug: demo }, 'slug_format'], [{ slug: 'admin' }, 'slug_reserved'],
      [{ plan: '' }, 'plan_required'], [{ plan: 'platinum' }, 'unknown_plan'], [{ plan: '__proto__' }, 'unknown_plan'],
      [{ owner_name: ' ' }, 'owner_name_required'], [{ owner_name: 'x'.repeat(121) }, 'owner_name_too_long'],
      [{ owner_email: 'not-an-address' }, 'invalid_email'], [{ owner_email: '' }, 'invalid_email'],
      [{ owner_email: '<img/src=x/onerror=alert(1)>@evil.com' }, 'invalid_email'], [{ owner_email: '"x"@example.com' }, 'invalid_email'],
      [{ name: '=cmd|"/c calc"!A1' }, 'name_format'], [{ owner_name: '=cmd|"/c calc"!A1' }, 'owner_name_format'], [{ owner_name: '@Olive' }, 'owner_name_format'],
      [{ name: 5 }, 'invalid_body'], [{ owner_email: ['a@b.example'] }, 'invalid_body'],
      [{ status: 'suspended' }, 'unknown_field'], [{ roles: 'platform:admin' }, 'unknown_field'], [{ tenant_id: demo }, 'unknown_field'], [{ role: 'platform-admin' }, 'unknown_field'],
    ];
    for (const [change, error] of bad) refused(await staff.post('/farm/customers', form(change)), 400, error);
    for (const body of [[], 'name=Acme', 7, null]) refused(await staff.post('/farm/customers', body), 400, 'invalid_body');
    refused(await staff.post('/farm/customers'), 400, 'invalid_body');
    const broken = await fetch(`${API}/farm/customers`, { method: 'POST', body: '{"name": "Acme', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${staff.token}`, 'x-tenant-id': demo, 'x-access-pass': staff.pass, 'content-type': 'application/json' } });
    assert.deepEqual([broken.status, (await broken.json()).error], [400, 'invalid_body']);
    assert.deepEqual(await world(), was);
  });
  test('a short name already in use is refused, however it is written, before anything is made', async () => {
    const a = await opened();
    await db.query(`INSERT INTO iam.tenant_alias (alias, tenant_id, kind) VALUES ('former-name', $1, 'slug_legacy')`, [a.id]);
    const was = await world();
    for (const slug of ['demo-buyer', 'Demo-Buyer', ' acme-produce ', a.form.slug, 'former-name']) refused(await staff.post('/farm/customers', form({ slug })), 409, 'slug_taken');
    assert.deepEqual(await world(), was);
  });
  test('an older short name with capitals, or an old name with capitals, still counts as used', async () => {
    const t = (await one(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ('Mixed-Case', 'Mixed Case', 'starter') RETURNING id`)).id;
    await db.query(`INSERT INTO iam.tenant_alias (alias, tenant_id, kind) VALUES ('Old-Mixed', $1, 'slug_legacy')`, [t]);
    const was = await world();
    for (const slug of ['mixed-case', 'MIXED-CASE', 'old-mixed']) refused(await staff.post('/farm/customers', form({ slug })), 409, 'slug_taken');
    assert.deepEqual(await world(), was, 'and nothing was made, here or in Keycloak');
  });
  test('sending the same form twice opens one account and leaves it as it was', async () => {
    const f = form();
    assert.equal((await staff.post('/farm/customers', f)).status, 201);
    const was = await world();
    const first = await one(`SELECT t.id, t.display_name, t.plan, t.status, t.updated_at, u.id AS owner FROM iam.tenant t JOIN iam.user_profile u ON u.tenant_id = t.id WHERE t.slug = $1`, [f.slug]);
    refused(await staff.post('/farm/customers', { ...f, name: 'Somebody Else', owner_email: 'else@example.com', plan: 'buyer' }), 409, 'slug_taken');
    assert.deepEqual(await world(), was);
    assert.deepEqual(await one(`SELECT t.id, t.display_name, t.plan, t.status, t.updated_at, u.id AS owner FROM iam.tenant t JOIN iam.user_profile u ON u.tenant_id = t.id WHERE t.slug = $1`, [f.slug]), first);
  });
  test('two people opening the same short name at the same moment get one account between them', async () => {
    const slug = 'race-farm';
    const signIns = kc.users.size;
    const both = await Promise.all(['one', 'two', 'three'].map((x) => staff.post('/farm/customers', form({ slug, owner_email: `${x}@race.example` }))));
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409, 409]);
    const won = both.find((r) => r.status === 201).data;
    assert.deepEqual(await all(`SELECT t.id, u.email FROM iam.tenant t JOIN iam.user_profile u ON u.tenant_id = t.id WHERE t.slug = $1`, [slug]), [{ id: won.id, email: won.owner.email }]);
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.customers_setup WHERE tenant_id = $1`, [won.id])).n, 1);
    assert.equal(kc.users.size, signIns + 1, 'the losers made no sign-in in Keycloak');
    assert.deepEqual(await all(`SELECT id FROM iam.tenant WHERE slug = $1 OR status = 'provisioning'`, [slug]), [{ id: won.id }], 'and left no half-made account');
  });
  test('when Keycloak fails, the short name is given back and can be used straight away', async () => {
    const f = form();
    kc.down = true;
    try { refused(await staff.post('/farm/customers', f), 502, 'sign_in_service_unavailable'); } finally { kc.down = false; }
    assert.equal((await one(`SELECT count(*)::int AS n FROM iam.tenant WHERE slug = $1`, [f.slug])).n, 0);
    assert.equal((await staff.post('/farm/customers', f)).status, 201);
  });
  test('where sign-in is not set up, the page is told and no account is opened', async () => {
    // Asked of the module itself: the running API always has sign-in set up.
    const ask = async (method, path) => {
      let out;
      const res = { req: {}, writeHead(status) { out = { status }; }, end(text) { out.json = JSON.parse(text); } };
      await feature.routes.find((r) => r.method === method && r.path === path).handler(
        { tenant: { id: demo }, user: { sub: staff.id, tenant_id: demo, roles: ['platform:admin'] }, headers: {} }, res, {});
      return out;
    };
    const was = await world(); const issuer = process.env.OIDC_ISSUER_URL;
    process.env.OIDC_ISSUER_URL = '';
    try {
      const r = await ask('POST', '/farm/customers');
      assert.deepEqual([r.status, r.json.error], [503, 'sign_in_not_configured']);
      assert.equal((await ask('GET', '/farm/customers')).json.data.can_create, false);
    } finally { process.env.OIDC_ISSUER_URL = issuer; }
    assert.deepEqual(await world(), was);
  });
});

describe('suspending and reactivating', () => {
  test('suspending signs its people out at once and keeps them out; reactivating lets them sign in again', async () => {
    const a = await opened();
    const email = a.form.owner_email;
    const b = await signedIn(email); const second = await signedIn(email);
    assert.equal((await b.get('/team')).status, 200);
    const bystander = await signedIn((await opened()).form.owner_email);   // the owner of another account

    const r = await suspend(a.id, '  Invoice 12   unpaid ');
    assert.deepEqual([r.status, r.data], [200, { id: a.id, status: 'suspended', sessions_ended: 2 }], r.text);
    assert.equal((await b.get('/team')).status, 401, 'the very next request');
    assert.equal((await second.get('/farm/farms')).status, 401);
    assert.equal((await b.get('/auth/session')).data.authenticated, false);
    assert.equal(await new Browser().signIn(kcUser(email)), '/login.html?error=no_access', 'and they cannot sign in again');
    assert.equal((await bystander.get('/team')).status, 200, 'nobody else is touched');

    const row = await listed(a.id);
    assert.deepEqual([row.status, row.suspended.reason, row.can_suspend, row.can_reactivate], ['suspended', 'Invoice 12 unpaid', false, true]);
    assert.ok(Math.abs(Date.now() - Date.parse(row.suspended.at)) < 60_000);
    assert.deepEqual(await all(`SELECT reason, suspended_by, ended_at, ended_by FROM iam.tenant_suspension WHERE tenant_id = $1`, [a.id]),
      [{ reason: 'Invoice 12 unpaid', suspended_by: staff.id, ended_at: null, ended_by: null }]);
    assert.deepEqual(await all(`SELECT DISTINCT revoked_reason, id_token FROM iam.session WHERE tenant_id = $1`, [a.id]), [{ revoked_reason: 'account_suspended', id_token: null }]);
    const [rec, ...more] = await audited(a.id, 'customers.suspend');
    assert.deepEqual([more, rec.actor_id, rec.resource_id, rec.payload.reason, rec.payload.from, rec.payload.sessions_ended], [[], staff.id, a.id, 'Invoice 12 unpaid', 'active', 2]);

    const back = await reactivate(a.id);
    assert.deepEqual([back.status, back.data], [200, { id: a.id, status: 'active' }], back.text);
    assert.equal((await b.get('/team')).status, 401, 'the old sign-in stays ended');
    assert.equal((await (await signedIn(email)).get('/team')).status, 200, 'a new one works');
    const now = await listed(a.id);
    assert.deepEqual([now.status, now.suspended, now.can_suspend, now.can_reactivate], ['active', null, true, false]);
    const [closed] = await all(`SELECT ended_at IS NOT NULL AS ended, ended_by FROM iam.tenant_suspension WHERE tenant_id = $1`, [a.id]);
    assert.deepEqual(closed, { ended: true, ended_by: staff.id });
    const [undone] = await audited(a.id, 'customers.reactivate');
    assert.deepEqual([undone.actor_id, undone.resource_id], [staff.id, a.id]);
  });
  test('doing either twice changes nothing the second time', async () => {
    const a = await opened();
    assert.equal((await suspend(a.id)).status, 200);
    const was = await one(`SELECT updated_at FROM iam.tenant WHERE id = $1`, [a.id]);
    refused(await suspend(a.id, 'Some other reason'), 409, 'already_suspended');
    assert.deepEqual(await one(`SELECT updated_at FROM iam.tenant WHERE id = $1`, [a.id]), was);
    assert.deepEqual(await all(`SELECT reason FROM iam.tenant_suspension WHERE tenant_id = $1`, [a.id]), [{ reason: 'Invoice 12 unpaid' }]);
    assert.equal((await audited(a.id, 'customers.suspend')).length, 1);

    assert.equal((await reactivate(a.id)).status, 200);
    refused(await reactivate(a.id), 409, 'not_suspended');
    assert.equal((await one(`SELECT status FROM iam.tenant WHERE id = $1`, [a.id])).status, 'active');
    assert.equal((await audited(a.id, 'customers.reactivate')).length, 1);

    // A second suspension is a second entry in the history, not a change to the first.
    assert.equal((await suspend(a.id, 'Asked to pause')).status, 200);
    assert.deepEqual(await all(`SELECT reason, ended_at IS NULL AS open FROM iam.tenant_suspension WHERE tenant_id = $1 ORDER BY started_at`, [a.id]),
      [{ reason: 'Invoice 12 unpaid', open: false }, { reason: 'Asked to pause', open: true }]);
    assert.equal((await listed(a.id)).suspended.reason, 'Asked to pause');
  });
  test('staff cannot suspend the account they are in, by sign-in or by working in it', async () => {
    refused(await suspend(demo), 409, 'your_own_account');
    const inAcme = await raw('POST', `/farm/customers/${acme}/suspend`, { token: staff.token, tenant: acme, pass: staff.pass, body: { reason: 'Testing the lock' } });
    refused(inAcme, 409, 'your_own_account');
    assert.deepEqual(await all(`SELECT slug, status FROM iam.tenant WHERE id = ANY($1) ORDER BY slug`, [[demo, acme]]),
      [{ slug: 'acme-produce', status: 'active' }, { slug: 'demo-buyer', status: 'active' }]);
    assert.equal((await staff.get('/farm/customers')).status, 200, 'and still has the page');
  });
  test('an account that Report.Farm staff belong to is suspended only when staff say yes to locking them out too', async () => {
    const a = await opened();
    const b = await signedIn(a.form.owner_email);
    await db.query(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles) VALUES ($1, 'helper@report.example', 'Helper', '{platform:admin}')`, [a.id]);
    const row = await listed(a.id);
    assert.deepEqual([row.staff, row.people, row.can_suspend], [1, 1, true]);
    for (const confirm of [undefined, false]) {
      refused(await staff.post(`/farm/customers/${a.id}/suspend`, { reason: 'Invoice 12 unpaid', ...(confirm === undefined ? {} : { confirm_staff: confirm }) }), 409, 'holds_staff');
    }
    refused(await staff.post(`/farm/customers/${a.id}/suspend`, { reason: 'Invoice 12 unpaid', confirm_staff: 'yes' }), 400, 'invalid_body');
    assert.equal((await one(`SELECT status FROM iam.tenant WHERE id = $1`, [a.id])).status, 'active');
    assert.equal((await one(`SELECT count(*)::int AS n FROM iam.tenant_suspension WHERE tenant_id = $1`, [a.id])).n, 0);
    assert.equal((await b.get('/team')).status, 200, 'nobody was signed out');
    const r = await staff.post(`/farm/customers/${a.id}/suspend`, { reason: 'Invoice 12 unpaid', confirm_staff: true });
    assert.deepEqual([r.status, r.data?.status], [200, 'suspended'], r.text);
    assert.equal((await audited(a.id, 'customers.suspend'))[0].payload.staff_in_account, 1);
  });
  test('after reactivating, the very next request works even if the account was looked at while suspended',
    async () => {
      const a = await opened();
      assert.equal((await suspend(a.id)).status, 200);
      const looked = await raw('GET', '/farm/farms', { token: staff.token, tenant: a.id, pass: staff.pass });
      assert.equal(looked.status, 403);
      assert.equal((await reactivate(a.id)).status, 200);
      assert.equal((await (await signedIn(a.form.owner_email)).get('/team')).status, 200);
    });
  test('an account its owner closed is listed with its erase date, and reactivating it stops the erasing', async () => {
    const a = await opened();
    await one(`UPDATE iam.tenant SET status = 'suspended', deleted_at = now() - interval '2 days' WHERE id = $1 RETURNING id`, [a.id]);
    const row = (await listing()).accounts.find((x) => x.id === a.id);
    assert.ok(row?.closed, 'listed as closed');
    assert.equal(row.can_reactivate, true);
    assert.equal((await reactivate(a.id)).status, 200);
    const t = await one(`SELECT status, deleted_at FROM iam.tenant WHERE id = $1`, [a.id]);
    assert.deepEqual([t.status, t.deleted_at], ['active', null]);
    await one(`UPDATE iam.tenant SET slug = 'erased-' || replace(id::text, '-', ''), status = 'suspended', deleted_at = now() WHERE id = $1 RETURNING id`, [a.id]);
    assert.equal((await listing()).accounts.some((x) => x.id === a.id), false, 'an erased account is not listed');
  });
  test('a closed account says why it closed: by its owner, or because its paid plan lapsed', async () => {
    const why = async (id) => { const r = (await listing()).accounts.find((x) => x.id === id); return [r?.closed?.reason, r?.suspended?.reason]; };
    const owner = await opened();
    await one(`UPDATE iam.tenant SET status = 'suspended', deleted_at = now(), erase_grace_days = 30 WHERE id = $1 RETURNING id`, [owner.id]);
    await one(`INSERT INTO iam.audit_event (tenant_id, action, resource, resource_id, payload) VALUES ($1::uuid, 'account.close', 'iam.tenant', $1::text, '{}'::jsonb) RETURNING id`, [owner.id]);
    assert.deepEqual(await why(owner.id), ['owner', 'Closed by its owner']);
    const lapsed = await opened();
    await one(`UPDATE iam.tenant SET status = 'suspended', deleted_at = now(), erase_grace_days = 0 WHERE id = $1 RETURNING id`, [lapsed.id]);
    assert.deepEqual(await why(lapsed.id), ['lapsed', 'Closed: its paid plan lapsed']);
    // Closed before 672 recorded erase_grace_days: the close's audit event says why.
    const older = await opened();
    await one(`UPDATE iam.tenant SET status = 'suspended', deleted_at = now() - interval '3 days' WHERE id = $1 RETURNING id`, [older.id]);
    await one(`INSERT INTO iam.audit_event (tenant_id, action, resource, resource_id, payload, created_at)
               VALUES ($1::uuid, 'account.close', 'iam.tenant', $1::text, '{"reason":"lapsed"}'::jsonb, now() - interval '3 days') RETURNING id`, [older.id]);
    assert.deepEqual(await why(older.id), ['lapsed', 'Closed: its paid plan lapsed']);
    // An old lapse, then a later close by its owner: the old record does not count.
    await db.query(`UPDATE iam.tenant SET deleted_at = now() WHERE id = $1`, [older.id]);
    assert.deepEqual(await why(older.id), ['owner', 'Closed by its owner']);
  });
  test('a reason is needed, and the account must exist and be in a state that fits', async () => {
    const a = await opened();
    for (const [body, error] of [[{}, 'reason_required'], [{ reason: '' }, 'reason_required'], [{ reason: 'no' }, 'reason_required'], [{ reason: 'x'.repeat(301) }, 'reason_too_long'],
      [{ reason: 5 }, 'invalid_body'], [{ reason: 'Fair enough', status: 'active' }, 'unknown_field'], [[], 'invalid_body']]) {
      refused(await staff.post(`/farm/customers/${a.id}/suspend`, body), 400, error);
    }
    refused(await staff.post(`/farm/customers/${a.id}/suspend`), 400, 'invalid_body');
    assert.equal((await one(`SELECT status FROM iam.tenant WHERE id = $1`, [a.id])).status, 'active');

    const nobody = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
    for (const what of ['suspend', 'reactivate', 'setup-email']) {
      assert.equal((await staff.post(`/farm/customers/${nobody}/${what}`, { reason: 'Looking around' })).status, 404, what);
      for (const bad of ['demo-buyer', 'not-an-id', `${a.id}x`]) assert.equal((await staff.post(`/farm/customers/${bad}/${what}`, { reason: 'Looking around' })).status, 404, `${what} ${bad}`);
    }
    refused(await reactivate(a.id), 409, 'not_suspended');
    await db.query(`UPDATE iam.tenant SET status = 'provisioning' WHERE id = $1`, [a.id]);
    refused(await suspend(a.id), 409, 'cannot_suspend');
    refused(await reactivate(a.id), 409, 'not_suspended');
    refused(await resend(a.id), 409, 'account_not_active');
    assert.equal((await one(`SELECT status FROM iam.tenant WHERE id = $1`, [a.id])).status, 'provisioning');
    assert.equal((await one(`SELECT count(*)::int AS n FROM iam.tenant_suspension WHERE tenant_id = $1`, [a.id])).n, 0);
  });
  test('no set-up email goes to a suspended account, or to one this page did not open', async () => {
    const a = await opened();
    await db.query(`UPDATE farm.customers_setup SET email_state = 'not_sent' WHERE tenant_id = $1`, [a.id]);
    assert.equal((await suspend(a.id)).status, 200);
    const emails = kc.emails.length;
    refused(await resend(a.id), 409, 'account_not_active');
    refused(await resend(acme), 409, 'nothing_to_send');
    // The first owner has been removed: there is nobody to send it to.
    assert.equal((await reactivate(a.id)).status, 200);
    await db.query(`UPDATE iam.user_profile SET status = 'inactive' WHERE tenant_id = $1`, [a.id]);
    refused(await resend(a.id), 409, 'nothing_to_send');
    assert.deepEqual([kc.emails.length, (await listed(a.id)).setup], [emails, null]);
  });
  test('a suspended account stays in the list, with its people and farms', async () => {
    const a = await opened();
    await db.query(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'North')`, [a.id]);
    assert.equal((await suspend(a.id)).status, 200);
    const row = await listed(a.id);
    assert.deepEqual([row.status, row.people, row.farms, row.plan.key], ['suspended', 1, 1, 'starter'], 'nothing is deleted');
  });
});
