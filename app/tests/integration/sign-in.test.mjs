// Signing in through Keycloak, staying signed in, and managing a team.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';

const KC_PORT = 5198;
Object.assign(process.env, {
  OIDC_ISSUER_URL: `http://127.0.0.1:${KC_PORT}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN: 'http://localhost:5275',
});
const harness = await import('./harness.mjs');
const { start, stop, login: devLogin, PORT } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const API = `http://127.0.0.1:${PORT}/api/v1`;

// A browser: keeps cookies, does not follow redirects on its own.
class Browser {
  jar = new Map();
  async req(method, path, { body, headers = {}, ours = true } = {}) {
    const r = await fetch(API + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...(ours ? { 'x-report-farm': '1' } : {}),
        ...(body !== undefined ? { 'content-type': typeof body === 'string' ? 'application/x-www-form-urlencoded' : 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    });
    this.setCookies = r.headers.getSetCookie();
    for (const c of this.setCookies) {
      const [pair] = c.split(';'); const i = pair.indexOf('=');
      if (/max-age=0/i.test(c)) this.jar.delete(pair.slice(0, i)); else this.jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* redirect */ }
    return { status: r.status, location: r.headers.get('location'), json, data: json?.data, text };
  }
  get(p, o) { return this.req('GET', p, o); }
  post(p, body, o) { return this.req('POST', p, { body, ...o }); }
  // All the way through. Returns where the app sent the person.
  async signIn(user, opts = {}) {
    const to = await this.get(`/auth/oidc/login${opts.next ? `?next=${encodeURIComponent(opts.next)}` : ''}`);
    const ok = await kc.approve(to.location, user, opts);
    this.sid = ok.sid;
    return (await this.get(`/auth/oidc/callback?code=${opts.code ?? ok.code}&state=${opts.state ?? ok.state}`)).location;
  }
}

let kc; let tenant; let other;
const addPerson = async (t, email, roles, status = 'active') =>
  (await one(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, status) VALUES ($1,$2,$2,$3,$4) RETURNING id`, [t, email, roles, status])).id;
const OWNER = ['account:owner', 'farm:view', 'farm:onboard', 'farm.portfolio.view', 'alert:manage', 'report:generate'];
async function signedIn(email, roles, t = tenant) {
  const id = await addPerson(t, email, roles);
  const user = kc.addUser(email); const b = new Browser();
  assert.equal(await b.signIn(user), '/login.html');
  return Object.assign(b, { id, user });
}

before(async () => {
  kc = await startFakeKeycloak(KC_PORT);
  await start();
  tenant = (await one(`SELECT id FROM iam.tenant WHERE slug = 'demo-buyer'`)).id;
  other = (await one(`SELECT id FROM iam.tenant WHERE slug = 'acme-produce'`)).id;
});
after(async () => { await stop(); await kc.close(); });

describe('signing in', () => {
  test('someone with access gets in, with the roles Report.Farm gave them', async () => {
    const id = await addPerson(tenant, 'Pat@Example.com', ['farm:view']);
    const b = new Browser();
    const to = await b.signIn(kc.addUser('pat@example.com'), { next: '/operations.html?view=team', claims: { roles: ['platform:admin'], realm_access: { roles: ['platform:admin'] }, tenant_id: other } });
    assert.equal(to, `/login.html?next=${encodeURIComponent('/operations.html?view=team')}`);
    const s = (await b.get('/auth/session')).data;
    assert.deepEqual([s.authenticated, s.user.id, s.user.roles, s.user.tenant_id], [true, id, ['farm:view'], tenant]);
    assert.equal((await b.get('/farm/farms')).status, 200);
    assert.equal((await b.get('/platform/catalogue')).status, 403, 'roles claimed in the token mean nothing');
  });
  test('the cookie cannot be read by scripts, and the database holds only its hash', async () => {
    const b = await signedIn('cookie@example.com', ['farm:view']);
    const c = b.setCookies.find((x) => x.startsWith('rf.session='));
    assert.ok(![...b.jar.keys()].some((k) => k.includes('access_pass')), 'the old pilot pass is gone');
    assert.match(c, /HttpOnly/); assert.match(c, /SameSite=Lax/);
    assert.equal((await one('SELECT count(*)::int AS n FROM iam.session WHERE token_hash = $1', [b.jar.get('rf.session')])).n, 0);
  });
  test('a Keycloak account alone is not access', async () => {
    const b = new Browser();
    assert.equal(await b.signIn(kc.addUser('stranger@example.com')), '/login.html?error=no_access');
    assert.equal((await b.get('/auth/session')).data.authenticated, false);
  });
  test('an address Keycloak has not confirmed cannot claim someone\'s access', async () => {
    await addPerson(tenant, 'victim@example.com', OWNER);
    assert.equal(await new Browser().signIn(kc.addUser('victim@example.com', { verified: false })), '/login.html?error=no_access');
  });
  test('once linked, another Keycloak account with the same address gets nothing', async () => {
    const b = await signedIn('linked@example.com', ['farm:view']);
    assert.equal(await new Browser().signIn({ ...kc.addUser('x@example.com'), email: 'linked@example.com' }), '/login.html?error=no_access');
    assert.equal((await b.get('/auth/session')).data.authenticated, true);
  });
  test('removed people and suspended customers stay out', async () => {
    await addPerson(tenant, 'gone@example.com', OWNER, 'inactive');
    assert.equal(await new Browser().signIn(kc.addUser('gone@example.com')), '/login.html?error=no_access');
  });
  test('the sign-in link only ever returns to this site', async () => {
    for (const next of ['https://evil.example', '//evil.example/a.html', '/\\evil.example/a.html', '/a.html\r\nx: y', 'javascript:alert(1)']) {
      const b = new Browser();
      await addPerson(tenant, `n${Math.random()}@example.com`, ['farm:view']).then(() => {});
      const email = `next${Math.random()}@example.com`;
      await addPerson(tenant, email, ['farm:view']);
      assert.equal(await b.signIn(kc.addUser(email), { next }), '/login.html');
    }
  });
});

describe('attacks on the way back from Keycloak', () => {
  let user;
  before(async () => { await addPerson(tenant, 'target@example.com', OWNER); user = kc.addUser('target@example.com'); });
  const refused = async (opts, b = new Browser()) => {
    assert.equal(await b.signIn(user, opts), '/login.html?error=try_again');
    assert.equal((await b.get('/auth/session')).data.authenticated, false);
  };
  test('a return visit this browser did not start', async () => {
    await refused({ state: 'made-up' });
    const ok = await kc.approve((await new Browser().get('/auth/oidc/login')).location, user);
    const victim = new Browser();
    assert.equal((await victim.get(`/auth/oidc/callback?code=${ok.code}&state=${ok.state}`)).location, '/login.html?error=try_again');
  });
  test('a code stolen from someone else\'s sign-in', async () => {
    const stolen = (await kc.approve((await new Browser().get('/auth/oidc/login')).location, user)).code;
    await refused({ code: stolen });
  });
  test('a token with a forged signature, for another app, or from another server', async () => {
    await refused({ signWith: { key: kc.badKey } });
    await refused({ signWith: { aud: 'some-other-app' } });
    await refused({ signWith: { iss: 'https://evil.example/realms/report-farm' } });
  });
  test('a token from an earlier sign-in', () => refused({ claims: { nonce: 'old' } }));
});

describe('staying signed in', () => {
  test('a change made by another website is refused', async () => {
    const b = await signedIn('csrf@example.com', OWNER);
    assert.equal((await b.post('/farm/farms', { name: 'X' }, { ours: false })).json.error, 'request_not_from_this_site');
    assert.equal((await b.post('/farm/farms', { name: 'X' })).status, 201);
  });
  test('new roles, removal and suspension apply to the very next request', async () => {
    const b = await signedIn('live@example.com', ['farm:view']);
    assert.equal((await b.post('/farm/farms', { name: 'X' })).status, 403);
    await db.query('UPDATE iam.user_profile SET roles = $2 WHERE id = $1', [b.id, OWNER]);
    assert.equal((await b.post('/farm/farms', { name: 'X' })).status, 201);
    await db.query(`UPDATE iam.tenant SET status = 'suspended' WHERE id = $1`, [tenant]);
    assert.equal((await b.get('/farm/farms')).status, 401);
    await db.query(`UPDATE iam.tenant SET status = 'active' WHERE id = $1`, [tenant]);
    await db.query(`UPDATE iam.user_profile SET status = 'inactive' WHERE id = $1`, [b.id]);
    assert.equal((await b.get('/farm/farms')).status, 401);
  });
  test('it ends after a day unused, or a week in all', async () => {
    const b = await signedIn('idle@example.com', ['farm:view']);
    await db.query(`UPDATE iam.session SET last_seen_at = now() - interval '25 hours' WHERE user_id = $1`, [b.id]);
    assert.equal((await b.get('/farm/farms')).status, 401);
    const w = await signedIn('week@example.com', ['farm:view']);
    await db.query(`UPDATE iam.session SET expires_at = now() WHERE user_id = $1`, [w.id]);
    assert.equal((await w.get('/farm/farms')).status, 401);
  });
  test('signing out ends it here and at Keycloak', async () => {
    const b = await signedIn('out@example.com', ['farm:view']);
    const kept = b.jar.get('rf.session');
    const { url } = (await b.post('/auth/logout', {})).data;
    const u = new URL(url);
    assert.ok(url.startsWith(`${kc.issuer}/protocol/openid-connect/logout?`) && u.searchParams.get('id_token_hint'));
    assert.equal(u.searchParams.get('post_logout_redirect_uri'), 'http://localhost:5275/login.html');
    b.jar.set('rf.session', kept);
    assert.equal((await b.get('/farm/farms')).status, 401, 'a copied cookie is dead too');
  });
  test('Keycloak can end a session, and nobody else can', async () => {
    const b = await signedIn('bye@example.com', ['farm:view']);
    const events = { 'http://schemas.openid.net/event/backchannel-logout': {} };
    const tell = async (t) => (await new Browser().post('/auth/oidc/backchannel-logout', new URLSearchParams({ logout_token: t }).toString(), { ours: false })).status;
    assert.equal(await tell(await kc.sign({ sub: b.user.id, sid: b.sid, events }, { key: kc.badKey })), 400);
    assert.equal(await tell(await kc.sign({ sub: b.user.id, sid: b.sid })), 400, 'an ordinary token is not a logout notice');
    assert.equal((await b.get('/farm/farms')).status, 200);
    assert.equal(await tell(await kc.sign({ sub: b.user.id, sid: b.sid, events })), 200);
    assert.equal((await b.get('/farm/farms')).status, 401);
  });
  test('a session cannot reach another customer by asking', async () => {
    const b = await signedIn('cross@example.com', OWNER);
    assert.equal((await b.get('/farm/farms', { headers: { 'x-tenant-id': other } })).status, 403);
  });
  test('someone in two accounts can move between them, and only those', async () => {
    await addPerson(other, 'both@example.com', ['farm:view']);
    const b = await signedIn('both@example.com', OWNER);
    const s = (await b.get('/auth/session')).data;
    assert.deepEqual(s.accounts.map((a) => a.slug).sort(), ['acme-produce', 'demo-buyer']);
    const to = s.user.tenant_slug === 'demo-buyer' ? 'acme-produce' : 'demo-buyer';
    assert.equal((await b.post('/auth/switch-tenant', { tenant_slug: to })).status, 200);
    assert.equal((await b.get('/auth/session')).data.user.tenant_slug, to);
    assert.equal((await b.post('/auth/switch-tenant', { tenant_slug: 'acme-water' })).status, 403);
  });
});

describe('the team', () => {
  let owner; let viewer;
  before(async () => {
    // Earlier tests filled the demo plan's ten places.
    await db.query(`UPDATE platform.plan_version SET limits = '{"users":1000}' WHERE plan_key = 'buyer'`);
    owner = await signedIn('owner@example.com', OWNER);
    viewer = await signedIn('viewer@example.com', ['farm:view']);
  });
  const invite = (email, role = 'viewer', by = owner) => by.post('/team', { email, name: 'New Person', role });

  test('an invited person gets an email, sets a password, and gets in', async () => {
    const r = await invite('New@Example.com', 'manager');
    assert.deepEqual([r.status, r.data.role, r.data.emailed, r.data.has_account], [201, 'manager', true, false], r.text);
    assert.deepEqual(kc.emails.at(-1), { to: 'new@example.com', actions: ['UPDATE_PASSWORD'] });
    const u = [...kc.users.values()].find((x) => x.email === 'new@example.com');
    const b = new Browser();
    assert.equal(await b.signIn(u), '/login.html');
    assert.equal((await b.post('/farm/farms', { name: 'By manager' })).status, 201);
    // Managers read the team to choose which supplier's farms people see; managing people stays with owners.
    assert.equal((await b.get('/team')).data.can_manage, false);
    assert.equal((await b.post('/team', { email: 'x@example.com', name: 'X', role: 'viewer' })).status, 403, 'managers cannot manage people');
    assert.deepEqual([(await owner.get('/billing/invoices')).status, (await b.get('/billing/invoices')).status], [200, 403], 'invoices are for owners');
  });
  test('someone who already has a sign-in is added without another email', async () => {
    kc.addUser('known@example.com'); const before = kc.emails.length;
    const r = await invite('known@example.com');
    assert.deepEqual([r.data.emailed, r.data.has_account, kc.emails.length], [false, true, before]);
  });
  test('an email that fails to send is said so, and can be sent again', async () => {
    kc.mailWorks = false;
    const r = await invite('nomail@example.com');
    assert.deepEqual([r.status, r.data.emailed, r.data.has_account], [201, false, false]);
    assert.equal((await owner.post(`/team/${r.data.id}/resend`, {})).json.error, 'email_not_sent');
    kc.mailWorks = true;
    assert.equal((await owner.post(`/team/${r.data.id}/resend`, {})).status, 200);
  });
  test('nobody can hand out more than the three roles, or invite without being an owner', async () => {
    for (const role of ['platform:admin', 'operator', '__proto__', '']) assert.equal((await invite('esc@example.com', role)).status, 400);
    assert.equal((await invite('esc@example.com', 'owner', viewer)).status, 403);
    assert.equal([...kc.users.values()].some((u) => u.email === 'esc@example.com'), false);
  });
  test('an owner cannot touch platform staff or another customer\'s people', async () => {
    const staff = await addPerson(tenant, 'staff@example.com', ['platform:admin']);
    const theirs = await addPerson(other, 'theirs@example.com', OWNER);
    assert.equal((await owner.req('DELETE', `/team/${staff}`)).status, 403);
    assert.equal((await owner.req('PUT', `/team/${theirs}`, { body: { role: 'viewer' } })).status, 404);
    assert.ok(!(await owner.get('/team')).data.people.some((p) => p.id === theirs));
  });
  test('removing someone signs them out at once, and they can be invited back', async () => {
    assert.equal((await owner.req('DELETE', `/team/${viewer.id}`)).status, 200);
    assert.equal((await viewer.get('/farm/farms')).status, 401);
    assert.equal((await invite('viewer@example.com')).status, 201);
  });
  test('an account always keeps an owner', async () => {
    await db.query(`UPDATE iam.user_profile SET roles = array_remove(roles, 'account:owner') WHERE tenant_id = $1 AND id <> $2`, [tenant, owner.id]);
    assert.equal((await owner.req('PUT', `/team/${owner.id}`, { body: { role: 'viewer' } })).json.error, 'last_owner');
    assert.equal((await owner.req('DELETE', `/team/${owner.id}`)).json.error, 'cannot_remove_yourself');
    assert.equal((await owner.get('/team')).status, 200);
  });
  test('the plan\'s limit on people holds, even when two are invited at once', async () => {
    const t = (await one(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ('two-seats','Two','basic') RETURNING id`)).id;
    const o = await signedIn('two@example.com', OWNER, t);
    const all = await Promise.all(['a', 'b', 'c'].map((x) => invite(`${x}@two.example`, 'viewer', o)));
    assert.deepEqual(all.map((r) => r.status).sort(), [201, 402, 402]);
    assert.deepEqual(all.find((r) => r.status === 402).json.limit, 'users');
  });
  test('when Keycloak is down, nothing is half-done', async () => {
    kc.down = true;
    const r = await invite('down@example.com');
    kc.down = false;
    assert.equal(r.status, 502);
    assert.equal((await one(`SELECT count(*)::int AS n FROM iam.user_profile WHERE email = 'down@example.com'`)).n, 0);
  });
});

describe('outside development', () => {
  const run = (env, args) => spawnSync(process.execPath, args, {
    encoding: 'utf8', timeout: 20_000, env: { ...process.env, NODE_ENV: 'production', PORT: '5197', ...env } });
  test('demo sign-in tokens are worthless', () => {
    const r = run({}, ['--input-type=module', '-e', `
      const { sign, verifyDevToken } = await import('./api/v1/middleware/auth.mjs');
      try { verifyDevToken(sign({ sub: 'x', roles: ['platform:admin'] })); console.log('ACCEPTED'); } catch (e) { console.log('refused', e.message); }
      process.exit(0);`]);
    assert.match(r.stdout, /refused bearer_tokens_are_for_development/, r.stderr);
  });
  test('the server will not start without sign-in, or over plain http', () => {
    const none = run({ OIDC_ISSUER_URL: '' }, ['api/server.mjs']);
    assert.match(none.stderr, /sign-in is not configured/);
    const http = run({}, ['api/server.mjs']);
    assert.match(http.stderr, /must use https/);
  });
  test('demo sign-in still works here, in development', async () => {
    assert.equal((await (await devLogin('ops', 'demo-buyer')).get('/farm/farms')).status, 200);
  });
});
