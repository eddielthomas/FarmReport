// billing/lifecycle-handlers.mjs: what Stripe events change in an account's payment state
// (docs/core/pay-lifecycle.md). Registered through handlers.mjs; each runs after the
// subscription and invoice sync for the same event, so billing.* is already current.
//
//   invoice.paid             the first successful payment makes a trial account active
//   invoice.payment_failed   one email to the owners per failed attempt
//   customer.subscription.*  the account is moved on at once (a lapse recorded, its email
//                            sent) instead of waiting for the hourly worker
//
// Each is safe to run twice, makes no Stripe call, and returns nothing, so the event's
// recorded outcome stays the sync's.
import { q } from '../db/pool.mjs';
import { invalidateTenantCache } from '../middleware/tenant.mjs';
import { advanceAccounts, sendNotice } from '../platform/account-state.mjs';

const idOf = (x) => (typeof x === 'string' ? x : x?.id ?? null);
async function tenantFor(customer) {
  const id = idOf(customer);
  if (!id) return null;
  return (await q('SELECT tenant_id FROM billing.customer WHERE stripe_customer_id = $1', [id])).rows[0]?.tenant_id ?? null;
}
// Invoices for a subscription (not a one-off purchase): `parent` in the pinned API
// version, `subscription` in older ones.
const forSubscription = (inv) => !!(inv?.parent?.subscription_details?.subscription ?? inv?.subscription);

async function paid(event) {
  const inv = event.data.object;
  if (!forSubscription(inv)) return undefined;
  const tenantId = await tenantFor(inv.customer);
  if (!tenantId) return undefined;
  const { rowCount } = await q(
    `SELECT 1 FROM billing.invoice WHERE stripe_invoice_id = $1 AND tenant_id = $2 AND status = 'paid'`, [inv.id, tenantId]);
  if (!rowCount) return undefined;
  const r = await q(`UPDATE iam.tenant SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'trial'`, [tenantId]);
  if (r.rowCount) invalidateTenantCache();
  await advanceAccounts({ tenantId, allowClose: false });
  return undefined;
}

async function failed(event) {
  const inv = event.data.object;
  if (!forSubscription(inv)) return undefined;
  const tenantId = await tenantFor(inv.customer);
  if (!tenantId) return undefined;
  // As Stripe has it now (synced just before): paid or voided since means no email.
  const { rows: [row] } = await q('SELECT status FROM billing.invoice WHERE stripe_invoice_id = $1 AND tenant_id = $2', [inv.id, tenantId]);
  if (!row || row.status === 'paid' || row.status === 'void') return undefined;
  const attempt = Number.isInteger(inv.attempt_count) ? inv.attempt_count : 0;
  const next = Number.isFinite(inv.next_payment_attempt) ? new Date(inv.next_payment_attempt * 1000).toISOString() : null;
  await sendNotice(tenantId, 'payment_failed', `${inv.id}:${attempt}`, { next_try: next });
  return undefined;
}

async function moved(event) {
  const tenantId = await tenantFor(event.data.object?.customer);
  if (tenantId) await advanceAccounts({ tenantId, allowClose: false });
  return undefined;
}

export const events = {
  'invoice.paid': paid,
  'invoice.payment_failed': failed,
  'customer.subscription.created': moved,
  'customer.subscription.updated': moved,
  'customer.subscription.deleted': moved,
  'customer.subscription.paused': moved,
  'customer.subscription.resumed': moved,
};
