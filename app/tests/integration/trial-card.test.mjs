// The card check at the start of a trial (billing/trial-card.mjs, 610_trial_card.sql),
// against the stand-in Stripe: one card, one trial; only a keyed hash is kept; the card is
// detached; a webhook run twice does nothing twice; and until the check a trial account
// cannot draw zones (platform.trial_card_checked, which the access rules call).
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';

const harness = await import('./harness.mjs');
const { start, stop, login, raw, fakePort, PORT } = harness;
const SECRET = 'whsec_test_secret';
const CARD_SECRET = 'trial-card-test-secret-0123456789abcdef';
Object.assign(process.env, {
  STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: `http://127.0.0.1:${fakePort(1)}`,
  TRIAL_CARD_SECRET: CARD_SECRET,
});
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const db = { query: (...a) => harness.db.query(...a) };
const one = async (sql, p) => (await db.query(sql, p)).rows[0];
const checked = async (tenant) => (await one('SELECT platform.trial_card_checked($1) AS ok', [tenant])).ok;

let fake;
async function trial(slug) {
  await db.query(`INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $1, 'trial', 'trial')`, [slug]);
  return login('owner', slug);
}
// The owner opens the check page and pays nothing with a card; Stripe tells us.
async function checkCard(who, card, { eventId } = {}) {
  const r = await who.post('/billing/trial/card', {});
  assert.equal(r.status, 200, r.text);
  const session = fake.completeSetup(r.data.id, card);
  const e = await fake.postEvent(HOOK, SECRET, { id: eventId, type: 'checkout.session.completed', object: session });
  assert.equal(e.status, 200, JSON.stringify(e.json));
  return { session, outcome: e.json.data.outcome, event: e.id };
}
const detaches = () => fake.requests.filter((r) => /\/detach$/.test(r.path)).length;

let a, b, c, buyer;
before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
  [a, b, c] = [await trial('card-a'), await trial('card-b'), await trial('card-c')];
  buyer = await login('owner', 'demo-buyer');
});
after(async () => { await stop(); await fake?.close(); });

describe('before the check', () => {
  test('the account is told why, and cannot draw zones yet', async () => {
    const s = await a.get('/billing/trial/card');
    assert.equal(s.status, 200, s.text);
    assert.deepEqual([s.data.required, s.data.checked, s.data.state, s.data.configured, s.data.canStart], [true, false, 'none', true, true]);
    assert.equal(s.data.why, "We check your card so each farm gets one free trial. Nothing is charged and we don't keep the card.");
    assert.equal(await checked(a.tenant), false, 'the access rules see no check');
  });

  test('a customer connection may ask about its own account only', async () => {
    const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
    const ask = (as, about) => withTenantConn({ tenant: { id: as } }, (cn) => cn.query('SELECT platform.trial_card_checked($1) AS ok', [about]));
    assert.equal((await ask(a.tenant, a.tenant)).rows[0].ok, false);
    await assert.rejects(ask(a.tenant, b.tenant), /not this account/);
    await assert.rejects(withTenantConn({ tenant: { id: a.tenant } }, (cn) => cn.query('SELECT * FROM platform.trial_card')),
      /permission denied/, 'customers cannot read the claims');
  });

  test('a paying account has nothing to check', async () => {
    assert.equal((await buyer.get('/billing/trial/card')).data.required, false);
    const r = await buyer.post('/billing/trial/card', {});
    assert.deepEqual([r.status, r.json.error], [409, 'not_on_trial']);
  });

  test('the page is a setup-mode checkout for cards, and a second click gets the same page', async () => {
    const r1 = await a.post('/billing/trial/card', {});
    const r2 = await a.post('/billing/trial/card', {});
    assert.equal(r1.status, 200, r1.text);
    assert.equal(r2.data.id, r1.data.id);
    const made = fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/checkout/sessions');
    assert.equal(made.length, 1);
    const f = made[0].form;
    assert.deepEqual([f.mode, f['payment_method_types[0]'], f['metadata[purpose]'], f['wallet_options[link][display]']],
      ['setup', 'card', 'trial_card', 'never']);
    assert.ok(!('line_items[0][price]' in f), 'nothing is sold');
    assert.ok(made[0].idempotencyKey);
  });
});

describe('one card, one trial', () => {
  let first;
  test('the first account with a card is checked; only a keyed hash is kept; the card is detached', async () => {
    first = await checkCard(a, { fingerprint: 'fp_SAMECARD' });
    assert.equal(first.outcome, 'trial_card_checked');
    assert.equal(await checked(a.tenant), true);
    assert.equal((await a.get('/billing/trial/card')).data.checked, true);
    const claims = (await db.query('SELECT * FROM platform.trial_card')).rows;
    assert.equal(claims.length, 1);
    assert.equal(claims[0].account, a.tenant);
    assert.match(claims[0].card_hash, /^[0-9a-f]{64}$/);
    const everything = JSON.stringify([claims, (await db.query('SELECT * FROM platform.trial_card_check')).rows,
      (await db.query('SELECT * FROM billing.webhook_event')).rows]);
    assert.ok(!everything.includes('fp_SAMECARD'), 'the fingerprint is stored nowhere');
    assert.ok(!everything.includes('4242'), 'no card detail is stored');
    const pm = [...fake.paymentMethods.values()][0];
    assert.equal(pm.customer, null, 'the card is detached');
    assert.equal(detaches(), 1);
  });

  test('a replayed webhook does nothing twice', async () => {
    const again = await fake.postEvent(HOOK, SECRET, { id: first.event, type: 'checkout.session.completed', object: first.session });
    assert.deepEqual([again.status, again.json.data.deduped], [200, true]);
    // The same session in another delivery (a failed event is run again in full).
    const rerun = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: first.session });
    assert.equal(rerun.status, 200, JSON.stringify(rerun.json));
    assert.equal(rerun.json.data.outcome, 'trial_card_already_checked');
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card')).n, 1);
    assert.equal(detaches(), 1, 'a detached card is not detached again');
    assert.equal(await checked(a.tenant), true);
  });

  test('a second account with the same card is refused, in plain words, and that card is detached too', async () => {
    const r = await checkCard(b, { fingerprint: 'fp_SAMECARD' });
    assert.equal(r.outcome, 'trial_card_card_used');
    assert.equal(await checked(b.tenant), false);
    const s = (await b.get('/billing/trial/card')).data;
    assert.deepEqual([s.checked, s.state], [false, 'refused']);
    assert.match(s.message, /can't start a free trial/);
    assert.doesNotMatch(s.message, /already|used|last year/i, 'the words do not say the card is known to us');
    assert.equal(fake.paymentMethods.get(fake.setupIntents.get(r.session.setup_intent).payment_method).customer, null);
    assert.equal((await one('SELECT account FROM platform.trial_card')).account, a.tenant, 'the claim stays with the first account');
  });

  test('a different card works', async () => {
    const r = await checkCard(b, { fingerprint: 'fp_OTHERCARD' });
    assert.equal(r.outcome, 'trial_card_checked');
    assert.equal(await checked(b.tenant), true);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card')).n, 2);
  });

  test('once checked, there is nothing more to start', async () => {
    const r = await a.post('/billing/trial/card', {});
    assert.deepEqual([r.status, r.json.error], [409, 'already_checked']);
  });

  test('a wallet card cannot be checked, is detached, and the account may try a typed card', async () => {
    const r = await checkCard(c, { fingerprint: 'fp_DEVICE', wallet: 'apple_pay' });
    assert.equal(r.outcome, 'trial_card_wallet');
    assert.equal(await checked(c.tenant), false);
    assert.match((await c.get('/billing/trial/card')).data.message, /Apple Pay, Google Pay/);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card')).n, 2, 'nothing claimed');
    assert.equal(fake.paymentMethods.get(fake.setupIntents.get(r.session.setup_intent).payment_method).customer, null);
    const typed = await checkCard(c, { fingerprint: 'fp_TYPED' });
    assert.notEqual(typed.session.id, r.session.id, 'a new page after a refusal');
    assert.equal(typed.outcome, 'trial_card_checked');
  });
});

describe('coming back from Stripe', () => {
  test('after a refusal, the screen waits for the new page, not the old answer', async () => {
    const g = await trial('card-g');
    const first = await checkCard(g, { fingerprint: 'fp_G_WALLET', wallet: 'google_pay' });
    assert.equal(first.outcome, 'trial_card_wallet');
    const r = await g.post('/billing/trial/card', {});
    assert.equal(r.status, 200, r.text);
    const page = fake.sessions.get(r.data.id);
    assert.match(page.success_url, new RegExp(`card=checking&session=${r.data.id}$`), 'Stripe sends the page id back');
    // Back from Stripe before its message: the old refusal is still saved, but this page is not handled yet.
    fake.completeSetup(r.data.id, { fingerprint: 'fp_G_TYPED' });
    let s = (await g.get(`/billing/trial/card?session=${r.data.id}`)).data;
    assert.deepEqual([s.state, s.sessionHandled], ['refused', false], 'the screen keeps waiting and hides the old answer');
    const e = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: page });
    assert.equal(e.json.data.outcome, 'trial_card_checked');
    s = (await g.get(`/billing/trial/card?session=${r.data.id}`)).data;
    assert.deepEqual([s.checked, s.sessionHandled], [true, true]);
    // Another account's page, or no page named: nothing to wait for.
    assert.equal((await a.get(`/billing/trial/card?session=${r.data.id}`)).data.sessionHandled, null);
    assert.equal((await g.get('/billing/trial/card?session=bogus')).data.sessionHandled, null);
  });

  test('a page completed before Stripe\'s message is not handed out again', async () => {
    const h = await trial('card-h');
    const r1 = await h.post('/billing/trial/card', {});
    fake.completeSetup(r1.data.id, { fingerprint: 'fp_H1' });
    const r2 = await h.post('/billing/trial/card', {});
    assert.equal(r2.status, 200, r2.text);
    assert.notEqual(r2.data.id, r1.data.id);
    assert.equal(fake.sessions.get(r2.data.id).status, 'open');
  });

  test('a page finished after leaving the trial claims nothing, and the card is detached', async () => {
    const u = await trial('card-u');
    const r = await u.post('/billing/trial/card', {});
    await db.query(`UPDATE iam.tenant SET plan = 'starter' WHERE id = $1`, [u.tenant]);
    const session = fake.completeSetup(r.data.id, { fingerprint: 'fp_UPGRADED' });
    const e = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object: session });
    assert.equal(e.json.data.outcome, 'trial_card_not_on_trial');
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card WHERE account = $1', [u.tenant])).n, 0);
    assert.equal(fake.paymentMethods.get(fake.setupIntents.get(session.setup_intent).payment_method).customer, null);
    const v = await trial('card-v');
    assert.equal((await checkCard(v, { fingerprint: 'fp_UPGRADED' })).outcome, 'trial_card_checked', 'the card is still free');
  });
});

describe('limits', () => {
  test('a burst of clicks makes one Stripe customer and one page', async () => {
    const w = await trial('card-w');
    const before = fake.requests.length;
    const rs = await Promise.all(Array.from({ length: 20 }, () => w.post('/billing/trial/card', {})));
    assert.deepEqual([...new Set(rs.map((r) => r.status))], [200]);
    assert.equal(new Set(rs.map((r) => r.data.id)).size, 1);
    const calls = fake.requests.slice(before);
    assert.equal(calls.filter((x) => x.method === 'POST' && x.path === '/v1/customers').length, 1);
    assert.equal(calls.filter((x) => x.method === 'POST' && x.path === '/v1/checkout/sessions').length, 1);
    assert.ok(calls.length <= 6, `few Stripe calls (${calls.length})`);
  });

  test('one account may open only so many pages a day', async () => {
    const { TRIAL_CARD_DAILY_PAGES } = await import('../../api/v1/billing/trial-card-rules.mjs');
    const x = await trial('card-x');
    for (let i = 0; i < TRIAL_CARD_DAILY_PAGES; i += 1) {
      await db.query('INSERT INTO platform.trial_card_page (session_id, tenant_id) VALUES ($1, $2)', [`cs_old_${i}_${x.tenant.slice(0, 8)}`, x.tenant]);
    }
    const r = await x.post('/billing/trial/card', {});
    assert.deepEqual([r.status, r.json.error], [429, 'too_many_attempts']);
    await db.query(`UPDATE platform.trial_card_page SET created_at = now() - interval '25 hours' WHERE tenant_id = $1`, [x.tenant]);
    assert.equal((await x.post('/billing/trial/card', {})).status, 200, 'tomorrow it may try again');
  });

  test('two cards for one account at the same moment: one claim', async () => {
    const y = await trial('card-y');
    const p1 = (await y.post('/billing/trial/card', {})).data.id;
    const s1 = fake.completeSetup(p1, { fingerprint: 'fp_Y1' });
    const p2 = (await y.post('/billing/trial/card', {})).data.id;
    const s2 = fake.completeSetup(p2, { fingerprint: 'fp_Y2' });
    const outs = (await Promise.all([s1, s2].map((object) => fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed', object }))))
      .map((e) => e.json.data.outcome).sort();
    assert.deepEqual(outs, ['trial_card_already_checked', 'trial_card_checked']);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card WHERE account = $1', [y.tenant])).n, 1);
  });

  test('the sign-up page is told the card check is on', async () => {
    const c = (await raw('GET', '/auth/config')).data;
    assert.equal(c.card_check, c.sign_up === true);
  });
});

describe('the claim outlives the account', () => {
  test('erasing the account keeps the claim, and the card still cannot start another trial', async () => {
    const { eraseAccountData } = await import('../../api/v1/iam/close-account.mjs');
    const cn = await harness.db.connect();
    try {
      await cn.query('BEGIN');
      await eraseAccountData(cn, a.tenant);
      await cn.query('COMMIT');
    } catch (err) { await cn.query('ROLLBACK'); throw err; } finally { cn.release(); }
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card_check WHERE tenant_id = $1', [a.tenant])).n, 0);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card WHERE account = $1', [a.tenant])).n, 1);
    const d = await trial('card-d');
    assert.equal((await checkCard(d, { fingerprint: 'fp_SAMECARD' })).outcome, 'trial_card_card_used');
  });

  test('after twelve months the claim is deleted, and the card may start a trial again', async () => {
    await db.query(`UPDATE platform.trial_card SET claimed_at = now() - interval '13 months' WHERE account = $1`, [a.tenant]);
    const { pruneClaims } = await import('../../api/v1/billing/trial-card.mjs');
    assert.equal(await pruneClaims(), 1, 'the daily clean-up deletes it');
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card WHERE account = $1', [a.tenant])).n, 0,
      'nothing is kept about the erased account');
    // A claim deletes run-out claims too, without waiting for the daily clean-up.
    await db.query(`INSERT INTO platform.trial_card (card_hash, account, claimed_at) VALUES ('old', gen_random_uuid(), now() - interval '13 months')`);
    const e = await trial('card-e');
    assert.equal((await checkCard(e, { fingerprint: 'fp_SAMECARD' })).outcome, 'trial_card_checked');
    assert.equal((await one('SELECT account FROM platform.trial_card WHERE account = $1', [e.tenant]))?.account, e.tenant);
    assert.equal((await one(`SELECT count(*)::int AS n FROM platform.trial_card WHERE card_hash = 'old'`)).n, 0);
  });

  test('an event for a customer we do not know changes nothing', async () => {
    const before = (await one('SELECT count(*)::int AS n FROM platform.trial_card')).n;
    const r = await fake.postEvent(HOOK, SECRET, { type: 'checkout.session.completed',
      object: { id: 'cs_x', object: 'checkout.session', mode: 'setup', customer: 'cus_nobody', metadata: { purpose: 'trial_card' }, setup_intent: 'seti_x' } });
    assert.deepEqual([r.status, r.json.data.outcome], [200, 'unknown_customer']);
    assert.equal((await one('SELECT count(*)::int AS n FROM platform.trial_card')).n, before);
  });
});
