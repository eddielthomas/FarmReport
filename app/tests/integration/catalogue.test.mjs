// Switching features and scans on and off, and who gets what.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';

process.env.SCAN_ADAPTERS = fileURLToPath(new URL('../fixtures/test-scan-adapter.mjs', import.meta.url));
const harness = await import('./harness.mjs');
const { start, stop, login, raw, passToken, square } = harness;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];

let admin, demo, basic, farmDemo, farmDemo2, farmBasic, engine, stripe;
const put = (id, body) => admin.put(`/platform/capabilities/${id}`, body);
const state = (id, to, reason = 'test') => admin.post(`/platform/capabilities/${id}/state`, { state: to, reason });
const check = (id, gate, body = {}) => admin.put(`/platform/capabilities/${id}/checks/${gate}`, { evidence: 'seen', ...body });
const item = async (who, id) => (await who.get('/farm/catalogue')).data.find((c) => c.id === id);
const readings = async (farm) => (await one(`SELECT count(*)::int AS n FROM farm.observation WHERE measurement = 'test_value' AND farm_id = $1`, [farm])).n;
const due = () => db.query(`UPDATE farm.scan SET started_at = started_at - interval '2 days' WHERE source = 'scan.test'`);

async function customer(slug, plan) {
  const { rows: [t] } = await db.query(`INSERT INTO iam.tenant (slug, display_name, plan) VALUES ($1, $1, $2) RETURNING id`, [slug, plan]);
  // A trial draws zones only once its card is checked (decision 2; trial-card.test.mjs):
  // recorded here as the card webhook records it, so these tests ask about the limits.
  if (plan === 'trial') await db.query(`INSERT INTO platform.trial_card_check (tenant_id, state, checked_at) VALUES ($1, 'checked', now())`, [t.id]);
  return login('ops', slug);
}
async function farmWithZone(who, name, lon) {
  const f = await who.post('/farm/farms', { name });
  assert.equal(f.status, 201, f.text);
  const z = await who.post(`/farm/farms/${f.data.id}/zones`, { name: 'Z', type: 'crop', geom: square(lon, 42, 0.001) });
  assert.equal(z.status, 201, z.text);
  return f.data.id;
}
async function releaseForAll(id) {
  for (const g of ['tests', 'real_run']) await check(id, g);
  await put(id, { limits_text: 'Some limits.' });
  await check(id, 'limits');
  const r = await state(id, 'on');
  assert.equal(r.status, 200, r.text);
}

before(async () => {
  // Approving a plan asks Stripe whether its prices match (docs/core/pay-sell.md).
  stripe = await startFakeStripe(harness.fakePort(1));
  Object.assign(process.env, { STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_API_BASE: `http://127.0.0.1:${harness.fakePort(1)}` });
  await start();
  engine = await import('../../api/v1/farm/scans/engine.mjs');
  admin = await login('admin', 'demo-buyer');
  demo = await login('ops', 'demo-buyer');
  farmDemo = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [demo.tenant])).id;
  farmDemo2 = await farmWithZone(demo, 'Second', -93.2);
  // A row of data, not code: this is how a new scan enters the catalogue.
  await db.query(`INSERT INTO platform.capability (id, kind, name, summary, built, credits, unit) VALUES ('scan.test','scan','Made-up scan','For tests.',true,2,'per_50_acres_pass')`);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'scan.test' FROM platform.plan_version WHERE plan_key IN ('buyer','starter')`);
});
after(async () => { await stop(); await stripe?.close(); });

describe('a made-up scan, from Planned to On to Paused, with no code change', () => {
  test('planned: shown as coming soon, and cannot run', async () => {
    assert.equal((await item(demo, 'scan.test')).status, 'coming_soon');
    assert.deepEqual(await engine.startScan({ tenant: { id: demo.tenant } }, 'scan.test', farmDemo), { state: 'not_available', reason: 'not_released' });
    assert.equal(await engine.runDue('scan.test'), 0);
    assert.equal((await one(`SELECT count(*)::int AS n FROM farm.scan WHERE source = 'scan.test'`)).n, 0);
    assert.ok(!(await demo.get('/billing/entitlements')).data.features.includes('scan.test'));
  });
  test('testing: only the chosen farm', async () => {
    assert.equal((await state('scan.test', 'testing')).status, 200);
    assert.equal(await engine.runDue('scan.test'), 0, 'nobody chosen yet');
    assert.equal((await admin.post('/platform/capabilities/scan.test/testers', { tenant: 'demo-buyer', farm_id: farmDemo })).status, 201);
    assert.equal(await engine.runDue('scan.test'), 1);
    assert.equal(await readings(farmDemo), 1);
    assert.equal(await readings(farmDemo2), 0);
  });
  test('it cannot be switched on until everything is recorded', async () => {
    const r = await state('scan.test', 'on');
    assert.equal(r.status, 409);
    assert.deepEqual(r.json.blockers, ['No record of passing automated tests', 'No record of a run on real farms',
      'Its limits are not written down', 'Its cost per run has not been measured']);
    await check('scan.test', 'tests');
    await check('scan.test', 'real_run');
    assert.equal((await check('scan.test', 'limits')).status, 400, 'nothing to approve yet');
    await put('scan.test', { limits_text: 'It is made up.' });
    await check('scan.test', 'limits');
    await check('scan.test', 'cost', { cost_usd: 0.17 });   // 2 credits sell for as little as $0.16
    assert.match((await state('scan.test', 'on')).json.blockers.join(), /costs \$0\.17 but sells for as little as \$0\.16/);
    await check('scan.test', 'cost', { cost_usd: 0.05 });
    assert.equal((await state('scan.test', 'on')).status, 200);
  });
  test('on: every farm whose plan includes it is picked up, with no other step', async () => {
    basic = await customer('basic-co', 'basic');
    farmBasic = await farmWithZoneAsOperator(basic, 'Garden');
    await customer('pro-co', 'pro');
    await due();
    assert.equal(await engine.runDue('scan.test'), 3);
    assert.deepEqual([await readings(farmDemo2), await readings(farmBasic)], [1, 1]);
    assert.equal((await item(basic, 'scan.test')).status, 'available');
    const pro = await item(await login('ops', 'pro-co'), 'scan.test');
    assert.deepEqual([pro.status, pro.from_plan], ['upgrade', 'Basic']);
  });
  test('while on, its wording and price cannot be changed into something unproven', async () => {
    assert.equal((await put('scan.test', { limits_text: 'New claim.' })).status, 409);
    assert.equal((await put('scan.test', { credits: null })).status, 409);
    assert.equal((await admin.del('/platform/capabilities/scan.test/checks/tests')).status, 409);
    assert.equal((await put('scan.test', { credits: 3 })).status, 200);
  });
  test('paused: no new runs, and the history stays', async () => {
    assert.equal((await state('scan.test', 'paused')).status, 200);
    await due();
    assert.equal(await engine.runDue('scan.test'), 0);
    assert.equal((await item(demo, 'scan.test')).status, 'paused');
    assert.equal(await readings(farmDemo2), 1);
  });
  test('every switch is on record, with a reason', async () => {
    assert.equal((await state('scan.test', 'on', '  ')).status, 400);
    const { rows } = await db.query(`SELECT from_state, to_state, actor_id FROM platform.capability_event WHERE capability_id = 'scan.test' ORDER BY id`);
    assert.deepEqual(rows.map((r) => `${r.from_state}>${r.to_state}`), ['planned>testing', 'testing>on', 'on>paused']);
    assert.ok(rows.every((r) => r.actor_id === admin.id));
  });
});

// farm-setup is still in testing, so a customer outside the test cannot add farms yet.
async function farmWithZoneAsOperator(who, name) {
  const f = await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id`, [who.tenant, name]);
  await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Z', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
    [who.tenant, f.id, JSON.stringify(square(-93.3, 42, 0.001))]);
  return f.id;
}

describe('switched off means out of reach', () => {
  test('a customer outside the test gets nothing, on any farm route', async () => {
    for (const path of ['/farm/farms', `/farm/farms/${farmBasic}/crop-health`, '/farm/reports', '/farm/alerts']) {
      const r = await basic.get(path);
      assert.equal(r.status, 403, `${path} ${r.text}`);
      assert.equal(r.json.error, 'feature_not_available');
    }
    assert.equal((await basic.post('/farm/reports/generate', { farm_id: farmBasic, type: 'field' })).status, 403);
  });
  test('something unbuilt cannot be switched on, even for testing', async () => {
    for (const to of ['testing', 'on']) assert.deepEqual((await state('scan.hyperspectral', to)).json.blockers, ['Not built yet']);
  });
  test('something cannot be on while what it needs is off', async () => {
    await put('crop-health', { limits_text: 'Limits.' });
    for (const g of ['tests', 'real_run', 'limits']) await check('crop-health', g);
    assert.deepEqual((await state('crop-health', 'on')).json.blockers, ['Needs "Crop-health scan" switched on first']);
  });
  test('pausing a scan stops the feature that needs it, but past readings can still be read', async () => {
    await state('scan.optical', 'paused');
    assert.equal((await item(demo, 'crop-health')).status, 'paused');
    assert.equal((await demo.post(`/farm/farms/${farmDemo}/crop-health/refresh`, {})).status, 403);
    assert.equal((await demo.get(`/farm/farms/${farmDemo}/crop-health`)).status, 200);
    await state('scan.optical', 'testing');
  });
  test('a farm route nobody listed is refused', async () => {
    assert.equal((await admin.get('/farm/something-new')).status, 404);
    const { routeCapability } = await import('../../api/v1/platform/catalogue.mjs');
    assert.equal(routeCapability('POST', '/farm/something-new'), null);
    assert.equal(routeCapability('POST', `/farm/farms/${farmDemo}/crop-health`), null);
  });
  test('if the check itself fails, the answer is no', async () => {
    await db.query('ALTER FUNCTION platform.access(text,uuid,uuid,boolean,boolean,boolean) RENAME TO access_gone');
    try {
      assert.equal((await demo.get('/farm/farms')).status, 503);
    } finally {
      await db.query('ALTER FUNCTION platform.access_gone(text,uuid,uuid,boolean,boolean,boolean) RENAME TO access');
    }
    assert.equal((await demo.get('/farm/farms')).status, 200);
  });
});

describe('plans', () => {
  before(() => releaseForAll('farm-setup'));

  test('a plan decides what is included; no plan includes nothing', async () => {
    assert.equal((await basic.get('/farm/farms')).status, 200);
    const none = await customer('no-plan-co', 'mvp');
    assert.equal((await none.get('/farm/farms')).status, 402);
    assert.equal((await none.get('/billing/entitlements')).data.plan_label, 'No plan');
  });
  // Owner decision 8 (2026-12-20): a cancelled account keeps reading for 30 days
  // (docs/core/pay-lifecycle.md); before, it lost even that.
  test('a cancelled customer can only look, whatever was set on their account', async () => {
    const c = await customer('left-co', 'business');
    assert.equal((await c.get('/farm/farms')).status, 200);
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status) VALUES ($1,'c','s1','enterprise','canceled')`, [c.tenant]);
    assert.equal((await c.get('/farm/farms')).status, 200);
    const add = await c.post('/farm/farms', { name: 'New' });
    assert.deepEqual([add.status, add.json.error], [402, 'account_read_only']);
  });
  test('limits hold, and what goes over is not saved', async () => {
    const t = await customer('trial-co', 'trial');
    const farm = await t.post('/farm/farms', { name: 'Big', boundaries: square(-93.5, 42, 0.02) });   // about 900 acres
    assert.equal(farm.status, 201, 'a trial may outline the whole farm');
    const big = await t.post(`/farm/farms/${farm.data.id}/zones`, { name: 'Z', type: 'crop', geom: square(-93.5, 42, 0.003) });   // about 20 acres
    assert.deepEqual([big.status, big.json.limit, big.json.allowed], [402, 'zone_acres', 10]);
    assert.equal((await t.get(`/farm/farms/${farm.data.id}/zones`)).data.length, 0);
    assert.equal((await t.post(`/farm/farms/${farm.data.id}/zones`, { name: 'Z', type: 'crop', geom: square(-93.5, 42, 0.001) })).status, 201);
    assert.deepEqual((await t.post('/farm/farms', { name: 'Second' })).json.limit, 'farms');
  });
  test('two requests at once cannot both take the last place', async () => {
    const t = await customer('race-co', 'trial');
    const all = await Promise.all(Array.from({ length: 6 }, (_, i) => t.post('/farm/farms', { name: `F${i}` })));
    assert.equal(all.filter((r) => r.status === 201).length, 1);
  });
  test('nothing is for sale until a plan is approved, and then only what is on is listed', async () => {
    const pub = async () => (await raw('GET', '/catalogue/public')).data.plans;
    assert.deepEqual(await pub(), []);
    const plans = (await admin.get('/platform/catalogue')).data.plans;
    const p = plans.find((x) => x.plan_key === 'starter');
    assert.equal((await admin.put(`/platform/plans/${p.id}`, { price: { monthly: 21, yearly: 200 } })).status, 200);
    assert.equal((await admin.put(`/platform/plans/${p.id}`, { price: { monthly: 'free' } })).status, 400);
    assert.equal((await admin.post(`/platform/plans/${p.id}/approve`, {})).status, 400, 'asks for the name');
    const refused = await admin.post(`/platform/plans/${p.id}/approve`, { confirm: 'Basic' });
    assert.deepEqual([refused.status, refused.json.error], [409, 'stripe_prices_not_ready'], 'not without its Stripe prices');
    const monthly = stripe.price({ unit_amount: 2100, interval: 'month' }).id;
    const yearly = stripe.price({ unit_amount: 20000, interval: 'year' }).id;
    assert.equal((await admin.put(`/platform/plans/${p.id}/stripe-prices`, { prices: { monthly, yearly } })).status, 200);
    assert.equal((await admin.post(`/platform/plans/${p.id}/approve`, { confirm: 'Basic' })).status, 200);
    const [shown] = await pub();
    assert.equal(shown.price.monthly, 21);
    assert.deepEqual(shown.includes.map((c) => c.id), ['farm-setup']);
    assert.equal((await admin.put(`/platform/plans/${p.id}`, { price: { monthly: 1, yearly: 1 } })).status, 409, 'approved plans are fixed');
  });
  test('a customer keeps the version they bought', async () => {
    const v1 = await one(`SELECT id FROM platform.plan_version WHERE plan_key = 'starter' AND status = 'approved'`);
    const { syncSubscription } = await import('../../api/v1/billing/stripe.mjs');
    // The account is found from its Stripe customer, the plan and its version from the price.
    const v1Price = (await one(`SELECT stripe_price_id AS id FROM billing.stripe_price WHERE plan_version_id = $1 AND slot = 'monthly'`, [v1.id])).id;
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus') ON CONFLICT DO NOTHING`, [basic.tenant]);
    const sub = { id: 'sub_keep', customer: 'cus', status: 'active', metadata: {}, items: { data: [{ price: { id: v1Price } }] } };
    await syncSubscription(sub);
    const d = await admin.post(`/platform/plans/${v1.id}/draft`);
    assert.equal(d.status, 201, d.text);
    assert.equal((await admin.post(`/platform/plans/${v1.id}/draft`)).status, 409);
    // A price sells one version only: the new version needs prices of its own.
    assert.equal((await admin.put(`/platform/plans/${d.data.id}/stripe-prices`, { prices: { monthly: v1Price } })).status, 409);
    const prices = { monthly: stripe.price({ unit_amount: 2100, interval: 'month' }).id, yearly: stripe.price({ unit_amount: 20000, interval: 'year' }).id };
    assert.equal((await admin.put(`/platform/plans/${d.data.id}/stripe-prices`, { prices })).status, 200);
    assert.equal((await admin.post(`/platform/plans/${d.data.id}/approve`, { confirm: 'Basic' })).status, 200);
    await syncSubscription({ ...sub, status: 'past_due' });
    assert.equal((await one(`SELECT platform.plan_for($1) AS id`, [basic.tenant])).id, v1.id);
    assert.equal((await one(`SELECT plan_version_id AS id FROM billing.subscription WHERE stripe_subscription_id = 'sub_keep'`)).id, v1.id);
  });
});

describe('the control page is the operator\'s alone', () => {
  test('customers cannot open it or change anything', async () => {
    for (const r of [await demo.get('/platform/catalogue'), await demo.post('/platform/capabilities/scan.radar/state', { state: 'on', reason: 'x' }),
      await demo.put('/platform/capabilities/farm-setup', { credits: 0 })]) assert.equal(r.status, 403);
    assert.equal((await raw('GET', '/platform/catalogue', { pass: await passToken() })).status, 401);
  });
  test('the database refuses a customer connection too', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const as = (sql) => withTenantConn({ tenant: { id: demo.tenant } }, (c) => c.query(sql));
    await assert.rejects(as(`UPDATE platform.capability SET state = 'on'`), /permission denied/);
    await assert.rejects(as(`INSERT INTO platform.capability_tester (capability_id, tenant_id) VALUES ('scan.radar', '${demo.tenant}')`), /permission denied/);
    await assert.rejects(as(`UPDATE billing.credit_entry SET delta = 1`), /permission denied/);
  });
});

describe('tell me when it is ready', () => {
  test('counts each person once, and can be taken back', async () => {
    for (let i = 0; i < 2; i++) assert.equal((await demo.post('/farm/catalogue/weather-alerts/interest')).status, 200);
    await (await login('buyer', 'demo-buyer')).post('/farm/catalogue/weather-alerts/interest');
    assert.equal((await item(demo, 'weather-alerts')).interested, true);
    const seen = async () => (await admin.get('/platform/catalogue')).data.capabilities.find((c) => c.id === 'weather-alerts');
    assert.deepEqual([(await seen()).interest, (await seen()).interested_customers], [2, 1]);
    await demo.del('/farm/catalogue/weather-alerts/interest');
    assert.equal((await seen()).interest, 1);
    assert.equal((await demo.post('/farm/catalogue/internal/interest')).status, 404, 'hidden items are not offered');
  });
});
