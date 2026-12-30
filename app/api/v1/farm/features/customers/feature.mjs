// =============================================================================
// customers/feature.mjs: bringing a customer on board. For Report.Farm staff.
// -----------------------------------------------------------------------------
//   GET  /farm/customers                          every account, the plans on offer
//   POST /farm/customers                          {name, slug, plan, owner_name, owner_email}
//   POST /farm/customers/:accountId/setup-email   send the first owner's set-up email again
//   POST /farm/customers/:accountId/suspend       {reason, confirm_staff?}
//   POST /farm/customers/:accountId/reactivate
//
// Opening an account does what scripts/grant-access.mjs does by hand: the owner gets a
// sign-in in Keycloak, the owner role bundle (iam/team.mjs) and an email with a link to
// choose a password. The plan is set the way 340_platform_catalogue.sql reads it: its
// key goes in iam.tenant.plan, and platform.plan_for() finds the current version.
//
// Staff see every customer, so these queries run on the platform's own connection (q),
// as platform/admin.mjs does, and not inside one customer's withTenantConn (which may
// not write iam.tenant at all). That is why every route needs 'operator'. Each change
// names one account by id, and is one statement, so it happens whole or not at all.
//
// Two platform files are used directly, as the task allowed: iam/keycloak.mjs (the
// sign-in service) and iam/team.mjs (the owner role bundle). The kit does not offer
// them yet; docs/features/customers.md asks for it.
//
// Known gap: middleware/tenant.mjs keeps each account's status for up to 30 seconds and
// the kit offers no way to clear it. Suspending still stops sign-ins at once (sessions
// are looked up afresh), but after reactivating, people may be refused for up to 30
// seconds. The page says so.
//
// What is accepted, and what may be done to an account, is decided in rules.mjs.
// =============================================================================

import { q, readBody, ok, created, badReq, notFound, send, recordAudit, actor, invalidateTenantCache } from '../../kit.mjs';
import * as kc from '../../../iam/keycloak.mjs';
import { TEAM_ROLES } from '../../../iam/team.mjs';
import { LIVE, RESEND_GAP_MINUTES, checkNewAccount, checkSuspend, liveOf, refusal, sentRecently, setupOutcome, shape } from './rules.mjs';

const LIST_MAX = 500;

const conflict = (res, error) => send(res, 409, { success: false, error });
const unavailable = (res, status, error) => send(res, status, { success: false, error });
const STAFF = `'platform:admin' = ANY(u.roles)`;
// The accounts a staff member must not suspend: the one they signed in to and the one
// this request is working in.
const own = (req) => [req.tenant?.id, req.user?.tenant_id].filter(Boolean);
// The record is kept with the account it is about, not the one staff happen to be in.
const about = (req, accountId) => ({ tenant: { id: accountId }, user: req.user, headers: req.headers, requestId: req.requestId, socket: req.socket });
const body = (req) => readBody(req, { limit: 16 * 1024 }).catch(() => undefined);

// People and last sign-in leave out Report.Farm's own staff: they are not the customer's.
const ACCOUNTS = `
  SELECT t.id, t.slug, t.display_name AS name, t.status, t.created_at,
         p.plan_key, p.name AS plan_name, p.status AS plan_status,
         (SELECT count(*)::int FROM iam.user_profile u
           WHERE u.tenant_id = t.id AND u.status = 'active' AND NOT 'platform:admin' = ANY(u.roles)) AS people,
         (SELECT count(*)::int FROM farm.farm_profile f WHERE f.tenant_id = t.id AND f.archived_at IS NULL) AS farms,   -- archived ones are not (693)
         (SELECT max(u.last_login_at) FROM iam.user_profile u
           WHERE u.tenant_id = t.id AND u.status = 'active' AND NOT 'platform:admin' = ANY(u.roles)) AS last_sign_in,
         (SELECT count(*)::int FROM iam.user_profile u
           WHERE u.tenant_id = t.id AND u.status = 'active' AND 'platform:admin' = ANY(u.roles)) AS staff,
         x.started_at AS suspended_at, x.reason AS suspended_reason,
         s.email_state, s.email_at, o.email AS owner_email, o.display_name AS owner_name, o.last_login_at AS owner_signed_in,
         t.deleted_at AS closed_at, t.erase_grace_days,
         -- Why it closed, as its account.close audit event says (rules.mjs closeReason).
         (SELECT e.payload->>'reason' FROM iam.audit_event e
           WHERE t.deleted_at IS NOT NULL AND e.tenant_id = t.id AND e.resource = 'iam.tenant' AND e.action = 'account.close'
             AND e.created_at >= t.deleted_at - interval '1 minute'
           ORDER BY e.created_at DESC LIMIT 1) AS close_reason
    FROM iam.tenant t
    LEFT JOIN platform.plan_version p ON p.id = platform.plan_for(t.id)
    LEFT JOIN LATERAL (SELECT z.started_at, z.reason FROM iam.tenant_suspension z
                        WHERE z.tenant_id = t.id AND z.ended_at IS NULL ORDER BY z.started_at DESC LIMIT 1) x ON true
    LEFT JOIN farm.customers_setup s ON s.tenant_id = t.id
    LEFT JOIN iam.user_profile o ON o.id = s.owner_id AND o.tenant_id = t.id AND o.status = 'active'
   -- Accounts their owner closed stay listed until they are erased, so staff can reopen them.
   WHERE t.deleted_at IS NULL OR (t.status = 'suspended' AND t.slug NOT LIKE 'erased-%')`;

// The version of each plan a new customer would get: the approved one, or the draft
// while nothing is approved. The same choice platform.plan_for() makes.
async function plansOnOffer() {
  const { rows } = await q(
    `SELECT DISTINCT ON (p.plan_key) p.plan_key AS key, p.name, p.audience, p.status, p.sort
       FROM platform.plan_version p WHERE p.status IN ('approved', 'draft')
      ORDER BY p.plan_key, (p.status = 'approved') DESC, p.version DESC`);
  return rows.sort((a, b) => a.sort - b.sort).map((p) => ({ key: p.key, name: p.name, audience: p.audience, draft: p.status === 'draft' }));
}

async function list(req, res) {
  const [{ rows }, plans] = await Promise.all([
    q(`${ACCOUNTS} ORDER BY lower(t.display_name), t.id LIMIT $1`, [LIST_MAX + 1]), plansOnOffer()]);
  const mine = own(req);
  ok(res, { accounts: rows.slice(0, LIST_MAX).map((r) => shape(r, mine)), more: rows.length > LIST_MAX, plans, can_create: kc.configured() });
}

async function open(req, res) {
  // Without sign-in the owner could never get in: better no account than a dead one.
  if (!kc.configured()) return unavailable(res, 503, 'sign_in_not_configured');
  const { value: a, error } = checkNewAccount(await body(req));
  if (error) return badReq(res, error);
  const plan = (await plansOnOffer()).find((p) => p.key === a.plan);
  if (!plan) return badReq(res, 'unknown_plan');
  // The short name is taken first, by an account row that is still 'provisioning' (nobody
  // can sign in to it), so a refused or racing request never reaches Keycloak. Short
  // names are compared without regard to case: older ones may have capitals.
  const { rows: [held] } = await q(
    `INSERT INTO iam.tenant (slug, display_name, plan, status)
     SELECT $1::text, $2::text, $3::text, 'provisioning'
      WHERE NOT EXISTS (SELECT 1 FROM iam.tenant WHERE lower(slug) = $1::text)
        AND NOT EXISTS (SELECT 1 FROM iam.tenant_alias WHERE lower(alias) = $1::text)
     ON CONFLICT (slug) DO NOTHING RETURNING id`, [a.slug, a.name, a.plan]);
  if (!held) return conflict(res, 'slug_taken');
  // Gives the short name back when the account could not be finished.
  const release = () => q(`DELETE FROM iam.tenant WHERE id = $1 AND status = 'provisioning'`, [held.id])
    .catch((err) => { console.error('[customers] could not release a short name:', err?.message ?? err); });

  let person;
  try { person = await kc.ensureUser({ email: a.ownerEmail, name: a.ownerName }); }
  catch (err) {
    console.error('[customers] keycloak:', err?.message ?? err);
    await release();
    return unavailable(res, 502, 'sign_in_service_unavailable');
  }

  // The owner, the note about their email, and the account made active, together.
  let made;
  try {
    ({ rows: [made] } = await q(
      `WITH t AS (
         UPDATE iam.tenant SET status = 'active', updated_at = now() WHERE id = $1 AND status = 'provisioning' RETURNING id),
       u AS (
         INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id, invited_by, invited_at)
         SELECT t.id, $2::text, $3::text, $4::text[], $5::text, $6::uuid, now() FROM t RETURNING id, tenant_id),
       s AS (
         INSERT INTO farm.customers_setup (tenant_id, owner_id, opened_by) SELECT u.tenant_id, u.id, $6::uuid FROM u RETURNING tenant_id)
       SELECT u.tenant_id AS id FROM u`,
      [held.id, a.ownerEmail, a.ownerName, TEAM_ROLES.owner, person.id, actor(req)]));
  } catch (err) {
    await release();
    throw err;
  }
  if (!made) { await release(); return conflict(res, 'slug_taken'); }
  invalidateTenantCache();   // it may have been looked up while still being set up

  // From here the account exists whatever happens to the email.
  let hasPassword = false; let emailed = false;
  try {
    hasPassword = await kc.hasPassword(person.id);
    emailed = hasPassword ? false : await kc.sendSetupEmail(person.id);
  } catch (err) { console.error('[customers] set-up email:', err?.message ?? err); }
  const setup = setupOutcome({ hasPassword, emailed });
  if (setup !== 'not_sent') await mark(made.id, setup);

  recordAudit({ req: about(req, made.id), action: 'customers.create', resource: 'iam.tenant', resourceId: made.id,
    payload: { name: a.name, slug: a.slug, plan: a.plan, owner_email: a.ownerEmail, setup } });
  created(res, { id: made.id, name: a.name, slug: a.slug, plan: { key: plan.key, name: plan.name, draft: plan.draft },
    owner: { name: a.ownerName, email: a.ownerEmail }, setup });
}

// A failure here must not turn an account that exists into an error: the note stays
// "not sent", which only means staff are offered the button again.
const mark = (accountId, state) => q(
  `UPDATE farm.customers_setup SET email_state = $2, email_at = now() WHERE tenant_id = $1`, [accountId, state])
  .catch((err) => { console.error('[customers] could not note the set-up email:', err?.message ?? err); });

async function sendSetup(req, res, { accountId }) {
  const { rows: [a] } = await q(
    `SELECT t.id, t.status, o.email, o.keycloak_user_id, s.email_state,
            extract(epoch FROM now() - s.email_at)::float8 / 60 AS minutes_ago
       FROM iam.tenant t
       LEFT JOIN farm.customers_setup s ON s.tenant_id = t.id
       LEFT JOIN iam.user_profile o ON o.id = s.owner_id AND o.tenant_id = t.id AND o.status = 'active'
      WHERE t.id = $1 AND t.deleted_at IS NULL`, [accountId]);
  if (!a) return notFound(res);
  if (!LIVE.includes(a.status)) return conflict(res, 'account_not_active');   // the link would lead nowhere
  if (!a.keycloak_user_id) return conflict(res, 'nothing_to_send');           // not opened here, or the owner has gone
  if (sentRecently(a.email_state, a.minutes_ago)) {
    return send(res, 429, { success: false, error: 'sent_recently', wait_minutes: RESEND_GAP_MINUTES });
  }
  if (!kc.configured()) return unavailable(res, 503, 'sign_in_not_configured');
  try {
    if (await kc.hasPassword(a.keycloak_user_id)) { await mark(a.id, 'not_needed'); return conflict(res, 'already_set_up'); }
    if (!(await kc.sendSetupEmail(a.keycloak_user_id))) return unavailable(res, 502, 'email_not_sent');
  } catch (err) {
    console.error('[customers] resend:', err?.message ?? err);
    return unavailable(res, 502, 'sign_in_service_unavailable');
  }
  await mark(a.id, 'sent');
  recordAudit({ req: about(req, a.id), action: 'customers.setup_email', resource: 'iam.tenant', resourceId: a.id, payload: { to: a.email } });
  ok(res, { id: a.id, setup: 'sent', to: a.email });
}

// → { status, staff } or null. `staff`: Report.Farm staff who belong to the account.
const stateOf = async (accountId) => (await q(
  `SELECT t.status, (SELECT count(*)::int FROM iam.user_profile u WHERE u.tenant_id = t.id AND u.status = 'active' AND ${STAFF}) AS staff
     FROM iam.tenant t WHERE t.id = $1 AND (t.deleted_at IS NULL OR (t.status = 'suspended' AND t.slug NOT LIKE 'erased-%'))`, [accountId])).rows[0] ?? null;

// Sessions stop by themselves once the account is suspended: every request looks the
// session up joined to an active account (middleware/session.mjs). They are also ended
// here, so that reactivating does not quietly bring an old sign-in back to life.
// Closes the account's open live connections now, rather than at their next check of
// the account (every minute, chat/socket.mjs). Best-effort: the sessions are already
// ended, so a failure here only leaves the minute's wait.
async function cutLive(io, accountId) {
  if (!io || typeof io.fetchSockets !== 'function') return 0;
  try {
    const mine = liveOf(await io.fetchSockets(), accountId);
    for (const s of mine) s.disconnect(true);
    return mine.length;
  } catch (err) {
    console.error('[customers] could not close live connections:', err?.message ?? err);
    return 0;
  }
}

async function suspend(req, res, { accountId }) {
  const { value: form, error } = checkSuspend(await body(req));
  if (error) return badReq(res, error);
  const state = await stateOf(accountId);
  if (state === null) return notFound(res);
  const { status } = state;
  const { reason, confirmStaff } = form;
  const no = refusal('suspend', status, own(req).includes(accountId), state.staff, confirmStaff);
  if (no) return conflict(res, no);
  const { rows: [r] } = await q(
    `WITH t AS (
       UPDATE iam.tenant SET status = 'suspended', updated_at = now() WHERE id = $1 AND status = ANY($4::text[])
          AND ($5::boolean OR NOT EXISTS (SELECT 1 FROM iam.user_profile u WHERE u.tenant_id = $1 AND u.status = 'active' AND ${STAFF}))
       RETURNING id),
     h AS (
       INSERT INTO iam.tenant_suspension (tenant_id, reason, suspended_by) SELECT t.id, $2::text, $3::uuid FROM t RETURNING 1),
     e AS (
       UPDATE iam.session SET revoked_at = now(), revoked_reason = 'account_suspended', id_token = NULL
        WHERE tenant_id IN (SELECT id FROM t) AND revoked_at IS NULL RETURNING 1)
     SELECT (SELECT count(*)::int FROM t) AS changed, (SELECT count(*)::int FROM e) AS ended`,
    [accountId, reason, actor(req), LIVE, confirmStaff]);
  if (!r.changed) {   // someone else changed it a moment ago
    const now = await stateOf(accountId);
    return conflict(res, (now && refusal('suspend', now.status, false, now.staff, confirmStaff)) || 'already_suspended');
  }
  invalidateTenantCache();
  const closed = await cutLive(req.io, accountId);
  recordAudit({ req: about(req, accountId), action: 'customers.suspend', resource: 'iam.tenant', resourceId: accountId,
    payload: { reason, from: status, sessions_ended: r.ended, live_closed: closed, staff_in_account: state.staff } });
  ok(res, { id: accountId, status: 'suspended', sessions_ended: r.ended });
}

async function reactivate(req, res, { accountId }) {
  const state = await stateOf(accountId);
  if (state === null) return notFound(res);
  const no = refusal('reactivate', state.status);
  if (no) return conflict(res, no);
  const { rows: [r] } = await q(
    `WITH t AS (
       UPDATE iam.tenant SET status = 'active', deleted_at = NULL, updated_at = now() WHERE id = $1 AND status = 'suspended' RETURNING id),
     h AS (
       UPDATE iam.tenant_suspension SET ended_at = now(), ended_by = $2::uuid
        WHERE tenant_id IN (SELECT id FROM t) AND ended_at IS NULL RETURNING 1)
     SELECT (SELECT count(*)::int FROM t) AS changed`, [accountId, actor(req)]);
  if (!r.changed) return conflict(res, 'not_suspended');
  invalidateTenantCache();
  recordAudit({ req: about(req, accountId), action: 'customers.reactivate', resource: 'iam.tenant', resourceId: accountId, payload: {} });
  ok(res, { id: accountId, status: 'active' });
}

export default {
  name: 'customers',
  routes: [
    { method: 'GET', path: '/farm/customers', needs: 'operator', handler: list },
    { method: 'POST', path: '/farm/customers', needs: 'operator', handler: open },
    { method: 'POST', path: '/farm/customers/:accountId/setup-email', needs: 'operator', handler: sendSetup },
    { method: 'POST', path: '/farm/customers/:accountId/suspend', needs: 'operator', handler: suspend },
    { method: 'POST', path: '/farm/customers/:accountId/reactivate', needs: 'operator', handler: reactivate },
  ],
};
