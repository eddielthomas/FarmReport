// Selling plans and credit packs (docs/core/pay-sell.md), end to end against the stand-in
// Stripe: prices made and linked, approval checked with Stripe, checkout with the quantity
// from the account, tax and promotion codes, the quantity following the account (more
// charged now, pro-rata: docs/core/pay-proration.md), credit packs granted once with a 12-month expiry, the named portal, and
// invoices read from Stripe.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { pricesFor } from '../fixtures/stripe-plans.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, PORT, square } = harness;
const SECRET = 'whsec_test_sell';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const eventRow = (id) => one('SELECT handled, attempts, error, outcome FROM billing.webhook_event WHERE stripe_event_id = $1', [id]);
const quiet = () => {};
// The land an account's zones cover, each acre once (billing/plans.mjs usageOf).
const landAcres = async (tenant) => (await one(
  `SELECT (COALESCE(ST_Area(ST_Union(ST_MakeValid(geom::geometry))::geography), 0) / 4046.8564)::float8 AS a FROM farm.zone WHERE tenant_id = $1`, [tenant])).a;

let fake, setup, owner, manager, viewer, staff, rival;
let catalogue;
const plan = (key, status = 'draft') => catalogue.plans.find((p) => p.plan_key === key && p.status === status);
const pack = (key, status = 'draft') => catalogue.packs.find((p) => p.pack_key === key && p.status === status);
const refresh = async () => { catalogue = (await staff.get('/platform/catalogue')).data; };

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  setup = await import('../../api/v1/billing/setup.mjs');
  [owner, manager, viewer, staff, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  await refresh();
});
after(async () => { await stop(); await fake?.close(); });

describe('prices: made, linked and approved only when Stripe agrees', () => {
  test('nothing is linked or for sale in a new database', async () => {
    assert.equal(Object.keys(plan('enterprise').stripe_prices).length, 0);
    assert.equal((await owner.get('/billing/plans')).data.plans.filter((p) => p.purchasable).length, 0);
    assert.deepEqual((await owner.get('/billing/packs')).data.packs, []);
  });

  test('a price that charges anything else is refused, with why', async () => {
    const wrong = fake.price({ unit_amount: 100, interval: 'year' }).id;   // $1 an acre, minimum forgotten
    const r = await staff.put(`/platform/plans/${plan('enterprise').id}/stripe-prices`, { prices: { per_acre: wrong } });
    assert.deepEqual([r.status, r.json.error], [409, 'stripe_prices_do_not_match']);
    assert.match(r.json.blockers.join(), /Price per acre: For 1 acres Stripe would charge \$1; the plan says \$2,400/);
    const monthly = fake.price({ unit_amount: 1900, interval: 'year' }).id;
    const r2 = await staff.put(`/platform/plans/${plan('starter').id}/stripe-prices`, { prices: { monthly } });
    assert.match(r2.json.blockers.join(), /renew every month/);
    assert.equal((await staff.put(`/platform/plans/${plan('starter').id}/stripe-prices`, { prices: { weekly: monthly } })).status, 400);
    assert.equal((await staff.put(`/platform/plans/${plan('starter').id}/stripe-prices`, { prices: { monthly: 'x; drop' } })).status, 400);
    assert.equal((await owner.put(`/platform/plans/${plan('starter').id}/stripe-prices`, { prices: { monthly } })).status, 403, 'staff only');
    await refresh();
    assert.equal(Object.keys(plan('enterprise').stripe_prices).length, 0, 'nothing linked');
  });

  test('the setup script makes and links matching prices for every draft, once', async () => {
    const stripe = await (await import('../../api/v1/billing/stripe.mjs')).getStripe();
    const made = await setup.makeDraftPrices(stripe, quiet);
    assert.ok(made > 0);
    await refresh();
    assert.deepEqual(Object.keys(plan('growth').stripe_prices).sort(), ['band:160', 'band:2000', 'band:640']);
    assert.deepEqual(Object.keys(plan('enterprise').stripe_prices), ['per_acre']);
    assert.ok(pack('credits-500').stripe_price);
    const created = fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/prices');
    assert.ok(created.every((r) => r.form.tax_behavior === 'exclusive' && r.form.currency === 'usd'));
    // Business is a tiered price whose first unit is the minimum.
    const biz = created.find((r) => r.form['metadata[plan_key]'] === 'enterprise').form;
    assert.deepEqual([biz.billing_scheme, biz.tiers_mode, biz['tiers[0][unit_amount]'], biz['tiers[2][up_to]']], ['tiered', 'graduated', '240000', 'inf']);
    // Again: everything still matches, so nothing new.
    assert.equal(await setup.makeDraftPrices(stripe, quiet), 0);
  });

  test('approving asks for the name, and Stripe is asked again at that moment', async () => {
    const biz = plan('enterprise');
    assert.equal((await staff.post(`/platform/plans/${biz.id}/approve`, { confirm: 'business' })).status, 400);
    // Archived in Stripe since it was linked: refused.
    const price = fake.prices.get(biz.stripe_prices.per_acre);
    price.active = false;
    const r = await staff.post(`/platform/plans/${biz.id}/approve`, { confirm: 'Business' });
    assert.deepEqual([r.status, r.json.error], [409, 'stripe_prices_not_ready']);
    assert.match(r.json.blockers.join(), /archived/);
    price.active = true;
    // Stripe unreachable: refused, nothing approved.
    fake.failNext['GET /v1/prices'] = 1;
    assert.equal((await staff.post(`/platform/plans/${biz.id}/approve`, { confirm: 'Business' })).status, 502);
    assert.equal((await staff.post(`/platform/plans/${biz.id}/approve`, { confirm: 'Business' })).status, 200);
    assert.equal((await staff.post(`/platform/plans/${plan('buyer').id}/approve`, { confirm: 'Buyer portfolio' })).status, 200);
    // The trial has nothing to sell and needs no prices.
    assert.equal((await staff.post(`/platform/plans/${plan('trial').id}/approve`, { confirm: 'Free trial' })).status, 200);
    await refresh();
    assert.equal(plan('enterprise', 'approved').status, 'approved');
    assert.equal((await staff.put(`/platform/plans/${biz.id}/stripe-prices`, { prices: { per_acre: price.id } })).status, 409, 'approved plans are fixed');
  });

  test('a pack is approved the same way; drafts can change and lose their price', async () => {
    const p = pack('credits-2500');
    assert.equal((await staff.put(`/platform/packs/${p.id}`, { usd: 'cheap' })).status, 400);
    assert.equal((await staff.put(`/platform/packs/${p.id}`, { usd: 19.99 })).status, 200);
    await refresh();
    assert.equal(pack('credits-2500').stripe_price, null, 'a changed price is unlinked');
    assert.equal((await staff.post(`/platform/packs/${p.id}/approve`, { confirm: p.name })).status, 409);
    const small = pack('credits-500');
    assert.equal((await staff.post(`/platform/packs/${small.id}/approve`, { confirm: small.name })).status, 200);
    assert.equal((await staff.put(`/platform/packs/${small.id}`, { usd: 1 })).status, 409, 'approved packs are fixed');
    assert.equal((await staff.post(`/platform/packs/${small.id}/draft`)).status, 201);
    assert.equal((await staff.post(`/platform/packs/${small.id}/draft`)).status, 409, 'one draft at a time');
  });

  test('a malformed or unknown id is refused plainly, not a server error', async () => {
    const bad = '-'.repeat(36);
    assert.equal((await staff.post(`/platform/packs/${bad}/approve`, { confirm: 'x' })).status, 400);
    assert.equal((await staff.put(`/platform/plans/${bad}/stripe-prices`, { prices: {} })).status, 400);
    assert.equal((await staff.put(`/platform/packs/${bad}`, { usd: 1 })).status, 400);
    assert.equal((await staff.post(`/platform/packs/${bad}/draft`)).status, 400);
    const none = '00000000-0000-0000-0000-000000000000';
    assert.equal((await staff.post(`/platform/packs/${none}/draft`)).status, 404);
    assert.equal((await staff.post(`/platform/plans/${none}/draft`)).status, 404);
    assert.equal((await staff.post(`/platform/packs/${none}/approve`, { confirm: 'x' })).status, 404);
  });
});

describe('checkout for a plan priced by the account', () => {
  let session; let acres;
  before(async () => {
    acres = await landAcres(owner.tenant);
  });

  test('the plans page says what this account would pay and why', async () => {
    const d = (await owner.get('/billing/plans')).data;
    const biz = d.plans.find((p) => p.key === 'enterprise');
    assert.equal(biz.purchasable, true);
    const q = Math.max(1, Math.round(acres));   // $1 an acre a year, $2,400 at least
    assert.deepEqual([biz.choices[0].quantity, biz.choices[0].totalCents, biz.choices[0].minimumApplies], [q, Math.max(240000, q * 100), q * 100 < 240000]);
    assert.equal(d.plans.find((p) => p.key === 'starter').purchasable, false, 'a draft is not for sale');
    assert.equal(d.usage.acres, Math.round(acres));
  });

  test('only an owner may buy; the body cannot set the quantity; bad input is refused', async () => {
    for (const who of [manager, viewer, staff]) assert.equal((await who.post('/billing/checkout', { plan_key: 'enterprise' })).status, 403);
    assert.equal((await owner.post('/billing/checkout', { plan_key: 'enterprise', interval: 'week' })).status, 400);
    assert.equal((await owner.post('/billing/checkout', { plan_key: 'enterprise', interval: 'month' })).json.error, 'interval_invalid');
    assert.equal((await owner.post('/billing/checkout', { plan_key: 'starter' })).json.error, 'plan_not_for_sale');
  });

  test('checkout sells the linked price, with the acres as quantity, tax and promotion codes', async () => {
    const r = await owner.post('/billing/checkout', { plan_key: 'enterprise', quantity: 1_000_000 });
    assert.equal(r.status, 200, r.text);
    session = fake.sessions.get(r.data.id);
    const form = fake.requests.find((x) => x.method === 'POST' && x.path === '/v1/checkout/sessions').form;
    assert.equal(form['line_items[0][price]'], plan('enterprise', 'approved').stripe_prices.per_acre);
    assert.equal(form['line_items[0][quantity]'], String(Math.max(1, Math.round(acres))));
    assert.deepEqual([form['automatic_tax[enabled]'], form.billing_address_collection, form['tax_id_collection[enabled]'],
      form['customer_update[address]'], form.allow_promotion_codes], ['true', 'required', 'true', 'auto', 'true']);
  });

  test('once paid, the subscription is on the version its price sells', async () => {
    fake.paySession(session.id);
    const r = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: fake.sessions.get(session.id) });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const sub = await one('SELECT plan_key, plan_version_id, quantity, status FROM billing.subscription WHERE tenant_id = $1', [owner.tenant]);
    assert.deepEqual([sub.plan_key, sub.plan_version_id, sub.status], ['enterprise', plan('enterprise', 'approved').id, 'active']);
    assert.equal((await one('SELECT platform.plan_for($1) AS id', [owner.tenant])).id, sub.plan_version_id);
  });
});

describe('the quantity follows the account: more is charged now, pro-rata (pay-proration.md)', () => {
  let subId;
  const updates = () => fake.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${subId}`);
  before(async () => { subId = (await one('SELECT stripe_subscription_id AS id FROM billing.subscription WHERE tenant_id = $1', [owner.tenant])).id; });

  test('nothing changes while the account is the same', async () => {
    const r = await fake.postEvent(HOOK, SECRET, { type: 'invoice.upcoming', object: { object: 'invoice', customer: customerId(), subscription: subId } });
    assert.equal(r.status, 200);
    assert.equal(updates().length, 0);
  });

  test('more acres measured: the subscription item gets the new quantity, charged now', async () => {
    const farm = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [owner.tenant])).id;
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Big field', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
      [owner.tenant, farm, JSON.stringify(square(-93.9, 42.3, 0.036))]);
    const acres = await landAcres(owner.tenant);
    assert.ok(acres > 2400, 'past the minimum');
    const r = await fake.postEvent(HOOK, SECRET, { type: 'invoice.upcoming', object: { object: 'invoice', customer: customerId(), subscription: subId } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal((await eventRow(r.id)).outcome, 'quantity_charged');
    const [u] = updates();
    assert.deepEqual([u.form['items[0][quantity]'], u.form.proration_behavior], [String(Math.round(acres)), 'always_invoice']);
    assert.equal(fake.subscriptions.get(subId).items.data[0].quantity, Math.round(acres));
    // Stripe tells us the subscription changed: synced, and nothing more to change.
    const again = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.updated', object: fake.subscriptions.get(subId) });
    assert.equal((await eventRow(again.id)).outcome, 'synced');
    assert.equal(updates().length, 1);
    assert.equal((await one('SELECT quantity FROM billing.subscription WHERE stripe_subscription_id = $1', [subId])).quantity, Math.round(acres));
  });

  test('a zone drawn over land already counted is not billed again', async () => {
    const before = (await owner.get('/billing/plans')).data.usage.acres;
    const big = await one(`SELECT farm_id, ST_AsGeoJSON(geom) AS g FROM farm.zone WHERE tenant_id = $1 AND name = 'Big field'`, [owner.tenant]);
    // A test plot with the same outline, and a smaller one inside it.
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Plot copy', 'test-plot', ST_GeomFromGeoJSON($3)::geography),
                                                                                    ($1, $2, 'Plot inside', 'barn', ST_GeomFromGeoJSON($4)::geography)`,
      [owner.tenant, big.farm_id, big.g, JSON.stringify(square(-93.89, 42.31, 0.005))]);
    try {
      const d = (await owner.get('/billing/plans')).data;
      assert.equal(d.usage.acres, before, 'the same land, the same acres');
      assert.equal(d.plans.find((p) => p.key === 'enterprise').choices[0].quantity, before);
      const sum = (await one(`SELECT (sum(ST_Area(geom)) / 4046.8564)::float8 AS a FROM farm.zone WHERE tenant_id = $1`, [owner.tenant])).a;
      assert.ok(sum > before * 1.5, 'adding the zones up would have charged far more');
      const r = await fake.postEvent(HOOK, SECRET, { type: 'invoice.upcoming', object: { object: 'invoice', customer: customerId(), subscription: subId } });
      assert.notEqual((await eventRow(r.id)).outcome, 'quantity_updated', 'nothing to change');
      assert.equal(updates().length, 1);
    } finally { await db.query(`DELETE FROM farm.zone WHERE tenant_id = $1 AND name IN ('Plot copy', 'Plot inside')`, [owner.tenant]); }
  });

  test('the daily pass finds the same and changes nothing', async () => {
    const { refreshAllQuantities } = await import('../../api/v1/billing/stripe.mjs');
    assert.equal(await refreshAllQuantities(), 0);
    assert.equal(updates().length, 1);
  });

  // The Stripe customer of the demo buyer.
  function customerId() { return [...fake.customers.keys()][0]; }
});

describe('credit packs', () => {
  const lots = () => db.query(`SELECT credits, remaining, created_at, expires_at FROM billing.credit_lot WHERE tenant_id = $1 AND source = 'pack'`, [owner.tenant]).then((r) => r.rows);
  let packSession;

  test('only approved packs with a price are listed, with when bought credits expire', async () => {
    const d = (await owner.get('/billing/packs')).data;
    assert.deepEqual(d.packs.map((p) => [p.name, p.credits, p.usd]), [['500 credits', 500, 50]]);
    assert.equal(d.charging, true);
    assert.equal(d.validMonths, 12);
    const days = (new Date(d.expiresIfBoughtToday) - Date.now()) / 86_400_000;
    assert.ok(days > 360 && days < 370, String(days));
    assert.equal(Object.hasOwn(d.packs[0], 'stripe_price_id'), false);
  });

  test('buying: owner only, approved packs only, one-time payment with tax', async () => {
    const id = (await owner.get('/billing/packs')).data.packs[0].id;
    for (const who of [manager, viewer, staff]) assert.equal((await who.post('/billing/packs/checkout', { pack_id: id })).status, 403);
    assert.equal((await owner.post('/billing/packs/checkout', { pack_id: 'nope' })).status, 400);
    assert.equal((await owner.post('/billing/packs/checkout', { pack_id: pack('credits-10000').id })).json.error, 'pack_not_for_sale');
    const r = await owner.post('/billing/packs/checkout', { pack_id: id });
    assert.equal(r.status, 200, r.text);
    packSession = fake.sessions.get(r.data.id);
    assert.equal(packSession.mode, 'payment');
    const again = await owner.post('/billing/packs/checkout', { pack_id: id });
    assert.equal(again.data.id, r.data.id, 'the open page is reused');
    const form = fake.requests.filter((x) => x.method === 'POST' && x.path === '/v1/checkout/sessions').at(-1).form;
    assert.deepEqual([form.mode, form['automatic_tax[enabled]'], form.allow_promotion_codes], ['payment', 'true', 'true']);
  });

  test('an account whose plan charges nothing cannot buy a pack', async () => {
    const id = (await rival.get('/billing/packs')).data.packs[0].id;
    await db.query(`UPDATE iam.tenant SET plan = 'starter' WHERE id = $1`, [rival.tenant]);   // a draft plan
    try {
      const r = await rival.post('/billing/packs/checkout', { pack_id: id });
      assert.deepEqual([r.status, r.json.error], [409, 'packs_need_a_paid_plan']);
    } finally { await db.query(`UPDATE iam.tenant SET plan = 'buyer' WHERE id = $1`, [rival.tenant]); }
  });

  test('not paid yet: no credits', async () => {
    fake.paySession(packSession.id, { paid: false });
    const r = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: packSession });
    assert.equal((await eventRow(r.id)).outcome, 'pack_awaiting_payment');
    assert.equal((await lots()).length, 0);
  });

  test('paid: the credits arrive once, expiring 12 months after the purchase', async () => {
    const before = (await owner.get('/billing/credits')).data.available;
    fake.sessions.get(packSession.id).payment_status = 'paid';
    const paid = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.async_payment_succeeded', object: packSession });
    assert.equal((await eventRow(paid.id)).outcome, 'pack_granted');
    for (const type of ['checkout.session.completed', 'checkout.session.async_payment_succeeded']) {
      const r = await fake.postEvent(HOOK, SECRET, { type, object: packSession });
      assert.equal((await eventRow(r.id)).outcome, 'pack_already_granted');
    }
    const [lot] = await lots();
    assert.equal((await lots()).length, 1);
    assert.deepEqual([lot.credits, lot.remaining], [500, 500]);
    const months = (lot.expires_at.getUTCFullYear() - lot.created_at.getUTCFullYear()) * 12 + lot.expires_at.getUTCMonth() - lot.created_at.getUTCMonth();
    assert.equal(months, 12);
    const shown = (await owner.get('/billing/credits')).data;
    assert.equal(shown.available, before + 500);
    assert.ok(shown.lots.some((l) => l.source === 'pack' && l.remaining === 500 && l.created_at));
    // The same pack bought again soon after: a new checkout page, not the paid one.
    const again = await owner.post('/billing/packs/checkout', { pack_id: (await owner.get('/billing/packs')).data.packs[0].id });
    assert.equal(again.status, 200, again.text);
    assert.notEqual(again.data.id, packSession.id);
  });

  test('a pack paid in full by a promotion code grants its credits, once', async () => {
    // The page opened at the end of the test above, completed with nothing to pay (a 100% code).
    const id = (await owner.get('/billing/packs')).data.packs[0].id;
    const r = await owner.post('/billing/packs/checkout', { pack_id: id });
    assert.equal(r.status, 200, r.text);
    const s = fake.sessions.get(r.data.id);
    assert.notEqual(s.id, packSession.id);
    fake.paySession(s.id);
    s.payment_status = 'no_payment_required';
    const done = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: s });
    assert.equal((await eventRow(done.id)).outcome, 'pack_granted');
    const again = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: s });
    assert.equal((await eventRow(again.id)).outcome, 'pack_already_granted');
    const got = await db.query(`SELECT credits FROM billing.credit_lot WHERE tenant_id = $1 AND ref = $2`, [owner.tenant, `pack:${s.id}`]);
    assert.deepEqual(got.rows.map((x) => x.credits), [500]);
    // Out of the way of the tests below, which count this account's pack credits.
    await db.query(`DELETE FROM billing.credit_lot WHERE tenant_id = $1 AND ref = $2`, [owner.tenant, `pack:${s.id}`]);
  });

  test('expired pack credits stop counting and cannot be spent', async () => {
    const credits = await import('../../api/v1/billing/credits.mjs');
    const before = (await owner.get('/billing/credits')).data.available;
    await db.query(`UPDATE billing.credit_lot SET expires_at = now() - interval '1 second' WHERE tenant_id = $1 AND source = 'pack'`, [owner.tenant]);
    const after = (await owner.get('/billing/credits')).data.available;
    assert.equal(after, before - 500);
    const h = await credits.hold({ tenant: { id: owner.tenant } }, { capability: 'report.field', ref: 'too-much', min: after + 1, max: after + 1 });
    assert.equal(h.refused, true);
  });

  test('a payment from a customer we do not know is recorded, not granted', async () => {
    const s = { ...packSession, id: 'cs_stranger', customer: 'cus_stranger' };
    fake.sessions.set(s.id, s);
    const r = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: s });
    assert.equal((await eventRow(r.id)).outcome, 'unknown_customer');
  });

  test('a paid pack whose price is not linked fails and is kept, so the credits are not lost', async () => {
    const s = { ...packSession, id: 'cs_orphan', metadata: { pack_id: 'x' },
      line_items: { object: 'list', data: [{ price: { id: 'price_orphan' }, quantity: 1 }] } };
    fake.sessions.set(s.id, s);
    const r = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: s });
    assert.equal(r.status, 500);
    assert.match((await eventRow(r.id)).error, /unknown_pack_price/);
  });
});

describe('every plan shape at checkout, with the quantity from the account', () => {
  // The rival account: a small farm of its own, so Pro's acre bands can be tried.
  let farm;
  const checkouts = () => fake.requests.filter((x) => x.method === 'POST' && x.path === '/v1/checkout/sessions');
  const priceOf = (key, slot) => plan(key, 'approved').stripe_prices[slot];
  before(async () => {
    for (const key of ['growth', 'starter']) {
      const r = await staff.post(`/platform/plans/${plan(key).id}/approve`, { confirm: plan(key).name });
      assert.equal(r.status, 200, r.text);
    }
    await refresh();
    farm = (await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Rival home farm') RETURNING id`, [rival.tenant])).id;
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Small field', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
      [rival.tenant, farm, JSON.stringify(square(-94.5, 41.5, 0.005))]);
  });

  test('Pro: the band is chosen from the acres, one of it', async () => {
    const acres = Math.round(await landAcres(rival.tenant));
    assert.ok(acres > 0 && acres <= 160, String(acres));
    const choice = (await rival.get('/billing/plans')).data.plans.find((p) => p.key === 'growth').choices[0];
    assert.deepEqual([choice.basis, choice.slot, choice.bandUpTo, choice.acres, choice.totalCents], ['acre_band', 'band:160', 160, acres, 42000]);
    const r = await rival.post('/billing/checkout', { plan_key: 'growth' });
    assert.equal(r.status, 200, r.text);
    const form = checkouts().at(-1).form;
    assert.deepEqual([form['line_items[0][price]'], form['line_items[0][quantity]']], [priceOf('growth', 'band:160'), '1']);
  });

  test('Buyer: the quantity is the number of supplier farms', async () => {
    const { id: sup } = await one(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Rival supplier') RETURNING id`, [rival.tenant]);
    for (const n of [1, 2, 3]) await db.query(`INSERT INTO farm.farm_profile (tenant_id, name, supplier_id) VALUES ($1, $2, $3)`, [rival.tenant, `Supplier farm ${n}`, sup]);
    const choice = (await rival.get('/billing/plans')).data.plans.find((p) => p.key === 'buyer').choices[0];
    assert.deepEqual([choice.basis, choice.farms, choice.quantity, choice.minimumApplies, choice.unitCents, choice.firstUnits, choice.afterCents],
      ['per_supplier_farm', 3, 3, true, 9000, 250, 6000]);
    const r = await rival.post('/billing/checkout', { plan_key: 'buyer' });
    assert.equal(r.status, 200, r.text);
    const form = checkouts().at(-1).form;
    assert.deepEqual([form['line_items[0][price]'], form['line_items[0][quantity]']], [priceOf('buyer', 'per_supplier_farm'), '3']);
  });

  test('Basic: monthly unless yearly is asked for, quantity 1', async () => {
    assert.equal((await rival.post('/billing/checkout', { plan_key: 'starter' })).status, 200);
    assert.deepEqual([checkouts().at(-1).form['line_items[0][price]'], checkouts().at(-1).form['line_items[0][quantity]']], [priceOf('starter', 'monthly'), '1']);
    assert.equal((await rival.post('/billing/checkout', { plan_key: 'starter', interval: 'year' })).status, 200);
    assert.deepEqual([checkouts().at(-1).form['line_items[0][price]'], checkouts().at(-1).form['line_items[0][quantity]']], [priceOf('starter', 'yearly'), '1']);
  });

  test('Pro: more land moves the subscription to the next band now, the difference charged pro-rata', async () => {
    const r = await rival.post('/billing/checkout', { plan_key: 'growth' });
    assert.equal(r.status, 200, r.text);
    fake.paySession(r.data.id);
    const paid = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: fake.sessions.get(r.data.id) });
    assert.equal(paid.status, 200, JSON.stringify(paid.json));
    const subId = fake.sessions.get(r.data.id).subscription;
    assert.equal((await one('SELECT plan_key FROM billing.subscription WHERE stripe_subscription_id = $1', [subId])).plan_key, 'growth');
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'New ground', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
      [rival.tenant, farm, JSON.stringify(square(-94.45, 41.45, 0.012))]);
    const acres = Math.round(await landAcres(rival.tenant));
    assert.ok(acres > 160 && acres <= 640, String(acres));
    const up = await fake.postEvent(HOOK, SECRET, { type: 'invoice.upcoming', object: { object: 'invoice', customer: fake.subscriptions.get(subId).customer, subscription: subId } });
    assert.equal((await eventRow(up.id)).outcome, 'quantity_charged');
    const u = fake.requests.filter((x) => x.method === 'POST' && x.path === `/v1/subscriptions/${subId}`).at(-1).form;
    assert.deepEqual([u['items[0][price]'], u['items[0][quantity]'], u.proration_behavior], [priceOf('growth', 'band:640'), '1', 'always_invoice']);
  });
});

describe('the customer portal', () => {
  test('without its named configuration there is no portal', async () => {
    const r = await owner.post('/billing/portal', {});
    assert.deepEqual([r.status, r.json.error], [503, 'portal_not_set_up']);
  });

  test('switching plans does not need the portal: the app makes the switch itself', async () => {
    const r = await owner.post('/billing/change-plan', { plan_key: 'buyer' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.kind, 'now', 'a dearer plan is a preview of what is charged now');
  });

  test('the setup script makes it once: card, invoices, cancel at period end, no plan list, no proration', async () => {
    const stripe = await (await import('../../api/v1/billing/stripe.mjs')).getStripe();
    const a = await setup.setupPortal(stripe, quiet);
    const b = await setup.setupPortal(stripe, quiet);
    assert.equal(a.id, b.id, 'run again: the same configuration, brought up to date');
    assert.equal(fake.portalConfigs.size, 1);
    const f = fake.portalConfigs.get(a.id).features;
    assert.deepEqual([f.payment_method_update.enabled, f.invoice_history.enabled, f.subscription_cancel.mode, f.subscription_cancel.proration_behavior,
      f.subscription_update.enabled, f.subscription_update.proration_behavior], ['true', 'true', 'at_period_end', 'none', 'false', 'none']);
    // The portal's own plan list would keep the old quantity (Basic's 1 on Business):
    // switches start on the billing screen instead.
    assert.equal(f.subscription_update.products, undefined);
    assert.equal(fake.portalConfigs.get(a.id).name, setup.PORTAL_NAME);
    const r = await owner.post('/billing/portal', {});
    assert.equal(r.status, 200, r.text);
    const form = fake.requests.filter((x) => x.path === '/v1/billing_portal/sessions').at(-1).form;
    assert.equal(form.configuration, a.id);
    assert.equal((await manager.post('/billing/portal', {})).status, 403);
  });
});

describe('switching plans: worked out here, with the quantity from the account', () => {
  // Previews only here: what is charged and when is tested in pay-proration.test.mjs.
  const ownerSub = async () => fake.subscriptions.get((await one(`SELECT stripe_subscription_id AS id FROM billing.subscription WHERE tenant_id = $1 AND status = 'active'`, [owner.tenant])).id);
  const updatesOf = (sub) => fake.requests.filter((x) => x.method === 'POST' && x.path === `/v1/subscriptions/${sub.id}`).length;

  test('only an owner, only an approved plan, and not the plan they already have', async () => {
    for (const who of [manager, viewer, staff]) assert.equal((await who.post('/billing/change-plan', { plan_key: 'buyer' })).status, 403);
    assert.equal((await owner.post('/billing/change-plan', { plan_key: 'nope' })).json.error, 'plan_not_for_sale');
    assert.equal((await owner.post('/billing/change-plan', { plan_key: 'buyer', interval: 'week' })).status, 400);
    const same = await owner.post('/billing/change-plan', { plan_key: 'enterprise' });
    assert.deepEqual([same.status, same.json.error], [409, 'already_on_this_plan']);
  });

  test('Business to Buyer: the supplier-farm count as quantity, whatever the body says; nothing changed by a preview', async () => {
    const sub = await ownerSub(); const calls = updatesOf(sub);
    const farms = (await one('SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id IS NOT NULL', [owner.tenant])).n;
    const r = await owner.post('/billing/change-plan', { plan_key: 'buyer', quantity: 1 });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.kind, r.data.quantity], ['now', Math.max(1, farms)]);
    // '<kind>.<time>.<price>.<quantity>.<cents shown>.<signature>' (billing/proration.mjs).
    assert.match(r.data.quote, new RegExp(`^now\\.\\d+\\.${plan('buyer', 'approved').stripe_prices.per_supplier_farm}\\.${Math.max(1, farms)}\\.${r.data.charge.totalCents}\\.[\\w-]{43}$`));
    assert.equal(updatesOf(sub), calls);
  });

  test('to Business: the acres as quantity; to Basic monthly: 1, from the renewal', async () => {
    const r = await rival.post('/billing/change-plan', { plan_key: 'enterprise' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.kind, r.data.quantity], ['now', Math.round(await landAcres(rival.tenant))]);
    const basic = await owner.post('/billing/change-plan', { plan_key: 'starter', interval: 'month' });
    assert.equal(basic.status, 200, basic.text);
    assert.deepEqual([basic.data.kind, basic.data.quantity, basic.data.interval], ['at_renewal', 1, 'month']);
    assert.match(basic.data.quote, new RegExp(`\\.${plan('starter', 'approved').stripe_prices.monthly}\\.1\\.0\\.[\\w-]{43}$`));
  });

  test('a subscription set to end is not switched', async () => {
    const sub = await ownerSub();
    sub.cancel_at_period_end = true;
    try { assert.equal((await owner.post('/billing/change-plan', { plan_key: 'buyer' })).json.error, 'subscription_ending'); }
    finally { sub.cancel_at_period_end = false; }
  });
});

describe('invoices', () => {
  // The pro-rata charges made above (more land) are invoices in the stand-in too; these
  // tests start from none.
  before(() => { for (const [k, v] of fake.invoices) if (v.billing_reason === 'subscription_update') fake.invoices.delete(k); });

  test('from our own copy when Stripe does not answer', async () => {
    // The rival has a Stripe customer (its checkouts) and nothing kept from Stripe yet.
    fake.failNext['GET /v1/invoices'] = 1;
    const r = await rival.get('/billing/invoices');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data));
    assert.equal(fake.failNext['GET /v1/invoices'], 0, 'Stripe was asked');
  });

  test('come from Stripe, so one whose webhook has not arrived is shown', async () => {
    const customer = (await one('SELECT stripe_customer_id AS id FROM billing.customer WHERE tenant_id = $1', [owner.tenant])).id;
    fake.invoices.set('in_live', { id: 'in_live', object: 'invoice', customer, number: 'RF-1', status: 'paid', amount_due: 240000, amount_paid: 240000, currency: 'usd', created: 1_900_000_000 });
    fake.invoices.set('in_draft', { id: 'in_draft', object: 'invoice', customer, status: 'draft', created: 1_900_000_000 });
    const d = (await owner.get('/billing/invoices')).data;
    assert.deepEqual(d.map((i) => [i.number, i.status, i.amount_paid]), [['RF-1', 'paid', 240000]]);
    assert.equal((await rival.get('/billing/invoices')).data.length, 0, 'another customer sees none of them');
  });

  test('Stripe\'s list is kept a minute, so asking again and again does not ask Stripe again', async () => {
    const asked = () => fake.requests.filter((x) => x.method === 'GET' && x.path === '/v1/invoices').length;
    const before = asked();
    const answers = await Promise.all(Array.from({ length: 10 }, () => owner.get('/billing/invoices')));
    assert.ok(answers.every((r) => r.status === 200 && r.data.length === 1));
    assert.equal(asked(), before);
  });
});
