// Self-serve sign-up, one free trial per piece of land, and closing an account.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';

const harnessPorts = await import('./harness.mjs');
const KC_PORT = harnessPorts.fakePort(1);
Object.assign(process.env, {
  OIDC_ISSUER_URL: `http://127.0.0.1:${KC_PORT}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN: 'http://localhost:5275', ACCOUNT_ERASER: '0',
  // Self sign-up needs a server that can run the trial card check (card-gate); nothing here calls Stripe.
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${harnessPorts.fakePort(6)}`, TRIAL_CARD_SECRET: 'c'.repeat(40),
});
const { start, stop, login, raw, square } = harnessPorts;
const db = { query: (...a) => harnessPorts.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

let kc;
before(async () => {
  kc = await startFakeKeycloak(KC_PORT); await start();
  // A new database has everything switched off: farms and zones are needed here.
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'farm-setup'`);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'farm-setup' FROM platform.plan_version ON CONFLICT DO NOTHING`);
});
after(async () => { await stop(); await kc.close(); });

// Each sign-up comes from its own address unless a test says otherwise, so the limits per
// address do not get in the way. The address is read from the socket; this resets them.
const forgetAddresses = () => db.query('DELETE FROM platform.signup');
const signup = (body) => raw('POST', '/auth/signup', { body });

describe('signing up', () => {
  test('creates a trial account with the person as its owner, and emails a link', async () => {
    await forgetAddresses();
    const r = await signup({ name: 'Ann Bee', email: 'Ann@Bee-Farms.example', company: 'Bee Farms' });
    assert.equal(r.status, 200, r.text);
    assert.match(r.data.message, /link to choose your password/);
    const t = await one(`SELECT t.id, t.slug, t.plan, t.status, u.roles, u.email, u.keycloak_user_id FROM iam.tenant t
                           JOIN iam.user_profile u ON u.tenant_id = t.id WHERE t.display_name = 'Bee Farms'`);
    assert.deepEqual([t.plan, t.status, t.email], ['trial', 'trial', 'ann@bee-farms.example']);
    assert.match(t.slug, /^bee-farms-[0-9a-f]{6}$/);
    assert.ok(t.roles.includes('account:owner'));
    const person = kc.users.get(t.keycloak_user_id);
    assert.equal(person.email, 'ann@bee-farms.example');
    assert.deepEqual(kc.emails.at(-1), { to: 'ann@bee-farms.example', actions: ['UPDATE_PASSWORD'] });
    const plan = await one(`SELECT p.plan_key FROM platform.plan_version p WHERE p.id = platform.plan_for($1)`, [t.id]);
    assert.equal(plan.plan_key, 'trial');
  });

  test('an email that already has an account gets the same answer, and no second account', async () => {
    await forgetAddresses();
    const before = (await one('SELECT count(*)::int AS n FROM iam.tenant')).n;
    const mails = kc.emails.length;
    const r = await signup({ name: 'Ann Again', email: 'ann@bee-farms.example', company: 'Other Farm' });
    assert.equal(r.status, 200);
    assert.match(r.data.message, /link to choose your password/);
    assert.equal((await one('SELECT count(*)::int AS n FROM iam.tenant')).n, before);
    assert.equal(kc.emails.length, mails);
  });

  test('a bad form says what is wrong, and creates nothing', async () => {
    await forgetAddresses();
    const r = await signup({ name: 'A', email: 'nope', company: '' });
    assert.equal(r.status, 400);
    assert.deepEqual(Object.keys(r.json.fields).sort(), ['company', 'email', 'name']);
    for (const body of [null, 'text', [1, 2], { name: { $gt: '' } }]) assert.equal((await signup(body)).status, 400);
  });

  test('a few sign-ups an hour from one address, then a polite refusal', async () => {
    await forgetAddresses();
    for (let i = 0; i < 3; i++) {
      assert.equal((await signup({ name: 'Rate Test', email: `rate${i}@example.com`, company: `Rate ${i}` })).status, 200);
    }
    const r = await signup({ name: 'Rate Test', email: 'rate9@example.com', company: 'Rate 9' });
    assert.equal(r.status, 429);
    assert.equal(await one(`SELECT 1 AS x FROM iam.tenant WHERE display_name = 'Rate 9'`), undefined);
  });

  test('when Keycloak is down nothing is half made', async () => {
    await forgetAddresses();
    kc.down = true;
    try {
      const r = await signup({ name: 'Down Test', email: 'down@example.com', company: 'Down Farm' });
      assert.equal(r.status, 503);
      assert.equal(await one(`SELECT 1 AS x FROM iam.tenant WHERE display_name = 'Down Farm'`), undefined);
    } finally { kc.down = false; }
  });

  test('the sign-in page is told sign-up is open', async () => {
    const r = await raw('GET', '/auth/config');
    assert.equal(r.data.sign_up, true);
  });
});

describe('one free trial per piece of land', () => {
  const trial = async (slug) => {
    const { rows: [t] } = await db.query(`INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $1, 'trial', 'trial') RETURNING id`, [slug]);
    // Its card checked, as the card webhook records it (trial-card.test.mjs), so the land rule is what is asked.
    await db.query(`INSERT INTO platform.trial_card_check (tenant_id, state, checked_at) VALUES ($1, 'checked', now())`, [t.id]);
    return login('owner', slug);
  };
  const paid = async (slug) => {
    await db.query(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ($1, $1, 'growth')`, [slug]);
    return login('owner', slug);
  };
  const zone = async (who, lon, lat, d = 0.001) => {
    const f = (await who.get('/farm/farms')).data[0] ?? (await who.post('/farm/farms', { name: 'Home' })).data;
    return who.post(`/farm/farms/${f.id}/zones`, { name: 'Field', type: 'crop', geom: square(lon, lat, d) });
  };

  test('a second trial cannot measure land the first one measured', async () => {
    const a = await trial('land-a'); const b = await trial('land-b');
    assert.equal((await zone(a, -95.5, 41.5)).status, 201);
    const r = await zone(b, -95.5, 41.5);
    assert.equal(r.status, 402, r.text);
    assert.deepEqual([r.json.error, r.json.limit], ['trial_land_taken', 'trial_land']);
    assert.match(r.json.detail, /already had a free trial/);
    assert.equal((await b.get(`/farm/farms`)).data.length, 1);
    assert.equal((await db.query(`SELECT 1 FROM farm.zone z JOIN iam.tenant t ON t.id = z.tenant_id WHERE t.slug = 'land-b'`)).rowCount, 0,
      'the refused zone is not saved');
  });

  test('a slightly different outline of the same field is still the same field', async () => {
    const c = await trial('land-c');
    const r = await c.post('/farm/farms', { name: 'Home' }).then((f) => c.post(`/farm/farms/${f.data.id}/zones`,
      { name: 'Wobbly', type: 'crop', geom: square(-95.4998, 41.5003, 0.00095) }));
    assert.deepEqual([r.status, r.json.error], [402, 'trial_land_taken'], r.text);
  });

  test('a neighbour sharing a strip of the edge is fine', async () => {
    const d = await trial('land-d');
    // Shifted by 90% of the width: about a tenth overlaps.
    assert.equal((await zone(d, -95.5 + 0.0009, 41.5)).status, 201);
  });

  test('paid plans are never checked, and do not claim land', async () => {
    const p = await paid('land-paid');
    assert.equal((await zone(p, -95.5, 41.5)).status, 201);
    assert.equal((await db.query(`SELECT 1 FROM platform.trial_land l JOIN iam.tenant t ON t.id = l.tenant_id WHERE t.slug = 'land-paid'`)).rowCount, 0);
  });

  test('closing the first account does not free the land', async () => {
    const a = await one(`SELECT id FROM iam.tenant WHERE slug = 'land-a'`);
    const { eraseAccountData } = await import('../../api/v1/iam/close-account.mjs');
    const c = await harnessPorts.db.connect();
    try { await c.query('BEGIN'); await eraseAccountData(c, a.id); await c.query('COMMIT'); } finally { c.release(); }
    assert.equal((await db.query('SELECT 1 FROM farm.zone WHERE tenant_id = $1', [a.id])).rowCount, 0);
    const e = await trial('land-e');
    const r = await zone(e, -95.5, 41.5);
    assert.deepEqual([r.status, r.json.error], [402, 'trial_land_taken'], r.text);
  });

  test('after a year the land can have a trial again', async () => {
    await db.query(`UPDATE platform.trial_land SET claimed_at = now() - interval '13 months'`);
    const f = await trial('land-f');
    assert.equal((await zone(f, -95.5, 41.5)).status, 201);
  });

  test('the farm app cannot read or change the claims, or check for another account', async () => {
    const t = await one(`SELECT id FROM iam.tenant WHERE slug = 'land-b'`);
    const c = await harnessPorts.db.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE farm_app');
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true)`, [t.id]);
      await assert.rejects(c.query('SELECT count(*) FROM platform.trial_land'), /permission denied/);
      await c.query('ROLLBACK'); await c.query('BEGIN'); await c.query('SET LOCAL ROLE farm_app');
      await c.query(`SELECT set_config('rwr.tenant_id', $1, true)`, [t.id]);
      const other = await one(`SELECT id FROM iam.tenant WHERE slug = 'land-d'`);
      await assert.rejects(c.query('SELECT * FROM platform.trial_land_check($1)', [other.id]), /not this account/);
    } finally { await c.query('ROLLBACK').catch(() => {}); c.release(); }
  });
});

describe('closing an account', () => {
  const account = async (slug, name) => {
    await db.query(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ($1, $2, 'growth')`, [slug, name]);
    return login('owner', slug);
  };

  test('only an owner can close it, and only by typing its name', async () => {
    await account('close-a', 'Close Farms');
    const manager = await login('manager', 'close-a');
    assert.equal((await manager.post('/account/close', { confirm: 'Close Farms' })).status, 403);
    const owner = await login('owner', 'close-a');
    const wrong = await owner.post('/account/close', { confirm: 'Close Farm' });
    assert.equal(wrong.status, 400);
    assert.match(wrong.json.message, /Close Farms/);
    assert.equal((await owner.get('/farm/farms')).status, 200, 'still open');
  });

  test('closing signs everyone out, tells the owners, and keeps the data for 30 days', async () => {
    const owner = await login('owner', 'close-a');
    const f = await owner.post('/farm/farms', { name: 'Kept' });
    const t0 = await one(`SELECT id FROM iam.tenant WHERE slug = 'close-a'`);
    const u0 = await one(`SELECT id FROM iam.user_profile WHERE tenant_id = $1 LIMIT 1`, [t0.id]);
    await db.query(`INSERT INTO iam.session (token_hash, user_id, tenant_id, expires_at) VALUES ('close-test', $1, $2, now() + interval '1 day')`, [u0.id, t0.id]);
    const r = await owner.post('/account/close', { confirm: '  close   FARMS ' });
    assert.equal(r.status, 200, r.text);
    const t = await one(`SELECT id, status, deleted_at FROM iam.tenant WHERE slug = 'close-a'`);
    assert.equal(t.status, 'suspended');
    assert.ok(t.deleted_at);
    assert.notEqual((await owner.get('/farm/farms')).status, 200, 'signed out');
    assert.ok((await one(`SELECT revoked_at FROM iam.session WHERE token_hash = 'close-test'`)).revoked_at, 'sessions ended');
    assert.equal((await db.query(`SELECT 1 FROM farm.farm_profile WHERE id = $1`, [f.data.id])).rowCount, 1);
    const mail = await one(`SELECT payload FROM email.outbox WHERE tenant_id = $1 AND kind = 'account'`, [t.id]);
    assert.equal(mail.payload.template_key, 'accountClosed');
    assert.equal(mail.payload.vars.account, 'Close Farms');
  });

  test('after 30 days everything is erased; sign-ins used elsewhere are kept', async () => {
    const t = await one(`SELECT id FROM iam.tenant WHERE slug = 'close-a'`);
    const solo = kc.addUser('solo@close.example'); const shared = kc.addUser('shared@close.example');
    await db.query(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id) VALUES ($1,'solo@close.example','Solo','{farm:view}',$2), ($1,'shared@close.example','Shared','{farm:view}',$3)`, [t.id, solo.id, shared.id]);
    const elsewhere = await one(`SELECT id FROM iam.tenant WHERE slug = 'demo-buyer'`);
    await db.query(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id) VALUES ($1,'shared@close.example','Shared','{farm:view}',$2)`, [elsewhere.id, shared.id]);

    const { eraseClosed } = await import('../../api/v1/iam/close-account.mjs');
    assert.equal(await eraseClosed({ log: { warn() {}, error() {} } }), 0, 'not before 30 days');
    await db.query(`UPDATE iam.tenant SET deleted_at = now() - interval '31 days' WHERE id = $1`, [t.id]);
    assert.equal(await eraseClosed({ log: { warn() {}, error() {} } }), 1);
    assert.equal((await db.query('SELECT 1 FROM farm.farm_profile WHERE tenant_id = $1', [t.id])).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM iam.user_profile WHERE tenant_id = $1', [t.id])).rowCount, 0);
    assert.equal((await db.query('SELECT 1 FROM email.outbox WHERE tenant_id = $1', [t.id])).rowCount, 0);
    // The audit log is append-only: it stays, pointing at an account with no name left.
    assert.ok((await db.query('SELECT 1 FROM iam.audit_event WHERE tenant_id = $1', [t.id])).rowCount > 0);
    const left = await one('SELECT display_name, slug FROM iam.tenant WHERE id = $1', [t.id]);
    assert.equal(left.display_name, 'Erased account');
    assert.doesNotMatch(left.slug, /close/);
    assert.equal(await eraseClosed({ log: { warn() {}, error() {} } }), 0, 'erased once only');
    assert.equal(kc.users.has(solo.id), false, 'a sign-in nobody else uses is deleted');
    assert.equal(kc.users.has(shared.id), true, 'a sign-in used by another account is kept');
  });

  test('a reopened account is not erased', async () => {
    await account('close-b', 'Reopen Farms');
    const owner = await login('owner', 'close-b');
    assert.equal((await owner.post('/account/close', { confirm: 'Reopen Farms' })).status, 200);
    await db.query(`UPDATE iam.tenant SET status = 'active', deleted_at = NULL WHERE slug = 'close-b'`);
    const { eraseClosed } = await import('../../api/v1/iam/close-account.mjs');
    await eraseClosed({ log: { warn() {}, error() {} } });
    assert.equal((await db.query(`SELECT 1 FROM iam.tenant WHERE slug = 'close-b'`)).rowCount, 1);
  });
});
