// =============================================================================
// platform/account-state.mjs: the account's payment state, the banner's facts, the
// lifecycle emails and the worker that moves accounts on time.
// -----------------------------------------------------------------------------
//   accountStatus(tenantId)  the state, from platform.account_status() (620), the one place
//                            it is worked out
//   GET /account/status      the same, for the banner; everyone in the account may ask
//   sendNotice()             one lifecycle email to the account's owners, once per event
//   advanceAccounts()        the worker: records lapses, sends the emails, closes accounts
//                            30 days after they lapsed. Safe to run twice and from two
//                            processes: everything it remembers is in the database.
// What may be done in each state is decided in platform.access() and catalogue.mjs.
// docs/core/pay-lifecycle.md explains the whole of it.
// =============================================================================

import { pool, q } from '../db/pool.mjs';
import { ok, send } from '../http.mjs';
import { repeat } from '../ops/lifecycle.mjs';
import { stepsFor, isReadOnly, daysLeft, CLOSE_WARN_DAYS } from './account-rules.mjs';

const iso = (x) => (x ? new Date(x).toISOString() : null);

// → { state, read_only, trial_ends_at, lapsed_at, closes_at, paid_until, cancels_at_period_end } | null
export async function accountStatus(tenantId, now = null) {
  const { rows: [s] } = await q(
    'SELECT * FROM platform.account_status($1, COALESCE($2::timestamptz, now()))', [tenantId, now ? iso(now) : null]);
  if (!s?.state) return null;
  return {
    state: s.state, read_only: isReadOnly(s.state),
    trial_ends_at: iso(s.trial_ends_at), lapsed_at: iso(s.lapsed_at), closes_at: iso(s.closes_at),
    paid_until: iso(s.paid_until), cancels_at_period_end: !!s.cancels_at_period_end,
  };
}

// The state with a lapse already on record: when the account has lapsed and no run has
// recorded it yet, it is recorded now (the worker's own locked path, which also sends the
// "lapsed" email once), so the closing date shown never moves from one request to the next.
export async function settledStatus(tenantId) {
  const s = await accountStatus(tenantId);
  if (s?.state !== 'lapsed') return s;
  const { rowCount } = await q('SELECT 1 FROM platform.account_lifecycle WHERE tenant_id = $1 AND lapsed_at IS NOT NULL', [tenantId]);
  if (rowCount) return s;
  await advanceAccounts({ tenantId, allowClose: false });
  return accountStatus(tenantId);
}

// GET /account/status. Only facts about the caller's own account; no ids, no amounts.
// The billing facts (paid to, cancelling) are the owners' only, as on the billing screen.
export async function status(req, res) {
  const s = await settledStatus(req.tenant.id);
  if (!s) return send(res, 404, { success: false, error: 'not_found' });
  const { paid_until, cancels_at_period_end, ...shown } = s;
  const owner = (req.user?.roles ?? []).includes('account:owner');
  ok(res, { ...shown, ...(owner ? { paid_until, cancels_at_period_end } : {}),
    days_left: s.state === 'trial' ? daysLeft(s.trial_ends_at) : s.state === 'lapsed' ? daysLeft(s.closes_at) : null });
}

// ---- emails ---------------------------------------------------------------------------
// Each kind's template (email/templates.mjs, rendered by email/drain.mjs at send time).
export const NOTICE_TEMPLATE = Object.freeze({
  trial_ending: 'accountTrialEnding',
  trial_ended: 'accountTrialEnded',
  payment_failed: 'accountPaymentFailed',
  lapsed: 'accountLapsed',
  closing_soon: 'accountClosingSoon',
});

// The account's owners, as close-account.mjs mails them: people in it, never staff.
export const queueOwnerEmail = (c, tenantId, templateKey, vars) => c.query(
  `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
   SELECT $1, 'account', u.email, u.id, $2::jsonb FROM iam.user_profile u
    WHERE u.tenant_id = $1 AND u.status = 'active' AND 'account:owner' = ANY(u.roles) AND NOT 'platform:admin' = ANY(u.roles)`,
  [tenantId, JSON.stringify({ template_key: templateKey, vars })]);

// One email per (account, kind, event): the notice row and the emails are saved together,
// so a second run, a second process or a repeated Stripe event sends nothing more.
// `client`: a connection already inside a transaction (the worker's), to save them in it.
// → true when it was sent now.
export async function sendNotice(tenantId, kind, eventKey, vars = {}, client = null) {
  if (!Object.hasOwn(NOTICE_TEMPLATE, kind)) throw new Error(`unknown notice ${kind}`);
  const save = async (c) => {
    const { rows: [t] } = await c.query('SELECT display_name FROM iam.tenant WHERE id = $1 AND deleted_at IS NULL', [tenantId]);
    const ins = t ? await c.query(
      `INSERT INTO platform.account_notice (tenant_id, kind, event_key) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING RETURNING 1`, [tenantId, kind, String(eventKey).slice(0, 200)]) : { rowCount: 0 };
    if (ins.rowCount) await queueOwnerEmail(c, tenantId, NOTICE_TEMPLATE[kind], { account: t.display_name, ...vars });
    return ins.rowCount > 0;
  };
  if (client) return save(client);
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const sentNow = await save(c);
    await c.query('COMMIT');
    return sentNow;
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
}

// ---- the worker -----------------------------------------------------------------------
// Accounts with something that may be due: on a trial, read-only, or with a lapse on
// record (to clear it once they pay again). `tenantId` limits it to one (the webhook).
// `allowClose: false` never closes (a webhook must stay quick); the next run does.
// Each account is handled under its own lock (a transaction-level advisory lock), and its
// state, its recorded lapse and its sent notices are read again once the lock is held. So
// two runs at once (two webhooks, a webhook and the worker, two server processes) take
// turns, the second sees the lapse the first recorded, and each email goes out once.
// → { notices, recorded, cleared, closed, failed }
export async function advanceAccounts({ now = new Date(), tenantId = null, allowClose = true, log = console } = {}) {
  const counts = { notices: 0, recorded: 0, cleared: 0, closed: 0, failed: 0 };
  const { rows } = await q(
    `SELECT t.id
       FROM iam.tenant t
      CROSS JOIN LATERAL platform.account_status(t.id, $1::timestamptz) s
       LEFT JOIN platform.account_lifecycle l ON l.tenant_id = t.id
      WHERE t.deleted_at IS NULL AND t.status <> 'suspended' AND ($2::uuid IS NULL OR t.id = $2::uuid)
        AND (s.state IN ('trial','trial_ended','lapsed') OR l.lapsed_at IS NOT NULL)
      ORDER BY t.created_at LIMIT 5000`, [iso(now), tenantId]);
  for (const { id } of rows) {
    try {
      await advanceOne(id, now, allowClose, counts);
    } catch (err) {
      counts.failed++;
      log.error?.('[account-lifecycle]', id, err?.message ?? err);   // the next run tries again
    }
  }
  return counts;
}

async function advanceOne(id, now, allowClose, counts) {
  const c = await pool.connect();
  let close = false;
  try {
    await c.query('BEGIN');
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('account-lifecycle:' || $1, 0))`, [id]);
    const read = () => c.query(
      `SELECT s.state, s.trial_ends_at, s.lapsed_at, s.closes_at, l.lapsed_at AS recorded_lapsed_at
         FROM platform.account_status($1, $2::timestamptz) s
         LEFT JOIN platform.account_lifecycle l ON l.tenant_id = $1`, [id, iso(now)]);
    let { rows: [a] } = await read();
    if (!a?.state) { await c.query('COMMIT'); return; }
    // The lapse is recorded first, and everything after uses the stored time: the email
    // keys and the closing date are then the same for every run.
    if (a.state === 'lapsed' && !a.recorded_lapsed_at) {
      await c.query(
        `INSERT INTO platform.account_lifecycle (tenant_id, lapsed_at) VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET lapsed_at = COALESCE(platform.account_lifecycle.lapsed_at, EXCLUDED.lapsed_at), updated_at = now()`,
        [id, iso(a.lapsed_at)]);
      counts.recorded++;
      ({ rows: [a] } = await read());
    }
    const { rows: notes } = await c.query('SELECT kind, event_key, sent_at FROM platform.account_notice WHERE tenant_id = $1', [id]);
    const sent = new Map(notes.map((n) => [`${n.kind} ${n.event_key}`, n.sent_at]));
    for (const step of stepsFor(a, now, sent)) {
      if (step.do === 'clear_lapse') {
        await c.query('UPDATE platform.account_lifecycle SET lapsed_at = NULL, updated_at = now() WHERE tenant_id = $1', [id]);
        counts.cleared++;
      } else if (step.do === 'notice') {
        const vars = step.kind.startsWith('trial')
          ? { ends_on: iso(a.trial_ends_at) }
          : step.kind === 'closing_soon'
            // A warning that goes out late moves the closing to 7 days after it (account-rules.mjs).
            ? { close_on: iso(Math.max(new Date(a.closes_at).getTime(), new Date(now).getTime() + CLOSE_WARN_DAYS * 86_400_000)) }
            : { close_on: iso(a.closes_at) };
        if (await sendNotice(id, step.kind, step.key, vars, c)) counts.notices++;
      } else if (step.do === 'close') {
        close = allowClose;
      }
    }
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    throw err;
  } finally { c.release(); }
  // Closing asks Stripe; no lock or connection is held meanwhile. closeLapsed checks the
  // state again inside its own transaction, so a run that loses the race closes nothing.
  if (close) {
    const { closeLapsed } = await import('../iam/close-account.mjs');
    if ((await closeLapsed(id)).closed) counts.closed++;
  }
}

// Started with the account eraser (iam/close-account.mjs startEraser), in the lifecycle
// registry, so it stops with the server. Hourly: dates are days apart.
export function startAccountLifecycle() {
  const run = () => advanceAccounts().catch((e) => console.error('[account-lifecycle]', e?.message ?? e));
  return repeat('account-lifecycle', run, 3600_000, { firstInMs: 90_000 });
}
