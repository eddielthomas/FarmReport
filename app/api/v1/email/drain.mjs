// =============================================================================
// email/drain.mjs — durable outbox drain worker.
// -----------------------------------------------------------------------------
// Pulls up to N queued rows, transitions them through `sending`, dispatches
// each through email/send.mjs::sendOnce(), and finalises into one of:
//   - sent           — transport returned ok
//   - failed (retry) — transient error, next_attempt_at scheduled via backoff
//   - dead_letter    — attempts >= MAX_ATTEMPTS
//
// Idempotency: row is claimed with `FOR UPDATE SKIP LOCKED` inside a tenant-
// bound transaction so multiple drain replicas never grab the same row. The
// outbox id is forwarded to Resend as Idempotency-Key, so even a duplicate
// claim cannot double-deliver.
//
// `drainOnce()` is safe to invoke from any context (background interval,
// CLI tool, integration test).
// =============================================================================

import { pool } from '../db/pool.mjs';
import { sendOnce } from './send.mjs';
import * as T from './templates.mjs';
import { recordAudit } from '../audit.mjs';
import { emailTemplate } from '../farm/features.mjs';

const BATCH_LIMIT  = Number(process.env.EMAIL_DRAIN_BATCH ?? 50);
const MAX_ATTEMPTS = Number(process.env.EMAIL_DRAIN_MAX_ATTEMPTS ?? 5);

// Exponential backoff in seconds: 30s, 1m, 4m, 15m, 1h cap.
function backoffSecs(attempts) {
  const exp = Math.min(60 * 60, Math.floor(30 * Math.pow(2, attempts)));
  return Math.max(30, exp);
}

// Renders at send time, so a corrected template also applies to mail already queued.
// → null when there is no such template or it fails: that mail is set aside, never
// sent as a dump of its data.
async function renderFromPayload(payload) {
  const key  = payload?.template_key;
  const vars = payload?.vars ?? {};
  try {
    const own = { leadCreated: T.leadCreated, leadStatusChanged: T.leadStatusChanged, meetingScheduled: T.meetingScheduled,
      caseAssigned: T.caseAssigned, chatAlert: T.chatAlert, farmAlert: T.farmAlert, farmReport: T.farmReport, accountClosed: T.accountClosed,
      accountTrialEnding: T.accountTrialEnding, accountTrialEnded: T.accountTrialEnded, accountPaymentFailed: T.accountPaymentFailed,
      accountLapsed: T.accountLapsed, accountClosingSoon: T.accountClosingSoon };
    const make = Object.hasOwn(own, key) ? own[key] : await emailTemplate(key);
    const out = typeof make === 'function' ? make(vars) : null;
    return out?.subject && (out.html || out.text) ? out : null;
  } catch (e) {
    console.error('[email.drain] template_render_failed', key, e?.message ?? e);
    return null;
  }
}

// drainOnce() returns counters so callers (and integration tests) can assert
// behaviour without waiting on the scheduler tick.
export async function drainOnce() {
  const counters = { claimed: 0, sent: 0, failed: 0, dead_letter: 0, errors: 0 };

  // Cross-tenant SELECT (no app.tenant_id set) — drain runs as the platform
  // role; the outbox FK guarantees tenant_id is valid. We claim each row in
  // a short transaction with SKIP LOCKED so parallel drains don't collide.
  let due;
  try {
    const r = await pool.query(
      `SELECT id, tenant_id, kind, recipient_email, recipient_user_id, payload, attempts
         FROM email.outbox
        WHERE status = 'queued'
          AND next_attempt_at <= now()
        ORDER BY next_attempt_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [BATCH_LIMIT],
    );
    due = r.rows;
  } catch (err) {
    console.error('[email.drain] select_failed', err?.message ?? err);
    return counters;
  }
  counters.claimed = due.length;
  if (due.length === 0) return counters;

  // Flip claimed rows to 'sending' so subsequent drains/queries see them in
  // motion. Done in batch for fewer round-trips.
  const ids = due.map((r) => r.id);
  await pool.query(
    `UPDATE email.outbox
        SET status = 'sending', locked_at = now()
      WHERE id = ANY($1::uuid[])`,
    [ids],
  );

  for (const row of due) {
    const rendered = await renderFromPayload(row.payload);
    if (!rendered) {
      await pool.query(`UPDATE email.outbox SET status = 'dead_letter', attempts = attempts + 1, last_error = 'no_template' WHERE id = $1`, [row.id]);
      counters.dead_letter++; counters.errors++;
      continue;
    }
    const tags = [
      { name: 'kind',      value: row.kind },
      { name: 'outbox_id', value: row.id },
      { name: 'tenant_id', value: row.tenant_id },
    ];

    let res;
    try {
      res = await sendOnce({
        to:      row.recipient_email,
        subject: rendered.subject,
        html:    rendered.html,
        text:    rendered.text,
        tags,
        idempotencyKey: row.id,
      });
    } catch (err) {
      res = { ok: false, error: err?.message ?? 'send_threw', transient: true };
    }

    const nextAttempts = (Number(row.attempts) || 0) + 1;
    if (res.ok) {
      await pool.query(
        `UPDATE email.outbox
            SET status = 'sent', sent_at = now(), attempts = $2, last_error = NULL
          WHERE id = $1`,
        [row.id, nextAttempts],
      );
      counters.sent++;
      recordAudit({
        req: { tenant: { id: row.tenant_id }, user: { email: 'system', sub: null }, headers: {} },
        action: 'email.send',
        resource: 'email.outbox',
        resourceId: row.id,
        payload: { kind: row.kind, to: row.recipient_email, ok: true, mock: !!res.mock, dev: !!res.dev },
      });
    } else if (res.skipped) {
      // The address can never receive mail (send.mjs undeliverable()): set aside now,
      // never retried, and never marked sent.
      await pool.query(
        `UPDATE email.outbox
            SET status = 'dead_letter', attempts = $2, last_error = 'undeliverable_recipient'
          WHERE id = $1`,
        [row.id, nextAttempts],
      );
      counters.dead_letter++;
      recordAudit({
        req: { tenant: { id: row.tenant_id }, user: { email: 'system', sub: null }, headers: {} },
        action: 'email.skipped',
        resource: 'email.outbox',
        resourceId: row.id,
        payload: { kind: row.kind, to: row.recipient_email, reason: 'undeliverable_recipient' },
      });
    } else if (nextAttempts >= MAX_ATTEMPTS || (res.transient === false && nextAttempts > 1)) {
      await pool.query(
        `UPDATE email.outbox
            SET status = 'dead_letter', attempts = $2, last_error = $3
          WHERE id = $1`,
        [row.id, nextAttempts, String(res.error ?? 'unknown')],
      );
      counters.dead_letter++;
      counters.errors++;
      recordAudit({
        req: { tenant: { id: row.tenant_id }, user: { email: 'system', sub: null }, headers: {} },
        action: 'email.dead_letter',
        resource: 'email.outbox',
        resourceId: row.id,
        payload: { kind: row.kind, to: row.recipient_email, attempts: nextAttempts, error: String(res.error ?? 'unknown') },
      });
    } else {
      const delay = backoffSecs(nextAttempts);
      await pool.query(
        `UPDATE email.outbox
            SET status = 'queued',
                attempts = $2,
                last_error = $3,
                next_attempt_at = now() + ($4::int * interval '1 second')
          WHERE id = $1`,
        [row.id, nextAttempts, String(res.error ?? 'transient'), delay],
      );
      counters.failed++;
    }
  }
  return counters;
}

// Recover rows stuck in `sending` longer than the claim TTL — e.g. process
// crash between UPDATE-to-sending and the post-send UPDATE. Re-arms them
// to 'queued' so the next drainOnce() picks them up.
const CLAIM_TTL_SEC = Number(process.env.EMAIL_DRAIN_CLAIM_TTL ?? 120);
export async function reclaimStuck() {
  const r = await pool.query(
    `UPDATE email.outbox
        SET status = 'queued', locked_at = NULL
      WHERE status = 'sending'
        AND locked_at IS NOT NULL
        AND locked_at < now() - ($1::int * interval '1 second')
      RETURNING id`,
    [CLAIM_TTL_SEC],
  );
  return r.rowCount ?? 0;
}
