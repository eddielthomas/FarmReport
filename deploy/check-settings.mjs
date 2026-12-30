#!/usr/bin/env node
// =============================================================================
// Checks the production settings file (deploy/.env) before a deploy.
//
//   node deploy/check-settings.mjs deploy/.env
//
// Prints what is wrong and what is missing, never a value. Exit 1 when anything
// must be fixed before the stack can start safely; warnings alone exit 0.
// The rules are pure (checkSettings) so they are unit tested:
// app/tests/unit/hosting-files.test.mjs. What each setting is for: docs/15_DEPLOYMENT.md.
// =============================================================================

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Every setting deploy/compose.yml reads from deploy/.env.
export const REQUIRED = [
  'REPORT_FARM_VERSION', 'APP_DOMAIN', 'AUTH_DOMAIN', 'ACME_EMAIL',
  'POSTGRES_SUPERUSER_PASSWORD', 'FARM_OWNER_PASSWORD', 'FARM_API_PASSWORD', 'KEYCLOAK_DB_PASSWORD',
  'KEYCLOAK_ADMIN_PASSWORD', 'OIDC_CLIENT_SECRET',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_FROM',
  'JWT_SECRET', 'RWR_LOCAL_KEK',
  'RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_REPLY_TO', 'EMAIL_INTERNAL_TO',
];
export const OPTIONAL = [
  'SMTP_AUTH', 'SMTP_USER', 'SMTP_PASSWORD', 'SMTP_STARTTLS',
  'TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY', 'SELF_SIGNUP', 'NWS_CONTACT', 'WEBHOOKS_SECRET_KEY', 'ANTHROPIC_API_KEY',
  'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET',
  'ALPHAGEO_GATEWAY_ORIGIN', 'ALPHAGEO_HARVEST_TOKEN',
  'TRIAL_CARD_SECRET', 'HEALTH_TOKEN',
  'MINIO_ENDPOINT', 'MINIO_PORT', 'MINIO_SSL', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY', 'MINIO_FIELD_BUCKET',
  'NOMINATIM_URL', 'NOMINATIM_PBF_URL', 'NOMINATIM_REPLICATION_URL', 'NOMINATIM_DB_PASSWORD', 'NOMINATIM_US_EXTRAS',
  'NOMINATIM_SHM_SIZE', 'NOMINATIM_MEMORY_LIMIT',
  'EOX_TILE_CACHE_MAX_MB', 'EOX_TILE_FETCH_PER_SEC', 'EOX_TILE_FETCH_CONCURRENCY',
  'CSP_MODE',
];

// The secrets that must each be different and hard to guess.
const PASSWORDS = ['POSTGRES_SUPERUSER_PASSWORD', 'FARM_OWNER_PASSWORD', 'FARM_API_PASSWORD',
  'KEYCLOAK_DB_PASSWORD', 'KEYCLOAK_ADMIN_PASSWORD', 'OIDC_CLIENT_SECRET', 'JWT_SECRET', 'NOMINATIM_DB_PASSWORD'];
// Also compared with the ones above: no secret may be reused for another.
const KEYS = ['WEBHOOKS_SECRET_KEY', 'RWR_LOCAL_KEK', 'TRIAL_CARD_SECRET', 'HEALTH_TOKEN', 'MINIO_SECRET_KEY'];
// A secret made by a generator has many different characters; 'aaaa…' or 'abab…' does not.
const MIN_DISTINCT = 8;
// Values that are written in this repository for development. Never in production.
const KNOWN = new Set(['farm', 'farm-dev-secret', 'farm-dev-admin', 'farm-admin-secret', 'changeme', 'change-me',
  'password', 'secret', 'admin', 'integration-test-secret', 'dev-only-not-for-prod',
  // The Nominatim image's published default database password.
  'qaiacxo6wmr3']);
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const PLACEHOLDER = /(^|\.)(example\.(com|org|net)|localhost|local|test|invalid)$/;
const EMAIL = /^[^\s@<>]+@[a-z0-9.-]+\.[a-z]{2,63}$/i;
// "Name <a@b.c>" or a bare address.
const SENDER = /^(?:[^<>]{1,100}<[^\s@<>]+@[a-z0-9.-]+\.[a-z]{2,63}>|[^\s@<>]+@[a-z0-9.-]+\.[a-z]{2,63})$/i;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// A Docker service name on a network of this machine, such as minio (compose.gateway-host.yml).
const SERVICE = /^[a-z0-9](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const RESEND_SMTP = 'smtp.resend.com';

const given = (env, k) => typeof env[k] === 'string' && env[k].trim() !== '';

// → { problems: [...], warnings: [...] }, each a sentence that names the setting, never its value.
export function checkSettings(env) {
  const problems = []; const warnings = [];
  const bad = (m) => problems.push(m); const warn = (m) => warnings.push(m);

  for (const k of REQUIRED) if (!given(env, k)) bad(`${k} is not set.`);
  for (const k of Object.keys(env)) {
    if (!REQUIRED.includes(k) && !OPTIONAL.includes(k)) warn(`${k} is not a setting the stack reads (misspelt?).`);
    if (/[\r\n]/.test(env[k] ?? '')) bad(`${k} contains a line break.`);
  }

  if (given(env, 'REPORT_FARM_VERSION') && !VERSION.test(env.REPORT_FARM_VERSION)) {
    bad('REPORT_FARM_VERSION may only hold letters, digits, dots, dashes and underscores (it names the image).');
  }
  for (const k of ['APP_DOMAIN', 'AUTH_DOMAIN']) {
    if (!given(env, k)) continue;
    const v = env[k].trim();
    if (!HOST.test(v)) bad(`${k} must be a plain lower-case host name such as app.report.farm (no https://, no path, no port).`);
    else if (PLACEHOLDER.test(v)) bad(`${k} is still a placeholder or local name.`);
  }
  if (given(env, 'APP_DOMAIN') && given(env, 'AUTH_DOMAIN') && env.APP_DOMAIN.trim() === env.AUTH_DOMAIN.trim()) {
    bad('APP_DOMAIN and AUTH_DOMAIN must be different host names: sign-in runs on its own.');
  }

  const seen = new Map();
  for (const k of [...PASSWORDS, ...KEYS]) {
    if (!given(env, k)) continue;
    const v = env[k];
    if (PASSWORDS.includes(k)) {
      if (KNOWN.has(v.trim().toLowerCase())) bad(`${k} is a development value from this repository.`);
      else if (v.length < (k === 'JWT_SECRET' ? 32 : 16)) bad(`${k} is too short (at least ${k === 'JWT_SECRET' ? 32 : 16} characters).`);
    }
    if (k !== 'RWR_LOCAL_KEK' && new Set(v).size < MIN_DISTINCT) bad(`${k} repeats too few characters to be hard to guess: make it with openssl rand -base64 33.`);
    if (seen.has(v)) bad(`${k} is the same as ${seen.get(v)}: use a different secret for each.`);
    else seen.set(v, k);
  }
  // psql passes the database passwords as quoted values; a backslash would be read differently.
  for (const k of ['FARM_OWNER_PASSWORD', 'FARM_API_PASSWORD', 'KEYCLOAK_DB_PASSWORD']) {
    if (given(env, k) && /\\/.test(env[k])) bad(`${k} must not contain a backslash.`);
  }

  if (given(env, 'RWR_LOCAL_KEK')) {
    const raw = env.RWR_LOCAL_KEK.trim();
    const bytes = Buffer.from(raw, 'base64');
    const ok = /^[A-Za-z0-9+/]+={0,2}$/.test(raw) && bytes.length === 32;
    if (!ok) bad('RWR_LOCAL_KEK must be 32 random bytes written in base64 (openssl rand -base64 32).');
    else if (new Set(bytes).size < MIN_DISTINCT) bad('RWR_LOCAL_KEK is not random (it repeats a few byte values): make it with openssl rand -base64 32.');
  }

  if (given(env, 'SMTP_PORT') && !(/^\d{2,5}$/.test(env.SMTP_PORT) && Number(env.SMTP_PORT) <= 65535)) bad('SMTP_PORT must be a port number.');
  if (given(env, 'SMTP_FROM') && !EMAIL.test(env.SMTP_FROM.trim())) bad('SMTP_FROM must be an email address.');
  for (const k of ['SMTP_AUTH', 'SMTP_STARTTLS']) {
    if (given(env, k) && !/^(true|false)$/.test(env[k])) bad(`${k} must be true or false.`);
  }
  if (env.SMTP_AUTH === 'true' && !(given(env, 'SMTP_USER') && given(env, 'SMTP_PASSWORD'))) bad('SMTP_AUTH is true but SMTP_USER or SMTP_PASSWORD is not set.');
  // Resend's SMTP for Keycloak (owner decision 2026-12-29; docs/15_DEPLOYMENT.md, "Email").
  if (given(env, 'SMTP_HOST') && env.SMTP_HOST.trim().toLowerCase() === RESEND_SMTP) {
    if (env.SMTP_AUTH !== 'true') bad('SMTP_HOST is Resend: SMTP_AUTH must be true.');
    if (given(env, 'SMTP_USER') && env.SMTP_USER.trim() !== 'resend') bad('SMTP_HOST is Resend: SMTP_USER must be the word resend.');
    if (given(env, 'SMTP_PASSWORD') && !/^re_\S+$/.test(env.SMTP_PASSWORD.trim())) bad('SMTP_HOST is Resend: SMTP_PASSWORD must be a Resend API key (it starts with re_).');
    if (given(env, 'SMTP_PORT') && env.SMTP_PORT !== '587') bad('SMTP_HOST is Resend: use SMTP_PORT=587 with SMTP_STARTTLS=true (465 needs TLS from the first byte, which the realm does not switch on).');
    if (env.SMTP_STARTTLS !== 'true') bad('SMTP_HOST is Resend: SMTP_STARTTLS must be true.');
  }
  if (given(env, 'RESEND_API_KEY') && !/^re_\S+$/.test(env.RESEND_API_KEY.trim())) warn('RESEND_API_KEY does not start with re_: is it a Resend API key?');

  if (given(env, 'EMAIL_FROM') && !SENDER.test(env.EMAIL_FROM.trim())) bad('EMAIL_FROM must be an address, or a name followed by <address>.');
  for (const k of ['EMAIL_REPLY_TO', 'EMAIL_INTERNAL_TO']) {
    if (given(env, k) && !EMAIL.test(env[k].trim())) bad(`${k} must be an email address.`);
  }

  if (given(env, 'TURNSTILE_SITE_KEY') !== given(env, 'TURNSTILE_SECRET_KEY')) bad('TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY go together: set both or neither.');
  if (!given(env, 'TURNSTILE_SECRET_KEY')) warn('No Turnstile keys: the contact form refuses every message in production, and self sign-up stays off.');
  if (given(env, 'SELF_SIGNUP') && !/^[01]$/.test(env.SELF_SIGNUP)) bad('SELF_SIGNUP must be 0 (off) or 1 (on).');
  if (env.SELF_SIGNUP === '1' && !given(env, 'TURNSTILE_SECRET_KEY')) warn('SELF_SIGNUP is 1 but there are no Turnstile keys: the app keeps self sign-up off in production without them.');
  if (env.SELF_SIGNUP === '1' && given(env, 'TURNSTILE_SECRET_KEY')) warn('SELF_SIGNUP is 1: anyone can open an account (owner decision 6 in docs/15_DEPLOYMENT.md).');
  if (!given(env, 'NWS_CONTACT')) warn('NWS_CONTACT is not set: the National Weather Service asks for a way to reach us.');
  if (given(env, 'WEBHOOKS_SECRET_KEY')) {
    if (env.WEBHOOKS_SECRET_KEY.length < 32) bad('WEBHOOKS_SECRET_KEY must be at least 32 characters.');
  } else warn('WEBHOOKS_SECRET_KEY is not set: customers cannot add webhook addresses.');
  if (given(env, 'ALPHAGEO_GATEWAY_ORIGIN') !== given(env, 'ALPHAGEO_HARVEST_TOKEN')) bad('ALPHAGEO_GATEWAY_ORIGIN and ALPHAGEO_HARVEST_TOKEN go together: set both or neither.');
  if (given(env, 'ALPHAGEO_GATEWAY_ORIGIN') && !/^https:\/\/[^/\s]+\/?$/.test(env.ALPHAGEO_GATEWAY_ORIGIN.trim())) bad('ALPHAGEO_GATEWAY_ORIGIN must be an https:// address with no path.');
  if (!given(env, 'ALPHAGEO_GATEWAY_ORIGIN')) warn('No AlphaGeo gateway: features that relay to it answer "not available".');
  if (given(env, 'STRIPE_SECRET_KEY') !== given(env, 'STRIPE_WEBHOOK_SECRET')) bad('STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET go together: set both or neither.');
  if (given(env, 'STRIPE_SECRET_KEY') && /^sk_test_/.test(env.STRIPE_SECRET_KEY)) warn('STRIPE_SECRET_KEY is a test key: no real payments.');
  if (given(env, 'TRIAL_CARD_SECRET')) {
    if (env.TRIAL_CARD_SECRET.length < 32) bad('TRIAL_CARD_SECRET must be at least 32 characters.');
  } else warn('TRIAL_CARD_SECRET is not set: trials cannot check a card, so self sign-up stays off.');
  // The Content Security Policy on the screens and the API (docs/core/boot-hardening.md). Empty
  // means enforce (owner's decision, 2026-12-29). The proxy refuses to start on any other
  // word; this says why first.
  if (given(env, 'CSP_MODE') && !/^(report|enforce)$/.test(env.CSP_MODE)) bad('CSP_MODE must be report (browsers only report) or enforce (the default: browsers block what the policy does not allow).');
  if (given(env, 'CSP_MODE') && env.CSP_MODE === 'report') warn('CSP_MODE=report: browsers only report what the Content Security Policy would block. Launch is enforced; go back to enforce once the page is fixed.');
  if (given(env, 'HEALTH_TOKEN') && env.HEALTH_TOKEN.length < 16) bad('HEALTH_TOKEN must be at least 16 characters (it is compared as a secret).');
  // The file store (field uploads) is outside the stack: all of its connection or none.
  const store = ['MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'];
  if (store.some((k) => given(env, k)) && !store.every((k) => given(env, k))) bad('MINIO_ENDPOINT, MINIO_ACCESS_KEY and MINIO_SECRET_KEY go together: set all three or none.');
  const storeHost = given(env, 'MINIO_ENDPOINT') ? env.MINIO_ENDPOINT.trim() : '';
  // A one-word name is a Docker service on this machine (the gateway's MinIO, joined by
  // compose.gateway-host.yml); anything else must be a full host name.
  const storeLocal = SERVICE.test(storeHost);
  if (storeHost && !HOST.test(storeHost) && !storeLocal) bad('MINIO_ENDPOINT must be a plain host name, or a Docker service name such as minio (no https://, no path, no port: the port is MINIO_PORT).');
  else if (storeHost && !storeLocal && PLACEHOLDER.test(storeHost)) bad('MINIO_ENDPOINT is still a placeholder or local name.');
  if (given(env, 'MINIO_PORT') && !(/^\d{2,5}$/.test(env.MINIO_PORT) && Number(env.MINIO_PORT) <= 65535)) bad('MINIO_PORT must be a port number.');
  if (given(env, 'MINIO_SSL') && !/^(true|false)$/.test(env.MINIO_SSL)) bad('MINIO_SSL must be true or false.');
  if (storeHost && storeLocal) warn(`MINIO_ENDPOINT is the Docker service ${storeHost}: start the stack with deploy/compose.gateway-host.yml as well, or web cannot reach it.`);
  else if (storeHost && env.MINIO_SSL !== 'true') warn('MINIO_SSL is not true: field uploads would cross the network unencrypted.');
  if (!given(env, 'MINIO_ENDPOINT')) warn('No file store (MINIO_ENDPOINT): field uploads are not available; nothing a farm customer uses needs it.');
  if (given(env, 'ACME_EMAIL') && !EMAIL.test(env.ACME_EMAIL.trim())) bad('ACME_EMAIL must be an email address (the certificate authority writes there about certificate problems).');
  checkGeocoder(env, bad, warn);
  checkTileCache(env, bad);

  return { problems, warnings };
}

// The EOX tile cache (docs/core/eox-tile-cache.md). The app quietly uses the default for a
// value outside these ranges (eox-tiles/settings.mjs), so a typo would go unnoticed: refuse it here.
// The folder itself is fixed in compose.yml (the eox_tiles volume), not set in deploy/.env.
export const TILE_CACHE_RANGES = Object.freeze({
  EOX_TILE_CACHE_MAX_MB: [1, 1_000_000],
  EOX_TILE_FETCH_PER_SEC: [1, 20],
  EOX_TILE_FETCH_CONCURRENCY: [1, 8],
});
function checkTileCache(env, bad) {
  for (const [k, [lo, hi]] of Object.entries(TILE_CACHE_RANGES)) {
    if (!given(env, k)) continue;
    const v = env[k].trim();
    if (!/^\d+$/.test(v) || Number(v) < lo || Number(v) > hi) bad(`${k} must be a whole number from ${lo} to ${hi}.`);
  }
}

// Find my farm's address lookup: our own Nominatim (compose profile geocoder), never the
// public OpenStreetMap server (owner's decision, 2026-12-28; docs/15_DEPLOYMENT.md, "Address lookup").
const OUR_NOMINATIM = 'nominatim';
function checkGeocoder(env, bad, warn) {
  let url = null;
  if (given(env, 'NOMINATIM_URL')) {
    try { url = new URL(env.NOMINATIM_URL.trim()); } catch { url = null; }
    if (!url || !/^https?:$/.test(url.protocol) || url.search || url.username) {
      bad('NOMINATIM_URL must be an http:// or https:// address with no query, such as http://nominatim:8080.');
      url = null;
    } else if (url.hostname === 'nominatim.openstreetmap.org') {
      bad("NOMINATIM_URL is OpenStreetMap's public server: production uses our own (http://nominatim:8080 with the geocoder profile).");
    } else if (url.protocol === 'http:' && url.hostname.includes('.')) {
      warn('NOMINATIM_URL uses http:// to another machine: addresses people type would cross the network unencrypted.');
    }
  } else {
    warn("NOMINATIM_URL is not set: Find my farm's address search says it is not set up (a dropped pin and drawing still work).");
  }
  const ours = url?.hostname === OUR_NOMINATIM;
  if (ours) {
    if (!given(env, 'NOMINATIM_PBF_URL')) bad('NOMINATIM_URL points at the stack\'s own geocoder, so NOMINATIM_PBF_URL (the map extract to import) must be set.');
    if (!given(env, 'NOMINATIM_DB_PASSWORD')) bad('NOMINATIM_URL points at the stack\'s own geocoder, so NOMINATIM_DB_PASSWORD must be set (the image\'s default is published).');
  } else if (given(env, 'NOMINATIM_PBF_URL')) {
    warn('NOMINATIM_PBF_URL is set but NOMINATIM_URL is not http://nominatim:8080: the app will not use the stack\'s own geocoder.');
  }
  for (const k of ['NOMINATIM_PBF_URL', 'NOMINATIM_REPLICATION_URL']) {
    if (given(env, k) && !/^https:\/\/[^\s/]+\/\S+$/.test(env[k].trim())) bad(`${k} must be an https:// address (Geofabrik, for example).`);
  }
  if (given(env, 'NOMINATIM_PBF_URL') && !/\.osm\.pbf$/.test(env.NOMINATIM_PBF_URL.trim())) bad('NOMINATIM_PBF_URL must name an .osm.pbf extract.');
  if (given(env, 'NOMINATIM_PBF_URL') && !given(env, 'NOMINATIM_REPLICATION_URL')) warn('NOMINATIM_REPLICATION_URL is not set: the geocoder keeps the addresses of the day it was imported.');
  // The image writes the password into SQL between single quotes.
  if (given(env, 'NOMINATIM_DB_PASSWORD') && /['\\]/.test(env.NOMINATIM_DB_PASSWORD)) bad('NOMINATIM_DB_PASSWORD must not contain a quote or a backslash.');
  if (given(env, 'NOMINATIM_US_EXTRAS') && !/^(true|false)$/.test(env.NOMINATIM_US_EXTRAS)) bad('NOMINATIM_US_EXTRAS must be true or false.');
  for (const k of ['NOMINATIM_SHM_SIZE', 'NOMINATIM_MEMORY_LIMIT']) {
    if (given(env, k) && !/^\d{1,4}[mg]$/i.test(env[k].trim())) bad(`${k} must be a size such as 1g or 512m.`);
  }
}

// Reads deploy/.env the way Docker Compose does, or refuses where the two could differ,
// so the checks above see exactly the text the containers will get:
//   KEY=VALUE, spaces around the value ignored, whole-line # comments, blank lines;
//   'single' or "double" quotes around the value, optionally followed by  # comment.
// Refused (with the line number, never the value): an unquoted value holding " #" (Compose
// would cut it there), "$" outside single quotes (Compose would read it as a variable),
// any backslash (Compose treats some as escapes), a quote left open, text after a closing
// quote, and a value spread over several lines.
export function parseEnvFile(text) {
  const env = {};
  for (const [i, line] of String(text).split(/\r?\n/).entries()) {
    const t = line.trim();
    if (!t || t.startsWith('#')) continue;
    const m = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(t);
    if (!m) throw new Error(`line ${i + 1} is not KEY=VALUE`);
    const [, key] = m; const at = `${key} (line ${i + 1})`;
    let v = m[2].trim();
    if (/\\/.test(v)) throw new Error(`${at} holds a backslash, which Docker Compose may read as an escape: make the value without one`);
    if (v[0] === '"' || v[0] === "'") {
      const q = v[0]; const end = v.indexOf(q, 1);
      if (end < 0) throw new Error(`${at} opens a quote it does not close (values must fit on one line)`);
      const rest = v.slice(end + 1).trim();
      if (rest && !rest.startsWith('#')) throw new Error(`${at} has text after its closing quote`);
      v = v.slice(1, end);
      if (q === '"' && v.includes('$')) throw new Error(`${at} holds "$" inside double quotes, which Docker Compose reads as a variable: use single quotes`);
    } else {
      if (/\s#/.test(v)) throw new Error(`${at} has " #" in an unquoted value, which Docker Compose cuts off as a comment: put comments on their own line, or single-quote the value`);
      if (v.includes('$')) throw new Error(`${at} holds "$" in an unquoted value, which Docker Compose reads as a variable: single-quote the value`);
    }
    if (Object.hasOwn(env, key)) throw new Error(`${key} is set twice (line ${i + 1})`);
    env[key] = v;
  }
  return env;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node deploy/check-settings.mjs deploy/.env'); process.exit(2); }
  let env;
  try { env = parseEnvFile(readFileSync(file, 'utf8')); } catch (e) { console.error(`Cannot read ${file}: ${e.message}`); process.exit(2); }
  const { problems, warnings } = checkSettings(env);
  for (const p of problems) console.log(`MUST FIX  ${p}`);
  for (const w of warnings) console.log(`NOTE      ${w}`);
  console.log(problems.length ? `${problems.length} to fix before deploying.` : 'Settings look complete.');
  process.exit(problems.length ? 1 : 0);
}
