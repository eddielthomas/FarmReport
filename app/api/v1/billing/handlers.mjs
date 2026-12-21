// billing/handlers.mjs: which code runs for which Stripe event.
//
// webhook.mjs verifies, claims and records each event, then calls every handler listed
// for its type here. To handle a new event, add it to `events` in your own module
// (packs.mjs, trial-card.mjs already are, empty) or call on() from it: webhook.mjs
// does not change.
//
// A handler: async (event, { stripe }) => outcome string or undefined.
//   - It must be safe to run twice: Stripe sends events again, and a failed event is
//     run again in full, including the handlers that succeeded the first time.
//   - Throw to fail: the event is answered 500, kept as not handled with the error,
//     and run again when Stripe retries.
//   - Never hold a database connection while calling Stripe, and pass WEBHOOK_STRIPE_CALL
//     (rules.mjs) as the request options of every Stripe call, so the webhook stays quick.
//   - Return a short outcome ('synced', 'unknown_customer', 'not_mine', ...) to record
//     what happened. Several handlers may share one type (checkout.session.completed
//     covers subscriptions, packs and card checks): each checks the object is its own.
import { syncSubscriptionById, syncInvoiceById } from './stripe.mjs';
import * as packs from './packs.mjs';
import * as trialCard from './trial-card.mjs';
import * as lifecycle from './lifecycle-handlers.mjs';

const registry = new Map();

export function on(type, fn) {
  if (typeof type !== 'string' || typeof fn !== 'function') throw new Error('on(type, fn)');
  if (!registry.has(type)) registry.set(type, []);
  registry.get(type).push(fn);
}

export const handlersFor = (type) => registry.get(type) ?? [];

// ---- subscriptions and invoices ------------------------------------------------------
on('checkout.session.completed', async (event, { stripe }) => {
  const s = event.data.object;
  if (s.mode !== 'subscription' || !s.subscription) return undefined;
  return syncSubscriptionById(stripe, typeof s.subscription === 'string' ? s.subscription : s.subscription.id);
});
for (const t of ['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted',
  'customer.subscription.paused', 'customer.subscription.resumed']) {
  // The event's copy may be old (events arrive out of order) or in another API
  // version: always read the subscription as it is now.
  on(t, async (event, { stripe }) => syncSubscriptionById(stripe, event.data.object.id));
}
for (const t of ['invoice.paid', 'invoice.payment_failed', 'invoice.finalized', 'invoice.updated']) {
  // Read again from Stripe, like subscriptions: invoice events arrive out of order too.
  on(t, async (event, { stripe }) => syncInvoiceById(stripe, event.data.object.id));
}

// ---- added by later work, in their own files -----------------------------------------
// lifecycle last: it reads what the sync above has just written.
for (const mod of [packs, trialCard, lifecycle]) {
  for (const [type, fn] of Object.entries(mod.events ?? {})) on(type, fn);
}
