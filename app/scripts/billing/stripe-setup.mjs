#!/usr/bin/env node
// Stripe set-up for selling plans and credit packs (docs/core/pay-sell.md). Safe to run
// again; it never approves anything and never changes a price.
//
//   node --env-file=.env.local scripts/billing/stripe-setup.mjs prices
//       For every DRAFT plan version and credit pack: a Stripe Price per slot that charges
//       exactly what the draft says (tax added on top), linked to it. Then approve each on
//       the control page, which checks the prices with Stripe again.
//   node --env-file=.env.local scripts/billing/stripe-setup.mjs portal
//       The customer portal configuration (card, invoices, cancel at period end, switch
//       between approved plans; no refunds). Run again after approving a plan.
//
// Needs STRIPE_SECRET_KEY. Use a test key (sk_test_) until the owner has approved prices.
// It writes to the database, so it runs only against a Report.Farm database on this
// machine (docs/core/scripts-safety.md).
import { farmDbConfig, orExit } from '../lib/safety.mjs';

orExit('stripe-setup', () => farmDbConfig());
const verb = process.argv[2];
if (!['prices', 'portal'].includes(verb)) { console.error('usage: stripe-setup.mjs prices|portal'); process.exit(2); }
const { pool } = await import('../../api/v1/db/pool.mjs');
const { getStripe } = await import('../../api/v1/billing/stripe.mjs');
const setup = await import('../../api/v1/billing/setup.mjs');

const stripe = await getStripe();
if (!stripe) { console.error('Stripe is not configured: set STRIPE_SECRET_KEY.'); process.exit(1); }
try {
  if (verb === 'prices') console.log(`${await setup.makeDraftPrices(stripe)} price(s) made and linked.`);
  else await setup.setupPortal(stripe);
} catch (err) {
  console.error(`stripe-setup ${verb} failed:`, err?.message ?? err);
  process.exitCode = 1;
} finally {
  await pool.end();
}
