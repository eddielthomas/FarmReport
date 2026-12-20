// billing/packs.mjs: buying credit packs. NOT BUILT YET: every route answers 501.
// The routes are already wired in index.mjs, and `events` is already read by
// handlers.mjs, so the work that builds this edits only this file (and its tests).
//   GET  /billing/packs            the packs on sale
//   POST /billing/packs/checkout   start a one-off Stripe Checkout for a pack
// Prices are the owner's decision (docs/core/pay-foundation.md). Nothing may be charged
// while plan prices are drafts.
import { send } from '../http.mjs';
import { mayPay } from './rules.mjs';

const notYet = (res) => send(res, 501, { success: false, error: 'not_available_yet' });

export async function list(req, res) { notYet(res); }
// Buying: an owner of this account only, never staff. Keep this check when filling it in
// (tests/integration/billing-stripe.test.mjs fails without it).
export async function checkout(req, res) {
  if (!mayPay(req.user, req.tenant?.id)) return send(res, 403, { success: false, error: 'billing_admin_required' });
  notYet(res);
}

// Stripe event type → handler (see handlers.mjs). Empty until packs are built.
export const events = {};
