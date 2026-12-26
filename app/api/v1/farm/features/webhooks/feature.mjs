// =============================================================================
// webhooks: a customer's own systems are told when something happens.
// -----------------------------------------------------------------------------
//   GET    /farm/webhooks                     the account's addresses
//   POST   /farm/webhooks                     add one { url } → its secret, shown this once
//   PUT    /farm/webhooks/:endpointId         switch it on or off { on }
//   DELETE /farm/webhooks/:endpointId         remove it and its log
//   POST   /farm/webhooks/:endpointId/test    send a test message now
//   GET    /farm/webhooks/:endpointId/messages   the newest messages and what happened
//
// Account owners only: a person with the account:owner role whose own account this is.
// Report.Farm staff can read the list (hosts only) and the log while working in an
// account, also in an account that is their own home, but cannot add, change, test or
// remove an address: where a customer's data goes is the customer's own decision.
//
// What is sent and when: deliver.mjs. Every rule and limit: rules.mjs. The one place
// that connects to the typed address: send.mjs. Notes: docs/features/webhooks.md.
// =============================================================================

import {
  withTenantConn, ok, created, badReq, notFound, forbid, send, recordAudit, actor, renderEmail,
} from '../../kit.mjs';
import { EVENTS, LIMITS, TRIES, newSecret, seal, sealKey, shortUrl, urlFacts } from './rules.mjs';
import { checkTarget } from './send.mjs';
import { CAPABILITY, queueFor, run, sendTest } from './deliver.mjs';

const BODY_KEEP = 4 * 1024;      // the most we accept
const BODY_DRAIN = 64 * 1024;    // read and dropped up to this, so the answer can be a 400; beyond it the connection is cut
const TOO_LARGE = Symbol('too large');
// The last failure, in words, for the email.
const SAID = {
  timeout: 'no answer in time', connection_failed: 'no connection', certificate: 'a certificate we could not trust',
  redirect: 'a redirect, which we do not follow', address_refused: 'the name pointed to a private or reserved network address',
  name_not_found: 'the name could not be found', our_own_address: 'the address is one of Report.Farm\'s own',
  message_too_large: 'a message too large to send',
};
const said = (error) => (typeof error === 'string' && Object.hasOwn(SAID, error) ? SAID[error]
  : /^http_\d{3}$/.test(String(error)) ? `status ${String(error).slice(5)}` : 'an error');
const origin = () => process.env.APP_ORIGIN ?? process.env.PUBLIC_BASE_URL ?? 'https://report.farm';

// An owner of this account, in their own account. The platform's owner check lets staff
// (platform:admin) through as well; here they may only read, even when the account they
// are in is their own home account.
const ownOwner = (req) => (req.user?.roles ?? []).includes('account:owner')
  && !!req.user?.tenant_id && req.user.tenant_id === req.tenant.id;
function ownAccount(req, res) {
  if (ownOwner(req)) return true;
  forbid(res, 'own_account_only');
  return false;
}

// The request's JSON object; null for anything else; TOO_LARGE above BODY_KEEP bytes.
// Read here rather than with the platform's readBody, which cuts the connection when a
// body is too large, so the caller gets no answer at all.
function bodyOf(req) {
  return new Promise((resolve) => {
    const chunks = []; let total = 0; let over = false;
    const end = (v) => { if (!over) { over = true; resolve(v); } };
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > BODY_DRAIN) { end(TOO_LARGE); req.destroy(); return; }
      if (total <= BODY_KEEP) chunks.push(chunk);
    });
    req.on('end', () => {
      if (total > BODY_KEEP) return end(TOO_LARGE);
      if (!total || !String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) return end(null);
      try {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        end(b && typeof b === 'object' && !Array.isArray(b) ? b : null);
      } catch { end(null); }
    });
    req.on('error', () => end(null));
  });
}
// Only the keys we know. Anything else is something we do not understand.
const only = (b, keys) => Object.keys(b).every((k) => keys.includes(k));

const COLUMNS = `e.id, e.url, e.status, e.off_reason, e.secret_hint, e.given_up, e.last_ok_at, e.last_failure_at, e.created_at,
  (SELECT count(*)::int FROM farm.webhook_message m WHERE m.endpoint_id = e.id AND m.tenant_id = e.tenant_id AND m.status IN ('waiting', 'sending')) AS waiting`;

async function list(req, res) {
  const rows = await withTenantConn(req, async (c) => (await c.query(
    `SELECT ${COLUMNS} FROM farm.webhook_endpoint e WHERE e.tenant_id = $1 ORDER BY e.created_at, e.id LIMIT ${LIMITS.endpoints * 2}`, [req.tenant.id])).rows);
  const mine = ownOwner(req);
  ok(res, {
    // Staff see the host only: the rest of an address can hold the customer's own token.
    endpoints: mine ? rows : rows.map((e) => ({ ...e, url: shortUrl(e.url) })),
    // Whether this person may add, change, test and remove: the page hides those buttons otherwise.
    can_change: mine,
    events: EVENTS,
    limits: { endpoints: LIMITS.endpoints, per_minute: LIMITS.perMinute, tries: TRIES, off_after: LIMITS.offAfter },
    // False when the server has no key to keep secrets with: then nothing can be added.
    ready: !!sealKey(),
  });
}

async function add(req, res) {
  if (!ownAccount(req, res)) return;
  const b = await bodyOf(req);
  if (b === TOO_LARGE) return badReq(res, 'body_too_large');
  if (!b || !only(b, ['url']) || typeof b.url !== 'string') return badReq(res, 'invalid_body');
  const key = sealKey();
  if (!key) return send(res, 503, { success: false, error: 'webhooks_not_ready' });
  const target = await checkTarget(b.url);
  if (target.error) return badReq(res, target.error);

  const secret = newSecret();
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    // One add at a time per account, so two at once cannot pass the cap together.
    await c.query(`SELECT pg_advisory_xact_lock(hashtext('webhooks:' || $1::text))`, [t]);
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.webhook_endpoint WHERE tenant_id = $1', [t]);
    if (n >= LIMITS.endpoints) return { error: 'too_many_addresses' };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.webhook_endpoint (tenant_id, url, secret_sealed, secret_hint, created_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, url) DO NOTHING RETURNING id`, [t, target.url, seal(secret, key), secret.slice(-4), actor(req)]);
    if (!row) return { error: 'already_added' };
    const { rows: [e] } = await c.query(`SELECT ${COLUMNS} FROM farm.webhook_endpoint e WHERE e.id = $1 AND e.tenant_id = $2`, [row.id, t]);
    return { endpoint: e };
  });
  if (out.error) return badReq(res, out.error);
  recordAudit({ req, action: 'farm.webhook.add', resource: 'farm.webhook_endpoint', resourceId: out.endpoint.id, payload: urlFacts(target.url) });
  created(res, { endpoint: out.endpoint, secret });
}

async function change(req, res, { endpointId }) {
  if (!ownAccount(req, res)) return;
  const b = await bodyOf(req);
  if (b === TOO_LARGE) return badReq(res, 'body_too_large');
  if (!b || !only(b, ['on']) || typeof b.on !== 'boolean') return badReq(res, 'on_must_be_true_or_false');
  const e = await withTenantConn(req, async (c) => {
    const { rowCount } = await c.query(
      `UPDATE farm.webhook_endpoint SET status = $3, off_reason = $4, given_up = CASE WHEN $3 = 'on' THEN 0 ELSE given_up END, updated_at = now()
        WHERE id = $1 AND tenant_id = $2`, [endpointId, req.tenant.id, b.on ? 'on' : 'off', b.on ? null : 'owner']);
    if (!rowCount) return null;
    return (await c.query(`SELECT ${COLUMNS} FROM farm.webhook_endpoint e WHERE e.id = $1 AND e.tenant_id = $2`, [endpointId, req.tenant.id])).rows[0];
  });
  if (!e) return notFound(res);
  recordAudit({ req, action: b.on ? 'farm.webhook.on' : 'farm.webhook.off', resource: 'farm.webhook_endpoint', resourceId: endpointId, payload: urlFacts(e.url) });
  ok(res, { endpoint: e });
}

async function remove(req, res, { endpointId }) {
  if (!ownAccount(req, res)) return;
  const gone = await withTenantConn(req, async (c) => (await c.query(
    'DELETE FROM farm.webhook_endpoint WHERE id = $1 AND tenant_id = $2 RETURNING url', [endpointId, req.tenant.id])).rows[0]);
  if (!gone) return notFound(res);
  recordAudit({ req, action: 'farm.webhook.remove', resource: 'farm.webhook_endpoint', resourceId: endpointId, payload: urlFacts(gone.url) });
  ok(res, { removed: true });
}

async function test(req, res, { endpointId }) {
  if (!ownAccount(req, res)) return;
  const out = await sendTest(req, endpointId);
  if (out.error === 'not_found') return notFound(res);
  if (out.error) return send(res, 429, { success: false, error: out.error });
  ok(res, { delivered: out.result.ok, status: out.result.status, error: out.result.error });
}

async function messages(req, res, { endpointId }) {
  const rows = await withTenantConn(req, async (c) => {
    const { rowCount } = await c.query('SELECT 1 FROM farm.webhook_endpoint WHERE id = $1 AND tenant_id = $2', [endpointId, req.tenant.id]);
    if (!rowCount) return null;
    return (await c.query(
      `SELECT id, type, status, attempts, created_at, last_try_at, next_try_at, last_status, last_error, sent_at
         FROM farm.webhook_message WHERE endpoint_id = $1 AND tenant_id = $2 ORDER BY created_at DESC, id LIMIT ${LIMITS.log}`,
      [endpointId, req.tenant.id])).rows;
  });
  if (!rows) return notFound(res);
  ok(res, { messages: rows.map((m) => ({ ...m, next_try_at: m.status === 'waiting' ? m.next_try_at : null })) });
}

const ROUTE = { capability: CAPABILITY, needs: 'owner' };

export default {
  name: 'webhooks',
  routes: [
    { method: 'GET', path: '/farm/webhooks', ...ROUTE, reading: true, handler: list },
    { method: 'POST', path: '/farm/webhooks', ...ROUTE, handler: add },
    { method: 'PUT', path: '/farm/webhooks/:endpointId', ...ROUTE, handler: change },
    { method: 'DELETE', path: '/farm/webhooks/:endpointId', ...ROUTE, handler: remove },
    { method: 'POST', path: '/farm/webhooks/:endpointId/test', ...ROUTE, handler: test },
    { method: 'GET', path: '/farm/webhooks/:endpointId/messages', ...ROUTE, reading: true, handler: messages },
  ],
  on: Object.fromEntries(EVENTS.map((type) => [type, queueFor])),
  workers: [{ name: 'deliver', everyMs: 60_000, run }],
  emails: {
    webhooksSwitchedOff: ({ url, given_up: n, error }) => renderEmail({
      subject: 'We stopped sending to one of your webhook addresses',
      preheader: 'Messages to it kept failing, so it is switched off.',
      eyebrow: 'Webhooks',
      title: 'A webhook address was switched off',
      blocks: [
        // `url` is the short form (host only): its path can hold the customer's own token.
        { kind: 'paragraph', text: `Report.Farm could not deliver ${n} messages in a row to your address at ${url}, after trying each one ${TRIES} times over several hours. We have stopped sending to it.` },
        { kind: 'paragraph', text: `The last try ended with: ${said(error)}. Check that your system is running and answers with a 2xx status, then switch the address back on from the Webhooks page. Messages still waiting, if less than ${LIMITS.expireHours} hours old, go out then. Messages that were given up are not sent again.` },
      ],
      cta: { label: 'Open webhooks', href: `${origin()}/operations.html?view=webhooks` },
      footerNote: 'You get this because you are an owner of this Report.Farm account.',
    }),
  },
};
