// =============================================================================
// billing/webhook.mjs — Stripe webhook receiver (public, signature-verified).
// -----------------------------------------------------------------------------
// POST /api/v1/billing/webhook. MUST be in the public allowlist (no auth/tenant)
// and MUST read the RAW request body (Stripe signs the exact bytes). Verifies
// the signature with STRIPE_WEBHOOK_SECRET (and its timestamp, 5 minutes), then:
//
//   1. records the event (billing.webhook_event), once per event id;
//   2. claims it in one short statement (a lease, claimed_until), so two deliveries
//      at once never both run it, and one that crashed mid-way is taken over once
//      the lease runs out;
//   3. runs every handler listed for its type in handlers.mjs, with NO database
//      connection held (a held connection while handlers ask the pool for another
//      deadlocks the pool when many events arrive together);
//   4. marks it handled only when they all succeeded. On a failure it keeps the
//      error and the attempt count and answers 500, and Stripe's retry runs it
//      again. An event already handled is acknowledged and not run again.
//
// What each event does lives in handlers.mjs, not here.
// =============================================================================

import { q } from '../db/pool.mjs';
import { send } from '../http.mjs';
import { getStripe } from './stripe.mjs';
import { handlersFor } from './handlers.mjs';
import { webhookStep, WEBHOOK_LEASE_SECONDS } from './rules.mjs';

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 1_000_000) { reject(new Error('payload_too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export async function handleWebhook(req, res) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const stripe = await getStripe();
  if (!stripe || !secret) {
    return send(res, 503, { success: false, error: 'stripe_not_configured' });
  }

  let raw;
  try { raw = await readRaw(req); }
  catch { return send(res, 413, { success: false, error: 'payload_too_large' }); }

  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(raw, sig, secret);
  } catch (err) {
    console.warn('[billing] webhook signature verify failed:', err?.message ?? err);
    return send(res, 400, { success: false, error: 'invalid_signature' });
  }

  await q(
    `INSERT INTO billing.webhook_event (stripe_event_id, type)
     VALUES ($1, $2) ON CONFLICT (stripe_event_id) DO NOTHING`,
    [event.id, event.type]);

  // Claim: one statement, committed at once. Only a delivery that wins it runs the
  // handlers; another arriving meanwhile is told to come back (409, which Stripe retries).
  const claim = (await q(
    `UPDATE billing.webhook_event
        SET attempts = attempts + 1, last_attempt_at = now(),
            claimed_until = now() + make_interval(secs => $2)
      WHERE stripe_event_id = $1 AND NOT handled
        AND (claimed_until IS NULL OR claimed_until < now())
      RETURNING attempts`, [event.id, WEBHOOK_LEASE_SECONDS])).rows[0];
  const result = await (async () => {
    if (!claim) {
      const row = (await q('SELECT handled FROM billing.webhook_event WHERE stripe_event_id = $1', [event.id])).rows[0];
      if (webhookStep(row) === 'done') return { status: 200, body: { success: true, data: { deduped: true } } };
      return { status: 409, body: { success: false, error: 'in_progress' } };
    }
    try {
      const outcomes = [];
      for (const fn of handlersFor(event.type)) {
        const o = await fn(event, { stripe });
        if (o) outcomes.push(o);
      }
      const outcome = outcomes.length ? [...new Set(outcomes)].join(',') : 'ignored';
      await q(
        `UPDATE billing.webhook_event SET handled = TRUE, error = NULL, outcome = $2, processed_at = now(),
                claimed_until = NULL
          WHERE stripe_event_id = $1`, [event.id, outcome.slice(0, 200)]);
      return { status: 200, body: { success: true, data: { received: true, type: event.type, outcome } } };
    } catch (err) {
      console.error('[billing] webhook handler error for', event.type, ':', err?.message ?? err);
      await q('UPDATE billing.webhook_event SET error = $2, claimed_until = NULL WHERE stripe_event_id = $1',
        [event.id, String(err?.message ?? err).slice(0, 1000)]);
      // 500 so Stripe retries; the retry runs it again.
      return { status: 500, body: { success: false, error: 'webhook_handler_error' } };
    }
  })();
  return send(res, result.status, result.body);
}
