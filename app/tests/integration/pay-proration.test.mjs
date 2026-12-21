// Changes in the middle of a paid period (docs/core/pay-proration.md), end to end against
// the stand-in Stripe: more land or a dearer plan is charged now, pro-rata, on an invoice
// of its own; less land or a cheaper plan waits for the renewal and is never credited;
// a zone deleted and drawn again is not charged twice; retries charge once.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { approvePlan } from '../fixtures/stripe-plans.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, fakePort, PORT, square } = harness;
const SECRET = 'whsec_test_proration';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const eventRow = (id) => one('SELECT handled, error, outcome FROM billing.webhook_event WHERE stripe_event_id = $1', [id]);
const landAcres = async (tenant) => Math.round((await one(
  `SELECT (COALESCE(ST_Area(ST_Union(ST_MakeValid(geom::geometry))::geography), 0) / 4046.8564)::float8 AS a FROM farm.zone WHERE tenant_id = $1`, [tenant])).a);
const DAY = 86_400;
const nowSec = () => Math.floor(Date.now() / 1000);

let fake, owner, manager, staff, rival, stripeMod;
let catalogue;
const plan = (key, status = 'draft') => catalogue.plans.find((p) => p.plan_key === key && p.status === status);
const refresh = async () => { catalogue = (await staff.get('/platform/catalogue')).data; };
const priceOf = (key, slot) => plan(key, 'approved').stripe_prices[slot];

const invoices = () => [...fake.invoices.values()];
const updatesOf = (subId) => fake.requests.filter((r) => r.method === 'POST' && r.path === `/v1/subscriptions/${subId}`);
const subIdOf = async (tenant) => (await one(
  `SELECT stripe_subscription_id AS id FROM billing.subscription WHERE tenant_id = $1 AND status = 'active' ORDER BY created_at DESC LIMIT 1`, [tenant])).id;
const updated = (subId) => fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.updated', object: fake.subscriptions.get(subId) });
const upcoming = (subId) => fake.postEvent(HOOK, SECRET, { type: 'invoice.upcoming',
  object: { object: 'invoice', customer: fake.subscriptions.get(subId).customer, subscription: subId } });
const addZone = async (tenant, name, geom) => {
  const farm = (await one('SELECT id FROM farm.farm_profile WHERE tenant_id = $1 LIMIT 1', [tenant])).id;
  await db.query(`INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'crop', ST_GeomFromGeoJSON($4)::geography)`,
    [tenant, farm, name, JSON.stringify(geom)]);
};
const dropZone = (tenant, name) => db.query('DELETE FROM farm.zone WHERE tenant_id = $1 AND name = $2', [tenant, name]);
// No invoice ever leaves a credit, and only a pro-rata upgrade has a negative line (the
// unused part of the old amount, always outweighed by the new one).
const noCredit = () => {
  assert.equal(fake.balances.size, 0, 'nothing credited to any customer');
  for (const inv of invoices()) {
    assert.ok(inv.total >= 0, `invoice ${inv.id} is not negative`);
    if (inv.billing_reason !== 'subscription_update') assert.ok(inv.lines.data.every((l) => l.amount >= 0), `${inv.billing_reason} has no negative line`);
  }
};

// Pay a checkout and put the subscription 100 days into a yearly period.
async function subscribe(who, planKey) {
  const r = await who.post('/billing/checkout', { plan_key: planKey });
  assert.equal(r.status, 200, r.text);
  fake.paySession(r.data.id);
  const paid = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: fake.sessions.get(r.data.id) });
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  const sub = fake.subscriptions.get(fake.sessions.get(r.data.id).subscription);
  const it = sub.items.data[0];
  it.current_period_start = nowSec() - 100 * DAY;
  it.current_period_end = it.current_period_start + 365 * DAY;
  assert.equal((await updated(sub.id)).status, 200);
  return sub;
}

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  stripeMod = await import('../../api/v1/billing/stripe.mjs');
  [owner, manager, staff, rival] = await Promise.all([
    login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('admin', 'demo-buyer'), login('owner', 'acme-produce')]);
  await refresh();
  for (const key of ['enterprise', 'growth', 'starter', 'buyer']) {
    const r = await approvePlan(staff, fake, plan(key));
    assert.equal(r.status, 200, r.text);
  }
  await refresh();
});
after(async () => { await stop(); await fake?.close(); });

describe('land on a per-acre plan: more is charged now, less waits for the renewal', () => {
  let sub; let base;
  before(async () => {
    await addZone(owner.tenant, 'Big field', square(-93.9, 42.3, 0.036));
    base = await landAcres(owner.tenant);
    assert.ok(base > 2400, 'past the minimum, so each acre counts');
    sub = await subscribe(owner, 'enterprise');
    assert.equal(sub.items.data[0].quantity, base);
  });

  test('more land: the screen says what will be charged now, then the daily check charges it once', async () => {
    await addZone(owner.tenant, 'East field', square(-93.8, 42.3, 0.01));
    const more = await landAcres(owner.tenant);
    assert.ok(more > base);
    const seen = (await owner.get('/billing/subscription')).data.outlook;
    assert.deepEqual([seen.kind, seen.basis, seen.quantity], ['increase', 'per_acre', more]);
    assert.ok(seen.charge.totalCents > 0);
    // Kept a minute while nothing it depends on changes: reloading does not ask Stripe again.
    const asked = () => fake.requests.filter((x) => x.path === `/v1/subscriptions/${sub.id}` && x.method === 'GET'
      || x.path === '/v1/invoices/create_preview').length;
    const calls = asked();
    assert.deepEqual((await owner.get('/billing/subscription')).data.outlook, seen);
    assert.equal(asked(), calls, 'answered from the minute-long copy');
    assert.equal((await manager.get('/billing/subscription')).data.outlook, null, 'only people who may pay see the account size');

    const before = invoices().length;
    assert.equal(await stripeMod.refreshAllQuantities(), 1);
    const u = updatesOf(sub.id).at(-1);
    assert.deepEqual([u.form['items[0][quantity]'], u.form.proration_behavior], [String(more), 'always_invoice']);
    assert.match(u.idempotencyKey, /^quantity:/);
    assert.equal(invoices().length, before + 1);
    const inv = invoices().at(-1);
    // Pro-rata: the added acres for the 265 days left of the year, $1 an acre a year.
    const expected = Math.round((more - base) * 100 * (265 / 365));
    assert.ok(Math.abs(inv.subtotal - expected) <= 2, `${inv.subtotal} ~ ${expected}`);
    assert.ok(Math.abs(inv.subtotal - seen.charge.subtotalCents) <= 2, 'what the screen said');
    assert.equal(inv.status, 'paid');
    // Run again: nothing more.
    assert.equal(await stripeMod.refreshAllQuantities(), 0);
    assert.equal(invoices().length, before + 1);
    assert.equal((await owner.get('/billing/subscription')).data.outlook, null);
    noCredit();
  });

  test('a retry after Stripe made the charge but the answer was lost charges nothing more', async () => {
    await addZone(owner.tenant, 'North strip', square(-93.8, 42.4, 0.004));
    const before = invoices().length;
    fake.failAfter['POST /v1/subscriptions'] = 1;
    const ev = await updated(sub.id);
    assert.equal(ev.status, 500, 'the event fails and is kept');
    assert.equal(invoices().length, before + 1, 'Stripe made the charge');
    const again = await fake.postEvent(HOOK, SECRET, { id: ev.id, type: 'customer.subscription.updated', object: fake.subscriptions.get(sub.id) });
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.doesNotMatch((await eventRow(ev.id)).outcome, /quantity_charged/);
    assert.equal(invoices().length, before + 1, 'charged once');
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].quantity, await landAcres(owner.tenant));
  });

  test('a zone deleted and drawn again is not charged twice', async () => {
    const billed = fake.subscriptions.get(sub.id).items.data[0].quantity;
    const before = invoices().length; const calls = updatesOf(sub.id).length;
    const strip = await one(`SELECT ST_AsGeoJSON(geom) AS g FROM farm.zone WHERE tenant_id = $1 AND name = 'North strip'`, [owner.tenant]);
    await dropZone(owner.tenant, 'North strip');
    const ev = await updated(sub.id);
    assert.match((await eventRow(ev.id)).outcome, /decrease_waits_for_renewal/);
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].quantity, billed, 'still billed for what was paid');
    const seen = (await owner.get('/billing/subscription')).data.outlook;
    assert.equal(seen.kind, 'decrease');
    assert.equal(seen.takesEffect, new Date(fake.subscriptions.get(sub.id).items.data[0].current_period_end * 1000).toISOString());
    await addZone(owner.tenant, 'North strip', JSON.parse(strip.g));
    assert.equal(await stripeMod.refreshAllQuantities(), 0);
    assert.equal(invoices().length, before);
    assert.equal(updatesOf(sub.id).length, calls, 'nothing written to Stripe');
  });

  test('less land is written just before the renewal with no credit, and drawn back up it is not charged again', async () => {
    const paid = fake.subscriptions.get(sub.id).items.data[0].quantity;
    const before = invoices().length;
    await dropZone(owner.tenant, 'North strip');
    await dropZone(owner.tenant, 'East field');
    const less = await landAcres(owner.tenant);
    const ev = await upcoming(sub.id);
    assert.match((await eventRow(ev.id)).outcome, /quantity_updated/);
    let u = updatesOf(sub.id).at(-1);
    assert.deepEqual([u.form['items[0][quantity]'], u.form.proration_behavior], [String(less), 'none']);
    // Drawn again before the renewal: back up to what was paid, with no charge.
    await addZone(owner.tenant, 'East field', square(-93.8, 42.3, 0.01));
    assert.equal(await stripeMod.refreshAllQuantities(), 1);
    u = updatesOf(sub.id).at(-1);
    assert.equal(u.form.proration_behavior, 'none');
    assert.ok(Number(u.form['items[0][quantity]']) <= paid);
    assert.equal(invoices().length, before, 'nothing charged: it was paid for this period');
    await dropZone(owner.tenant, 'East field');
    await upcoming(sub.id);
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].quantity, less);
    // The renewal: the full year for the land the account has, nothing credited.
    const { invoice } = fake.renew(sub.id);
    assert.equal(invoice.subtotal, Math.max(240000, less * 100));
    assert.ok(invoice.lines.data.every((l) => !l.parent.subscription_item_details.proration));
    assert.equal((await updated(sub.id)).status, 200);
    noCredit();
  });

  test('in the new period, more land is charged again from what this period billed', async () => {
    const before = invoices().length;
    await addZone(owner.tenant, 'East field', square(-93.8, 42.3, 0.01));
    assert.equal(await stripeMod.refreshAllQuantities(), 1);
    assert.equal(invoices().length, before + 1);
    assert.ok(invoices().at(-1).subtotal > 0);
    noCredit();
  });
});

describe('switching plans from the billing screen', () => {
  let sub; let previewed;
  const switchTo = (body) => rival.post('/billing/change-plan', body);
  before(async () => {
    await one(`INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, 'Rival home farm') RETURNING id`, [rival.tenant]);
    await addZone(rival.tenant, 'Small field', square(-94.5, 41.5, 0.005));
    sub = await subscribe(rival, 'growth');
    assert.equal(sub.items.data[0].price.id, priceOf('growth', 'band:160'));
  });

  test('a dearer plan: the screen is told what is charged now, and nothing changes yet', async () => {
    const calls = updatesOf(sub.id).length;
    const r = await switchTo({ plan_key: 'enterprise' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.kind, 'now');
    const expected = Math.round((240000 - 42000) * (265 / 365));
    assert.ok(Math.abs(r.data.charge.subtotalCents - expected) <= 2, `${r.data.charge.subtotalCents} ~ ${expected}`);
    assert.equal(updatesOf(sub.id).length, calls);
    previewed = r.data;
  });

  test('a confirmation that is made up, stale, edited or for another account is refused', async () => {
    const calls = updatesOf(sub.id).length;
    assert.equal((await switchTo({ plan_key: 'enterprise', confirm: 'yes' })).status, 400);
    const at = previewed.quote.split('.')[1];
    const old = previewed.quote.replace(`.${at}.`, `.${nowSec() - 3600}.`);
    assert.deepEqual([(await switchTo({ plan_key: 'enterprise', confirm: old })).json.error], ['quote_expired']);
    // Signed by the server: an earlier proration date (a different amount), another
    // quantity, another amount or a forged signature are all refused before Stripe is asked.
    const parts = previewed.quote.split('.');
    const edits = [
      [parts[0], Number(at) - 1500, ...parts.slice(2)],
      [...parts.slice(0, 3), Number(parts[3]) + 1, ...parts.slice(4)],
      [...parts.slice(0, 4), 1, parts[5]],
      [...parts.slice(0, 5), 'A'.repeat(43)],
    ].map((x) => x.join('.'));
    for (const edit of edits) {
      const r = await switchTo({ plan_key: 'enterprise', confirm: edit });
      assert.deepEqual([r.status, r.json.error], [400, 'confirm_invalid'], edit);
    }
    // Another account's owner with this account's quote.
    const stolen = await owner.post('/billing/change-plan', { plan_key: 'enterprise', confirm: previewed.quote });
    assert.deepEqual([stolen.status, stolen.json.error], [400, 'confirm_invalid']);
    assert.equal((await manager.post('/billing/change-plan', { plan_key: 'enterprise', confirm: previewed.quote })).status, 403);
    assert.equal(updatesOf(sub.id).length, calls, 'nothing changed at Stripe');
  });

  test('a card that fails leaves the old plan in place and points to the invoice', async () => {
    fake.declineNext = 1;
    const r = await switchTo({ plan_key: 'enterprise', confirm: previewed.quote });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.done, 'payment_needed');
    assert.equal(r.data.switchDropped, false, 'no switch was waiting');
    assert.match(r.data.invoiceUrl, /^https:\/\/invoice\.stripe\.test\//);
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].price.id, priceOf('growth', 'band:160'));
    assert.equal((await switchTo({ plan_key: 'enterprise' })).json.error, 'payment_pending');
    // The invoice is not paid in time: Stripe drops the pending change.
    fake.subscriptions.get(sub.id).pending_update = null;
    fake.invoices.get(fake.subscriptions.get(sub.id).latest_invoice).status = 'void';
  });

  test('confirmed: charged now exactly what was shown, once, even when the answer is lost', async () => {
    const p = (await switchTo({ plan_key: 'enterprise' })).data;
    const before = invoices().filter((i) => i.status !== 'void').length;
    fake.failAfter['POST /v1/subscriptions'] = 1;
    const r = await switchTo({ plan_key: 'enterprise', confirm: p.quote });
    assert.equal(r.status, 502, 'the answer was lost');
    const again = await switchTo({ plan_key: 'enterprise', confirm: p.quote });
    assert.deepEqual([again.status, again.json.error], [409, 'already_on_this_plan'], 'the retry finds it done');
    assert.equal(invoices().filter((i) => i.status !== 'void').length, before + 1, 'charged once');
    const u = updatesOf(sub.id).at(-1).form;
    assert.deepEqual([u['items[0][price]'], u.proration_behavior, u.payment_behavior, u.proration_date],
      [priceOf('enterprise', 'per_acre'), 'always_invoice', 'pending_if_incomplete', p.quote.split('.')[1]]);
    assert.equal(invoices().at(-1).subtotal, p.charge.subtotalCents, 'exactly what the screen showed');
    assert.equal((await updated(sub.id)).status, 200);
    assert.equal((await one('SELECT plan_key FROM billing.subscription WHERE stripe_subscription_id = $1', [sub.id])).plan_key, 'enterprise');
    noCredit();
  });

  test('a cheaper plan waits for the renewal in a schedule, with nothing credited', async () => {
    const before = invoices().length; const calls = updatesOf(sub.id).length;
    const p = await switchTo({ plan_key: 'starter', interval: 'year' });
    assert.equal(p.status, 200, p.text);
    const end = new Date(fake.subscriptions.get(sub.id).items.data[0].current_period_end * 1000).toISOString();
    assert.deepEqual([p.data.kind, p.data.takesEffect, p.data.charge], ['at_renewal', end, undefined]);
    const r = await switchTo({ plan_key: 'starter', interval: 'year', confirm: p.data.quote });
    assert.deepEqual([r.status, r.data.done, r.data.takesEffect], [200, 'scheduled', end]);
    const sch = fake.schedules.get(fake.subscriptions.get(sub.id).schedule);
    assert.deepEqual(sch.phases.map((x) => [x.items[0].price, x.items[0].quantity, x.proration_behavior]),
      [[priceOf('enterprise', 'per_acre'), sub.items.data[0].quantity, 'none'], [priceOf('starter', 'yearly'), 1, 'none']]);
    assert.equal(sch.phases[1].start_date, sch.phases[0].end_date);
    const upd = fake.requests.filter((x) => x.path === `/v1/subscription_schedules/${sch.id}`).at(-1).form;
    assert.deepEqual([upd.proration_behavior, upd.end_behavior, upd['phases[0][automatic_tax][enabled]']], ['none', 'release', 'true']);
    assert.equal(updatesOf(sub.id).length, calls, 'the subscription itself is not touched');
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].price.id, priceOf('enterprise', 'per_acre'));
    assert.equal(invoices().length, before);
    const st = (await rival.get('/billing/subscription')).data;
    assert.deepEqual([st.pendingSwitch.plan_key, new Date(st.pendingSwitch.takes_effect).toISOString()], ['starter', end]);
    // Asked again: already waiting.
    assert.equal((await switchTo({ plan_key: 'starter', interval: 'year' })).json.error, 'already_switching');
    // A flat plan waiting: the account's land does not change what it starts at.
    const ev = await updated(sub.id);
    assert.match((await eventRow(ev.id)).outcome, /change_scheduled/);
    noCredit();
  });

  test('back to the current plan drops the waiting switch', async () => {
    const p = await switchTo({ plan_key: 'enterprise' });
    assert.equal(p.data.kind, 'keep');
    const schId = fake.subscriptions.get(sub.id).schedule;
    const r = await switchTo({ plan_key: 'enterprise', confirm: p.data.quote });
    assert.equal(r.data.done, 'kept');
    assert.equal(fake.schedules.get(schId).status, 'released');
    assert.equal(fake.subscriptions.get(sub.id).schedule, null);
    assert.equal((await one('SELECT status FROM billing.plan_switch WHERE stripe_schedule_id = $1', [schId])).status, 'cancelled');
    assert.equal((await rival.get('/billing/subscription')).data.pendingSwitch, null);
  });

  test('land removed while a switch waits: the new plan starts at the land the account has, billed in full, and the schedule is let go', async () => {
    // Land drawn before the switch is set: Pro's 640-acre band.
    await addZone(rival.tenant, 'Wide field', square(-94.4, 41.5, 0.013));
    const p = await switchTo({ plan_key: 'growth' });
    assert.equal(p.data.kind, 'at_renewal');
    assert.equal((await switchTo({ plan_key: 'growth', confirm: p.data.quote })).data.done, 'scheduled');
    const schId = fake.subscriptions.get(sub.id).schedule;
    const phase2 = () => fake.schedules.get(schId).phases[1];
    assert.equal(phase2().items[0].price, priceOf('growth', 'band:640'));
    assert.equal((await rival.get('/billing/subscription')).data.outlook, null, 'nothing differs yet');
    // Then the land is removed while the switch waits. The screen says the new plan starts
    // at the smaller band, and the check before the renewal writes it into the switch, with
    // nothing charged or credited now.
    await dropZone(rival.tenant, 'Wide field');
    const seen = (await rival.get('/billing/subscription')).data.outlook;
    assert.deepEqual([seen.kind, seen.basis, seen.bandUpTo], ['at_switch', 'acre_band', 160]);
    assert.equal(seen.takesEffect, new Date(fake.subscriptions.get(sub.id).items.data[0].current_period_end * 1000).toISOString());
    const before = invoices().length; const calls = updatesOf(sub.id).length;
    const ev0 = await upcoming(sub.id);
    assert.match((await eventRow(ev0.id)).outcome, /switch_updated/);
    const sch = fake.schedules.get(schId);
    assert.deepEqual(sch.phases.map((x) => [x.items[0].price, x.proration_behavior]),
      [[priceOf('enterprise', 'per_acre'), 'none'], [priceOf('growth', 'band:160'), 'none']]);
    assert.equal(sch.phases[1].start_date, sch.phases[0].end_date, 'still from the renewal');
    const w = fake.requests.filter((x) => x.path === `/v1/subscription_schedules/${schId}` && x.method === 'POST').at(-1).form;
    assert.deepEqual([w.proration_behavior, w.end_behavior], ['none', 'release']);
    assert.equal(invoices().length, before, 'nothing charged now');
    assert.equal(updatesOf(sub.id).length, calls, 'the subscription itself is not touched');
    assert.deepEqual(await one('SELECT stripe_price_id, quantity FROM billing.plan_switch WHERE stripe_schedule_id = $1', [schId]),
      { stripe_price_id: priceOf('growth', 'band:160'), quantity: 1 });
    // Asked again: nothing differs, nothing written.
    assert.match((await eventRow((await upcoming(sub.id)).id)).outcome, /change_scheduled/);
    assert.equal((await rival.get('/billing/subscription')).data.outlook, null);
    const { invoice } = fake.renew(sub.id);
    assert.equal(fake.subscriptions.get(sub.id).items.data[0].price.id, priceOf('growth', 'band:160'));
    assert.equal(invoice.subtotal, 42000, 'the 160-acre band for the year, not the 640 set when the switch was confirmed');
    const ev = await updated(sub.id);
    assert.equal(ev.status, 200, JSON.stringify(ev.json));
    assert.equal(fake.schedules.get(schId).status, 'released');
    assert.equal((await one('SELECT status FROM billing.plan_switch WHERE stripe_schedule_id = $1', [schId])).status, 'done');
    assert.equal((await one('SELECT plan_key FROM billing.subscription WHERE stripe_subscription_id = $1', [sub.id])).plan_key, 'growth');
    noCredit();
  });

  test('a schedule made by staff in Stripe is left alone', async () => {
    const made = fake.schedules.size;
    // As if staff had made one in the dashboard.
    const r0 = await fake.postEvent(HOOK, SECRET, { type: 'customer.subscription.updated', object: fake.subscriptions.get(sub.id) });
    assert.equal(r0.status, 200);
    const stripe = await stripeMod.getStripe();
    await stripe.subscriptionSchedules.create({ from_subscription: sub.id });
    assert.equal(fake.schedules.size, made + 1);
    assert.equal((await switchTo({ plan_key: 'enterprise' })).json.error, 'subscription_needs_staff');
    const ev = await updated(sub.id);
    assert.doesNotMatch((await eventRow(ev.id)).outcome, /quantity|change_scheduled/);
  });
});

describe('asking Stripe on behalf of one account is limited', () => {
  test('more than a few dozen plan-switch requests a minute are refused with 429', async () => {
    const statuses = [];
    for (let i = 0; i < 31; i += 1) statuses.push((await owner.post('/billing/change-plan', { plan_key: 'starter' })).status);
    assert.notEqual(statuses[0], 429);
    assert.equal(statuses.at(-1), 429);
    // Another account is not affected.
    assert.notEqual((await rival.post('/billing/change-plan', { plan_key: 'starter' })).status, 429);
  });
});
