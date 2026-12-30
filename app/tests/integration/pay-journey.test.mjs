// The whole payment journey of one account, end to end against the stand-in Stripe
// (tests/fixtures/fake-stripe.mjs), checked against the owner's decisions:
//   sign up → card check (setup mode, nothing charged, card not kept, one card one trial)
//   → trial → trial ends: read-only → checkout of each plan type with its quantity
//   → webhook → active → more land: charged now, pro-rata → upgrade: charged now, pro-rata
//   → downgrade and less land: from the renewal, nothing credited → credit pack (12-month
//   expiry shown before buying) → cancel (no refund, access to the period end) → period end
//   → lapsed: read and export only, reminder emails → closed and erased 30 days later.
// And Basic monthly → Pro yearly: charged now, the new year starting today (2026-12-28).
// Every key and signing secret is made here at run time; nothing leaves this computer.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { startFakeKeycloak } from '../fixtures/fake-keycloak.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, fakePort, PORT, square } = harness;
const made = (...parts) => parts.join('_');
const SECRET = made('whsec', randomBytes(18).toString('hex'));
Object.assign(process.env, {
  STRIPE_SECRET_KEY: made('sk', 'test', randomBytes(12).toString('hex')), STRIPE_WEBHOOK_SECRET: SECRET,
  STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`, TRIAL_CARD_SECRET: randomBytes(24).toString('hex'),
  OIDC_ISSUER_URL: `http://127.0.0.1:${fakePort(2)}/realms/report-farm`, OIDC_CLIENT_ID: 'report-farm',
  OIDC_CLIENT_SECRET: 'secret', APP_ORIGIN: 'http://localhost:5275', ACCOUNT_ERASER: '0',
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const DAY = 86_400_000;
const YEAR_S = 365 * 86_400;
const nowS = () => Math.floor(Date.now() / 1000);
const FEATURES = ['farm-setup', 'reports', 'auto-trace'];
const quiet = () => {};

let fake, kc, staff, life;
const event = (type, object, id) => fake.postEvent(HOOK, SECRET, { type, object, id });
const outcome = async (id) => (await one('SELECT outcome, error, handled FROM billing.webhook_event WHERE stripe_event_id = $1', [id]));
// Emails of one kind to the owner who signed up (every owner of the account gets each one).
const OWNER_EMAIL = 'pat@journey-farm.example';
const mails = async (tenant, key) => (await one(
  `SELECT count(*)::int AS n FROM email.outbox WHERE tenant_id = $1 AND payload->>'template_key' = $2 AND recipient_email = $3`,
  [tenant, key, OWNER_EMAIL])).n;
const mailVars = async (tenant, key) => (await one(
  `SELECT payload->'vars' AS v FROM email.outbox WHERE tenant_id = $1 AND payload->>'template_key' = $2 ORDER BY created_at DESC LIMIT 1`, [tenant, key]))?.v;
const landAcres = async (tenant) => (await one(
  `SELECT (COALESCE(ST_Area(ST_Union(ST_MakeValid(geom::geometry))::geography), 0) / 4046.8564)::float8 AS a FROM farm.zone WHERE tenant_id = $1`, [tenant])).a;
const fingerprint = () => made('fp', randomBytes(8).toString('hex'));
const subRow = (tenant) => one(
  `SELECT stripe_subscription_id AS id, plan_key, status, quantity, cancel_at_period_end FROM billing.subscription
    WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`, [tenant]);
const priceOf = async (plan, slot) => (await one(
  `SELECT stripe_price_id FROM billing.stripe_price p JOIN platform.plan_version v ON v.id = p.plan_version_id
    WHERE v.plan_key = $1 AND v.status = 'approved' AND p.slot = $2`, [plan, slot])).stripe_price_id;
const upcoming = (subId) => event('invoice.upcoming', { object: 'invoice', customer: fake.subscriptions.get(subId).customer, subscription: subId });
const bigField = (tenant, farm) => db.query(
  `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Big field', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
  [tenant, farm, JSON.stringify(square(-93.45, 42.05, 0.0115))]);
const checkoutsMade = () => fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');

// Self sign-up through the real endpoint, then signed in as the account's owner.
async function signUp(company, email) {
  await db.query('DELETE FROM platform.signup');
  const r = await raw('POST', '/auth/signup', { body: { name: 'Pat Grower', email, company } });
  assert.equal(r.status, 200, r.text);
  const t = await one(`SELECT slug, plan, status FROM iam.tenant WHERE display_name = $1`, [company]);
  assert.deepEqual([t.plan, t.status], ['trial', 'trial']);
  return login('owner', t.slug);
}
// The owner opens the card page and finishes it with a card; Stripe tells us.
async function checkCard(who, fp) {
  const r = await who.post('/billing/trial/card', {});
  assert.equal(r.status, 200, r.text);
  const session = fake.completeSetup(r.data.id, { fingerprint: fp });
  const e = await event('checkout.session.completed', session);
  assert.equal(e.status, 200, JSON.stringify(e.json));
  return e.json.data.outcome;
}
// Paying a checkout page: the subscription Stripe makes, its period set (half a year gone, so
// a charge now is visibly pro-rata), and the first invoice, paid. → the subscription.
function pay(sessionId, { elapsed = 0.5 } = {}) {
  const s = fake.paySession(sessionId);
  const sub = fake.subscriptions.get(s.subscription);
  const item = sub.items.data[0];
  item.current_period_start = nowS() - Math.round(elapsed * YEAR_S);
  item.current_period_end = item.current_period_start + YEAR_S;
  const inv = { id: made('in', randomBytes(7).toString('hex')), object: 'invoice', customer: s.customer, status: 'paid',
    amount_due: 1, amount_paid: 1, currency: 'usd', billing_reason: 'subscription_create', number: 'FIRST-1',
    parent: { type: 'subscription_details', subscription_details: { subscription: sub.id } },
    lines: { object: 'list', data: [] }, period_start: nowS(), period_end: nowS() };
  fake.invoices.set(inv.id, inv);
  sub.latest_invoice = inv.id;
  return { session: s, sub, invoice: inv };
}
// A credit to the customer: an invoice below zero, or a balance left on their account.
// (A pro-rata charge nets the unused time of the old amount inside one positive invoice.)
const credits = () => [...fake.invoices.values()].filter((i) => i.total < 0).length + [...fake.balances.values()].filter((b) => b !== 0).length;

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  kc = await startFakeKeycloak(fakePort(2));
  await start();
  // Test database only: what the journey uses, in every plan.
  await db.query(`UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`, [FEATURES]);
  await db.query(`INSERT INTO platform.plan_capability (plan_version_id, capability_id)
                  SELECT v.id, c FROM platform.plan_version v, unnest($1::text[]) c ON CONFLICT DO NOTHING`, [FEATURES]);
  staff = await login('admin', 'demo-buyer');
  life = await import('../../api/v1/platform/account-state.mjs');
  // The owner's setup: Stripe prices made by the setup script, linked, and each plan and a
  // pack approved on the control page; then the portal configuration.
  const setup = await import('../../api/v1/billing/setup.mjs');
  const stripe = await (await import('../../api/v1/billing/stripe.mjs')).getStripe();
  assert.ok(await setup.makeDraftPrices(stripe, quiet) > 0);
  const cat = (await staff.get('/platform/catalogue')).data;
  for (const p of cat.plans.filter((x) => x.status === 'draft')) {
    const r = await staff.post(`/platform/plans/${p.id}/approve`, { confirm: p.name });
    assert.equal(r.status, 200, `${p.plan_key}: ${r.text}`);
  }
  const pack = cat.packs.find((p) => p.pack_key === 'credits-500');
  assert.equal((await staff.post(`/platform/packs/${pack.id}/approve`, { confirm: pack.name })).status, 200);
  await setup.setupPortal(stripe, quiet);
});
after(async () => { await stop(); await fake?.close(); await kc?.close(); });

describe('the journey of one farm account', () => {
  let a; let farm; let subId;

  test('sign-up is open only because this server can check cards', async () => {
    const cfg = (await raw('GET', '/auth/config')).data;
    assert.deepEqual([cfg.sign_up, cfg.card_check], [true, true]);
    const { signupOn } = await import('../../api/v1/auth-signup.mjs');
    const kept = process.env.TRIAL_CARD_SECRET;
    try {
      delete process.env.TRIAL_CARD_SECRET;
      assert.equal(signupOn(), false, 'no card check: self sign-up is switched off');
    } finally { process.env.TRIAL_CARD_SECRET = kept; }
  });

  test('sign up: a 14-day trial; reading and setting up work before the card check, outside services do not', async () => {
    a = await signUp('Journey Farm', OWNER_EMAIL);
    const s = (await a.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only, s.days_left], ['trial', false, 14]);
    const f = await a.post('/farm/farms', { name: 'Home place' });
    assert.equal(f.status, 201, f.text);
    farm = f.data.id;
    assert.equal((await a.get('/farm/farms')).status, 200);
    const z = await a.post(`/farm/farms/${farm}/zones`, { name: 'North', type: 'crop', geom: square(-93.5, 42, 0.001) });
    assert.deepEqual([z.status, z.json.error], [402, 'card_check_required'], z.text);
    const card = (await a.get('/billing/trial/card')).data;
    assert.deepEqual([card.required, card.configured, card.checked], [true, true, false]);
  });

  let cardA;
  test('card check: a setup-mode page, nothing charged; only a keyed hash kept; the card detached', async () => {
    cardA = fingerprint();
    assert.equal(await checkCard(a, cardA), 'trial_card_checked');
    const page = checkoutsMade().at(-1).form;
    assert.equal(page.mode, 'setup');
    assert.ok(!('line_items[0][price]' in page), 'nothing sold');
    assert.equal([...fake.invoices.values()].length, 0, 'nothing charged');
    const pm = [...fake.paymentMethods.values()].at(-1);
    assert.equal(pm.customer, null, 'the card is not kept');
    const kept = JSON.stringify((await db.query('SELECT * FROM platform.trial_card')).rows);
    assert.ok(!kept.includes(cardA), 'the fingerprint itself is stored nowhere');
    assert.match((await one('SELECT card_hash FROM platform.trial_card')).card_hash, /^[0-9a-f]{64}$/);
    assert.equal((await a.get('/billing/trial/card')).data.checked, true);
  });

  test('one card, one trial: another sign-up with the same card is refused', async () => {
    const other = await signUp('Second Farm', 'sam@second-farm.example');
    assert.equal(await checkCard(other, cardA), 'trial_card_card_used');
    assert.equal((await other.get('/billing/trial/card')).data.checked, false);
    const f = await other.post('/farm/farms', { name: 'Theirs' });
    const z = await other.post(`/farm/farms/${f.data.id}/zones`, { name: 'Z', type: 'crop', geom: square(-93.2, 42, 0.001) });
    assert.equal(z.status, 402, 'still nothing that calls an outside service');
  });

  test('trial with a checked card: zones can be drawn', async () => {
    const z = await a.post(`/farm/farms/${farm}/zones`, { name: 'North', type: 'crop', geom: square(-93.5, 42, 0.001) });
    assert.equal(z.status, 201, z.text);
  });

  test('after 14 days: read-only. Looking and export work; nothing new', async () => {
    await db.query(`UPDATE iam.tenant SET trial_ends_at = now() - interval '1 minute' WHERE id = $1`, [a.tenant]);
    const s = (await a.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only], ['trial_ended', true]);
    assert.equal((await a.get(`/farm/farms/${farm}/zones`)).status, 200);
    assert.equal((await a.get('/farm/data-export')).status, 200);
    const add = await a.post('/farm/farms', { name: 'Another' });
    assert.deepEqual([add.status, add.json.error], [402, 'account_read_only']);
    assert.equal((await a.get('/billing/plans')).status, 200, 'the plans can still be seen');
  });

  test('checkout for each plan, quantity from the account, tax and promotion codes; earlier pages closed', async () => {
    const acres = Math.round(await landAcres(a.tenant));
    const plans = (await a.get('/billing/plans')).data;
    assert.ok(['starter', 'growth', 'enterprise', 'buyer'].every((k) => plans.plans.find((p) => p.key === k)?.purchasable), 'all plans for sale');
    const pages = [];
    for (const [plan_key, interval, slot, quantity] of [
      ['starter', 'month', 'monthly', 1], ['starter', 'year', 'yearly', 1],
      ['enterprise', undefined, 'per_acre', Math.max(1, acres)], ['growth', undefined, 'band:160', 1]]) {
      const r = await a.post('/billing/checkout', { plan_key, interval, quantity: 999 });
      assert.equal(r.status, 200, `${plan_key}: ${r.text}`);
      const f = checkoutsMade().at(-1).form;
      const linked = plans.plans.find((p) => p.key === plan_key);
      assert.equal(f.mode, 'subscription');
      assert.equal(f['line_items[0][quantity]'], String(quantity), `${plan_key} quantity`);
      assert.equal(fake.prices.get(f['line_items[0][price]']).recurring.interval, slot === 'monthly' ? 'month' : 'year');
      assert.deepEqual([f['automatic_tax[enabled]'], f.billing_address_collection, f.allow_promotion_codes], ['true', 'required', 'true']);
      assert.ok(linked, plan_key);
      pages.push(r.data.id);
    }
    assert.deepEqual(pages.slice(0, -1).map((id) => fake.sessions.get(id).status), ['expired', 'expired', 'expired'],
      'only the last page can be paid');
    a.pro = pages.at(-1);
  });

  test('paid: the webhook makes the account active on Pro, and read-only ends', async () => {
    const { session, sub, invoice } = pay(a.pro);
    subId = sub.id;
    const e = await event('checkout.session.completed', session);
    assert.equal(e.status, 200, JSON.stringify(e.json));
    assert.equal((await outcome(e.id)).outcome, 'synced');
    assert.equal((await event('invoice.paid', invoice)).status, 200);
    const row = await subRow(a.tenant);
    assert.deepEqual([row.plan_key, row.status, row.quantity], ['growth', 'active', 1]);
    assert.equal((await one('SELECT status FROM iam.tenant WHERE id = $1', [a.tenant])).status, 'active');
    const s = (await a.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only], ['active', false]);
    assert.equal((await a.post('/farm/farms', { name: 'Back field' })).status, 201);
    assert.equal((await a.post('/billing/checkout', { plan_key: 'enterprise' })).status, 409, 'one subscription per account');
  });

  test('more land: the next Pro band is charged now, pro-rata, on an invoice paid at once', async () => {
    await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, 'Big field', 'crop', ST_GeomFromGeoJSON($3)::geography)`,
      [a.tenant, farm, JSON.stringify(square(-93.45, 42.05, 0.0115))]);
    const acres = await landAcres(a.tenant);
    assert.ok(acres > 160 && acres < 640, `${acres} acres`);
    const outlook = (await a.get('/billing/subscription')).data.outlook;
    assert.equal(outlook.kind, 'increase');
    const before = fake.invoices.size;
    const e = await event('invoice.upcoming', { object: 'invoice', customer: fake.subscriptions.get(subId).customer, subscription: subId });
    assert.equal((await outcome(e.id)).outcome, 'quantity_charged');
    const inv = [...fake.invoices.values()].at(-1);
    assert.equal(fake.invoices.size, before + 1);
    assert.equal(inv.billing_reason, 'subscription_update');
    assert.equal(inv.status, 'paid');
    // $720 − $420 for the half-year left.
    assert.ok(Math.abs(inv.total - 15000) <= 100, `charged ${inv.total}`);
    assert.equal(fake.subscriptions.get(subId).items.data[0].price.id, await priceOf('growth', 'band:640'));
    await event('customer.subscription.updated', fake.subscriptions.get(subId));
  });

  let upgradeCharge;
  test('upgrade to Business: the preview says what is charged now; confirmed, exactly that is charged', async () => {
    const p = await a.post('/billing/change-plan', { plan_key: 'enterprise' });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.data.kind, 'now');
    upgradeCharge = p.data.charge.totalCents;
    // $2,400 − $720 for the half-year left.
    assert.ok(Math.abs(upgradeCharge - 84000) <= 300, `preview ${upgradeCharge}`);
    const before = fake.invoices.size;
    const r = await a.post('/billing/change-plan', { plan_key: 'enterprise', confirm: p.data.quote });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.done, 'switched');
    assert.equal(fake.invoices.size, before + 1);
    assert.equal([...fake.invoices.values()].at(-1).total, upgradeCharge, 'Stripe charged what was shown');
    await event('customer.subscription.updated', fake.subscriptions.get(subId));
    const row = await subRow(a.tenant);
    assert.deepEqual([row.plan_key, row.quantity], ['enterprise', Math.round(await landAcres(a.tenant))]);
    assert.equal((await a.post('/billing/change-plan', { plan_key: 'enterprise', confirm: p.data.quote })).status, 409, 'a used quote changes nothing again');
  });

  let renewsAt;
  test('downgrade to Pro: from the renewal, nothing charged or credited now', async () => {
    const p = await a.post('/billing/change-plan', { plan_key: 'growth' });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.data.kind, 'at_renewal');
    renewsAt = p.data.takesEffect;
    assert.equal(Date.parse(renewsAt) / 1000, fake.subscriptions.get(subId).items.data[0].current_period_end);
    const before = fake.invoices.size;
    const r = await a.post('/billing/change-plan', { plan_key: 'growth', confirm: p.data.quote });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.done, 'scheduled');
    assert.equal(fake.invoices.size, before, 'no invoice now');
    assert.equal(fake.subscriptions.get(subId).items.data[0].price.id, await priceOf('enterprise', 'per_acre'), 'still Business now');
    const sch = fake.schedules.get(fake.subscriptions.get(subId).schedule);
    assert.equal(sch.phases.at(-1).automatic_tax?.enabled, true, 'the renewal on the new plan still has Stripe Tax');
    const sw = (await a.get('/billing/subscription')).data;
    assert.equal(sw.pendingSwitch.plan_key, 'growth');
    assert.equal(sw.activePlanKey, 'enterprise', 'Business until the renewal');
    assert.equal(credits(), 0, 'nothing credited');
  });

  test('land removed while waiting: the switch is set to the smaller band, still from the renewal', async () => {
    await db.query(`DELETE FROM farm.zone WHERE tenant_id = $1 AND name = 'Big field'`, [a.tenant]);
    assert.ok(await landAcres(a.tenant) < 160);
    const before = fake.invoices.size;
    const e = await event('invoice.upcoming', { object: 'invoice', customer: fake.subscriptions.get(subId).customer, subscription: subId });
    assert.equal((await outcome(e.id)).outcome, 'switch_updated');
    assert.equal(fake.invoices.size, before, 'nothing charged or credited');
    const sch = fake.schedules.get(fake.subscriptions.get(subId).schedule);
    assert.equal(sch.phases.at(-1).items[0].price, await priceOf('growth', 'band:160'));
  });

  test('the renewal: Pro at the small band, the full new amount, no credit for the higher plan', async () => {
    const { invoice } = fake.renew(subId);
    assert.equal(invoice.total, 42000);
    // The new period, a quarter gone, so the next charge is visibly pro-rata.
    const item = fake.subscriptions.get(subId).items.data[0];
    item.current_period_start = nowS() - Math.round(0.25 * YEAR_S);
    item.current_period_end = item.current_period_start + YEAR_S;
    assert.ok(invoice.lines.data.every((l) => l.amount > 0));
    const e = await event('customer.subscription.updated', fake.subscriptions.get(subId));
    assert.equal(e.status, 200, JSON.stringify(e.json));
    const row = await subRow(a.tenant);
    assert.deepEqual([row.plan_key, row.quantity, row.status], ['growth', 1, 'active']);
    assert.equal((await one(`SELECT status FROM billing.plan_switch WHERE stripe_subscription_id = $1`, [subId])).status, 'done');
    assert.equal(fake.subscriptions.get(subId).schedule, null, 'the schedule is let go');
    assert.equal(credits(), 0);
    assert.equal(fake.balances.size, 0, 'no credit on the customer balance');
  });

  test('the next period: land added is charged now; land removed waits for the renewal, nothing credited', async () => {
    await bigField(a.tenant, farm);
    let before = fake.invoices.size;
    const up = await event('customer.subscription.updated', fake.subscriptions.get(subId));
    assert.match((await outcome(up.id)).outcome, /quantity_charged/, 'charged at once, not at the next renewal');
    assert.equal(fake.invoices.size, before + 1);
    // $720 − $420 for the three quarters left.
    assert.ok(Math.abs([...fake.invoices.values()].at(-1).total - 22500) <= 100, `charged ${[...fake.invoices.values()].at(-1).total}`);
    await event('customer.subscription.updated', fake.subscriptions.get(subId));

    await db.query(`DELETE FROM farm.zone WHERE tenant_id = $1 AND name = 'Big field'`, [a.tenant]);
    before = fake.invoices.size;
    const down = await event('customer.subscription.updated', fake.subscriptions.get(subId));
    assert.match((await outcome(down.id)).outcome, /decrease_waits_for_renewal/);
    assert.equal(fake.subscriptions.get(subId).items.data[0].price.id, await priceOf('growth', 'band:640'), 'billed for the larger band to the end');
    const outlook = (await a.get('/billing/subscription')).data.outlook;
    assert.deepEqual([outlook.kind, outlook.takesEffect], ['decrease', new Date(fake.subscriptions.get(subId).items.data[0].current_period_end * 1000).toISOString()]);
    const pre = await upcoming(subId);
    assert.equal((await outcome(pre.id)).outcome, 'quantity_updated');
    const last = fake.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${subId}`).at(-1);
    assert.equal(last.form.proration_behavior, 'none');
    assert.equal(fake.invoices.size, before, 'nothing credited for the rest of the period');
    assert.equal(credits(), 0);
    const { invoice } = fake.renew(subId);
    assert.equal(invoice.total, 42000, 'the smaller band from the renewal');
    await event('customer.subscription.updated', fake.subscriptions.get(subId));
  });

  test('a credit pack: the 12-month expiry shown before buying; granted once when paid', async () => {
    const list = (await a.get('/billing/packs')).data;
    assert.deepEqual([list.charging, list.validMonths], [true, 12]);
    const shown = Date.parse(list.expiresIfBoughtToday);
    assert.ok(Math.abs(shown - (Date.now() + 365 * DAY)) < 2 * DAY, list.expiresIfBoughtToday);
    const pack = list.packs[0];
    const r = await a.post('/billing/packs/checkout', { pack_id: pack.id });
    assert.equal(r.status, 200, r.text);
    assert.equal(checkoutsMade().at(-1).form.mode, 'payment');
    const before = (await a.get('/billing/credits')).data;
    const session = fake.paySession(r.data.id);
    const e = await event('checkout.session.completed', session);
    assert.equal((await outcome(e.id)).outcome, 'pack_granted');
    const again = await event('checkout.session.completed', session);
    assert.equal((await outcome(again.id)).outcome, 'pack_already_granted');
    const lot = await one(`SELECT credits, expires_at, created_at FROM billing.credit_lot WHERE tenant_id = $1 AND source = 'pack'`, [a.tenant]);
    assert.equal(lot.credits, pack.credits);
    assert.ok(Math.abs(lot.expires_at - lot.created_at - 365 * DAY) <= DAY, '12 months');
    const after = (await a.get('/billing/credits')).data;
    assert.notDeepEqual(after, before);
  });

  test('cancel: the portal cancels at the period end with no refund; access stays to then', async () => {
    const conf = [...fake.portalConfigs.values()].at(-1);
    assert.deepEqual([conf.features.subscription_cancel.mode, conf.features.subscription_cancel.proration_behavior,
      conf.features.subscription_update.enabled], ['at_period_end', 'none', 'false']);
    const p = await a.post('/billing/portal', {});
    assert.equal(p.status, 200, p.text);
    // What the portal does when the owner cancels there.
    const before = fake.invoices.size;
    fake.subscriptions.get(subId).cancel_at_period_end = true;
    await event('customer.subscription.updated', fake.subscriptions.get(subId));
    const s = (await a.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only, s.cancels_at_period_end], ['active', false, true]);
    assert.equal(fake.invoices.size, before, 'no refund');
    assert.equal(credits(), 0);
    assert.equal((await a.post('/farm/farms', { name: 'Until the end' })).status, 201);
    const c = await a.post('/billing/change-plan', { plan_key: 'enterprise' });
    assert.deepEqual([c.status, c.json.error], [409, 'subscription_ending']);
  });

  let lapsedAt;
  test('period end: lapsed, read and export only, told the closing date', async () => {
    Object.assign(fake.subscriptions.get(subId), { status: 'canceled', canceled_at: nowS(), ended_at: nowS() });
    const e = await event('customer.subscription.deleted', fake.subscriptions.get(subId));
    assert.equal(e.status, 200, JSON.stringify(e.json));
    const s = (await a.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only, s.days_left], ['lapsed', true, 30]);
    lapsedAt = (await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [a.tenant])).lapsed_at;
    assert.equal(new Date(s.closes_at) - lapsedAt, 30 * DAY);
    assert.equal(await mails(a.tenant, 'accountLapsed'), 1);
    assert.equal((await a.get('/farm/farms')).status, 200);
    assert.equal((await a.get('/farm/data-export')).status, 200);
    const add = await a.post('/farm/farms', { name: 'No' });
    assert.deepEqual([add.status, add.json.state], [402, 'lapsed']);
    const pack = (await a.get('/billing/packs')).data;
    assert.equal(pack.charging, false, 'no pack is offered to a lapsed account');
    const buy = await a.post('/billing/packs/checkout', { pack_id: pack.packs[0].id });
    assert.deepEqual([buy.status, buy.json.error], [409, 'packs_need_a_paid_plan']);
  });

  test('30 days on: a reminder a week before, then closed and erased the same day', async () => {
    const at = (d) => new Date(lapsedAt.getTime() + d * DAY);
    await life.advanceAccounts({ now: at(23), tenantId: a.tenant });
    assert.equal(await mails(a.tenant, 'accountClosingSoon'), 1);
    await life.advanceAccounts({ now: at(29.9), tenantId: a.tenant });
    assert.equal((await one('SELECT deleted_at FROM iam.tenant WHERE id = $1', [a.tenant])).deleted_at, null, 'not before the day');
    const deletes = fake.requests.filter((r) => r.method === 'DELETE').length;
    const counts = await life.advanceAccounts({ now: at(30.01), tenantId: a.tenant });
    assert.equal(counts.closed, 1);
    const row = await one('SELECT status, deleted_at FROM iam.tenant WHERE id = $1', [a.tenant]);
    assert.equal(row.status, 'suspended');
    assert.ok(row.deleted_at, 'handed to the eraser');
    assert.equal(fake.requests.filter((r) => r.method === 'DELETE').length, deletes, 'an ended subscription is not cancelled again');
    assert.equal((await mailVars(a.tenant, 'accountClosed')).reason, 'lapsed');
    assert.notEqual((await a.get('/farm/farms')).status, 200, 'signed out');
    // Erased on day 30, not 30 days later (owner decision of 2026-12-28): the erase date is
    // the close itself. The eraser waits only for the closing email to leave the outbox.
    const closed = await one('SELECT erase_grace_days, deleted_at FROM iam.tenant WHERE id = $1', [a.tenant]);
    assert.equal(closed.erase_grace_days, 0);
    assert.equal(new Date((await mailVars(a.tenant, 'accountClosed')).erase_on).toISOString().slice(0, 10),
      closed.deleted_at.toISOString().slice(0, 10), 'the email names the close day as the erase day');
    const { eraseClosed } = await import('../../api/v1/iam/close-account.mjs');
    const silent = { warn() {}, error() {} };
    assert.equal(await eraseClosed({ log: silent }), 0, 'not while the closing email is still to be sent');
    // The email drain sends it.
    await db.query(`UPDATE email.outbox SET status = 'sent', sent_at = now() WHERE tenant_id = $1`, [a.tenant]);
    assert.equal(await eraseClosed({ log: silent }), 1);
    assert.equal((await db.query('SELECT 1 FROM farm.farm_profile WHERE tenant_id = $1', [a.tenant])).rowCount, 0, 'the farms are gone');
    assert.equal((await db.query('SELECT 1 FROM farm.zone WHERE tenant_id = $1', [a.tenant])).rowCount, 0, 'the zones are gone');
    assert.equal((await db.query('SELECT 1 FROM iam.user_profile WHERE tenant_id = $1', [a.tenant])).rowCount, 0, 'the people are gone');
    const left = await one('SELECT display_name FROM iam.tenant WHERE id = $1', [a.tenant]);
    assert.ok(!left || left.display_name === 'Erased account', 'nothing named is left');
    assert.equal(await eraseClosed({ log: silent }), 0, 'erased once only');
  });
});

describe('a buyer account: per-supplier quantity', () => {
  let buyer;
  test('sign up, check a card, and buy the Buyer plan for its supplier farms', async () => {
    const b = await signUp('Journey Buyer', 'kim@journey-buyer.example');
    assert.equal(await checkCard(b, fingerprint()), 'trial_card_checked');
    const { rows: [sup] } = await db.query(`INSERT INTO farm.supplier (tenant_id, name) VALUES ($1, 'Grower co-op') RETURNING id`, [b.tenant]);
    for (const n of [1, 2, 3]) await db.query('INSERT INTO farm.farm_profile (tenant_id, name, supplier_id) VALUES ($1, $2, $3)', [b.tenant, `Supplier farm ${n}`, sup.id]);
    const r = await b.post('/billing/checkout', { plan_key: 'buyer' });
    assert.equal(r.status, 200, r.text);
    assert.equal(checkoutsMade().at(-1).form['line_items[0][quantity]'], '3');
    const { session, invoice } = pay(r.data.id);
    assert.equal((await event('checkout.session.completed', session)).status, 200);
    assert.equal((await event('invoice.paid', invoice)).status, 200);
    const row = await subRow(b.tenant);
    assert.deepEqual([row.plan_key, row.quantity, row.status], ['buyer', 3, 'active']);
    assert.equal((await b.get('/account/status')).data.state, 'active');
    buyer = { ...b, subId: row.id };
  });

  test('cancelled, lapsed, then subscribing again within the 30 days: open again, the lapse forgotten', async () => {
    const sub = fake.subscriptions.get(buyer.subId);
    Object.assign(sub, { status: 'canceled', canceled_at: nowS(), ended_at: nowS() });
    await event('customer.subscription.deleted', sub);
    assert.deepEqual(Object.values((({ state, read_only }) => ({ state, read_only }))((await buyer.get('/account/status')).data)), ['lapsed', true]);
    const r = await buyer.post('/billing/checkout', { plan_key: 'buyer' });
    assert.equal(r.status, 200, r.text);
    const { session, invoice } = pay(r.data.id);
    assert.equal((await event('checkout.session.completed', session)).status, 200);
    await event('invoice.paid', invoice);
    const s = (await buyer.get('/account/status')).data;
    assert.deepEqual([s.state, s.read_only], ['active', false]);
    assert.equal((await one('SELECT lapsed_at FROM platform.account_lifecycle WHERE tenant_id = $1', [buyer.tenant]))?.lapsed_at ?? null, null);
  });
});

describe('Basic monthly to Pro yearly: charged now, a new yearly period from today', () => {
  let m;
  test('sign up, check a card, and buy Basic monthly', async () => {
    m = await signUp('Monthly Farm', 'lee@monthly-farm.example');
    assert.equal(await checkCard(m, fingerprint()), 'trial_card_checked');
    const r = await m.post('/billing/checkout', { plan_key: 'starter', interval: 'month' });
    assert.equal(r.status, 200, r.text);
    const { session, sub, invoice } = pay(r.data.id);
    // A monthly period, half of it gone (the stand-in's month is 30 days).
    const item = sub.items.data[0];
    item.current_period_start = nowS() - 15 * 86_400;
    item.current_period_end = item.current_period_start + 30 * 86_400;
    assert.equal(fake.prices.get(item.price.id).recurring.interval, 'month');
    assert.equal(fake.prices.get(item.price.id).unit_amount, 1900, 'Basic is $19 a month');
    assert.equal((await event('checkout.session.completed', session)).status, 200);
    assert.equal((await event('invoice.paid', invoice)).status, 200);
    const row = await subRow(m.tenant);
    assert.deepEqual([row.plan_key, row.status], ['starter', 'active']);
    m.subId = row.id;
  });

  test('the preview: Pro yearly is dearer, so it is charged now: $420 less the half month left', async () => {
    const before = fake.invoices.size;
    const p = await m.post('/billing/change-plan', { plan_key: 'growth' });
    assert.equal(p.status, 200, p.text);
    assert.deepEqual([p.data.kind, p.data.periodRestarts], ['now', true]);
    // $420.00 for the first year of Pro, less $9.50 unused of the $19 month: $410.50.
    assert.ok(Math.abs(p.data.charge.totalCents - 41050) <= 2, `preview ${p.data.charge.totalCents}`);
    const ask = fake.requests.filter((r) => r.path === '/v1/invoices/create_preview').at(-1).form;
    assert.deepEqual([ask['subscription_details[billing_cycle_anchor]'], ask['subscription_details[proration_behavior]']], ['now', 'always_invoice']);
    assert.equal(fake.invoices.size, before, 'a preview charges nothing');
    m.offer = p.data;
  });

  test('confirmed: exactly that is charged at once, the yearly period starts today, nothing credited', async () => {
    const before = fake.invoices.size;
    const r = await m.post('/billing/change-plan', { plan_key: 'growth', confirm: m.offer.quote });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual([r.data.done, r.data.periodRestarts], ['switched', true]);
    assert.equal(fake.invoices.size, before + 1);
    const inv = [...fake.invoices.values()].at(-1);
    assert.deepEqual([inv.total, inv.status, inv.billing_reason], [m.offer.charge.totalCents, 'paid', 'subscription_update'], 'Stripe charged what was shown');
    const amounts = inv.lines.data.map((l) => l.amount).sort((x, y) => x - y);
    assert.equal(amounts.length, 2);
    assert.ok(Math.abs(amounts[0] + 950) <= 2, `the unused half month credited inside the invoice: ${amounts[0]}`);
    assert.equal(amounts[1], 42000, 'the whole first year of Pro');
    const call = fake.requests.filter((x) => x.method === 'POST' && x.path === `/v1/subscriptions/${m.subId}`).at(-1).form;
    assert.deepEqual([call.billing_cycle_anchor, call.proration_behavior, call.payment_behavior, call.proration_date],
      ['now', 'always_invoice', 'pending_if_incomplete', m.offer.quote.split('.')[1]]);
    const item = fake.subscriptions.get(m.subId).items.data[0];
    assert.equal(item.price.id, await priceOf('growth', 'band:160'));
    assert.ok(Math.abs(item.current_period_start - nowS()) <= 60, 'the new period starts now');
    assert.equal(item.current_period_end - item.current_period_start, YEAR_S, 'a yearly period');
    assert.equal(fake.subscriptions.get(m.subId).schedule, null, 'no schedule: nothing waits for the renewal');
    assert.equal(credits(), 0, 'no negative invoice, nothing left on the balance');
    assert.equal(fake.balances.size, 0);
    await event('customer.subscription.updated', fake.subscriptions.get(m.subId));
    const row = await subRow(m.tenant);
    assert.deepEqual([row.plan_key, row.status], ['growth', 'active']);
  });

  test('and back to Basic monthly: cheaper, so it waits for the yearly renewal, nothing credited', async () => {
    const p = await m.post('/billing/change-plan', { plan_key: 'starter', interval: 'month' });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.data.kind, 'at_renewal');
    assert.equal(Date.parse(p.data.takesEffect) / 1000, fake.subscriptions.get(m.subId).items.data[0].current_period_end);
  });
});
