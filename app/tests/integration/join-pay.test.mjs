// Where the three payment packages meet (docs/core/join-pay.md): selling plans and packs
// (pay-sell), the card check at the start of a trial (pay-trial-card) and the account's
// payment state (pay-lifecycle). Each is tested on its own elsewhere; this asks the seams,
// against the stand-in Stripe (tests/fixtures/fake-stripe.mjs).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { approvePlan, pricesFor } from '../fixtures/stripe-plans.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, PORT, square } = harness;
const SECRET = 'whsec_test_join_pay';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
  TRIAL_CARD_SECRET: 'join-pay-test-secret-0123456789abcdef',
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const SQL = new URL('../../api/v1/db/sql/', import.meta.url);

let fake, staff, catalogue;
const plan = (key) => catalogue.plans.find((p) => p.plan_key === key && p.status === 'approved');
const completed = (object) => fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object });
const subsOf = async (tenant) => (await one('SELECT count(*)::int AS n FROM billing.subscription WHERE tenant_id = $1', [tenant])).n;
const packLotsOf = async (tenant) => (await one(`SELECT count(*)::int AS n FROM billing.credit_lot WHERE tenant_id = $1 AND source = 'pack'`, [tenant])).n;
const cardOf = async (tenant) => (await one('SELECT state FROM platform.trial_card_check WHERE tenant_id = $1', [tenant]))?.state ?? null;
const zone = (who, farm, lon) => who.post(`/farm/farms/${farm}/zones`, { name: 'Z', type: 'crop', geom: square(lon, 42, 0.001) });

async function account(slug, { plan: p = 'trial', status = 'trial' } = {}) {
  await db.query('INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $1, $2, $3)', [slug, p, status]);
  return login('owner', slug);
}
// Subscribe through checkout, as a customer does: the plan comes from the linked price.
async function subscribe(who, planKey) {
  const r = await who.post('/billing/checkout', { plan_key: planKey });
  assert.equal(r.status, 200, r.text);
  const session = fake.paySession(r.data.id);
  const e = await completed(session);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  return { session, outcome: e.json.data.outcome, sub: session.subscription };
}

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = 'farm-setup'`);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, 'farm-setup' FROM platform.plan_version ON CONFLICT DO NOTHING`);
  staff = await login('admin', 'demo-buyer');
  const drafts = (await staff.get('/platform/catalogue')).data;
  // Approved the owner's way: matching Stripe prices linked, then approved on the control page.
  for (const key of ['starter', 'enterprise']) {
    const r = await approvePlan(staff, fake, drafts.plans.find((p) => p.plan_key === key && p.status === 'draft'));
    assert.equal(r.status, 200, r.text);
  }
  const pack = drafts.packs.find((p) => p.pack_key === 'credits-500');
  assert.equal((await staff.put(`/platform/packs/${pack.id}/stripe-prices`, { prices: pricesFor(fake, { pack }) })).status, 200);
  assert.equal((await staff.post(`/platform/packs/${pack.id}/approve`, { confirm: pack.name })).status, 200);
  catalogue = (await staff.get('/platform/catalogue')).data;
});
after(async () => { await stop(); await fake?.close(); });

describe('one checkout.session.completed, three handlers: each takes only its own', () => {
  let t;
  before(async () => { t = await account('join-three'); });

  test('a card check page: checked, and no subscription or pack is made', async () => {
    const r = await t.post('/billing/trial/card', {});
    assert.equal(r.status, 200, r.text);
    const e = await completed(fake.completeSetup(r.data.id, {}));
    assert.equal(e.json.data.outcome, 'trial_card_checked', 'the subscription and pack handlers ignored it');
    assert.equal(await cardOf(t.tenant), 'checked');
    assert.deepEqual([await subsOf(t.tenant), await packLotsOf(t.tenant)], [0, 0]);
  });

  test('a subscription page: synced from its linked price; the card and pack handlers ignore it', async () => {
    const { outcome } = await subscribe(t, 'starter');
    assert.equal(outcome, 'synced');
    const sub = await one('SELECT plan_key, plan_version_id FROM billing.subscription WHERE tenant_id = $1', [t.tenant]);
    assert.deepEqual([sub.plan_key, sub.plan_version_id], ['starter', plan('starter').id]);
    assert.equal(await packLotsOf(t.tenant), 0);
    assert.equal((await t.get('/billing/trial/card')).data.required, false, 'no longer on the trial');
  });

  test('a pack page: granted once; no second subscription, the card check untouched', async () => {
    const id = (await t.get('/billing/packs')).data.packs[0].id;
    const r = await t.post('/billing/packs/checkout', { pack_id: id });
    assert.equal(r.status, 200, r.text);
    const e = await completed(fake.paySession(r.data.id));
    assert.equal(e.json.data.outcome, 'pack_granted');
    assert.deepEqual([await subsOf(t.tenant), await packLotsOf(t.tenant), await cardOf(t.tenant)], [1, 1, 'checked']);
  });
});

describe('a trial that pays', () => {
  let t, sub, farm;
  before(async () => {
    t = await account('join-first-pay');
    farm = (await t.post('/farm/farms', { name: 'Home' })).data.id;
  });

  test('before paying, without a checked card, no zone', async () => {
    const r = await zone(t, farm, -94.1);
    assert.equal(r.json.error, 'card_check_required');
    // This server can run the check, so the refusal and the card step both offer it.
    assert.match(r.json.detail, /Add a card/);
    const card = (await t.get('/billing/trial/card')).data;
    assert.equal(card.required && card.configured && !card.checked, true, JSON.stringify(card));
  });

  test('the first payment of a plan bought by its linked price makes it active, with that plan', async () => {
    ({ sub } = await subscribe(t, 'starter'));
    const customer = fake.subscriptions.get(sub).customer;
    fake.invoices.set('in_join_1', { id: 'in_join_1', object: 'invoice', customer, status: 'paid', amount_due: 1900, amount_paid: 1900,
      currency: 'usd', attempt_count: 1, next_payment_attempt: null, parent: { type: 'subscription_details', subscription_details: { subscription: sub } } });
    const e = await fake.postEvent(HOOK, SECRET, { type: 'invoice.paid', object: fake.invoices.get('in_join_1') });
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [t.tenant])).status, 'active');
    assert.equal((await t.get('/account/status')).data.state, 'active');
    assert.equal((await one('SELECT platform.plan_for($1) AS id', [t.tenant])).id, plan('starter').id);
  });

  test('a paying account draws zones with no card check, and claims no trial land', async () => {
    assert.equal((await zone(t, farm, -94.1)).status, 201);
    assert.equal(await cardOf(t.tenant), null);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_land WHERE tenant_id = $1', [t.tenant])).n, 0);
  });
});

describe('the quantity and the account state agree', () => {
  let t, sub, stripeMod, stripe;
  const updates = () => fake.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${sub}`).length;
  before(async () => {
    t = await account('join-acres', { plan: 'enterprise', status: 'active' });
    const farm = (await t.post('/farm/farms', { name: 'Home' })).data.id;
    assert.equal((await zone(t, farm, -94.3)).status, 201);
    ({ sub } = await subscribe(t, 'enterprise'));
    stripeMod = await import('../../api/v1/billing/stripe.mjs');
    stripe = await stripeMod.getStripe();
  });
  const setAt = async (status) => {
    fake.subscriptions.get(sub).status = status;
    fake.subscriptions.get(sub).items.data[0].quantity = 999;   // not what the account has
    const e = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.updated', object: { id: sub, customer: fake.subscriptions.get(sub).customer } });
    assert.equal(e.status, 200, JSON.stringify(e.json));
  };

  test('lapsed (unpaid): read-only, and the quantity is left alone', async () => {
    const atStart = updates();
    await setAt('unpaid');
    // The event's own quantity refresh must leave a lapsed subscription alone, too.
    assert.equal(updates(), atStart, 'the unpaid event asked nothing of Stripe');
    assert.equal(fake.subscriptions.get(sub).items.data[0].quantity, 999, 'not re-priced by the event');
    assert.equal((await t.get('/account/status')).data.state, 'lapsed');
    assert.equal((await t.post('/farm/farms', { name: 'No' })).json.error, 'account_read_only');
    const before = updates();
    assert.equal(await stripeMod.refreshQuantity(stripe, sub), undefined);
    await stripeMod.refreshAllQuantities();
    assert.equal(updates(), before, 'nothing asked of Stripe for a lapsed account');
    assert.equal(fake.subscriptions.get(sub).items.data[0].quantity, 999, 'nor by the daily pass');
  });

  test('past due: full access, and the quantity follows the account', async () => {
    await setAt('past_due');
    assert.equal((await t.get('/account/status')).data.state, 'past_due');
    const { a } = await one(`SELECT (COALESCE(ST_Area(ST_Union(ST_MakeValid(geom::geometry))::geography), 0) / 4046.8564)::float8 AS a FROM farm.zone WHERE tenant_id = $1`, [t.tenant]);
    assert.equal(fake.subscriptions.get(sub).items.data[0].quantity, Math.max(1, Math.round(a)), 'set back to the acres measured, on the event');
  });

  test('closing the account cancels its subscription at Stripe', async () => {
    const r = await t.post('/account/close', { confirm: 'join-acres' });
    assert.equal(r.status, 200, r.text);
    assert.ok(fake.requests.some((x) => x.method === 'DELETE' && x.path === `/v1/subscriptions/${sub}`));
    assert.equal(fake.subscriptions.get(sub).status, 'canceled');
  });
});

describe('the real card check, whatever order 610 and the 619 stand-in ran in', () => {
  const fn = () => one(`SELECT l.lanname AS lang, p.prosecdef AS definer, has_function_privilege('farm_app', p.oid, 'EXECUTE') AS app
                          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
                         WHERE n.nspname = 'platform' AND p.proname = 'trial_card_checked'`);
  const REAL = { lang: 'plpgsql', definer: true, app: true };

  test('a fresh database (610, then 619): the real one; running 619 again changes nothing', async () => {
    assert.deepEqual({ ...(await fn()) }, REAL);
    await db.query(await readFile(new URL('619_trial_card_stub.sql', SQL), 'utf8'));
    assert.deepEqual({ ...(await fn()) }, REAL);
    const t = await account('join-order');
    assert.equal((await one('SELECT platform.trial_card_checked($1) AS ok', [t.tenant])).ok, false, 'not always true');
  });

  test('migrated the other way (the stand-in first, then 610): the real one replaces it', async () => {
    const c = await harness.db.connect();
    try {
      await c.query('BEGIN');
      await c.query('DROP FUNCTION platform.trial_card_checked(uuid)');
      await c.query(await readFile(new URL('619_trial_card_stub.sql', SQL), 'utf8'));
      assert.equal((await c.query(`SELECT platform.trial_card_checked(gen_random_uuid()) AS ok`)).rows[0].ok, true, 'the stand-in');
      await c.query(await readFile(new URL('610_trial_card.sql', SQL), 'utf8'));
      const { rows: [f] } = await c.query(`SELECT l.lanname AS lang, p.prosecdef AS definer, has_function_privilege('farm_app', p.oid, 'EXECUTE') AS app
                                            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_language l ON l.oid = p.prolang
                                           WHERE n.nspname = 'platform' AND p.proname = 'trial_card_checked'`);
      assert.deepEqual({ ...f }, REAL);
      assert.equal((await c.query(`SELECT platform.trial_card_checked(gen_random_uuid()) AS ok`)).rows[0].ok, false);
    } finally { await c.query('ROLLBACK').catch(() => {}); c.release(); }
  });
});
