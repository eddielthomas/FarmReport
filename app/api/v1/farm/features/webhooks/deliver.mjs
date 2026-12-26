// =============================================================================
// webhooks/deliver.mjs: turning events into messages, and sending them.
// -----------------------------------------------------------------------------
//   queueFor(event)   an event handler: one message per switched-on address of that
//                     customer, written to farm.webhook_message. Safe to repeat: an
//                     address gets one message per event (webhook_message_once).
//   run()             the worker: takes messages that are due, sends each, and records
//                     what happened. A failure waits longer before each new try
//                     (rules.mjs WAITS); after the last one the message is given up.
//                     An address whose messages are given up LIMITS.offAfter times in a
//                     row is switched off and the account owners are emailed.
//   sendTest(...)     the "send a test message" button: one try, now, recorded in the log.
//
// Every try, from the worker or the button, first takes one from the account's allowance
// (takeTry): LIMITS.perMinute in any minute, counted in farm.webhook_try under a lock per
// account. Removing an address does not touch that count.
//
// One customer cannot hold up the others: each account gets at most PER_ACCOUNT_AT_ONCE
// tries under way at once, accounts take turns for the AT_ONCE slots, and a run starts
// no new try after RUN_MS. What is not started waits for the next run, untouched.
//
// The worker reads due messages across customers on the plain connection, as the event
// dispatcher does; everything it changes for one customer is changed on that customer's
// own connection, with tenant_id in every query.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { q, withTenantConn, access, queueEmail, UUID_RE } from '../../kit.mjs';
import { LIMITS, TEST_EVENT, headersFor, messageFor, nextWait, open, sealKey, shortUrl, shouldSwitchOff, testMessage } from './rules.mjs';
import { deliver } from './send.mjs';

export const CAPABILITY = 'webhooks';
const PER_RUN = 200;              // messages looked at in one run at most; the rest wait for the next
const AT_ONCE = 8;                // tries under way at the same moment, all customers together
const PER_ACCOUNT_AT_ONCE = 2;    // tries under way at the same moment for one customer
const RUN_MS = 45_000;            // no new try is started after this, so a run ends before the next minute
const STUCK_MIN = 5;              // a try still "sending" after this long was cut off (a restart)
const UNREADABLE_WAIT_SEC = 900;  // a message we cannot sign (our fault) waits this long, then is looked at again

const as = (tenantId) => ({ tenant: { id: tenantId } });

// --- events → messages ----------------------------------------------------------------
async function rowFor(c, event) {
  const p = event.payload ?? {};
  if (event.type === 'report.created.v1') {
    if (!UUID_RE.test(String(p.report_id ?? ''))) return null;
    const { rows: [r] } = await c.query(
      `SELECT r.id, r.farm_id, f.name AS farm, r.title, r.period_start, r.period_end
         FROM farm.report r LEFT JOIN farm.farm_profile f ON f.id = r.farm_id AND f.tenant_id = r.tenant_id
        WHERE r.id = $1 AND r.tenant_id = $2`, [p.report_id, event.tenant_id]);
    return r ?? null;
  }
  if (!UUID_RE.test(String(p.alert_id ?? ''))) return null;
  const { rows: [a] } = await c.query(
    `SELECT a.id, a.farm_id, f.name AS farm, a.zone_id, z.name AS zone, a.category, a.severity, a.status, a.title, a.summary, a.created_at
       FROM farm.alert a
       LEFT JOIN farm.farm_profile f ON f.id = a.farm_id AND f.tenant_id = a.tenant_id
       LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
      WHERE a.id = $1 AND a.tenant_id = $2`, [p.alert_id, event.tenant_id]);
  return a ?? null;
}

// event: { id, type, tenant_id, farm_id, payload, created_at }. → how many messages were queued
export async function queueFor(event) {
  if (!UUID_RE.test(String(event?.tenant_id ?? ''))) return 0;
  // Off or paused: nothing new is sent. What was queued before stays in the log.
  if ((await access(as(event.tenant_id), CAPABILITY)) !== 'ok') return 0;
  return withTenantConn(as(event.tenant_id), async (c) => {
    const { rows: endpoints } = await c.query(
      `SELECT id FROM farm.webhook_endpoint WHERE tenant_id = $1 AND status = 'on' ORDER BY created_at LIMIT ${LIMITS.endpoints}`, [event.tenant_id]);
    if (!endpoints.length) return 0;
    const row = await rowFor(c, event);
    let n = 0;
    for (const e of endpoints) {
      const id = randomUUID();
      const body = messageFor(event, row, id);
      if (!body) return 0;
      const { rowCount } = await c.query(
        `INSERT INTO farm.webhook_message (id, tenant_id, endpoint_id, event_id, type, body) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (endpoint_id, event_id) WHERE event_id IS NOT NULL DO NOTHING`,
        [id, event.tenant_id, e.id, event.id, event.type, body]);
      n += rowCount;
    }
    return n;
  });
}

// --- the allowance -----------------------------------------------------------------------
// Takes one try from the account's allowance, inside the caller's transaction for that
// account. → false when LIMITS.perMinute tries were already made in the last minute.
// The lock makes the count and the insert one step, so tries at the same moment (several
// test buttons, the worker) cannot all read the same count and all go ahead.
export async function takeTry(c, tenantId) {
  await c.query(`SELECT pg_advisory_xact_lock(hashtext('webhooks-rate:' || $1::text))`, [tenantId]);
  const { rows: [{ n }] } = await c.query(
    `SELECT count(*)::int AS n FROM farm.webhook_try WHERE tenant_id = $1 AND at > clock_timestamp() - interval '1 minute'`, [tenantId]);
  if (n >= LIMITS.perMinute) return false;
  await c.query('INSERT INTO farm.webhook_try (tenant_id, at) VALUES ($1, clock_timestamp())', [tenantId]);
  return true;
}

// --- one try ----------------------------------------------------------------------------
// → the secret of an address, or null when it cannot be read (no key, or another key).
const secretOf = (sealed) => open(sealed, sealKey());

async function tryOnce(endpoint, message, timeoutMs = LIMITS.timeoutMs) {
  const secret = secretOf(endpoint.secret_sealed);
  if (!secret) return { ok: false, status: null, error: 'secret_unreadable' };
  const headers = headersFor({ secret, id: message.id, type: message.type, body: message.body });
  return deliver(endpoint.url, { headers, body: message.body, timeoutMs });
}

// A message we could not sign: the fault is ours (the server's key is missing or was
// changed), not the customer's. Nothing was sent, no try is used, and it never counts
// against the address. It waits, and expires after LIMITS.expireHours like any other.
const putBack = (c, tenantId, id, undoTry) => c.query(
  `UPDATE farm.webhook_message SET status = 'waiting', attempts = attempts - $4, next_try_at = now() + make_interval(secs => $3),
          last_error = 'secret_unreadable', updated_at = now()
    WHERE id = $1 AND tenant_id = $2`, [id, tenantId, UNREADABLE_WAIT_SEC, undoTry ? 1 : 0]);

// Writes down one try of a queued message. → true when the address was switched off now
async function record(c, tenantId, message, result) {
  if (result.error === 'secret_unreadable') { await putBack(c, tenantId, message.id, true); return false; }
  if (result.ok) {
    await c.query(
      `UPDATE farm.webhook_message SET status = 'sent', sent_at = now(), last_status = $3, last_error = NULL, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`, [message.id, tenantId, result.status]);
    await c.query(
      `UPDATE farm.webhook_endpoint SET given_up = 0, last_ok_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2`,
      [message.endpoint_id, tenantId]);
    return false;
  }
  const wait = nextWait(message.attempts);
  await c.query(
    `UPDATE farm.webhook_message SET status = $3, next_try_at = now() + make_interval(secs => $4), last_status = $5, last_error = $6, updated_at = now()
      WHERE id = $1 AND tenant_id = $2`,
    [message.id, tenantId, wait === null ? 'failed' : 'waiting', wait ?? 0, result.status, result.error]);
  if (wait !== null) {
    await c.query(`UPDATE farm.webhook_endpoint SET last_failure_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2`, [message.endpoint_id, tenantId]);
    return false;
  }
  // Given up on after every try. Enough of those in a row and the address is switched off, once.
  const { rows: [e] } = await c.query(
    `UPDATE farm.webhook_endpoint SET given_up = given_up + 1, last_failure_at = now(), updated_at = now()
      WHERE id = $1 AND tenant_id = $2 RETURNING given_up, url`, [message.endpoint_id, tenantId]);
  if (!e || !shouldSwitchOff(e.given_up)) return false;
  const { rowCount } = await c.query(
    `UPDATE farm.webhook_endpoint SET status = 'off', off_reason = 'failures', updated_at = now()
      WHERE id = $1 AND tenant_id = $2 AND status = 'on'`, [message.endpoint_id, tenantId]);
  if (!rowCount) return false;
  // The address's path and query can hold the customer's own token: the email shows the host only.
  await queueEmail(c, tenantId, { template: 'webhooksSwitchedOff', vars: { url: shortUrl(e.url), given_up: e.given_up, error: result.error }, to: 'owners' });
  return true;
}

// Claims one due message for a try, in the account's own transaction.
// → { message, endpoint }, 'cap' when the account has used its minute, 'unreadable', or
//   null when it is no longer due (taken by another worker, address off or removed).
async function claim(id, tenantId) {
  return withTenantConn(as(tenantId), async (c) => {
    const { rows: [row] } = await c.query(
      `SELECT m.id, e.url, e.secret_sealed
         FROM farm.webhook_message m
         JOIN farm.webhook_endpoint e ON e.id = m.endpoint_id AND e.tenant_id = m.tenant_id AND e.status = 'on'
        WHERE m.id = $1 AND m.tenant_id = $2 AND m.status = 'waiting' AND m.next_try_at <= now()
        FOR UPDATE OF m SKIP LOCKED`, [id, tenantId]);
    if (!row) return null;
    if (!secretOf(row.secret_sealed)) { await putBack(c, tenantId, id, false); return 'unreadable'; }
    if (!(await takeTry(c, tenantId))) return 'cap';
    const { rows: [message] } = await c.query(
      `UPDATE farm.webhook_message SET status = 'sending', attempts = attempts + 1, last_try_at = now(), updated_at = now()
        WHERE id = $1 AND tenant_id = $2 RETURNING id, endpoint_id, type, body, attempts`, [id, tenantId]);
    return { message, endpoint: { url: row.url, secret_sealed: row.secret_sealed } };
  });
}

async function work(tenantId, { message, endpoint }, timeoutMs) {
  try {
    const result = await tryOnce(endpoint, message, timeoutMs);
    await withTenantConn(as(tenantId), (c) => record(c, tenantId, message, result));
  } catch (e) {
    // Left as "sending": the next run after STUCK_MIN puts it back in the queue.
    console.warn('[webhooks] a message could not be handled:', e?.message ?? e);
  }
}

function slots(n) {
  let free = n; const waiting = [];
  return {
    take: () => (free > 0 ? (free -= 1, Promise.resolve()) : new Promise((r) => { waiting.push(r); })),
    give: () => { const next = waiting.shift(); if (next) next(); else free += 1; },
  };
}

// --- the worker -------------------------------------------------------------------------
// Due messages of customers who may use webhooks now and whose address is on, at most
// LIMITS.perMinute per customer, every customer's first before anyone's second.
const DUE = `
  SELECT d.id, d.tenant_id FROM (
    SELECT m.id, m.tenant_id, m.next_try_at,
           row_number() OVER (PARTITION BY m.tenant_id ORDER BY m.next_try_at, m.id) AS rn
      FROM farm.webhook_message m
      JOIN farm.webhook_endpoint e ON e.id = m.endpoint_id AND e.tenant_id = m.tenant_id AND e.status = 'on'
      JOIN iam.tenant t ON t.id = m.tenant_id AND t.status IN ('active', 'trial')
     WHERE m.status = 'waiting' AND m.next_try_at <= now()
       AND m.created_at > now() - make_interval(hours => $2)
       AND platform.access('${CAPABILITY}', m.tenant_id, NULL, false, false) = 'ok'
  ) d WHERE d.rn <= $1
  ORDER BY d.rn, d.next_try_at, d.id LIMIT $3`;

// → how many tries were made. `runMs` and `timeoutMs` are for the tests.
export async function runWith({ runMs = RUN_MS, timeoutMs = LIMITS.timeoutMs } = {}) {
  // Housekeeping first: tries cut off by a restart go back in the queue; messages that
  // waited too long are not sent any more; the log is kept LIMITS.keepDays.
  // A test message is tried once only, so a cut-off one is closed instead.
  await q(`UPDATE farm.webhook_message SET status = CASE WHEN type = $2 THEN 'failed' ELSE 'waiting' END,
                  last_error = CASE WHEN type = $2 THEN 'interrupted' ELSE last_error END, updated_at = now()
            WHERE status = 'sending' AND last_try_at < now() - make_interval(mins => $1)`, [STUCK_MIN, TEST_EVENT]);
  await q(`UPDATE farm.webhook_message SET status = 'failed', last_error = 'expired', updated_at = now()
            WHERE status = 'waiting' AND created_at <= now() - make_interval(hours => $1)`, [LIMITS.expireHours]);
  await q(`DELETE FROM farm.webhook_message WHERE status IN ('sent', 'failed') AND created_at < now() - make_interval(days => $1)`, [LIMITS.keepDays]);
  await q(`DELETE FROM farm.webhook_try WHERE at < now() - interval '1 hour'`);

  const { rows } = await q(DUE, [LIMITS.perMinute, LIMITS.expireHours, PER_RUN]);
  const queues = new Map();
  for (const r of rows) {
    if (!queues.has(r.tenant_id)) queues.set(r.tenant_id, []);
    queues.get(r.tenant_id).push(r.id);
  }
  const deadline = Date.now() + runMs;
  const pool = slots(AT_ONCE);
  let tries = 0; let unreadable = 0;
  // One lane takes one customer's messages one after another. Each customer has
  // PER_ACCOUNT_AT_ONCE lanes; every lane waits its turn for a slot.
  const lane = async (tenantId, queue) => {
    while (queue.length) {
      await pool.take();
      try {
        if (Date.now() >= deadline) { queue.length = 0; return; }
        const id = queue.shift();
        if (!id) return;
        let got = null;
        try { got = await claim(id, tenantId); } catch (e) { console.warn('[webhooks] a message could not be taken:', e?.message ?? e); }
        if (got === 'cap') { queue.length = 0; return; }
        if (got === 'unreadable') { unreadable += 1; continue; }
        if (!got) continue;
        tries += 1;
        await work(tenantId, got, timeoutMs);
      } finally { pool.give(); }
    }
  };
  await Promise.all([...queues].flatMap(([tenantId, queue]) =>
    Array.from({ length: PER_ACCOUNT_AT_ONCE }, () => lane(tenantId, queue))));
  if (unreadable) console.warn(`[webhooks] ${unreadable} message(s) could not be signed: check WEBHOOKS_SECRET_KEY. They wait; customers are not told.`);
  return tries;
}
export const run = () => runWith();

// --- the test button ----------------------------------------------------------------------
// → { message, result } or { error: 'not_found' | 'too_many_messages' }
export async function sendTest(req, endpointId) {
  const t = req.tenant.id;
  const id = randomUUID();
  const body = testMessage(id);
  const taken = await withTenantConn(req, async (c) => {
    const { rows: [endpoint] } = await c.query(
      'SELECT id, url, secret_sealed FROM farm.webhook_endpoint WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [endpointId, t]);
    if (!endpoint) return { error: 'not_found' };
    if (!secretOf(endpoint.secret_sealed)) {
      // Our fault: nothing is sent and no try is used. The log says so.
      await c.query(
        `INSERT INTO farm.webhook_message (id, tenant_id, endpoint_id, type, body, status, attempts, last_error)
         VALUES ($1, $2, $3, $4, $5, 'failed', 0, 'secret_unreadable')`, [id, t, endpointId, TEST_EVENT, body]);
      return { result: { ok: false, status: null, error: 'secret_unreadable' } };
    }
    if (!(await takeTry(c, t))) return { error: 'too_many_messages' };
    await c.query(
      `INSERT INTO farm.webhook_message (id, tenant_id, endpoint_id, type, body, status, attempts, last_try_at)
       VALUES ($1, $2, $3, $4, $5, 'sending', 1, now())`, [id, t, endpointId, TEST_EVENT, body]);
    return { endpoint };
  });
  if (taken.error) return taken;
  if (taken.result) return { message: id, result: taken.result };
  const result = await tryOnce(taken.endpoint, { id, type: TEST_EVENT, body });
  // A test is tried once, and a failed one never counts towards switching an address off.
  // A test that arrived shows the address works again, so the count of messages given up
  // in a row starts again, as it does after any delivery.
  await withTenantConn(req, async (c) => {
    await c.query(
      `UPDATE farm.webhook_message SET status = $3, sent_at = CASE WHEN $3 = 'sent' THEN now() END, last_status = $4, last_error = $5, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`, [id, t, result.ok ? 'sent' : 'failed', result.status, result.error]);
    if (result.ok) await c.query('UPDATE farm.webhook_endpoint SET given_up = 0, last_ok_at = now(), updated_at = now() WHERE id = $1 AND tenant_id = $2', [endpointId, t]);
  });
  return { message: id, result };
}
