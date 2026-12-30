// The test-mode check (scripts/billing/stripe-test-check.mjs, docs/core/stripe-test-mode.md)
// run against the stand-in Stripe (tests/fixtures/fake-stripe.mjs) and the app's webhook, so
// the script itself is known to work before the owner runs it on a real test account.
// Every key and signing secret is made here at run time; nothing leaves this computer.
import test, { before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { startFakeStripe } from '../fixtures/fake-stripe.mjs';
import { STRIPE_API_VERSION } from '../../api/v1/billing/rules.mjs';

const harness = await import('./harness.mjs');
const { start, stop, fakePort, PORT } = harness;
const made = (...parts) => parts.join('_');
const KEY = made('sk', 'test', randomBytes(12).toString('hex'));
const SECRET = made('whsec', randomBytes(18).toString('hex'));
const BASE = `http://127.0.0.1:${fakePort(1)}`;
Object.assign(process.env, { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: BASE });
const HOOK = `http://127.0.0.1:${PORT}/api/v1/billing/webhook`;
const APP = fileURLToPath(new URL('../../', import.meta.url));
const SCRIPT = 'scripts/billing/stripe-test-check.mjs';

let fake;
// Run the script as the owner would, with its own settings. → { code, out } (stdout + stderr)
function run(args = [], env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], {
      cwd: APP, env: { ...process.env, STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_API_BASE: BASE, ...env },
      stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => resolve({ code, out }));
  });
}
const lineOf = (out, name) => out.split('\n').find((l) => new RegExp(`^(PASS|FAIL|SKIP)\\s+${name}\\s`).test(l)) ?? '';

before(async () => {
  fake = await startFakeStripe(fakePort(1));
  await start();
});
after(async () => { await stop(); await fake?.close(); });

describe('stripe-test-check refuses anything but a test key', () => {
  for (const [what, key, words] of [
    ['no key', '', /not set/],
    ['a live secret key', made('sk', 'live', randomBytes(12).toString('hex')), /LIVE key/],
    ['a live restricted key', made('rk', 'live', randomBytes(12).toString('hex')), /LIVE key/],
    ['a publishable test key', made('pk', 'test', randomBytes(12).toString('hex')), /publishable/],
    ['something else', randomBytes(12).toString('hex'), /not a Stripe test secret key/],
  ]) {
    test(`${what}: stops before calling Stripe, and never prints the key`, async () => {
      const before = fake.requests.length;
      const r = await run([], { STRIPE_SECRET_KEY: key });
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, words);
      if (key) assert.ok(!r.out.includes(key), 'the key is not printed');
      assert.equal(fake.requests.length, before, 'nothing was sent');
    });
  }

  test('stops when Stripe says the account is live', async () => {
    const real = fake.products;
    // The stand-in answering like a live account.
    const live = new Map();
    live.set = (k, v) => { v.livemode = true; return Map.prototype.set.call(live, k, v); };
    fake.products = live;
    try {
      const r = await run();
      assert.equal(r.code, 2, r.out);
      assert.match(r.out, /LIVE mode/);
      assert.equal([...live.values()][0].active, false, 'the product it made is archived');
      assert.equal(fake.clocks.size, 0, 'no customer was made');
    } finally { fake.products = real; }
  });
});

describe('stripe-test-check against the stand-in', () => {
  test('every check passes, the key is never printed, and everything it made is cleaned up', async () => {
    fake.taxRate = 0.1;
    const from = fake.requests.length;
    const r = await run(['--webhook-url', HOOK]);
    fake.taxRate = 0;
    assert.equal(r.code, 0, r.out);
    assert.ok(!r.out.includes(KEY) && !r.out.includes(SECRET), 'no key or secret printed');
    const names = ['upgrade_now', 'upgrade_declined', 'upgrade_3ds', 'cancel_with_schedule', 'promo_codes', 'promo_100_pack',
      'card_fingerprint', 'setup_page_no_link', 'webhook_signed', 'webhook_duplicate', 'webhook_bad_signature', 'webhook_stale'];
    for (const n of names) assert.match(lineOf(r.out, n), /^PASS/, `${n}:\n${r.out}`);
    assert.match(r.out, /12 passed, 0 failed, 0 skipped/);
    // Basic monthly $19 half gone, to Pro yearly $420: $410.50 + 10% tax, preview and invoice alike.
    assert.match(lineOf(r.out, 'upgrade_now'), /preview \$451\.55 = invoice \$451\.55 \(tax \$41\.05\)/);
    assert.match(lineOf(r.out, 'promo_100_pack'), /costs \$0\.00/);
    // Every call carried the pinned API version.
    const calls = fake.requests.slice(from);
    assert.ok(calls.length > 20);
    assert.ok(calls.every((c) => c.apiVersion === STRIPE_API_VERSION));
    // Clean-up: clocks (and their customers) deleted, prices and product archived, the code off.
    assert.equal(fake.clocks.size, 0);
    assert.ok(![...fake.customers.values()].some((c) => c.metadata?.made_by === 'stripe-test-check'));
    const mine = [...fake.products.values()].filter((p) => p.metadata?.made_by === 'stripe-test-check');
    assert.equal(mine.length, 1);
    assert.ok(mine.every((p) => p.active === false));
    assert.ok([...fake.prices.values()].filter((p) => p.product === mine[0].id).every((p) => p.active === false));
    assert.equal(fake.coupons.size, 0);
    assert.ok([...fake.promotionCodes.values()].every((p) => p.active === false));
    assert.ok([...fake.sessions.values()].filter((s) => s.metadata?.made_by === 'stripe-test-check').every((s) => s.status !== 'open'));
    assert.match(r.out, /cleaned up: 6 test clock\(s\)/);
  });

  test('a Stripe that refuses cancelling while the downgrade waits: FAIL, saying the schedule must be released first', async () => {
    fake.refuseCancelWithSchedule = true;
    try {
      const r = await run(['--only', 'cancel_with_schedule']);
      assert.equal(r.code, 1, r.out);
      assert.match(lineOf(r.out, 'cancel_with_schedule'), /^FAIL .*refused cancelling.*let it cancel: the app must release its schedule/);
      assert.match(r.out, /0 passed, 1 failed, 0 skipped/);
    } finally { fake.refuseCancelWithSchedule = false; }
  });

  test('without Stripe Tax the upgrade check fails unless told zero tax is fine', async () => {
    const strict = await run(['--only', 'upgrade_now']);
    assert.equal(strict.code, 1, strict.out);
    assert.match(lineOf(strict.out, 'upgrade_now'), /Stripe Tax added no tax/);
    const lax = await run(['--only', 'upgrade_now', '--allow-zero-tax']);
    assert.equal(lax.code, 0, lax.out);
    assert.match(lineOf(lax.out, 'upgrade_now'), /preview \$410\.50 = invoice \$410\.50/);
  });

  test('the webhook checks are skipped without --webhook-url', async () => {
    const r = await run(['--only', 'webhook_signed,webhook_stale']);
    assert.equal(r.code, 0, r.out);
    assert.match(lineOf(r.out, 'webhook_signed'), /^SKIP .*no --webhook-url/);
    assert.match(r.out, /0 passed, 0 failed, 2 skipped/);
  });
});
