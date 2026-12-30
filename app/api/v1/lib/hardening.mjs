// =============================================================================
// lib/hardening.mjs: what makes a public server different from a laptop.
// -----------------------------------------------------------------------------
// Pure rules, unit tested (tests/unit/boot-hardening.test.mjs). Nothing here connects.
//
//   isDevelopment(env)    NODE_ENV is exactly 'development'.
//   isProduction(env)     anything but 'development' or 'test', including unset and 'staging'.
//   startupProblems(env)  { errors, warnings }: the server refuses to start on any error.
//   corsOrigin(env)       the one origin allowed to read answers from another page.
//   securityHeaders(env)  headers set on every answer (API and pages).
//   cspMode(env)          'enforce' or 'report': how CSP_POLICY is sent (CSP_MODE; unset is
//                         enforce on a server, report in development and tests).
//   publicBody(code, body, env)  a 5xx answer without internal text, outside development.
//   clientIp(req, env)    the caller's address; X-Forwarded-For only with TRUST_PROXY=1.
//
// See docs/core/boot-hardening.md.
// =============================================================================

import { cardCheckConfigured, cardSecret } from '../billing/trial-card-rules.mjs';

// What a server that cannot run the trial card check loses (owner's decision, 2026-12-21).
const CARD_OFF = 'trials cannot check a card, so self sign-up is switched off (invited people, existing accounts and paid plans are unaffected; a trial already open cannot draw zones, run checks or use anything that asks an outside service)';

export const isDevelopment = (env = process.env) => env.NODE_ENV === 'development';
export const isProduction = (env = process.env) => env.NODE_ENV !== 'development' && env.NODE_ENV !== 'test';

// Settings that only make sense on a laptop or in tests. Outside development any of them
// set stops the server. The 1/0 switches (DEV_SWITCHES) count as set unless empty or '0';
// the others are lists or addresses, and any value at all changes what runs
// (FARM_FEATURES_ONLY= or =0 loads no features), so they must be absent.
export const DEV_ONLY = Object.freeze({
  ALLOW_DEV_LOGIN: 'demo sign-in without a password',
  SKIP_ACCESS_GATE: 'skips the pilot access gate (old QA scripts)',
  FARM_FEATURES_ONLY: 'loads only some features (tests)',
  FARM_FEATURES_EXTRA: 'loads features from other folders (tests)',
  SCAN_ADAPTERS: 'loads stand-in scan sources (tests)',
  WEBHOOKS_TEST_RECEIVER: 'lets webhooks reach a private address (tests)',
  EMAIL_RESEND_DISABLED: 'pretends to send email',
  // The sales demonstration portfolio (docs/core/demo-portfolio.md): demo accounts, the
  // loader and the staff "Switch demo plan" menu. This machine only.
  DEMO_PORTFOLIO: 'demonstration accounts of public reference farms',
  // Find my farm may ask OpenStreetMap's public server when no NOMINATIM_URL is set
  // (farm/geocoder.mjs). Production uses our own geocoder only (owner, 2026-12-28).
  NOMINATIM_PUBLIC_FALLBACK: "address lookups on OpenStreetMap's public server",
});

// Missing on a public server: the server starts, but this part does not work.
const WANTED_IN_PRODUCTION = Object.freeze({
  RESEND_API_KEY: 'no email is sent (alerts, reports, invitations)',
  EMAIL_FROM: 'emails go out from the default address',
  TURNSTILE_SECRET_KEY: 'self sign-up is switched off',
  TURNSTILE_SITE_KEY: 'the sign-up page cannot show the bot check',
  NWS_CONTACT: 'the weather service is not told how to reach us',
  RWR_LOCAL_KEK: 'stored outside-account keys cannot be opened',
  WEBHOOKS_SECRET_KEY: 'webhooks cannot keep their signing secrets',
  // A trial draws no zone, runs no scan and uses nothing that asks an outside service until
  // its card is checked (owner's decision 2), and the check needs Stripe. Without it self
  // sign-up is off (signupOn(), docs/core/card-gate.md).
  STRIPE_SECRET_KEY: `billing is switched off, and ${CARD_OFF}`,
});
// The card check's own secret is warned about by the check's rule (cardSecret: set and at
// least 32 characters), not by isSet: a short secret switches the check off just as surely.
const TRIAL_CARD_SECRET_WARNING = `TRIAL_CARD_SECRET is not set or shorter than 32 characters: ${CARD_OFF}`;
// A key and a secret, but a Stripe address the client refuses (cardCheckConfigured false).
const STRIPE_API_BASE_WARNING = `STRIPE_API_BASE is not an address Stripe can be reached at here: ${CARD_OFF}`;

const DEV_SWITCHES = new Set(['ALLOW_DEV_LOGIN', 'SKIP_ACCESS_GATE', 'EMAIL_RESEND_DISABLED', 'DEMO_PORTFOLIO', 'NOMINATIM_PUBLIC_FALLBACK']);

const isSet = (v) => v != null && String(v).trim() !== '' && String(v).trim() !== '0';
const devOnlyIsSet = (k, v) => (DEV_SWITCHES.has(k) ? isSet(v) : v !== undefined);
// One https origin and nothing else (no list, no path): what a browser compares against.
const oneHttpsOrigin = (v) => { try { const u = new URL(v); return u.protocol === 'https:' && u.origin === String(v).replace(/\/$/, ''); } catch { return false; } };
export const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const httpsUrl = (v) => /^https:\/\//i.test(String(v ?? ''));

/**
 * @param {Record<string,string|undefined>} env
 * @param {{ signInConfigured?: boolean }} [facts]  computed by the caller (iam/keycloak.mjs)
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function startupProblems(env = process.env, { signInConfigured = true } = {}) {
  const errors = [];
  const warnings = [];
  if (isDevelopment(env)) return { errors, warnings };

  if (!signInConfigured) errors.push('sign-in is not configured: set OIDC_ISSUER_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and APP_ORIGIN');
  if (!httpsUrl(env.APP_ORIGIN) || !httpsUrl(env.OIDC_ISSUER_URL)) errors.push('APP_ORIGIN and OIDC_ISSUER_URL must use https outside development');
  const dev = Object.keys(DEV_ONLY).filter((k) => devOnlyIsSet(k, env[k]));
  if (dev.length) errors.push(`development-only settings must be unset outside development (NODE_ENV=${env.NODE_ENV ?? ''}): ${dev.join(', ')}`);
  if (env.TRUST_PROXY != null && env.TRUST_PROXY !== '' && env.TRUST_PROXY !== '0' && env.TRUST_PROXY !== '1') {
    errors.push('TRUST_PROXY must be 0 or 1');
  }
  if (env.CSP_MODE != null && env.CSP_MODE !== '' && !CSP_MODES.includes(env.CSP_MODE)) {
    errors.push(`CSP_MODE must be report or enforce (it is ${String(env.CSP_MODE).slice(0, 20)})`);
  }

  // Test rules (sign-up without a bot check, CORS *, no HSTS) on what looks like a public server.
  if (env.NODE_ENV === 'test' && httpsUrl(env.APP_ORIGIN)) {
    warnings.push('NODE_ENV=test with an https APP_ORIGIN: test rules apply (no bot check on sign-up, CORS may be *, no HSTS); use NODE_ENV=production on a public server');
  }

  if (isProduction(env)) {
    const cors = String(env.CORS_ORIGIN ?? '').trim();
    if (cors.includes('*')) errors.push('CORS_ORIGIN must not be * in production: leave it unset to use APP_ORIGIN');
    else if (cors && !oneHttpsOrigin(cors)) errors.push('CORS_ORIGIN must be one https origin (no list, no path) in production, or unset to use APP_ORIGIN');
    if (env.TURNSTILE_VERIFY_URL !== undefined && !String(env.TURNSTILE_VERIFY_URL).startsWith('https://challenges.cloudflare.com/')) {
      errors.push('TURNSTILE_VERIFY_URL is for test stand-ins: leave it unset in production');
    }
    if (env.TRUST_PROXY === undefined || env.TRUST_PROXY === '') {
      warnings.push('TRUST_PROXY is not set: behind a proxy every visitor then shares its address, and the per-address limits (sign-up, contact) apply to everyone at once. Set 1 behind one proxy you control, 0 when there is none');
    }
    const vertical = env.RWR_VERTICAL || env.OPERATIONSOS_VERTICAL || 'farm';
    if (vertical !== 'farm') errors.push(`RWR_VERTICAL must be farm in production (it is ${vertical})`);
    for (const [k, why] of Object.entries(WANTED_IN_PRODUCTION)) if (!isSet(env[k])) warnings.push(`${k} is not set: ${why}`);
    // The EOX tile cache's folder (docs/core/eox-tile-cache.md). Its default lies inside the
    // code, which the app may not write to, so the cache would stay off if it is switched on.
    if (!isSet(env.EOX_TILE_CACHE_DIR)) warnings.push('EOX_TILE_CACHE_DIR is not set: if the EOX tile cache is switched on it has no lasting folder it can write to, so it stays off and maps keep loading EOX directly (deploy/compose.yml mounts the eox_tiles volume)');
    if (!cardSecret(env)) warnings.push(TRIAL_CARD_SECRET_WARNING);
    else if (isSet(env.STRIPE_SECRET_KEY) && !cardCheckConfigured(env)) warnings.push(STRIPE_API_BASE_WARNING);
  }
  return { errors, warnings };
}

// The origin of APP_ORIGIN (or of CORS_ORIGIN when set). '*' only in development or tests,
// and only when neither is set. Outside development '*' is refused at start (above); if it
// gets here anyway nothing is allowed.
export function corsOrigin(env = process.env) {
  const pick = (v) => { try { return new URL(String(v).trim()).origin; } catch { return null; } };
  const own = String(env.CORS_ORIGIN ?? '').trim();
  if (own === '*') return isProduction(env) ? (pick(env.APP_ORIGIN) ?? '') : '*';
  return (own && pick(own)) || pick(env.APP_ORIGIN ?? '') || (isProduction(env) ? '' : '*');
}

// The Content Security Policy of the pages. Checked in a browser on every page on 2026-12-29
// (docs/core/boot-hardening.md, "Browser check"): no violations, in development and in the
// production build. How it is sent is CSP_MODE's choice (cspMode below): enforced on a
// server unless CSP_MODE=report (owner's decision, 2026-12-29), report-only in development. On a server the pages come from the proxy, which
// sends this same text (deploy/Caddyfile; tests/unit/hosting-files.test.mjs compares them);
// this process sends it on its own answers.
// No 'unsafe-eval' and no blob: scripts: the build takes both out of Cesium
// (scripts/vite/cesium-csp.mjs). 'unsafe-inline': the pages' own inline scripts.
// unpkg.com is only the three-globe textures (pictures), so it is in img-src, not script-src.
// Street maps come from OpenFreeMap (styles, tiles, fonts, sprites: one host); CARTO and the
// OpenStreetMap a/b/c tile names are gone. tile.openstreetmap.org stays only for the HD 3D
// "streets" option (Cesium takes raster tiles only; docs/core/map-tile-terms.md). Map label
// glyphs come from OpenFreeMap too (not demotiles.maplibre.org or fonts.openmaptiles.org).
// Road directions and road lines go through our API (lib/osm-services.mjs), so the public
// OSRM and Overpass servers are not listed. s3.amazonaws.com: the staff map's terrain tiles.
export const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: blob: https://tiles.maps.eox.at https://basemap.nationalmap.gov https://tiles.openfreemap.org https://tile.openstreetmap.org https://s3.amazonaws.com https://unpkg.com",
  "connect-src 'self' https://tiles.maps.eox.at https://basemap.nationalmap.gov https://tiles.openfreemap.org https://tile.openstreetmap.org https://s3.amazonaws.com https://challenges.cloudflare.com https://graph.mapillary.com",
  "worker-src 'self' blob:",
  "frame-src https://challenges.cloudflare.com https://www.mapillary.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

// CSP_MODE: how the policy is sent. 'enforce': as Content-Security-Policy, so the browser
// blocks what it does not allow. 'report': as Content-Security-Policy-Report-Only, so a
// browser only reports it, plus an enforced frame-ancestors 'none'. Unset or empty: enforce
// on a server (isProduction; the owner decided on 2026-12-29 to launch enforced), report in
// development and tests. Any other word stops the server outside development
// (startupProblems); in development it means report. CSP_MODE=report on a server is the
// way back if a page breaks.
export const CSP_MODES = Object.freeze(['report', 'enforce']);
export const cspMode = (env = process.env) => {
  if (env.CSP_MODE === 'enforce') return 'enforce';
  if (env.CSP_MODE == null || env.CSP_MODE === '') return isProduction(env) ? 'enforce' : 'report';
  return 'report';
};

export function securityHeaders(env = process.env) {
  const h = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'x-frame-options': 'DENY',
    // report: enforced only about framing (it cannot break maps or fonts), the full policy
    // reported. enforce: the full policy enforced (it includes frame-ancestors 'none').
    ...(cspMode(env) === 'enforce'
      ? { 'content-security-policy': CSP_POLICY }
      : { 'content-security-policy': "frame-ancestors 'none'", 'content-security-policy-report-only': CSP_POLICY }),
    'permissions-policy': 'camera=(), microphone=(), payment=(), usb=(), geolocation=(self)',
  };
  // Browsers remember this, so only where https is certain. No includeSubDomains: we do
  // not know every name under the domain.
  if (isProduction(env) && httpsUrl(env.APP_ORIGIN)) h['strict-transport-security'] = 'max-age=15552000';
  return h;
}

// A 5xx answer outside development keeps its error code and loses internal text: `detail`
// (and whatever other keys are named; /api/v1 keeps `message`, which is written for people).
// → { body, withheld } where withheld is what was taken out, for the log.
export function publicBody(code, body, env = process.env, keys = ['detail']) {
  if (code < 500 || isDevelopment(env) || !body || typeof body !== 'object' || Array.isArray(body)) return { body, withheld: null };
  const withheld = {};
  const out = { ...body };
  for (const k of keys) if (Object.hasOwn(out, k)) { withheld[k] = out[k]; delete out[k]; }
  return { body: out, withheld: Object.keys(withheld).length ? withheld : null };
}

// With TRUST_PROXY=1 exactly one proxy we control sits in front and appends the address it
// saw, so the last entry is the one to believe; anything before it the caller could write.
export function clientIp(req, env = process.env) {
  if (env.TRUST_PROXY === '1') {
    const raw = req?.headers?.['x-forwarded-for'];
    const last = String(Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim()).filter(Boolean).at(-1);
    if (last) return last.slice(0, 64);
  }
  return req?.socket?.remoteAddress ?? null;
}
