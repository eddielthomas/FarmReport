// What an account may do as its payment state changes (docs/core/pay-lifecycle.md):
// the trial and its end, the first payment, failed payments, a lapse, closing 30 days
// later, and an owner's close stopping the Stripe subscription. Stripe is the stand-in
// (tests/fixtures/fake-stripe.mjs); the worker runs in this process with a moved clock.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, PORT } = harness;
const SECRET = 'whsec_test_lifecycle';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const DAY = 86_400_000;
const FEATURES = ['farm-setup', 'reports', 'report.field', 'auto-trace'];
const SCAN = 'scan.life';   // a made-up scan, so the scan rules can be asked without running one

let fake, life, closeMod, rival;
const mails = async (tenant, key) => (await one(
  `SELECT count(*)::int AS n FROM email.outbox WHERE tenant_id = $1 AND payload->>'template_key' = $2`, [tenant, key])).n;
const mailVars = async (tenant, key) => (await one(
  `SELECT payload->'vars' AS v FROM email.outbox WHERE tenant_id = $1 AND payload->>'template_key' = $2 ORDER BY created_at DESC LIMIT 1`, [tenant, key]))?.v;
const accessOf = async (tenant, cap, looking = false) => (await one(
  'SELECT platform.access($1, $2, NULL, false, false, $3) AS r', [cap, tenant, looking])).r;
const workerAccess = async (tenant, cap) => (await one('SELECT platform.access($1, $2, NULL, false, false) AS r', [cap, tenant])).r;

async function account(slug, { plan = 'trial', status = 'trial' } = {}) {
  await db.query('INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $1, $2, $3)', [slug, plan, status]);
  return login('owner', slug);
}
const event = (type, object, id) => fake.postEvent(HOOK, SECRET, { type, object, id });
const invoice = (id, customer, sub, extra = {}) => ({
  id, object: 'invoice', customer, status: 'paid', amount_due: 1900, amount_paid: 1900, currency: 'usd', attempt_count: 1,
  next_payment_attempt: null, parent: { type: 'subscription_details', subscription_details: { subscription: sub } }, ...extra,
});

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [FEATURES]);
  await db.query(`INSERT INTO platform.capability (id, kind, name, summary, built, state) VALUES ($1,'scan','Made-up scan','For tests.',true,'on')`, [SCAN]);
  for (const id of [...FEATURES, SCAN]) {
    await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT id, $1 FROM platform.plan_version ON CONFLICT DO NOTHING', [id]);
  }
  // The subscription's plan comes from its linked Stripe price (docs/core/pay-sell.md): link
  // the stand-in price these tests subscribe with to Basic, as billing-stripe.test.mjs does.
  await db.query(
    `INSERT INTO billing.stripe_price (plan_version_id, slot, shape, stripe_price_id, stripe_product_id, currency, billing_interval)
     SELECT id, 'monthly', 'flat', 'price_starter', 'prod_test', 'usd', 'month' FROM platform.plan_version WHERE plan_key = 'starter' AND version = 1`);
  life = await import('../../api/v1/platform/account-state.mjs');
  closeMod = await import('../../api/v1/iam/close-account.mjs');
  rival = await login('owner', 'acme-produce');
});
after(async () => { await stop(); await fake?.close(); });

describe('trial', () => {
  let t;
  before(async () => { t = await account('life-trial'); });

  test('ends 14 days after sign-up; everyone in the account sees the days left', async () => {
    const row = await one('SELECT created_at, trial_ends_at FROM iam.tenant WHERE id = $1', [t.tenant]);
    assert.equal(row.trial_ends_at - row.created_at, 14 * DAY);
    const viewer = await login('viewer', 'life-trial');
    const s = await viewer.get('/account/status');
    assert.equal(s.status, 200, s.text);
    assert.deepEqual([s.data.state, s.data.read_only, s.data.days_left], ['trial', false, 14]);
    assert.ok(!('paid_until' in s.data) && !('cancels_at_period_end' in s.data), 'billing facts are for owners only');
    assert.ok('paid_until' in (await t.get('/account/status')).data, 'an owner sees them');
    assert.equal((await rival.get('/account/status')).data.state, 'active', 'another account sees only its own');
  });

  test('a trial runs no scan and draws no zone until its card is checked', async () => {
    const farm = await t.post('/farm/farms', { name: 'Home' });
    assert.equal(farm.status, 201, farm.text);
    // The real check (610): no card checked yet.
    const z0 = await t.post(`/farm/farms/${farm.data.id}/zones`, { name: 'Z', type: 'crop', geom: harness.square(-93.5, 42, 0.001) });
    assert.deepEqual([z0.status, z0.json.error], [402, 'card_check_required'], z0.text);
    // This server has Stripe but no TRIAL_CARD_SECRET, so it cannot run the check: still refused
    // (decision 2), and told the truth rather than to add a card it has nowhere to add (join-pay.md).
    assert.match(z0.json.detail, /card checks aren't working right now/);
    assert.doesNotMatch(z0.json.detail, /Add a card/);
    const card = (await t.get('/billing/trial/card')).data;
    assert.deepEqual([card.required, card.configured, card.checked], [true, false, false], 'the card step shows, saying checks are not working');
    assert.equal(await workerAccess(t.tenant, SCAN), 'card_required');
    assert.equal(await accessOf(t.tenant, SCAN, true), 'ok', 'looking at past readings is never refused');
    // Checked, as the card webhook records it (billing/trial-card.mjs; the path itself is tested in trial-card.test.mjs).
    await db.query(`INSERT INTO platform.trial_card_check (tenant_id, state, checked_at) VALUES ($1, 'checked', now())`, [t.tenant]);
    const z = await t.post(`/farm/farms/${farm.data.id}/zones`, { name: 'Z', type: 'crop', geom: harness.square(-93.5, 42, 0.001) });
    assert.equal(z.status, 201, z.text);
    assert.equal(await workerAccess(t.tenant, SCAN), 'ok');
  });

  test('"ends in 3 days", then "ended": each once, however often the worker runs', async () => {
    const { trial_ends_at: end } = await one('SELECT trial_ends_at FROM iam.tenant WHERE id = $1', [t.tenant]);
    const at = (d) => new Date(end.getTime() + d * DAY);
    await life.advanceAccounts({ now: at(-4), tenantId: t.tenant });
    assert.equal(await mails(t.tenant, 'accountTrialEnding'), 0);
    for (let i = 0; i < 2; i++) await life.advanceAccounts({ now: at(-2.5), tenantId: t.tenant });
    assert.equal(await mails(t.tenant, 'accountTrialEnding'), 1);
    assert.equal((await mailVars(t.tenant, 'accountTrialEnding')).ends_on, end.toISOString());
    for (let i = 0; i < 2; i++) await life.advanceAccounts({ now: at(1), tenantId: t.tenant });
    assert.equal(await mails(t.tenant, 'accountTrialEnded'), 1);
    assert.equal(await mails(t.tenant, 'accountTrialEnding'), 1);
  });

  test('once ended: read-only. Looking, sharing and export work; nothing new does', async () => {
    const farm = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1', [t.tenant])).id;
    const report = (await one(`INSERT INTO farm.report (tenant_id, farm_id, title, sections) VALUES ($1, $2, 'Field report', '{"version": 2}') RETURNING id`, [t.tenant, farm])).id;
    await db.query(`UPDATE iam.tenant SET trial_ends_at = now() - interval '1 minute' WHERE id = $1`, [t.tenant]);
    const s = (await t.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only], ['trial_ended', true]);

    assert.equal((await t.get('/farm/farms')).status, 200);
    assert.equal((await t.get(`/farm/farms/${farm}/zones`)).status, 200);
    assert.equal((await t.get(`/farm/reports/${report}`)).status, 200);
    assert.equal((await t.post(`/farm/reports/${report}/share`, { days: 7 })).status, 201, 'sharing an existing report');
    assert.equal((await t.get('/farm/data-export')).status, 200, 'export');

    const add = await t.post('/farm/farms', { name: 'Another' });
    assert.deepEqual([add.status, add.json.error, add.json.state], [402, 'account_read_only', 'trial_ended']);
    assert.match(add.json.detail, /free trial has ended.*export your data/);
    assert.equal((await t.post(`/farm/farms/${farm}/zones`, { name: 'Y', type: 'crop', geom: harness.square(-93.4, 42, 0.001) })).status, 402);
    assert.equal((await t.post('/farm/reports/generate', { farm_id: farm, type: 'field' })).status, 402, 'no new report');
    assert.equal((await t.post('/farm/reports/schedule', { farm_id: farm, type: 'field', cadence: 'weekly' })).status, 402, 'no new schedule');
    // A GET that asks an outside service is new work, not looking: refused before the gateway is asked.
    for (const path of ['/farm/gw/parcel?lat=42&lon=-93.5', '/farm/gw/parcel-by-address?q=1%20Main%20St']) {
      const r = await t.get(path);
      assert.deepEqual([r.status, r.json?.error], [402, 'account_read_only'], `${path}: ${r.text}`);
    }
    // What the scan worker, the report scheduler and the feature workers ask.
    assert.equal(await workerAccess(t.tenant, SCAN), 'read_only');
    assert.equal(await workerAccess(t.tenant, 'reports'), 'read_only');
    const { runStates } = await import('../../api/v1/farm/report-schedule.mjs');
    assert.deepEqual(await runStates(t.tenant, [{ report_type: 'field', farm_id: farm }]), ['read_only']);
    // The catalogue tells the screens: look, don't use.
    const items = (await t.get('/farm/catalogue')).data;
    assert.equal(items.find((c) => c.id === 'farm-setup').status, 'read_only');
  });
});

describe('paying', () => {
  let t;
  before(async () => {
    t = await account('life-pay');
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus_life_pay')`, [t.tenant]);
    fake.subscriptions.set('sub_life_pay', fake.subscription({ id: 'sub_life_pay', customer: 'cus_life_pay', price: 'price_starter' }));
  });

  test('the first successful payment makes a trial account active', async () => {
    assert.equal((await event('customer.subscription.created', { id: 'sub_life_pay', customer: 'cus_life_pay' })).status, 200);
    fake.invoices.set('in_life_1', invoice('in_life_1', 'cus_life_pay', 'sub_life_pay'));
    const r = await event('invoice.paid', { id: 'in_life_1', customer: 'cus_life_pay', parent: fake.invoices.get('in_life_1').parent });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.data.outcome, 'synced', 'the recorded outcome is still the sync');
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [t.tenant])).status, 'active');
    assert.equal((await t.get('/account/status')).data.state, 'active');
  });

  test('a failed payment: full access while Stripe retries, one email per attempt', async () => {
    fake.subscriptions.get('sub_life_pay').status = 'past_due';
    await event('customer.subscription.updated', { id: 'sub_life_pay', customer: 'cus_life_pay' });
    assert.equal((await t.get('/account/status')).data.state, 'past_due');
    assert.equal((await t.post('/farm/farms', { name: 'Still works' })).status, 201);

    const next = Math.floor(Date.now() / 1000) + 3 * 86_400;
    fake.invoices.set('in_life_2', invoice('in_life_2', 'cus_life_pay', 'sub_life_pay', { status: 'open', amount_paid: 0, attempt_count: 1, next_payment_attempt: next }));
    const obj = { ...fake.invoices.get('in_life_2') };
    const first = await event('invoice.payment_failed', obj, 'evt_life_fail_1');
    assert.equal(first.status, 200, JSON.stringify(first.json));
    await event('invoice.payment_failed', obj, 'evt_life_fail_1');            // Stripe sends it again
    await event('invoice.payment_failed', obj, 'evt_life_fail_1b');           // or a second event for the same attempt
    assert.equal(await mails(t.tenant, 'accountPaymentFailed'), 1);
    assert.equal((await mailVars(t.tenant, 'accountPaymentFailed')).next_try, new Date(next * 1000).toISOString());
    await event('invoice.payment_failed', { ...obj, attempt_count: 2 }, 'evt_life_fail_2');
    assert.equal(await mails(t.tenant, 'accountPaymentFailed'), 2);
  });

  test('unpaid after the retries: lapsed, read-only, told the closing date', async () => {
    fake.subscriptions.get('sub_life_pay').status = 'unpaid';
    await event('customer.subscription.updated', { id: 'sub_life_pay', customer: 'cus_life_pay' });
    const s = (await t.get('/account/status')).data;
    assert.equal(s.state, 'lapsed');
    const rec = await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant]);
    assert.ok(rec?.lapsed_at, 'the lapse is recorded at once');
    assert.equal(new Date(s.closes_at) - rec.lapsed_at, 30 * DAY);
    assert.equal(s.days_left, 30);
    assert.equal(await mails(t.tenant, 'accountLapsed'), 1);
    assert.equal((await mailVars(t.tenant, 'accountLapsed')).close_on, s.closes_at);
    assert.equal((await t.get('/farm/farms')).status, 200);
    const add = await t.post('/farm/farms', { name: 'No' });
    assert.deepEqual([add.status, add.json.state], [402, 'lapsed']);
    assert.match(add.json.detail, /plan has ended.*when it will be closed/);
  });

  test('a warning 7 days before, then closed after 30 days, through the close path', async () => {
    const { lapsed_at: t0 } = await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant]);
    const at = (d) => new Date(t0.getTime() + d * DAY);
    await life.advanceAccounts({ now: at(22), tenantId: t.tenant });
    assert.equal(await mails(t.tenant, 'accountClosingSoon'), 0);
    for (let i = 0; i < 2; i++) await life.advanceAccounts({ now: at(23), tenantId: t.tenant });
    assert.equal(await mails(t.tenant, 'accountClosingSoon'), 1);
    await life.advanceAccounts({ now: at(29.9), tenantId: t.tenant });
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [t.tenant])).deleted_at, null, 'not before the day');

    const counts = await life.advanceAccounts({ now: at(30.01), tenantId: t.tenant });
    assert.equal(counts.closed, 1);
    const row = await one('SELECT status, deleted_at FROM iam.tenant WHERE id = $1', [t.tenant]);
    assert.equal(row.status, 'suspended');
    assert.ok(row.deleted_at, 'handed to the eraser, which erases it that same day');
    assert.equal(fake.subscriptions.get('sub_life_pay').status, 'canceled', 'the unpaid subscription is cancelled');
    assert.ok(fake.requests.some((r) => r.method === 'DELETE' && r.path === '/v1/subscriptions/sub_life_pay'));
    assert.equal((await one(`SELECT count(*)::int AS n FROM iam.session WHERE tenant_id = $1 AND revoked_at IS NULL`, [t.tenant])).n, 0);
    assert.notEqual((await t.get('/farm/farms')).status, 200, 'signed out');
    const v = await mailVars(t.tenant, 'accountClosed');
    assert.deepEqual([v.reason, v.cancelled], ['lapsed', true]);
    // Again: nothing more happens.
    assert.equal((await life.advanceAccounts({ now: at(31), tenantId: t.tenant })).closed, 0);
    assert.equal(await mails(t.tenant, 'accountClosed'), 1);
  });

  test('reopened by staff after the close: not closed again by the old lapse', async () => {
    const { lapsed_at: t0 } = await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant]);
    const at = (d) => new Date(t0.getTime() + d * DAY);
    // As the customers page's reactivate does it.
    await db.query(`UPDATE iam.tenant SET status = 'active', deleted_at = NULL, updated_at = now() WHERE id = $1 AND status = 'suspended'`, [t.tenant]);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant])).n, 0, 'the old lapse is forgotten');
    const counts = await life.advanceAccounts({ now: at(33), tenantId: t.tenant });
    assert.equal(counts.closed, 0);
    const row = await one('SELECT status, deleted_at FROM iam.tenant WHERE id = $1', [t.tenant]);
    assert.deepEqual([row.status, row.deleted_at], ['active', null]);
    // Still no live subscription: a new lapse, a new 30 days and new emails.
    const { lapsed_at: t1 } = await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant]);
    assert.equal(t1.getTime(), at(33).getTime());
    assert.equal(await mails(t.tenant, 'accountLapsed'), 2);
    assert.equal((await life.advanceAccounts({ now: at(60), tenantId: t.tenant })).closed, 0, 'not without a new warning');
    assert.equal(await mails(t.tenant, 'accountClosingSoon'), 2);
  });
});

describe('two runs at once', () => {
  test('a lapse seen by two runs together: recorded once, one email', async () => {
    const t = await account('life-race', { plan: 'mvp', status: 'active' });
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus_life_race')`, [t.tenant]);
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status)
                    VALUES ($1, 'cus_life_race', 'sub_life_race', 'starter', 'canceled')`, [t.tenant]);
    const n = Date.now();
    await Promise.all([
      life.advanceAccounts({ now: new Date(n), tenantId: t.tenant, allowClose: false }),
      life.advanceAccounts({ now: new Date(n + 5), tenantId: t.tenant, allowClose: false }),
      life.advanceAccounts({ now: new Date(n + 9), tenantId: t.tenant, allowClose: false }),
    ]);
    assert.equal(await mails(t.tenant, 'accountLapsed'), 1);
    assert.equal((await one(`SELECT count(*)::int AS n FROM platform.account_notice WHERE tenant_id = $1 AND kind = 'lapsed'`, [t.tenant])).n, 1);
  });

  test('two subscription webhooks together: one email', async () => {
    const t = await account('life-race2', { plan: 'mvp', status: 'active' });
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus_life_race2')`, [t.tenant]);
    const sub = fake.subscription({ id: 'sub_life_race2', customer: 'cus_life_race2', price: 'price_starter' });
    fake.subscriptions.set(sub.id, sub);
    await event('customer.subscription.created', { id: sub.id, customer: 'cus_life_race2' });
    sub.status = 'canceled';
    const answers = await Promise.all([
      event('customer.subscription.updated', { id: sub.id, customer: 'cus_life_race2' }, 'evt_life_race2_u'),
      event('customer.subscription.deleted', { id: sub.id, customer: 'cus_life_race2' }, 'evt_life_race2_d'),
    ]);
    for (const a of answers) assert.equal(a.status, 200, JSON.stringify(a.json));
    assert.equal(await mails(t.tenant, 'accountLapsed'), 1);
  });

  test('the closing date does not move between requests, before any run recorded the lapse', async () => {
    const t = await account('life-still', { plan: 'mvp', status: 'active' });
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status)
                    VALUES ($1, 'cus_life_still', 'sub_life_still', 'starter', 'canceled')`, [t.tenant]);
    const a = (await t.get('/account/status')).data;
    await new Promise((r) => setTimeout(r, 30));
    const b = (await t.get('/account/status')).data;
    assert.equal(a.state, 'lapsed');
    assert.equal(a.closes_at, b.closes_at);
    assert.equal(await mails(t.tenant, 'accountLapsed'), 1, 'seeing it records it, and tells the owners once');
  });
});

describe('billed by agreement', () => {
  test('an old ended Stripe subscription does not make it read-only or close it', async () => {
    const t = await account('life-agreed', { plan: 'growth', status: 'active' });
    await db.query(`INSERT INTO billing.subscription (tenant_id, stripe_customer_id, stripe_subscription_id, plan_key, status, created_at)
                    VALUES ($1, 'cus_life_agreed', 'sub_life_agreed', 'starter', 'canceled', now() - interval '400 days')`, [t.tenant]);
    assert.equal((await t.get('/account/status')).data.state, 'lapsed', 'without the flag it is treated as lapsed');
    await db.query('UPDATE iam.tenant SET billing_by_agreement = true WHERE id = $1', [t.tenant]);
    assert.equal((await t.get('/account/status')).data.state, 'active');
    const counts = await life.advanceAccounts({ now: new Date(Date.now() + 45 * DAY), tenantId: t.tenant });
    assert.equal(counts.closed, 0);
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [t.tenant])).deleted_at, null);
    assert.equal(await closeMod.closeLapsed(t.tenant).then((r) => r.closed), false, 'the close path refuses it too');
  });
});

describe('cancelled through the portal', () => {
  test('access to the end of the paid period, then lapsed; paying again before closing keeps it open', async () => {
    const t = await account('life-cancel', { plan: 'mvp', status: 'active' });
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus_life_cancel')`, [t.tenant]);
    const sub = fake.subscription({ id: 'sub_life_cancel', customer: 'cus_life_cancel', price: 'price_starter' });
    sub.cancel_at_period_end = true;
    fake.subscriptions.set(sub.id, sub);
    await event('customer.subscription.updated', { id: sub.id, customer: 'cus_life_cancel' });
    const s = (await t.get('/account/status')).data;
    assert.deepEqual([s.state, s.cancels_at_period_end], ['active', true]);
    assert.equal((await t.post('/farm/farms', { name: 'Until the end' })).status, 201);

    sub.status = 'canceled';
    await event('customer.subscription.deleted', { id: sub.id, customer: 'cus_life_cancel' });
    assert.equal((await t.get('/account/status')).data.state, 'lapsed');
    const { lapsed_at: t0 } = await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant]);
    await life.advanceAccounts({ now: new Date(t0.getTime() + 23 * DAY), tenantId: t.tenant });

    // A new subscription at Stripe whose webhook has not arrived yet: not closed, not cancelled.
    fake.subscriptions.set('sub_life_back', fake.subscription({ id: 'sub_life_back', customer: 'cus_life_cancel', price: 'price_starter' }));
    const counts = await life.advanceAccounts({ now: new Date(t0.getTime() + 31 * DAY), tenantId: t.tenant });
    assert.equal(counts.closed, 0);
    assert.equal(fake.subscriptions.get('sub_life_back').status, 'active');
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [t.tenant])).deleted_at, null);
    // Its webhook arrives: active again, and the lapse is cleared.
    await event('customer.subscription.created', { id: 'sub_life_back', customer: 'cus_life_cancel' });
    assert.equal((await t.get('/account/status')).data.state, 'active');
    assert.equal((await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [t.tenant])).lapsed_at, null);
  });
});

describe('an owner closes the account', () => {
  test('the Stripe subscription is cancelled at once; if Stripe cannot be reached, nothing is closed', async () => {
    const t = await account('life-close', { plan: 'mvp', status: 'active' });
    await db.query(`INSERT INTO billing.customer (tenant_id, stripe_customer_id) VALUES ($1, 'cus_life_close')`, [t.tenant]);
    fake.subscriptions.set('sub_lifeclose', fake.subscription({ id: 'sub_lifeclose', customer: 'cus_life_close', price: 'price_starter' }));

    fake.failNext['DELETE /v1/subscriptions'] = 1;
    const refused = await t.post('/account/close', { confirm: 'life-close' });
    assert.deepEqual([refused.status, refused.json.error], [502, 'subscription_not_cancelled']);
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [t.tenant])).deleted_at, null);

    const r = await t.post('/account/close', { confirm: 'life-close' });
    assert.equal(r.status, 200, r.text);
    assert.equal(fake.subscriptions.get('sub_lifeclose').status, 'canceled');
    const cancel = fake.requests.filter((x) => x.method === 'DELETE' && x.path === '/v1/subscriptions/sub_lifeclose').at(-1);
    assert.equal(cancel.apiVersion, '2026-06-24.dahlia');
    const v = await mailVars(t.tenant, 'accountClosed');
    assert.deepEqual([v.reason, v.cancelled], ['owner', true]);
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [t.tenant])).status, 'suspended');
  });

  test('an account that never paid through Stripe closes without asking it', async () => {
    const t = await account('life-close-free', { plan: 'mvp', status: 'active' });
    const before = fake.requests.length;
    const r = await t.post('/account/close', { confirm: 'life-close-free' });
    assert.equal(r.status, 200, r.text);
    assert.equal(fake.requests.length, before);
    assert.equal((await mailVars(t.tenant, 'accountClosed')).cancelled, false);
  });

  test('closing is still for owners only', async () => {
    await account('life-close-mgr', { plan: 'mvp', status: 'active' });
    const m = await login('manager', 'life-close-mgr');
    assert.equal((await m.post('/account/close', { confirm: 'life-close-mgr' })).status, 403);
  });
});

describe('the worker survives a restart', () => {
  test('everything it remembers is in the database: a fresh run sends nothing twice', async () => {
    const t = await account('life-restart');
    const { trial_ends_at: end } = await one('SELECT trial_ends_at FROM iam.tenant WHERE id = $1', [t.tenant]);
    const now = new Date(end.getTime() + DAY);
    await life.advanceAccounts({ now });
    // A "restarted" worker: another import of the module, with nothing in memory.
    const again = await import(`../../api/v1/platform/account-state.mjs?restart=${Date.now()}`);
    await again.advanceAccounts({ now });
    assert.equal(await mails(t.tenant, 'accountTrialEnded'), 1);
    assert.equal(typeof closeMod.closeLapsed, 'function');
  });
});
