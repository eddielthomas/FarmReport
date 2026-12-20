// billing/trial-card.mjs: the card check at the start of a trial. NOT BUILT YET:
// every route answers 501. The routes are already wired in index.mjs, and `events` is
// already read by handlers.mjs, so the work that builds this edits only this file.
//   GET  /billing/trial/card   whether this account's card check is done
//   POST /billing/trial/card   start the check (a Stripe Checkout in setup mode)
// Whether there is a card check at all is the owner's decision (docs/core/pay-foundation.md).
import { send } from '../http.mjs';
import { mayPay } from './rules.mjs';

const notYet = (res) => send(res, 501, { success: false, error: 'not_available_yet' });

export async function status(req, res) { notYet(res); }
// Buying: an owner of this account only, never staff. Keep this check when filling it in
// (tests/integration/billing-stripe.test.mjs fails without it).
export async function start(req, res) {
  if (!mayPay(req.user, req.tenant?.id)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  notYet(res);
}

// Stripe event type → handler (see handlers.mjs). Empty until the card check is built.
export const events = {};
