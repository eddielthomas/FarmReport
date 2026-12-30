// =============================================================================
// /api/v1/contact — public contact form submissions.
// -----------------------------------------------------------------------------
// Public (no auth required) endpoint. Validates input, applies a DB-backed
// per-IP rate limit, persists to public.contact_submission, opts the user
// into newsletter (double-opt-in) if requested, and fires confirmation +
// internal notification emails via Resend.
//
// ---- Required env vars ------------------------------------------------------
//   TURNSTILE_SECRET_KEY  Cloudflare Turnstile secret for CAPTCHA verify. If
//                         unset, the captcha is skipped only when
//                         NODE_ENV=development; anywhere else the form is
//                         refused (503 captcha_unavailable) until it is set.
//   TURNSTILE_VERIFY_URL  Optional. Where tokens are checked; defaults to
//                         Cloudflare's siteverify. Tests point it at a stand-in.
//   TURNSTILE_SITE_KEY    The public key the page draws the bot check with. The
//                         page asks GET /api/v1/contact/config for it.
//   TRUST_PROXY           1 only behind a proxy we control: the hourly limit then
//                         counts the address that proxy saw (lib/hardening.mjs).
//   RESEND_API_KEY        Required to actually send mail (notify.mjs).
//   EMAIL_FROM            Sender, e.g. "Report.Farm <noreply@report.farm>".
//   EMAIL_INTERNAL_TO     Comma-separated internal recipients for the
//                         notice of each new request.
//   PUBLIC_BASE_URL       Used to build newsletter-confirm links.
//
// ---- Error code → HTTP status map ------------------------------------------
//   first_name_required    400
//   last_name_required     400
//   email_invalid          400
//   email_disposable       400
//   company_required       400
//   industry_required      400
//   industry_invalid       400
//   mission_line_required  400
//   mission_line_invalid   400
//   message_too_short      400
//   message_too_long       400
//   consent_required       400
//   phone_invalid, country_invalid, timeline_invalid, how_heard_invalid  400
//   <field>_invalid        400   (a field that is not text, e.g. a list or an object)
//   body_invalid           400   (the body is not a JSON object)
//   captcha_failed         400
//   captcha_unavailable    503   (no TURNSTILE_SECRET_KEY outside development)
//   rate_limited           429   (+ retry-after header)
//   internal_error         500
//
// ---- Lead-promotion workflow ------------------------------------------------
// Submissions land here as public.contact_submission rows with status='new'.
// A platform admin reviews them via /api/v1/contact/admin/list, then either:
//   * marks spam (POST /admin/:id/spam)                — status='spam'
//   * promotes to a tenant lead (POST /admin/:id/promote {tenant_id})
//     which inserts a sales.lead row and back-fills the contact submission
//     with promoted_lead_id, promoted_tenant_id, promoted_at.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { q } from './db/pool.mjs';
import { ok, created, badReq, readBody, send } from './http.mjs';
import { notifyContact, notifyNewsletterConfirm } from './email/notify.mjs';
import { clientIp as sharedClientIp } from './lib/hardening.mjs';

// ---- the two farm choices on the form --------------------------------------
// Codes are stored; labels are what people read (emails, admin). The form used to
// send codes from another product (a row-crop farm arrived as 'water'); those are
// still accepted and stored under the farm code they stood for on the form.
export const OPERATION_TYPES = Object.freeze({
  row_crops:        'Row crops',
  orchard_vineyard: 'Orchard or vineyard',
  livestock_mixed:  'Livestock or mixed',
  buyer:            'Agribusiness or buyer',
  ag_insurance:     'Crop insurance',
  ag_lending:       'Farm lending or finance',
  other:            'Other',
});
export const INTERESTS = Object.freeze({
  crop_health:  'Crop health',
  field_change: 'Change alerts',
  yield_risk:   'Yield and risk',
  farm_map:     'Farm map',
  integration:  'Connecting your own systems',
  reports:      'Reports and alerts',
});
const OLD_OPERATION_TYPES = Object.freeze({
  water: 'row_crops', oil_gas: 'orchard_vineyard', power: 'livestock_mixed', defense: 'buyer',
  insurance: 'ag_insurance', asset_finance: 'ag_lending',
});
const OLD_INTERESTS = Object.freeze({
  leak_loss: 'crop_health', asset_recovery: 'field_change', infra_risk: 'yield_risk',
  physical_ai: 'farm_map', ops: 'reports',
});
const CHOICES = { industry: [OPERATION_TYPES, OLD_OPERATION_TYPES], mission_line: [INTERESTS, OLD_INTERESTS] };

// The farm code for an answer (new or old), or null when it is not one of ours.
export function farmCode(field, value) {
  if (!Object.hasOwn(CHOICES, field) || typeof value !== 'string') return null;
  const [codes, old] = CHOICES[field];
  const v = value.trim().toLowerCase();
  if (Object.hasOwn(codes, v)) return v;
  if (Object.hasOwn(old, v)) return old[v];
  return null;
}

// What a person reads for a stored code. Unknown codes are shown as they are.
export function choiceLabel(field, value) {
  const code = farmCode(field, value);
  if (!code) return value ? String(value) : 'Not given';
  return CHOICES[field][0][code];
}

const VALID_TIMELINE = new Set(['within_30','1_3_mo','3_6_mo','exploring']);
const VALID_HEARD    = new Set(['google','referral','conference','linkedin','other']);

// Stricter email check than the previous regex.
const EMAIL_RE = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;

// Loose E.164-ish phone check.
const PHONE_RE = /^[+]?[0-9\s\-().]{6,30}$/;

// Built-in disposable-domain blocklist. Intentionally short — production should
// swap in a real list (e.g. disposable-email-domains npm). Substring match
// against the domain so subdomains like inbox.mailinator.com get caught.
const DISPOSABLE_DOMAINS = [
  'mailinator', 'guerrillamail', '10minutemail', 'tempmail',
  'throwaway',  'yopmail',
];

// Rate-limit window (mirrored in the SQL function args below).
const RATE_WINDOW_SECONDS = 3600; // 1 h
const RATE_MAX            = 5;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function isDisposable(email) {
  const at = email.lastIndexOf('@');
  if (at < 0) return false;
  const domain = email.slice(at + 1).toLowerCase();
  return DISPOSABLE_DOMAINS.some((d) => domain.includes(d));
}

// The visitor's address, for the hourly limit and for Cloudflare: the shared rule
// (lib/hardening.mjs, which reads x-forwarded-for only with TRUST_PROXY=1, and then
// the entry our own proxy added), kept only when it is a real address, because the
// rate limit and the saved row store it as one.
// A proxy may write the address with a port ('198.51.100.7:4567') or in brackets
// ('[2001:db8::1]', '[2001:db8::1]:443'); those are the same visitor, so the port and
// brackets are taken off before the check. Anything else that is not an address
// falls back to the socket, as before.
export function bareIp(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  if (isIP(v)) return v;
  const bracketed = v.match(/^\[([^\]]+)\](?::\d{1,5})?$/);
  if (bracketed && isIP(bracketed[1]) === 6) return bracketed[1];
  const withPort = v.match(/^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/);
  if (withPort && isIP(withPort[1]) === 4) return withPort[1];
  return null;
}

export function clientIp(req, env = process.env) {
  const ip = bareIp(sharedClientIp(req, env));
  if (ip) return ip;
  const sock = req?.socket?.remoteAddress;
  return sock && isIP(sock) ? sock : null;
}

// What the contact page needs before it can draw the bot check. The site key is
// public (Cloudflare shows it in every page that uses it); the secret never leaves.
export function publicConfig(env = process.env) {
  return { bot_check_key: env.TURNSTILE_SITE_KEY || null };
}
export const config = (_req, res) => ok(res, publicConfig());

// ---------------------------------------------------------------------------
// Text fields. Each is a string or absent: a list, an object or a number is
// refused with 400 <field>_invalid (docs/14, Inputs). Control characters are
// taken out, so a name cannot split an email subject or a log line.
// ---------------------------------------------------------------------------
const TEXT_FIELDS = ['first_name', 'last_name', 'email', 'company', 'industry', 'mission_line', 'message',
  'source', 'phone', 'role', 'country', 'timeline', 'how_heard', 'turnstile_token', 'cf-turnstile-response'];
const CONTROL       = /[\u0000-\u001f\u007f]/g;                         // everything, for one-line fields
const CONTROL_SOME  = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;  // keeps tab and line breaks, for the message

export function badTextField(body) {
  for (const name of TEXT_FIELDS) {
    const v = body[name];
    if (v !== undefined && v !== null && typeof v !== 'string') return `${name.replace(/-/g, '_')}_invalid`;
  }
  return null;
}
const line = (v) => (typeof v === 'string' ? v : '').replace(CONTROL, ' ');
const lines = (v) => (typeof v === 'string' ? v : '').replace(CONTROL_SOME, '');

// ---------------------------------------------------------------------------
// Cloudflare Turnstile verification
// ---------------------------------------------------------------------------
// 'verify' with a secret; without one, 'skip' only in development and 'refuse'
// everywhere else, so a missing setting can never open the form to bots.
export function captchaPlan(env = process.env) {
  if (env.TURNSTILE_SECRET_KEY) return 'verify';
  return env.NODE_ENV === 'development' ? 'skip' : 'refuse';
}

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

async function verifyTurnstile(token, ip, env = process.env) {
  const plan = captchaPlan(env);
  if (plan === 'skip') {
    console.warn('[contact] TURNSTILE_SECRET_KEY not set — skipping captcha (development only)');
    return { ok: true, skipped: true };
  }
  if (plan === 'refuse') return { ok: false, unavailable: true, reason: 'secret_not_set' };
  // Cloudflare's tokens are at most 2048 characters.
  if (!token || token.length > 2048) return { ok: false, reason: 'missing_token' };

  try {
    const form = new URLSearchParams();
    form.set('secret', env.TURNSTILE_SECRET_KEY);
    form.set('response', token);
    if (ip) form.set('remoteip', ip);

    const r = await fetch(env.TURNSTILE_VERIFY_URL || SITEVERIFY, {
      method:  'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body:    form.toString(),
      signal:  AbortSignal.timeout(10_000),
    });
    if (!r.ok) return { ok: false, reason: `http_${r.status}` };
    const j = await r.json().catch(() => null);
    if (!j) return { ok: false, reason: 'invalid_json' };
    // Only a JSON true passes: a string "false", or any other value, fails.
    return { ok: j.success === true, codes: Array.isArray(j['error-codes']) ? j['error-codes'] : [] };
  } catch (err) {
    console.error('[contact] turnstile verify failed', err);
    return { ok: false, reason: 'verify_threw', error: String(err?.message ?? err) };
  }
}

// ---------------------------------------------------------------------------
// DB-backed rate limit (replaces the in-memory Map of the prior impl).
// ---------------------------------------------------------------------------
async function rateLimited(ip) {
  if (!ip) return false;
  try {
    const { rows } = await q(
      `SELECT public.contact_rate_check($1::inet, $2::int, $3::int) AS allowed`,
      [ip, RATE_WINDOW_SECONDS, RATE_MAX],
    );
    return rows[0]?.allowed === false;
  } catch (err) {
    // If the rate-limit function is missing (e.g. migration not applied yet)
    // we fail open rather than blocking legitimate users.
    console.error('[contact] rate_check failed', err?.message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// POST /api/v1/contact
// ---------------------------------------------------------------------------
export async function submit(req, res) {
  const body = (await readBody(req)) ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) return badReq(res, 'body_invalid');
  const ip   = clientIp(req);
  const ua   = line(req.headers['user-agent']).slice(0, 400) || null;

  // ---- Honeypot — answer quietly, file as spam, within the hourly limit ----
  // The trap skips the captcha, so it shares the hourly limit per address: over
  // it, nothing is saved (the answer is the same, so a bot learns nothing).
  if (body.website) {
    if (await rateLimited(ip)) return ok(res, { id: 'silent', ok: true });
    const text = (v, dflt) => line(v) || dflt;
    try {
      const id = randomUUID();
      await q(
        `INSERT INTO public.contact_submission
           (id, first_name, last_name, email, company, message,
            source, ip, user_agent, status, spam_score, consent_privacy)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'spam',100,false)`,
        [
          id,
          text(body.first_name, 'honeypot').slice(0, 60),
          text(body.last_name, 'honeypot').slice(0, 60),
          text(body.email, 'spam@honeypot.invalid').slice(0, 254).toLowerCase(),
          text(body.company, 'honeypot').slice(0, 120),
          (lines(body.message) || '(honeypot)').slice(0, 4000),
          text(body.source, 'honeypot').slice(0, 60),
          ip,
          ua,
        ],
      );
    } catch (err) {
      // Honeypot persistence failure should NEVER reveal anything to the bot.
      console.warn('[contact] honeypot persist failed', err?.message);
    }
    return ok(res, { id: 'silent', ok: true });
  }

  // ---- normalise + validate inputs -----------------------------------------
  const notText = badTextField(body);
  if (notText) return badReq(res, notText);
  const firstName = line(body.first_name).trim().slice(0, 60);
  const lastName  = line(body.last_name).trim().slice(0, 60);
  const email     = line(body.email).trim().toLowerCase().slice(0, 254);
  const company   = line(body.company).trim().slice(0, 120);
  const industryIn = line(body.industry).trim().toLowerCase().slice(0, 40);
  const missionIn  = line(body.mission_line).trim().toLowerCase().slice(0, 40);
  const industry  = farmCode('industry', industryIn);
  const mission   = farmCode('mission_line', missionIn);
  const message   = lines(body.message).trim().slice(0, 4001); // +1 so we can detect overflow
  const newsletter = !!body.newsletter;
  const source    = (line(body.source) || 'contact_page').slice(0, 60);

  // new fields
  const phone     = line(body.phone).trim().slice(0, 30) || null;
  const role      = line(body.role).trim().slice(0, 120) || null;
  let   country   = line(body.country).trim().toUpperCase().slice(0, 2) || null;
  const timeline  = line(body.timeline).trim().toLowerCase() || null;
  const ndaReq    = !!body.nda_required;
  const howHeard  = line(body.how_heard).trim().toLowerCase() || null;
  const consent   = body.consent_privacy === true || body.consent_privacy === 'true' || body.consent_privacy === 'on';
  const captchaTk = (typeof body.turnstile_token === 'string' && body.turnstile_token)
    || (typeof body['cf-turnstile-response'] === 'string' ? body['cf-turnstile-response'] : '');

  // ---- required-field gates ------------------------------------------------
  if (!firstName)                                  return badReq(res, 'first_name_required');
  if (!lastName)                                   return badReq(res, 'last_name_required');
  if (!EMAIL_RE.test(email))                       return badReq(res, 'email_invalid');
  if (isDisposable(email))                         return badReq(res, 'email_disposable');
  if (!company || company.length < 2)              return badReq(res, 'company_required');
  if (!industryIn)                                 return badReq(res, 'industry_required');
  if (!industry)                                   return badReq(res, 'industry_invalid');
  if (!missionIn)                                  return badReq(res, 'mission_line_required');
  if (!mission)                                    return badReq(res, 'mission_line_invalid');
  if (message.length < 20)                         return badReq(res, 'message_too_short');
  if (message.length > 4000)                       return badReq(res, 'message_too_long');
  if (!consent)                                    return badReq(res, 'consent_required');

  // ---- optional-field validation ------------------------------------------
  if (phone && !PHONE_RE.test(phone))                       return badReq(res, 'phone_invalid');
  if (country && !/^[A-Z]{2}$/.test(country))               return badReq(res, 'country_invalid');
  if (timeline && !VALID_TIMELINE.has(timeline))            return badReq(res, 'timeline_invalid');
  if (howHeard && !VALID_HEARD.has(howHeard))               return badReq(res, 'how_heard_invalid');

  // ---- captcha setting -----------------------------------------------------
  if (captchaPlan() === 'refuse') {
    console.error('[contact] TURNSTILE_SECRET_KEY is not set: the contact form is refused until it is');
    return send(res, 503, { success: false, error: 'captcha_unavailable' });
  }

  // ---- rate limit ----------------------------------------------------------
  // Counted before Cloudflare is asked, so failed captchas count too and nobody
  // can make us call siteverify without limit.
  if (await rateLimited(ip)) {
    res.setHeader('retry-after', String(RATE_WINDOW_SECONDS));
    return send(res, 429, {
      success: false,
      error:   'rate_limited',
      retry_after: RATE_WINDOW_SECONDS,
      detail:  'Too many submissions from this IP. Please email ops@report.farm directly.',
    });
  }

  // ---- captcha -------------------------------------------------------------
  const cap = await verifyTurnstile(captchaTk, ip);
  if (cap.unavailable) {
    console.error('[contact] TURNSTILE_SECRET_KEY is not set: the contact form is refused until it is');
    return send(res, 503, { success: false, error: 'captcha_unavailable' });
  }
  if (!cap.ok) {
    console.warn('[contact] captcha_failed', JSON.stringify({ reason: cap.reason, codes: cap.codes }));
    return badReq(res, 'captcha_failed');
  }

  // ---- persist -------------------------------------------------------------
  const id = randomUUID();
  try {
    await q(
      `INSERT INTO public.contact_submission
         (id, first_name, last_name, email, company, industry, mission_line, message,
          newsletter, source, ip, user_agent,
          phone, role, country, timeline, nda_required, how_heard,
          consent_privacy, consent_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,
               $9,$10,$11,$12,
               $13,$14,$15,$16,$17,$18,
               $19, now())`,
      [
        id, firstName, lastName, email, company, industry, mission, message,
        newsletter, source, ip, ua,
        phone, role, country, timeline, ndaReq, howHeard,
        true, // consent_privacy — gated above
      ],
    );
  } catch (err) {
    console.error('[contact] insert failed', err);
    return send(res, 500, { success: false, error: 'internal_error' });
  }

  // ---- newsletter (double-opt-in) -----------------------------------------
  if (newsletter) {
    try {
      const token = randomUUID();
      await q(
        `INSERT INTO public.newsletter_subscriber (email, first_name, confirm_token, source)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (email) DO UPDATE
           SET first_name = EXCLUDED.first_name,
               confirm_token = EXCLUDED.confirm_token`,
        [email, firstName, token, source],
      );
      const base = process.env.PUBLIC_BASE_URL ?? 'https://report.farm';
      notifyNewsletterConfirm({
        email,
        first_name:  firstName,
        confirmUrl: `${base}/api/v1/contact/newsletter/confirm?token=${token}`,
      }).catch((e) => console.error('[contact] newsletter notify failed', e));
    } catch (err) {
      console.error('[contact] newsletter subscribe failed', err?.message);
    }
  }

  // ---- email notifications (fire-and-forget) ------------------------------
  // The emails carry the readable labels; the row above keeps the codes.
  notifyContact({
    submission: {
      first_name:   firstName,
      last_name:    lastName,
      email,
      company,
      industry:     choiceLabel('industry', industry),
      mission_line: choiceLabel('mission_line', mission),
      message,
      newsletter,
      // extra context fields rendered if the internal template supports them
      phone,
      role,
      country,
      timeline,
      nda_required: ndaReq,
      how_heard:    howHeard,
    },
    ip,
    user_agent: ua,
  }).catch((e) => console.error('[contact] notify failed', e));

  return created(res, { id, ok: true });
}

// ---------------------------------------------------------------------------
// GET /api/v1/contact/newsletter/confirm?token=…  — double-opt-in landing
// ---------------------------------------------------------------------------
export async function confirmNewsletter(req, res) {
  const url = new URL(req.url, 'http://x');
  const token = url.searchParams.get('token');
  if (!token) return badReq(res, 'token_required');
  const { rows } = await q(
    `UPDATE public.newsletter_subscriber
        SET confirmed_at  = COALESCE(confirmed_at, now()),
            confirm_token = NULL
      WHERE confirm_token = $1
      RETURNING email`,
    [token],
  );
  if (rows.length === 0) {
    res.statusCode = 200;
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(htmlPage('Subscription link expired or invalid', 'Try subscribing again from the contact form.'));
    return;
  }
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(htmlPage('Subscription confirmed', `Thanks — ${rows[0].email} is now on the list. To leave the newsletter, write to [privacy contact email].`));
}

function htmlPage(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} — Report.Farm</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;padding:0;background:#04060e;color:#e4eaf4;font-family:Inter,system-ui,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center}
.card{max-width:480px;padding:36px;background:rgba(8,16,32,0.85);border:1px solid rgba(60,140,255,0.25);border-radius:14px;text-align:center}
h1{font-size:22px;margin:0 0 12px;color:#fff}p{color:#8094b4;line-height:1.6;font-size:14px;margin:0 0 18px}
a{display:inline-block;padding:10px 22px;background:linear-gradient(120deg,#4ea8ff,#00d4ff);color:#04060e;text-decoration:none;border-radius:8px;font-weight:700;font-size:13px}
</style></head><body><div class="card"><h1>${title}</h1><p>${body}</p><a href="/">Back to home</a></div></body></html>`;
}
