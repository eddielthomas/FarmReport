// =============================================================================
// /api/v1/auth/signup: anyone can start a free trial.
// -----------------------------------------------------------------------------
// Creates a trial account, makes the person its owner, and asks Keycloak to email them a
// link to choose a password. Nobody can sign in until they follow that link, so the link
// is the proof the address is theirs.
//
// Abuse is slowed here (a bot check, limits per address and per day, one account per
// email) and stopped where it matters by the land check: a trial cannot measure land that
// another trial measured in the last year (platform.trial_land_check, 350).
// Before the first farm the owner also checks a card: one card, one trial, nothing
// charged and no card kept (billing/trial-card.mjs, 610).
//
// The answer is the same whether or not the email already has an account, so this page
// cannot be used to find out who is a customer.
//
//   POST /auth/signup   { name, email, company, turnstile_token }   (public)
// =============================================================================

import { createHash, randomBytes } from 'node:crypto';
import { pool, q } from './db/pool.mjs';
import { readBody, ok, send } from './http.mjs';
import { recordAudit } from './audit.mjs';
import { TEAM_ROLES } from './iam/team.mjs';
import * as kc from './iam/keycloak.mjs';
import { clientIp, isProduction as productionEnv, TURNSTILE_VERIFY } from './lib/hardening.mjs';
import { cardCheckConfigured } from './billing/trial-card-rules.mjs';

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]{1,64}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
// perAddress* count real attempts (created or already registered). Failed bot checks have
// their own, higher limit, so they cannot use up an address's sign-ups (N5); perDay counts
// only accounts made.
export const LIMITS = { perAddressHour: 3, perAddressDay: 10, refusedPerAddressHour: 30, perDay: 300 };
const isProduction = () => productionEnv(process.env); // anything but development or test

// On when people can be signed in, when this server can run the trial card check, and, on
// a public server, when the bot check is set up.
// Without the card check a new trial could do almost nothing (owner's decision of
// 2026-12-21, docs/core/card-gate.md), so self sign-up is off on every server that cannot
// run it, development included. Invitations, existing accounts and paid plans are unaffected.
export function signupOn() {
  if (process.env.SELF_SIGNUP === '0') return false;
  if (!kc.configured()) return false;
  if (!cardCheckConfigured(process.env)) return false;
  return !isProduction() || !!process.env.TURNSTILE_SECRET_KEY;
}

// --- pure helpers (unit tested) ---------------------------------------------------------
const clean = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim() : '').slice(0, max + 1);

export function checkSignup(body) {
  const name = clean(body?.name, 100);
  const email = clean(body?.email, 254).toLowerCase();
  const company = clean(body?.company, 120);
  const errors = {};
  if (name.length < 2 || name.length > 100) errors.name = 'Your name, please.';
  if (!EMAIL_RE.test(email) || email.length > 254) errors.email = 'An email address we can send a link to.';
  if (company.length < 2 || company.length > 120) errors.company = 'The name of your farm or business.';
  return { name, email, company, errors, valid: !Object.keys(errors).length };
}

// A short name for addresses: letters and digits from the company name, plus six random
// characters so two farms with the same name never collide.
export function slugFor(company, random = randomBytes(4)) {
  const base = company.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '') || 'farm';
  const tail = random.toString('hex').slice(0, 6);
  return `${base}-${tail}`;
}

export function clientAddress(req) {
  // Behind a proxy that sets it (TRUST_PROXY=1); otherwise the socket. Only used to slow down repeats.
  const ip = clientIp(req) ?? 'unknown';
  return createHash('sha256').update(`signup:${ip}`).digest('hex');
}

// --- the bot check ------------------------------------------------------------------------
async function humanCheck(token) {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return !isProduction(); // development only; signupOn() is false in production without it
  if (typeof token !== 'string' || !token || token.length > 2048) return false;
  try {
    const r = await fetch(process.env.TURNSTILE_VERIFY_URL ?? TURNSTILE_VERIFY, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ secret, response: token }).toString(), signal: AbortSignal.timeout(8000),
    });
    return (await r.json().catch(() => null))?.success === true;
  } catch (err) {
    console.error('[signup] bot check failed:', err?.message ?? err);
    return false;
  }
}

async function tooMany(ipHash) {
  const { rows: [n] } = await q(
    `SELECT count(*) FILTER (WHERE ip_hash = $1 AND outcome <> 'refused' AND created_at > now() - interval '1 hour')::int AS hour,
            count(*) FILTER (WHERE ip_hash = $1 AND outcome <> 'refused')::int AS day,
            count(*) FILTER (WHERE ip_hash = $1 AND outcome = 'refused' AND created_at > now() - interval '1 hour')::int AS refused,
            count(*) FILTER (WHERE outcome = 'created')::int AS all_day
       FROM platform.signup WHERE created_at > now() - interval '1 day'`, [ipHash]);
  return n.hour >= LIMITS.perAddressHour || n.day >= LIMITS.perAddressDay || n.refused >= LIMITS.refusedPerAddressHour
    || n.all_day >= LIMITS.perDay;
}

const SENT = 'If that address can be used, a link to choose your password is on its way. It works for 72 hours.';

export async function signup(req, res) {
  if (!signupOn()) return send(res, 404, { success: false, error: 'signup_off' });
  const body = await readBody(req).catch(() => null);
  const s = checkSignup(body);
  if (!s.valid) return send(res, 400, { success: false, error: 'check_the_form', fields: s.errors });

  const ipHash = clientAddress(req);
  if (await tooMany(ipHash)) {
    res.setHeader('retry-after', '3600');
    return send(res, 429, { success: false, error: 'too_many', message: 'Too many sign-ups from here today. Please try again later.' });
  }
  if (!(await humanCheck(body?.turnstile_token))) {
    await q(`INSERT INTO platform.signup (ip_hash, email, outcome) VALUES ($1, $2, 'refused')`, [ipHash, s.email]);
    return send(res, 400, { success: false, error: 'bot_check_failed', message: 'We could not confirm you are a person. Please try again.' });
  }

  // One account per email. The answer does not say whether one existed.
  const { rows: [existing] } = await q(
    `SELECT 1 FROM iam.user_profile u JOIN iam.tenant t ON t.id = u.tenant_id
      WHERE lower(u.email) = $1 AND u.status = 'active' AND t.deleted_at IS NULL LIMIT 1`, [s.email]);
  if (existing) {
    await q(`INSERT INTO platform.signup (ip_hash, email, outcome) VALUES ($1, $2, 'exists')`, [ipHash, s.email]);
    return ok(res, { message: SENT });
  }

  let account;
  try { account = await kc.ensureUser({ email: s.email, name: s.name }); }
  catch (err) {
    console.error('[signup] keycloak:', err?.message ?? err);
    return send(res, 503, { success: false, error: 'try_later', message: 'Sign-up is not working right now. Please try again shortly.' });
  }

  const c = await pool.connect();
  let tenantId;
  try {
    await c.query('BEGIN');
    const { rows: [t] } = await c.query(
      `INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $2, 'trial', 'trial') RETURNING id`,
      [slugFor(s.company), s.company]);
    tenantId = t.id;
    await c.query(
      `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id, invited_at)
       VALUES ($1, $2, $3, $4::text[], $5, now())`,
      [tenantId, s.email, s.name, TEAM_ROLES.owner, account.id]);
    await c.query(`INSERT INTO platform.signup (ip_hash, email, tenant_id, outcome) VALUES ($1, $2, $3, 'created')`,
      [ipHash, s.email, tenantId]);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    console.error('[signup] could not create the account:', err?.message ?? err);
    return send(res, 503, { success: false, error: 'try_later', message: 'Sign-up is not working right now. Please try again shortly.' });
  } finally { c.release(); }

  req.tenant = { id: tenantId };
  recordAudit({ req, action: 'auth.signup', resource: 'iam.tenant', resourceId: tenantId, payload: { plan: 'trial' } });

  // Someone who already has a password (an account closed earlier) can simply sign in.
  const ready = await kc.hasPassword(account.id).catch(() => false);
  if (!ready && !(await kc.sendSetupEmail(account.id))) {
    console.error('[signup] the setup email could not be sent for tenant', tenantId);
  }
  return ok(res, { message: SENT });
}
