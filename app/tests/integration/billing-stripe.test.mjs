// Stripe, end to end against a stand-in (tests/fixtures/fake-stripe.mjs): checkout,
// the webhook (signature, retries, duplicates, out-of-order events), subscription sync,
// who may pay, the buying routes, and what the database lets customers do.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, PORT } = harness;
const SECRET = 'whsec_test_secret';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
  // A small pool, so a burst of webhook events would deadlock it if a delivery held a
  // connection while its handlers asked for another (review finding, 2026-12-20).
  PGPOOL_MAX: '3',
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const eventRow = (id) => one('SELECT handled, attempts, error, outcome, processed_at FROM billing.webhook_event WHERE stripe_event_id = $1', [id]);
// Billing tables customer connections may write (credits are held and settled inside a
// customer's request). Add to it only with a reason.
// billing.stream is the CRM's revenue streams, edited by people with crm.revenue.write.
const WRITABLE_BILLING = ['credit_entry', 'credit_hold', 'credit_lot', 'stream'];
const subRow = (id) => one('SELECT * FROM billing.subscription WHERE stripe_subscription_id = $1', [id]);

let fake, owner, manager, viewer, staff, rival;
before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  // Test database only: three plans approved, with their Stripe prices linked, so they can
  // be sold (approval through the control page is tested in billing-sell.test.mjs). The
  // demo account measures about 2,700 acres: too large for Pro, so checkouts use Basic
  // and Business.
  await db.query(`UPDATE platform.plan_version SET status = 'approved', approved_at = now() WHERE plan_key IN ('starter','growth','enterprise') AND version = 1`);
  await db.query(
    `INSERT INTO billing.stripe_price (plan_version_id, slot, shape, stripe_price_id, stripe_product_id, currency, billing_interval)
     SELECT p.id, l.slot, l.shape, l.price, 'prod_test', 'usd', l.iv FROM platform.plan_version p
       JOIN (VALUES ('starter','monthly','flat','price_starter','month'), ('starter','yearly','flat','price_starter_y','year'),
                    ('growth','band:160','acre_band','price_growth','year'), ('growth','band:640','acre_band','price_growth_640','year'),
                    ('growth','band:2000','acre_band','price_growth_2000','year'), ('enterprise','per_acre','per_acre','price_business','year')) AS l(plan_key, slot, shape, price, iv)
         ON l.plan_key = p.plan_key AND p.version = 1`);
  [owner, manager, viewer, staff, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'),
    login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
});
after(async () => { await stop(); await fake?.close(); });

describe('checkout', () => {
  test('only an owner of the account may start one; staff and other roles may not', async () => {
    for (const who of [manager, viewer, staff]) {
      const r = await who.post('/billing/checkout', { plan_key: 'starter' });
      assert.equal(r.status, 403, r.text);
    }
    assert.equal((await staff.post('/billing/portal', {})).status, 403);
    assert.equal((await staff.get('/billing/subscription')).data.canManage, false);
    assert.equal(fake.requests.length, 0, 'nothing reached Stripe');
  });

  test('a plan that is not approved is not for sale', async () => {
    assert.equal((await owner.post('/billing/checkout', { plan_key: 'buyer' })).status, 400);
    assert.equal((await owner.post('/billing/checkout', { plan_key: 'x'.repeat(5000) })).status, 400);
  });

  test('opens a Stripe checkout with the pinned version, keys, tax and promotion codes', async () => {
    const a = await owner.post('/billing/checkout', { plan_key: 'starter' });
    assert.equal(a.status, 200, a.text);
    const b = await owner.post('/billing/checkout', { plan_key: 'starter' });
    assert.equal(b.data.id, a.data.id, 'a second click gets the same session');
    assert.equal(fake.customers.size, 1, 'one Stripe customer');
    assert.equal(fake.sessions.size, 1, 'one session');
    const calls = fake.requests.filter((r) => r.method === 'POST');
    assert.ok(calls.every((r) => r.idempotencyKey && r.apiVersion === '2026-06-24.dahlia'), JSON.stringify(calls));
    const s = calls.find((r) => r.path === '/v1/checkout/sessions').form;
    assert.equal(s.allow_promotion_codes, 'true');
    assert.deepEqual([s['automatic_tax[enabled]'], s.billing_address_collection, s['tax_id_collection[enabled]']], ['true', 'required', 'true']);
    assert.equal(s['line_items[0][price]'], 'price_starter');
    assert.equal(s['line_items[0][quantity]'], '1');
    const cust = await one('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [owner.tenant]);
    assert.equal(cust.stripe_customer_id, [...fake.customers.keys()][0]);
  });

  const openSessions = () => [...fake.sessions.values()].filter((x) => x.status === 'open');

  test('choosing another plan closes the first checkout page, so both can never be paid', async () => {
    const starter = [...fake.sessions.values()][0];
    const g = await owner.post('/billing/checkout', { plan_key: 'enterprise' });
    assert.equal(g.status, 200, g.text);
    assert.notEqual(g.data.id, starter.id);
    assert.equal(fake.sessions.get(starter.id).status, 'expired');
    assert.deepEqual(openSessions().map((x) => x.id), [g.data.id]);
    // Back to the first plan within the same ten minutes: a new page, not the closed one.
    const s2 = await owner.post('/billing/checkout', { plan_key: 'starter' });
    assert.equal(s2.status, 200, s2.text);
    assert.ok(![starter.id, g.data.id].includes(s2.data.id));
    assert.deepEqual(openSessions().map((x) => x.id), [s2.data.id]);
  });

  test('a subscription Stripe has but we never heard of refuses checkout', async () => {
    const customer = (await one('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [owner.tenant])).stripe_customer_id;
    fake.subscriptions.set('sub_ghost', fake.subscription({ id: 'sub_ghost', customer, price: 'price_growth', status: 'active' }));
    try {
      const before = fake.sessions.size;
      const r = await owner.post('/billing/checkout', { plan_key: 'enterprise' });
      assert.deepEqual([r.status, r.json.error], [409, 'already_subscribed']);
      assert.equal(fake.sessions.size, before, 'no new checkout page');
    } finally { fake.subscriptions.delete('sub_ghost'); }
  });

  test('plan_key must be a short string', async () => {
    for (const plan_key of [['starter'], { k: 1 }, 7, null]) {
      const r = await owner.post('/billing/checkout', { plan_key });
      assert.equal(r.status, 400, JSON.stringify(plan_key));
    }
  });

  test("a Stripe failure says stripe_error and does not pass Stripe's own message on", async () => {
    fake.failNext['POST /v1/checkout/sessions'] = 1;
    const r = await owner.post('/billing/checkout', { plan_key: 'enterprise' });
    assert.equal(r.status, 502);
    assert.deepEqual(Object.keys(r.json).sort(), ['error', 'success']);
    assert.equal(r.json.error, 'stripe_error');
  });
});

describe('the webhook', () => {
  let customer;
  before(async () => { customer = (await one('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [owner.tenant])).stripe_customer_id; });

  test('refuses a bad signature and an old one, and records nothing', async () => {
    const object = fake.subscription({ customer, price: 'price_starter' });
    const bad = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object, signWith: 'whsec_wrong' });
    assert.equal(bad.status, 400);
    const old = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object, timestamp: Math.floor(Date.now() / 1000) - 3600 });
    assert.equal(old.status, 400);
    for (const r of [bad, old]) assert.equal(await eventRow(r.id), undefined);
  });

  test('answers 503 when no webhook secret is set', async () => {
    const { handleWebhook } = await import('../../api/v1/billing/webhook.mjs');
    const saved = process.env.STRIPE_WEBHOOK_SECRET;
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const res = { writeHead(code) { this.code = code; }, end() {} };
    try { await handleWebhook({ headers: {} }, res); } finally { process.env.STRIPE_WEBHOOK_SECRET = saved; }
    assert.equal(res.code, 503);
  });

  test('syncs the subscription as Stripe has it now, with the plan from the price', async () => {
    const live = fake.subscription({ id: 'sub_main', customer, price: 'price_starter', status: 'active', start: 1_900_000_000, end: 1_902_592_000 });
    fake.subscriptions.set('sub_main', live);
    // The event carries an older copy that claims another plan in its metadata.
    const stale = { ...live, status: 'incomplete', metadata: { plan_key: 'growth', tenant_id: rival.tenant } };
    const r = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object: stale });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const row = await subRow('sub_main');
    assert.equal(row.tenant_id, owner.tenant);
    assert.deepEqual([row.status, row.plan_key, row.stripe_price_id], ['active', 'starter', 'price_starter']);
    assert.equal(row.current_period_end.toISOString(), new Date(1_902_592_000_000).toISOString());
    assert.ok(row.plan_version_id);
    const ev = await eventRow(r.id);
    assert.deepEqual([ev.handled, ev.attempts, ev.error, ev.outcome], [true, 1, null, 'synced']);
    const plan = await one('SELECT platform.plan_for($1) AS id', [owner.tenant]);
    assert.equal(plan.id, row.plan_version_id);
  });

  test('an older event arriving late does not undo newer state', async () => {
    const r = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.updated', object: { ...fake.subscriptions.get('sub_main'), status: 'incomplete_expired' } });
    assert.equal(r.status, 200);
    assert.equal((await subRow('sub_main')).status, 'active');
  });

  test('a duplicate after success is acknowledged and not run again', async () => {
    const live = fake.subscriptions.get('sub_main');
    const first = await fake.postEvent(HOOK, SECRET, { id: 'evt_dup', type: 'customer.subscription.updated', object: live });
    assert.equal(first.status, 200);
    const reads = fake.requests.filter((x) => x.path === '/v1/subscriptions/sub_main').length;
    const again = await fake.postEvent(HOOK, SECRET, { id: 'evt_dup', type: 'customer.subscription.updated', object: live });
    assert.equal(again.status, 200);
    assert.equal(again.json.data.deduped, true);
    assert.equal(fake.requests.filter((x) => x.path === '/v1/subscriptions/sub_main').length, reads, 'Stripe not asked again');
    assert.equal((await eventRow('evt_dup')).attempts, 1);
  });

  test('two deliveries of one event at once run it once', async () => {
    const ev = { id: 'evt_twice', type: 'customer.subscription.updated', object: fake.subscriptions.get('sub_main') };
    const both = await Promise.all([fake.postEvent(HOOK, SECRET, ev), fake.postEvent(HOOK, SECRET, ev)]);
    for (const r of both) assert.ok([200, 409].includes(r.status), String(r.status));
    const row = await eventRow('evt_twice');
    assert.deepEqual([row.handled, row.attempts], [true, 1]);
  });

  test('a handler that fails is kept, and runs again on Stripe\'s retry', async () => {
    fake.subscriptions.set('sub_main', { ...fake.subscriptions.get('sub_main'), cancel_at_period_end: true });
    fake.failNext['GET /v1/subscriptions'] = 1;
    const ev = { id: 'evt_retry', type: 'customer.subscription.updated', object: fake.subscriptions.get('sub_main') };
    const first = await fake.postEvent(HOOK, SECRET, ev);
    assert.equal(first.status, 500);
    let row = await eventRow('evt_retry');
    assert.deepEqual([row.handled, row.attempts, row.processed_at], [false, 1, null]);
    assert.ok(row.error);
    assert.equal((await subRow('sub_main')).cancel_at_period_end, false, 'nothing changed yet');
    const retry = await fake.postEvent(HOOK, SECRET, ev);
    assert.equal(retry.status, 200, JSON.stringify(retry.json));
    row = await eventRow('evt_retry');
    assert.deepEqual([row.handled, row.attempts, row.error, row.outcome], [true, 2, null, 'synced']);
    assert.equal((await subRow('sub_main')).cancel_at_period_end, true);
  });

  test('a price we do not know fails and is kept, rather than leaving a customer without a plan', async () => {
    fake.subscriptions.set('sub_odd', fake.subscription({ id: 'sub_odd', customer, price: 'price_unknown' }));
    const r = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object: fake.subscriptions.get('sub_odd') });
    assert.equal(r.status, 500);
    assert.match((await eventRow(r.id)).error, /unknown_price/);
    assert.equal(await subRow('sub_odd'), undefined);
  });

  test('events for a customer we do not know are recorded, not dropped and not retried', async () => {
    fake.subscriptions.set('sub_stranger', fake.subscription({ id: 'sub_stranger', customer: 'cus_stranger', price: 'price_starter' }));
    const r = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object: fake.subscriptions.get('sub_stranger') });
    assert.equal(r.status, 200);
    const row = await eventRow(r.id);
    assert.deepEqual([row.handled, row.outcome], [true, 'unknown_customer']);
    assert.equal(await subRow('sub_stranger'), undefined);
    fake.invoices.set('in_stranger', { id: 'in_stranger', object: 'invoice', customer: 'cus_stranger', status: 'paid' });
    const inv = await fake.postEvent(HOOK, SECRET, { type: 'invoice.paid', object: fake.invoices.get('in_stranger') });
    assert.equal((await eventRow(inv.id)).outcome, 'unknown_customer');
  });

  test('a checkout that completes syncs its subscription; an unhandled type is recorded as ignored', async () => {
    const done = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: { id: 'cs_x', mode: 'subscription', subscription: 'sub_main', customer } });
    assert.equal((await eventRow(done.id)).outcome, 'synced');
    const other = await fake.postEvent(HOOK, SECRET, { type: 'charge.refunded', object: { id: 'ch_1' } });
    assert.equal(other.status, 200);
    assert.deepEqual([(await eventRow(other.id)).handled, (await eventRow(other.id)).outcome], [true, 'ignored']);
  });

  test('invoices are kept for their own account only', async () => {
    fake.invoices.set('in_1', { id: 'in_1', object: 'invoice', customer, number: 'A-1', status: 'paid', amount_due: 1000, amount_paid: 1000, currency: 'usd' });
    const r = await fake.postEvent(HOOK, SECRET, { type: 'invoice.paid', object: fake.invoices.get('in_1') });
    assert.equal(r.status, 200);
    assert.equal((await owner.get('/billing/invoices')).data.length, 1);
    assert.equal((await rival.get('/billing/invoices')).data.length, 0);
    assert.equal((await rival.get('/billing/subscription')).data.subscription, null);
  });

  test('an older invoice event arriving late does not show a paid invoice as open', async () => {
    const stale = { ...fake.invoices.get('in_1'), status: 'open', amount_paid: 0 };
    const r = await fake.postEvent(HOOK, SECRET, { type: 'invoice.finalized', object: stale });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const row = await one('SELECT status, amount_paid FROM billing.invoice WHERE stripe_invoice_id = $1', ['in_1']);
    assert.deepEqual([row.status, Number(row.amount_paid)], ['paid', 1000]);
    // An invoice Stripe no longer has (a deleted draft) is recorded, not retried forever.
    const gone = await fake.postEvent(HOOK, SECRET, { type: 'invoice.updated', object: { id: 'in_gone', customer } });
    assert.equal(gone.status, 200);
    assert.equal((await eventRow(gone.id)).outcome, 'not_found_at_stripe');
  });

  test('a second live subscription for one account is recorded as a duplicate', async () => {
    fake.subscriptions.set('sub_second', fake.subscription({ id: 'sub_second', customer, price: 'price_growth' }));
    const r = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.created', object: fake.subscriptions.get('sub_second') });
    assert.equal(r.status, 200);
    assert.deepEqual([(await eventRow(r.id)).handled, (await eventRow(r.id)).outcome], [true, 'duplicate_subscription']);
    // Staff cancel it at Stripe; the cancel arrives and the account is back to one.
    fake.subscriptions.set('sub_second', { ...fake.subscriptions.get('sub_second'), status: 'canceled' });
    const c = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.deleted', object: fake.subscriptions.get('sub_second') });
    assert.equal((await eventRow(c.id)).outcome, 'synced');
  });

  test('a delivery that never finished is taken over once its lease runs out', async () => {
    const ev = { id: 'evt_lease', type: 'customer.subscription.updated', object: fake.subscriptions.get('sub_main') };
    await db.query(`INSERT INTO billing.webhook_event (stripe_event_id, type, attempts, claimed_until)
                    VALUES ($1, $2, 1, now() + interval '1 minute')`, [ev.id, ev.type]);
    const busy = await fake.postEvent(HOOK, SECRET, ev);
    assert.deepEqual([busy.status, busy.json.error], [409, 'in_progress']);
    await db.query(`UPDATE billing.webhook_event SET claimed_until = now() - interval '1 second' WHERE stripe_event_id = $1`, [ev.id]);
    const again = await fake.postEvent(HOOK, SECRET, ev);
    assert.equal(again.status, 200, JSON.stringify(again.json));
    const row = await eventRow(ev.id);
    assert.deepEqual([row.handled, row.attempts], [true, 2]);
  });

  test('more events at once than the pool has connections all complete, and the app keeps answering', async () => {
    fake.delayMs['GET /v1/subscriptions'] = 300;
    try {
      const live = fake.subscriptions.get('sub_main');
      const deliveries = Array.from({ length: 9 }, (_, i) =>
        fake.postEvent(HOOK, SECRET, { id: `evt_burst_${i}`, type: 'customer.subscription.updated', object: live }));
      const t0 = Date.now();
      const meanwhile = owner.get('/billing/subscription');
      const [results, screen] = await Promise.all([Promise.all(deliveries), meanwhile]);
      assert.deepEqual(results.map((r) => r.status), Array(9).fill(200));
      assert.equal(screen.status, 200);
      assert.ok(Date.now() - t0 < 15_000, `took ${Date.now() - t0} ms`);
      const done = await one(`SELECT count(*)::int AS n FROM billing.webhook_event WHERE stripe_event_id LIKE 'evt_burst_%' AND handled`);
      assert.equal(done.n, 9);
    } finally { delete fake.delayMs['GET /v1/subscriptions']; }
  });
});

describe('after subscribing', () => {
  test('a second checkout is refused while the subscription lives', async () => {
    const before = fake.sessions.size;
    const r = await owner.post('/billing/checkout', { plan_key: 'enterprise' });
    assert.equal(r.status, 409);
    assert.equal(r.json.error, 'already_subscribed');
    assert.equal(fake.sessions.size, before);
  });
  test('the subscription screen says the plan', async () => {
    const s = (await owner.get('/billing/subscription')).data;
    assert.deepEqual([s.activePlanKey, s.canManage], ['starter', true]);
  });
});

describe('buying routes', () => {
  test('buying through them is for an owner only', async () => {
    for (const who of [manager, viewer, staff]) {
      for (const p of ['/billing/packs/checkout', '/billing/trial/card']) {
        const r = await who.post(p, {});
        assert.deepEqual([r.status, r.json.error], [403, 'billing_admin_required'], p);
      }
    }
  });
});

describe('what the database lets a customer connection do', () => {
  test('read its own billing rows, never write them, and never see the webhook log', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const as = (sql) => withTenantConn({ tenant: { id: owner.tenant } }, (c) => c.query(sql));
    const mine = (await one('SELECT count(*)::int AS n FROM billing.subscription WHERE tenant_id = $1', [owner.tenant])).n;
    assert.ok(mine >= 1);
    assert.equal((await as('SELECT count(*)::int AS n FROM billing.subscription')).rows[0].n, mine, 'its own rows, and only those');
    await assert.rejects(as(`UPDATE billing.subscription SET status = 'active'`), /permission denied/);
    await assert.rejects(as(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, status) VALUES ('${owner.tenant}', 'c', 'free', 'active')`), /permission denied/);
    await assert.rejects(as(`DELETE FROM billing.customer`), /permission denied/);
    await assert.rejects(as(`UPDATE billing.invoice SET status = 'paid'`), /permission denied/);
    await assert.rejects(as('SELECT 1 FROM billing.webhook_event'), /permission denied/);
  });

  test('only the credit and revenue-stream tables are writable by customer connections, and new billing tables are not', async () => {
    const w = await db.query(`SELECT DISTINCT table_name FROM information_schema.role_table_grants
                               WHERE grantee = 'farm_app' AND table_schema = 'billing'
                                 AND privilege_type IN ('INSERT','UPDATE','DELETE') ORDER BY 1`);
    assert.deepEqual(w.rows.map((r) => r.table_name), WRITABLE_BILLING);
    await db.query('CREATE TABLE billing.zz_rights_probe (id int)');
    try {
      const r = await one(`SELECT has_table_privilege('farm_app', 'billing.zz_rights_probe', 'SELECT') AS sel,
                                  has_table_privilege('farm_app', 'billing.zz_rights_probe', 'INSERT') AS ins`);
      assert.deepEqual([r.sel, r.ins], [true, false]);
    } finally { await db.query('DROP TABLE billing.zz_rights_probe'); }
  });
});

describe('which plan an account is on', () => {
  test('a checkout never paid does not take away the plan the account had', async () => {
    const plan = async () => (await one('SELECT platform.plan_for($1) AS id', [rival.tenant])).id;
    const had = await plan();
    assert.ok(had);
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status)
                    VALUES ($1, 'cus_r', 'sub_r1', 'starter', 'incomplete')`, [rival.tenant]);
    assert.equal(await plan(), had);
    await db.query(`UPDATE billing.subscription SET status = 'canceled' WHERE stripe_subscription_id = 'sub_r1'`);
    assert.equal(await plan(), null, 'a subscription that ended leaves no plan');
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status, created_at)
                    VALUES ($1, 'cus_r', 'sub_r0', 'growth', 'active', now() - interval '1 day')`, [rival.tenant]);
    assert.equal(await plan(), (await one(`SELECT id FROM platform.plan_version WHERE plan_key = 'growth' AND status = 'approved'`)).id,
      'the live one counts, even when not the newest');
  });
});

describe('a subscription that exists but gives no plan', () => {
  test('unpaid: no plan, no Subscribe, and checkout refuses without claiming a plan', async () => {
    await db.query(`UPDATE billing.subscription SET status = 'unpaid' WHERE stripe_subscription_id = 'sub_r0'`);
    const s = (await rival.get('/billing/subscription')).data;
    assert.deepEqual([s.activePlanKey, s.blocksCheckout, s.subscription.status], [null, true, 'unpaid']);
    assert.equal((await one('SELECT platform.plan_for($1) AS id', [rival.tenant])).id, null);
    const r = await rival.post('/billing/checkout', { plan_key: 'starter' });
    assert.deepEqual([r.status, r.json.error], [409, 'already_subscribed']);
    assert.equal((await owner.get('/billing/subscription')).data.blocksCheckout, true);
  });
});
