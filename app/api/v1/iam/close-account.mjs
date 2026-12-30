// =============================================================================
// Closing an account, by its owner.
// -----------------------------------------------------------------------------
// POST /account/close { confirm }   owners only; `confirm` must be the account's name.
//
// Closing stops the account at once: its Stripe subscription is cancelled (no refund), everyone
// in it is signed out and nobody can sign in.
// Its data is kept for GRACE_DAYS in case it was a mistake (staff can reopen it in that
// time), then erased: every row in every table with a tenant_id, field uploads stored
// under its prefix, and sign-in accounts that belong to nobody else. Append-only records
// (the audit log, and a few inherited RWR tables) refuse deletes on purpose: those rows
// are kept, with the account row they point to renamed "Erased account".
//
// An account that lapsed (unpaid or cancelled) is closed the same way 30 days later, by the
// lifecycle worker (platform/account-state.mjs, closeLapsed below), and erased that same
// day (owner decision of 2026-12-28): its erase date is the close itself. The eraser runs
// hourly and waits only until the closing email has left the outbox (the outbox is erased
// with the account). Backup copies are deleted within a further 35 days either way.
//
// Land a trial measured stays claimed (platform.trial_land has no link to the account):
// closing and signing up again must not make the same land free a second time.
// =============================================================================

import { pool, q } from '../db/pool.mjs';
import { readBody, ok, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import * as kc from './keycloak.mjs';
import { invalidateTenantCache } from '../middleware/tenant.mjs';
import { repeat } from '../ops/lifecycle.mjs';

export const GRACE_DAYS = 30;
// A lapsed account is erased when it is closed: it has already had its 30 days read-only.
export const LAPSED_GRACE_DAYS = 0;
// How long the eraser waits for the account's queued emails (the closing email) to be sent.
export const EMAIL_WAIT_HOURS = 24;

// Spaces and letter case are forgiven; anything else must match.
export const sameName = (typed, name) =>
  typeof typed === 'string' && typed.trim().replace(/\s+/g, ' ').toLowerCase() === String(name).trim().replace(/\s+/g, ' ').toLowerCase();

export async function close(req, res) {
  if (!(req.user?.roles ?? []).includes('account:owner')) return send(res, 403, { success: false, error: 'account_owner_required' });
  const body = await readBody(req).catch(() => null);
  const { rows: [t0] } = await q(`SELECT id, display_name FROM iam.tenant WHERE id = $1 AND deleted_at IS NULL`, [req.tenant.id]);
  if (!t0) return send(res, 404, { success: false, error: 'not_found' });
  if (!sameName(body?.confirm, t0.display_name)) {
    return send(res, 400, { success: false, error: 'name_does_not_match', message: `Type the account's name, ${t0.display_name}, to close it.` });
  }
  // The subscription stops first, with no connection held while Stripe answers: an account
  // is never closed while it can still be charged. No refund (owner decision 4).
  let cancelled;
  try { ({ cancelled } = await cancelSubscriptions(t0.id)); } catch (err) {
    console.error('[close-account] subscription of', t0.id, 'not cancelled:', err?.message ?? err);
    return send(res, 502, { success: false, error: 'subscription_not_cancelled',
      message: 'We could not stop your subscription just now, so the account is still open. Try again in a few minutes.' });
  }
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [t] } = await c.query(
      `SELECT id, display_name FROM iam.tenant WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [t0.id]);
    if (!t) { await c.query('ROLLBACK'); return send(res, 404, { success: false, error: 'not_found' }); }
    const erase_on = await closeIn(c, t, { by: req.user?.email ?? '', cancelled: cancelled > 0 });
    await c.query('COMMIT');
    invalidateTenantCache();
    recordAudit({ req, action: 'account.close', resource: 'iam.tenant', resourceId: t.id, payload: { erase_on, subscriptions_cancelled: cancelled } });
    return ok(res, { closed: true, erase_on });
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
}

// Inside the closing transaction: the account is suspended and marked for erasure
// `graceDays` on (iam.tenant.erase_grace_days, 672), everyone is signed out, and its owners are
// told. → the day it will be erased.
async function closeIn(c, t, { by = '', reason = 'owner', cancelled = false, graceDays = GRACE_DAYS }) {
  const { rows: [when] } = await c.query(
    `UPDATE iam.tenant SET status = 'suspended', deleted_at = now(), erase_grace_days = $2, updated_at = now()
      WHERE id = $1 RETURNING (deleted_at + make_interval(days => $2))::date AS erase_on`, [t.id, graceDays]);
  await c.query(`UPDATE iam.session SET revoked_at = now(), revoked_reason = 'account_closed' WHERE tenant_id = $1 AND revoked_at IS NULL`, [t.id]);
  await c.query(
    `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
     SELECT $1, 'account', u.email, u.id, $2::jsonb FROM iam.user_profile u
      WHERE u.tenant_id = $1 AND u.status = 'active' AND 'account:owner' = ANY(u.roles) AND NOT 'platform:admin' = ANY(u.roles)`,
    [t.id, JSON.stringify({ template_key: 'accountClosed', vars: { account: t.display_name, erase_on: when.erase_on, by, reason, cancelled } })]);
  return when.erase_on;
}

// Stops the account's Stripe subscriptions at once: no final invoice, no proration, no
// refund. Stripe itself is asked (our copy learns of a subscription only through its
// webhook). With `keepIfLive`, a subscription that is paying (active, trialing,
// past_due) is left alone and nothing is cancelled: { live: true }.
// → { cancelled: n } ; throws when Stripe cannot be asked about a known customer.
const LIVE = ['active', 'trialing', 'past_due'];
export async function cancelSubscriptions(tenantId, { keepIfLive = false } = {}) {
  const { rows: [cust] } = await q('SELECT stripe_customer_id FROM billing.customer WHERE tenant_id = $1', [tenantId]);
  if (!cust) return { cancelled: 0 };   // never bought anything through Stripe
  const { getStripe } = await import('../billing/stripe.mjs');
  const stripe = await getStripe();
  if (!stripe) throw new Error('stripe_not_configured');
  const subs = (await stripe.subscriptions.list({ customer: cust.stripe_customer_id, status: 'all', limit: 100 })).data
    .filter((s) => s.status !== 'canceled' && s.status !== 'incomplete_expired');
  if (keepIfLive && subs.some((s) => LIVE.includes(s.status))) return { cancelled: 0, live: true };
  for (const s of subs) await stripe.subscriptions.cancel(s.id, { invoice_now: false, prorate: false });
  return { cancelled: subs.length };
}

// The lifecycle worker's close (platform/account-state.mjs): an account 30 days after it
// lapsed, through the same steps as an owner's close, and set to be erased at once
// (LAPSED_GRACE_DAYS: the eraser's next hourly run, once the closing email is sent). An
// account that started paying again meanwhile is left open. → { closed: boolean }
export async function closeLapsed(tenantId) {
  const { cancelled, live } = await cancelSubscriptions(tenantId, { keepIfLive: true });
  if (live) return { closed: false };
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows: [t] } = await c.query(
      `SELECT id, display_name FROM iam.tenant WHERE id = $1 AND deleted_at IS NULL AND status <> 'suspended' FOR UPDATE`, [tenantId]);
    const { rows: [s] } = t ? await c.query('SELECT state FROM platform.account_status($1)', [tenantId]) : { rows: [] };
    if (!t || s?.state !== 'lapsed') { await c.query('ROLLBACK'); return { closed: false }; }
    const erase_on = await closeIn(c, t, { reason: 'lapsed', cancelled: cancelled > 0, graceDays: LAPSED_GRACE_DAYS });
    await c.query('COMMIT');
    invalidateTenantCache();
    recordAudit({ req: { tenant: { id: tenantId }, user: { email: 'system', sub: null }, headers: {} },
      action: 'account.close', resource: 'iam.tenant', resourceId: tenantId, payload: { erase_on, reason: 'lapsed', subscriptions_cancelled: cancelled } });
    return { closed: true };
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
}

// Tables that hold an account's rows, read once. Trial land claims are left alone on purpose:
// they must outlive the account (350_trial_land_and_signup.sql).
let tablesCache = null;
async function accountTables(c) {
  tablesCache ??= (await c.query(
    `SELECT format('%I.%I', c.table_schema, c.table_name) AS t FROM information_schema.columns c
       JOIN information_schema.tables t USING (table_schema, table_name)
      WHERE c.column_name = 'tenant_id' AND t.table_type = 'BASE TABLE'
        AND c.table_schema NOT IN ('pg_catalog', 'information_schema')
        AND (c.table_schema, c.table_name) NOT IN (('iam', 'tenant'), ('platform', 'trial_land'))
      ORDER BY 1`)).rows.map((r) => r.t);
  return tablesCache;
}

// Deletes every row the account owns, table by table. A table that must wait for another
// (a link that does not cascade) is tried again on the next round. A table that refuses
// deletes on purpose (the audit log and other append-only records) is kept, and so is the
// account row they point to, with its name removed. → { erased, kept }
export async function eraseAccountData(c, tenantId) {
  await c.query(`SELECT set_config('rwr.tenant_id', $1, true), set_config('app.tenant_id', $1, true)`, [tenantId]);
  let left = await accountTables(c);
  const kept = [];
  for (let round = 0; left.length && round < 8; round++) {
    const waiting = [];
    for (const t of left) {
      await c.query('SAVEPOINT one');
      try {
        await c.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenantId]);
        await c.query('RELEASE SAVEPOINT one');
      } catch (err) {
        await c.query('ROLLBACK TO SAVEPOINT one');
        if (err.code === '23503') waiting.push(t);          // another table first
        else if (/immutable/.test(err.message)) kept.push(t); // refuses on purpose
        else throw err;
      }
    }
    if (waiting.length === left.length) throw new Error(`erase stuck on ${waiting.join(', ')}`);
    left = waiting;
  }
  if (left.length) throw new Error(`erase did not finish: ${left.join(', ')}`);
  const stillHeld = [];
  for (const t of kept) {
    if ((await c.query(`SELECT 1 FROM ${t} WHERE tenant_id = $1 LIMIT 1`, [tenantId])).rowCount) stillHeld.push(t);
  }
  if (stillHeld.length) {
    await c.query(`UPDATE iam.tenant SET display_name = 'Erased account', slug = 'erased-' || replace(id::text, '-', ''),
                     feature_flags = '{}', updated_at = now() WHERE id = $1`, [tenantId]);
  } else {
    await c.query('DELETE FROM iam.tenant WHERE id = $1', [tenantId]);
  }
  return { erased: true, kept: stillHeld };
}

// Closed accounts whose erase date has passed: erase_grace_days (672) after the close, or
// GRACE_DAYS for accounts closed before it was recorded. One closed less than
// EMAIL_WAIT_HOURS ago that is still sending emails (the closing email, queued in the same
// transaction as the close) waits for them: the outbox is erased with the account.
const DUE = `t.status = 'suspended' AND t.deleted_at IS NOT NULL
   AND t.deleted_at + make_interval(days => COALESCE(t.erase_grace_days, $1)) <= now()
   AND NOT (t.deleted_at > now() - make_interval(hours => $2)
            AND EXISTS (SELECT 1 FROM email.outbox o WHERE o.tenant_id = t.id AND o.status IN ('queued', 'sending')))`;

// Erases the accounts that are due. One at a time; a failure leaves that account for the
// next run and moves on.
export async function eraseClosed({ log = console } = {}) {
  const { rows } = await q(
    `SELECT t.id FROM iam.tenant t WHERE ${DUE} AND t.slug NOT LIKE 'erased-%' ORDER BY t.deleted_at LIMIT 20`,
    [GRACE_DAYS, EMAIL_WAIT_HOURS]);
  let erased = 0;
  for (const { id } of rows) {
    try {
      // Sign-in accounts used by nobody else, read before the rows go.
      const { rows: people } = await q(
        `SELECT DISTINCT u.keycloak_user_id AS kid FROM iam.user_profile u
          WHERE u.tenant_id = $1 AND u.keycloak_user_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM iam.user_profile o JOIN iam.tenant t ON t.id = o.tenant_id
                             WHERE o.keycloak_user_id = u.keycloak_user_id AND o.tenant_id <> $1 AND t.deleted_at IS NULL)`, [id]);
      const c = await pool.connect();
      let kept = [];
      try {
        await c.query('BEGIN');
        // Reopened meanwhile? Then leave it.
        const still = await c.query(`SELECT 1 FROM iam.tenant t WHERE ${DUE} AND t.id = $3 FOR UPDATE OF t`, [GRACE_DAYS, EMAIL_WAIT_HOURS, id]);
        if (!still.rowCount) { await c.query('ROLLBACK'); continue; }
        await c.query('DELETE FROM platform.signup WHERE tenant_id = $1', [id]);
        ({ kept } = await eraseAccountData(c, id));
        await c.query('COMMIT');
      } catch (err) { await c.query('ROLLBACK').catch(() => {}); throw err; } finally { c.release(); }
      erased++;
      if (kept.length) log.warn?.('[close-account] erased', id, 'except append-only records in', kept.join(', '));
      await removeUploads(id).catch((e) => log.warn?.('[close-account] uploads of', id, 'not removed:', e?.message ?? e));
      if (kc.configured()) {
        for (const p of people) await kc.deleteUser(p.kid).catch((e) => log.warn?.('[close-account] sign-in', p.kid, 'not deleted:', e?.message ?? e));
      }
    } catch (err) {
      log.error?.('[close-account] could not erase', id, err?.message ?? err);
    }
  }
  return erased;
}

async function removeUploads(tenantId) {
  if (!process.env.MINIO_ENDPOINT) return;
  const { removePrefix, getFieldBucketName } = await import('../lib/minio.mjs');
  await removePrefix(getFieldBucketName(), `tenant=${tenantId}/`);
}

export function startEraser() {
  if (process.env.ACCOUNT_ERASER === '0') return null;
  // The worker that moves accounts between payment states, and closes lapsed ones, runs beside it.
  import('../platform/account-state.mjs').then((m) => m.startAccountLifecycle())
    .catch((e) => console.warn('[account-lifecycle] start failed:', e?.message ?? e));
  const run = () => eraseClosed().catch((e) => console.error('[close-account]', e?.message ?? e));
  // Hourly, like the lifecycle worker: a lapsed account is erased the day it is closed.
  return repeat('account-eraser', run, 3600_000, { firstInMs: 60_000 });   // → { run, stop }
}
