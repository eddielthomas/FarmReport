#!/usr/bin/env node
// What only a real Stripe account in TEST mode can show (docs/core/stripe-test-mode.md).
// Runs each check on throwaway test customers, each on its own test clock, prints PASS, FAIL
// or SKIP per check, and cleans up what it made (deleting a test clock deletes its customers
// and their subscriptions; prices and the product are archived; the coupon is deleted and the
// promotion code switched off). Nothing touches the database or the app's own prices.
//
//   node --env-file=.env.local scripts/billing/stripe-test-check.mjs
//   node --env-file=.env.local scripts/billing/stripe-test-check.mjs --webhook-url http://localhost:5299/api/v1/billing/webhook
//
//   --webhook-url <url>   also post signed events to the app's webhook (needs STRIPE_WEBHOOK_SECRET,
//                         the one `stripe listen` prints, and the app running with that secret)
//   --only a,b            run only these checks (names as printed)
//   --keep                leave what was made in place (to look at it in the dashboard)
//   --allow-zero-tax      do not fail the upgrade check when Stripe Tax adds no tax
//   --clock-wait <s>      how long to wait for a test clock to advance (default 180)
//
// Refuses to run without a TEST key (sk_test_ or rk_test_), refuses any live key, and stops
// if Stripe says the account is in live mode. The key is never printed. STRIPE_API_BASE
// points it at the stand-in (tests/fixtures/fake-stripe.mjs), as the app's client does.
import { randomBytes } from 'node:crypto';
import { stripeClientOptions, STRIPE_API_VERSION } from '../../api/v1/billing/rules.mjs';
import { chargeOf, renewalPhases } from '../../api/v1/billing/proration.mjs';

const TAG = 'stripe-test-check';
const DAY = 86_400;
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const ONLY = value('--only')?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
const KEEP = flag('--keep');
const ALLOW_ZERO_TAX = flag('--allow-zero-tax');
const WEBHOOK_URL = value('--webhook-url');
const CLOCK_WAIT_S = Number(value('--clock-wait') ?? 180);

// ---- the key: test only, never printed ----
function keyVerdict(key) {
  const k = String(key ?? '').trim();
  if (!k) return { ok: false, why: 'STRIPE_SECRET_KEY is not set (put the TEST secret key in .env.local).' };
  if (/^(sk|rk|pk)_live_/.test(k)) return { ok: false, why: 'This is a LIVE key. This check runs only with a test key; nothing was sent.' };
  if (/^pk_test_/.test(k)) return { ok: false, why: 'This is a publishable key. Use the test SECRET key (it starts sk_test_).' };
  if (!/^(sk|rk)_test_/.test(k)) return { ok: false, why: 'STRIPE_SECRET_KEY is not a Stripe test secret key (sk_test_ or rk_test_).' };
  return { ok: true };
}
const verdict = keyVerdict(process.env.STRIPE_SECRET_KEY);
if (!verdict.ok) { console.error(`stripe-test-check: ${verdict.why}`); process.exit(2); }
let opts;
try { opts = stripeClientOptions(); } catch (err) { console.error(`stripe-test-check: ${err.message}`); process.exit(2); }
const { default: Stripe } = await import('stripe');
const stripe = new Stripe(String(process.env.STRIPE_SECRET_KEY).trim(), opts);

// ---- output ----
const results = [];
const money = (c) => `$${(c / 100).toFixed(2)}`;
const day = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);
const say = (status, name, note) => { results.push({ status, name }); console.log(`${status.padEnd(4)}  ${name.padEnd(22)}  ${note}`); };
const wanted = (name) => !ONLY || ONLY.includes(name);
async function check(name, fn) {
  if (!wanted(name)) return;
  try {
    const r = await fn();
    if (r?.skip) say('SKIP', name, r.skip);
    else say(r.pass ? 'PASS' : 'FAIL', name, r.note);
  } catch (err) {
    const code = err?.code ? ` [${err.code}]` : '';
    say('FAIL', name, `Stripe said: ${err?.message ?? err}${code}`);
  }
}
const pass = (note) => ({ pass: true, note });
const fail = (note) => ({ pass: false, note });

// ---- what the run makes, for the clean-up ----
const made = { clocks: [], prices: [], product: null, coupon: null, promo: null, sessions: [] };
const runId = randomBytes(4).toString('hex');
// A customer address Stripe Tax can work out tax for (Washington State taxes software
// services; the account needs a test registration there, see the guide).
const ADDRESS = { line1: '1 Test Street', city: 'Seattle', state: 'WA', postal_code: '98101', country: 'US' };
const BACK = process.env.APP_ORIGIN || 'http://localhost:5275';
const nowS = () => Math.floor(Date.now() / 1000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function customerOnClock(label, n = 1) {
  const clock = await stripe.testHelpers.testClocks.create({ frozen_time: nowS(), name: `${TAG} ${runId} ${label}` });
  made.clocks.push(clock.id);
  const customers = [];
  for (let i = 0; i < n; i += 1) {
    customers.push(await stripe.customers.create({ test_clock: clock.id, name: `${TAG} ${label}`, email: `${label}-${i}@example.com`,
      address: ADDRESS, metadata: { made_by: TAG, run: runId } }));
  }
  return { clock, cus: customers[0], customers };
}
async function giveCard(cus, testPaymentMethod) {
  const pm = await stripe.paymentMethods.attach(testPaymentMethod, { customer: cus.id });
  await stripe.customers.update(cus.id, { invoice_settings: { default_payment_method: pm.id } });
  return pm;
}
const subscribe = (cus, price) => stripe.subscriptions.create({
  customer: cus.id, items: [{ price, quantity: 1 }], automatic_tax: { enabled: true },
  payment_behavior: 'error_if_incomplete', metadata: { made_by: TAG, run: runId } });
async function advance(clockId, to) {
  await stripe.testHelpers.testClocks.advance(clockId, { frozen_time: to });
  const until = Date.now() + CLOCK_WAIT_S * 1000;
  for (;;) {
    const c = await stripe.testHelpers.testClocks.retrieve(clockId);
    if (c.status === 'ready') return c;
    if (c.status === 'internal_failure') throw new Error('the test clock failed to advance');
    if (Date.now() > until) throw new Error(`the test clock was still ${c.status} after ${CLOCK_WAIT_S} s (try --clock-wait)`);
    await sleep(2000);
  }
}
// The app's upgrade call (billing/plan-change.mjs applyChange) and its preview, exactly.
const upgradeParams = (item, price, at) => ({
  items: [{ id: item.id, price, quantity: 1 }], proration_behavior: 'always_invoice', proration_date: at, billing_cycle_anchor: 'now' });
const previewUpgrade = (sub, price, at) => stripe.invoices.createPreview({
  customer: sub.customer, subscription: sub.id, subscription_details: upgradeParams(sub.items.data[0], price, at) });
const upgrade = (sub, price, at) => stripe.subscriptions.update(sub.id, {
  ...upgradeParams(sub.items.data[0], price, at), payment_behavior: 'pending_if_incomplete', expand: ['latest_invoice'] });

// ---- set-up: a throwaway product and prices; stops at once on a live account ----
let P;
let firstSub = null;
console.log(`Stripe test-mode check ${runId}, API version ${STRIPE_API_VERSION}${process.env.STRIPE_API_BASE ? ' (stand-in Stripe)' : ''}`);
try {
  const product = await stripe.products.create({ name: `Report.Farm test check ${runId}`, metadata: { made_by: TAG, run: runId } });
  made.product = product.id;
  if (product.livemode !== false) {
    console.error('stripe-test-check: Stripe says this account is in LIVE mode. Stopping.');
    await stripe.products.update(product.id, { active: false }).catch(() => {});
    process.exit(2);
  }
  const price = async (unit_amount, interval) => {
    const p = await stripe.prices.create({ product: product.id, currency: 'usd', unit_amount, tax_behavior: 'exclusive',
      ...(interval ? { recurring: { interval } } : {}), metadata: { made_by: TAG, run: runId } });
    made.prices.push(p.id);
    return p.id;
  };
  // The shapes of the app's plans: Basic monthly $19, a cheaper monthly $9, Pro yearly $420, a $25 pack.
  P = { monthly: await price(1900, 'month'), cheap: await price(900, 'month'), yearly: await price(42000, 'year'), pack: await price(2500, null) };
  console.log('test mode confirmed; throwaway product and prices made');
} catch (err) {
  console.error(`stripe-test-check: could not make the throwaway product: ${err?.message ?? err}`);
  await cleanUp();
  process.exit(1);
}

// 1. Basic monthly → Pro yearly, charged now: the preview the screen shows equals the invoice.
await check('upgrade_now', async () => {
  const { clock, cus } = await customerOnClock('upgrade');
  await giveCard(cus, 'pm_card_visa');
  const sub0 = await subscribe(cus, P.monthly);
  firstSub ??= sub0;
  const at = clock.frozen_time + 15 * DAY; // half the month gone
  await advance(clock.id, at);
  const sub = await stripe.subscriptions.retrieve(sub0.id);
  const preview = chargeOf(await previewUpgrade(sub, P.yearly, at));
  const updated = await upgrade(sub, P.yearly, at);
  const inv = updated.latest_invoice;
  const got = chargeOf(inv);
  const item = updated.items.data[0];
  const problems = [];
  if (updated.pending_update) problems.push('the change is waiting for a payment (pending_update)');
  if (inv?.status !== 'paid') problems.push(`the invoice is ${inv?.status}, not paid`);
  if (got.totalCents !== preview.totalCents || got.subtotalCents !== preview.subtotalCents) {
    problems.push(`preview ${money(preview.totalCents)} (before tax ${money(preview.subtotalCents)}) but invoice ${money(got.totalCents)} (before tax ${money(got.subtotalCents)})`);
  }
  if (!(got.taxCents > 0) && !ALLOW_ZERO_TAX) problems.push('Stripe Tax added no tax (add a test registration for Washington, or run with --allow-zero-tax)');
  if (item.price.id !== P.yearly) problems.push('the subscription is not on the yearly price');
  if (!(item.current_period_start >= at && item.current_period_end - item.current_period_start >= 360 * DAY)) {
    problems.push(`the new period is ${day(item.current_period_start)} to ${day(item.current_period_end)}, not a year from the switch`);
  }
  return problems.length ? fail(problems.join('; '))
    : pass(`preview ${money(preview.totalCents)} = invoice ${money(got.totalCents)} (tax ${money(got.taxCents)}); a year from ${day(item.current_period_start)}`);
});

// 2 and 3. The same upgrade with a card that is refused, and one that needs 3-D Secure:
// the old plan stays, the invoice is left open with Stripe's page to pay it.
for (const [name, card, what] of [['upgrade_declined', 'pm_card_chargeCustomerFail', 'refused'],
  ['upgrade_3ds', 'pm_card_authenticationRequired', 'needing a 3-D Secure check']]) {
  await check(name, async () => {
    const { clock, cus } = await customerOnClock(name);
    await giveCard(cus, 'pm_card_visa');
    const sub = await subscribe(cus, P.monthly);
    await giveCard(cus, card);
    let updated;
    try { updated = await upgrade(sub, P.yearly, clock.frozen_time); } catch (err) {
      return fail(`Stripe answered with an error (${err?.code ?? err?.type}: ${err?.message}) instead of a waiting change; plan-change.mjs expects pending_update`);
    }
    const inv = updated.latest_invoice;
    const problems = [];
    if (!updated.pending_update) problems.push('no pending_update: the change was applied without payment');
    if (updated.items.data[0].price.id !== P.monthly) problems.push('the plan changed although the card was not charged');
    if (inv?.status !== 'open') problems.push(`the invoice is ${inv?.status}, not open`);
    if (!inv?.hosted_invoice_url) problems.push('no invoice page to pay on');
    return problems.length ? fail(problems.join('; '))
      : pass(`card ${what}: plan kept, invoice open with a pay page${KEEP ? ` (${inv.hosted_invoice_url})` : ''}`);
  });
}

// 4. Cancelling while a cheaper plan waits in the app's schedule: what the portal's cancel
// does (cancel_at_period_end), then the period end. Expected from Stripe's docs: allowed
// (our schedule does not switch cancelling off) and the subscription ends, not renewed cheaper.
await check('cancel_with_schedule', async () => {
  const { clock, cus } = await customerOnClock('cancel');
  await giveCard(cus, 'pm_card_visa');
  const sub = await subscribe(cus, P.monthly);
  // The app's downgrade (plan-change.mjs applyChange, at the renewal).
  const sch0 = await stripe.subscriptionSchedules.create({ from_subscription: sub.id });
  const sch = await stripe.subscriptionSchedules.retrieve(sch0.id);
  await stripe.subscriptionSchedules.update(sch.id, {
    phases: renewalPhases(sch, { priceId: P.cheap, quantity: 1, interval: 'month' }),
    proration_behavior: 'none', end_behavior: 'release', metadata: { made_by: TAG } });
  let refused = null;
  try { await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true }); } catch (err) { refused = err?.message ?? String(err); }
  if (refused) {
    await stripe.subscriptionSchedules.release(sch.id);
    const again = await stripe.subscriptions.update(sub.id, { cancel_at_period_end: true });
    return fail(`Stripe refused cancelling while the downgrade waits ("${refused}"). Releasing the schedule first `
      + `${again.cancel_at_period_end ? 'let it cancel' : 'did not help either'}: the app must release its schedule before a cancel.`);
  }
  const end = sub.items.data[0].current_period_end;
  await advance(clock.id, end + 2 * DAY);
  const after = await stripe.subscriptions.retrieve(sub.id);
  return after.status === 'canceled'
    ? pass(`cancel accepted with the schedule attached; ended at the period end (${day(end)}), not renewed on the cheaper plan`)
    : fail(`after the period end the subscription is ${after.status} on ${after.items.data[0].price.id === P.cheap ? 'the cheaper plan' : after.items.data[0].price.id}: the schedule overrode the cancel`);
});

// 5 and 6. Promotion codes at checkout, and a 100%-off code on a credit pack (a no-cost order).
let checkoutCus = null;
await check('promo_codes', async () => {
  checkoutCus = (await customerOnClock('checkout')).cus;
  const s = await stripe.checkout.sessions.create(packSession({ allow_promotion_codes: true }));
  made.sessions.push(s.id);
  return s.allow_promotion_codes === true && s.url ? pass('checkout page offers a promotion code box') : fail('allow_promotion_codes is not on the page');
});
function packSession(extra) {
  return { mode: 'payment', customer: checkoutCus.id, line_items: [{ price: P.pack, quantity: 1 }], automatic_tax: { enabled: true },
    billing_address_collection: 'required', customer_update: { address: 'auto', name: 'auto' },
    success_url: `${BACK}/operations.html?billing=success&session_id={CHECKOUT_SESSION_ID}`, cancel_url: `${BACK}/operations.html?billing=cancelled`,
    metadata: { made_by: TAG, run: runId }, ...extra };
}
await check('promo_100_pack', async () => {
  checkoutCus ??= (await customerOnClock('checkout')).cus;
  const coupon = await stripe.coupons.create({ percent_off: 100, duration: 'once', name: `${TAG} ${runId}`, metadata: { made_by: TAG } });
  made.coupon = coupon.id;
  const promo = await stripe.promotionCodes.create({ promotion: { type: 'coupon', coupon: coupon.id },
    code: `RFCHECK${randomBytes(3).toString('hex').toUpperCase()}`, max_redemptions: 5, metadata: { made_by: TAG } });
  made.promo = promo.id;
  const s = await stripe.checkout.sessions.create(packSession({ discounts: [{ promotion_code: promo.id }] }));
  made.sessions.push(s.id);
  return s.amount_total === 0
    ? pass(`a ${money(s.amount_subtotal ?? 2500)} pack with the 100%-off code costs $0.00 (no-cost order; code ${promo.code})`)
    : fail(`the pack with the 100%-off code costs ${money(s.amount_total ?? NaN)}, not $0.00`);
});

// 7. Fingerprints: the same test card on two customers is one card; another card is not.
await check('card_fingerprint', async () => {
  const { customers: [a, b] } = await customerOnClock('fingerprint', 2);
  const visaA = await stripe.paymentMethods.attach('pm_card_visa', { customer: a.id });
  const visaB = await stripe.paymentMethods.attach('pm_card_visa', { customer: b.id });
  const master = await stripe.paymentMethods.attach('pm_card_mastercard', { customer: a.id });
  const same = visaA.card?.fingerprint && visaA.card.fingerprint === visaB.card?.fingerprint;
  const differs = master.card?.fingerprint && master.card.fingerprint !== visaA.card?.fingerprint;
  return same && differs ? pass('the same card on two customers has one fingerprint; another card has its own')
    : fail(`${same ? '' : 'the same card on two customers has different fingerprints; '}${differs ? '' : 'two different cards share a fingerprint'}`);
});

// 8. The trial card page (billing/trial-card.mjs): cards only, Link never shown.
await check('setup_page_no_link', async () => {
  checkoutCus ??= (await customerOnClock('checkout')).cus;
  const s = await stripe.checkout.sessions.create({ mode: 'setup', customer: checkoutCus.id, payment_method_types: ['card'],
    wallet_options: { link: { display: 'never' } }, success_url: `${BACK}/operations.html?view=onboard&card=checking`,
    cancel_url: `${BACK}/operations.html?view=onboard&card=cancelled`, metadata: { made_by: TAG, run: runId } });
  made.sessions.push(s.id);
  const types = s.payment_method_types ?? [];
  const ok = s.wallet_options?.link?.display === 'never' && types.length === 1 && types[0] === 'card';
  return ok ? pass(`setup page: cards only, Link display never${KEEP ? ` (${s.url})` : ''}`)
    : fail(`setup page: payment methods ${JSON.stringify(types)}, Link ${s.wallet_options?.link?.display ?? 'not set'}`);
});

// 9. The app's webhook: a signed event is taken, the same event again is not run twice, a
// wrong signature and a stale one are refused. Out-of-order events and Stripe's own retries
// are checked with the Stripe CLI (the guide).
const hook = async ({ id, secret, timestamp }) => {
  const object = { id: firstSub?.id ?? `sub_${TAG.replace(/-/g, '')}`, object: 'subscription', customer: firstSub?.customer ?? null };
  const payload = JSON.stringify({ id, object: 'event', api_version: STRIPE_API_VERSION, type: 'customer.subscription.updated', created: nowS(), data: { object } });
  const header = stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
  const r = await fetch(WEBHOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload });
  let json = null; try { json = await r.json(); } catch { /* not json */ }
  return { status: r.status, json };
};
const hookSecret = process.env.STRIPE_WEBHOOK_SECRET;
const noHook = !WEBHOOK_URL ? 'no --webhook-url given' : !hookSecret ? 'STRIPE_WEBHOOK_SECRET is not set' : null;
const evtId = `evt_${TAG.replace(/-/g, '')}_${runId}`;
await check('webhook_signed', async () => {
  if (noHook) return { skip: noHook };
  const r = await hook({ id: evtId, secret: hookSecret });
  return r.status === 200 ? pass(`taken (${r.json?.data?.outcome ?? 'ok'})`) : fail(`answered ${r.status} ${JSON.stringify(r.json)}`);
});
await check('webhook_duplicate', async () => {
  if (noHook) return { skip: noHook };
  const r = await hook({ id: evtId, secret: hookSecret });
  return r.status === 200 && r.json?.data?.deduped === true ? pass('the same event again is acknowledged and not run twice')
    : fail(`answered ${r.status} ${JSON.stringify(r.json)}`);
});
await check('webhook_bad_signature', async () => {
  if (noHook) return { skip: noHook };
  const r = await hook({ id: `${evtId}_bad`, secret: `whsec_${randomBytes(16).toString('hex')}` });
  return r.status === 400 ? pass('a wrong signature is refused (400)') : fail(`a wrong signature answered ${r.status}`);
});
await check('webhook_stale', async () => {
  if (noHook) return { skip: noHook };
  const r = await hook({ id: `${evtId}_old`, secret: hookSecret, timestamp: nowS() - 600 });
  return r.status === 400 ? pass('a signature 10 minutes old is refused (400)') : fail(`a stale signature answered ${r.status}`);
});

await cleanUp();
const n = (s) => results.filter((r) => r.status === s).length;
console.log(`${n('PASS')} passed, ${n('FAIL')} failed, ${n('SKIP')} skipped`);
process.exitCode = n('FAIL') ? 1 : 0;

async function cleanUp() {
  if (KEEP) { console.log(`kept (--keep): test clocks ${made.clocks.length}, product ${made.product ?? '-'}; delete them in the dashboard when done`); return; }
  const left = [];
  const tryTo = async (what, fn) => { try { await fn(); } catch (err) { left.push(`${what} (${err?.message ?? err})`); } };
  for (const s of made.sessions) await tryTo(`checkout page ${s}`, async () => { const x = await stripe.checkout.sessions.retrieve(s); if (x.status === 'open') await stripe.checkout.sessions.expire(s); });
  for (const c of made.clocks) await tryTo(`test clock ${c}`, () => stripe.testHelpers.testClocks.del(c));
  if (made.promo) await tryTo(`promotion code ${made.promo}`, () => stripe.promotionCodes.update(made.promo, { active: false }));
  if (made.coupon) await tryTo(`coupon ${made.coupon}`, () => stripe.coupons.del(made.coupon));
  for (const p of made.prices) await tryTo(`price ${p}`, () => stripe.prices.update(p, { active: false }));
  if (made.product) await tryTo(`product ${made.product}`, () => stripe.products.update(made.product, { active: false }));
  console.log(left.length ? `clean-up left: ${left.join('; ')}`
    : `cleaned up: ${made.clocks.length} test clock(s) with their customers deleted, ${made.prices.length} price(s) and the product archived`);
}
