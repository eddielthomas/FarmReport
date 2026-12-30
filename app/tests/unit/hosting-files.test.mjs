// The production hosting files (app/Dockerfile, app/.dockerignore, deploy/) cannot be run
// here: nothing may start docker. These checks catch what would otherwise first show up on
// the server: a wrong path, a setting the code never reads, a port left open, a bad secret.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSettings, parseEnvFile, REQUIRED, OPTIONAL } from '../../../deploy/check-settings.mjs';
import { CSP_POLICY, CSP_MODES, securityHeaders } from '../../api/v1/lib/hardening.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = join(APP, '..');
const DEPLOY = join(ROOT, 'deploy');
const read = (p) => readFileSync(p, 'utf8');
const dockerfile = read(join(APP, 'Dockerfile'));
const dockerignore = read(join(APP, '.dockerignore')).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const compose = read(join(DEPLOY, 'compose.yml'));
const caddyfile = read(join(DEPLOY, 'Caddyfile'));

// A complete, valid settings file (made-up values, never real ones).
const GOOD = Object.freeze({
  REPORT_FARM_VERSION: '2026-12-20.1', APP_DOMAIN: 'app.report.farm', AUTH_DOMAIN: 'auth.report.farm', ACME_EMAIL: 'ops@report.farm',
  POSTGRES_SUPERUSER_PASSWORD: 'Superuser-pass-0001', FARM_OWNER_PASSWORD: 'Owner-pass-000002', FARM_API_PASSWORD: 'Api-pass-00000003',
  KEYCLOAK_DB_PASSWORD: 'Kc-db-pass-000004', KEYCLOAK_ADMIN_PASSWORD: 'Kc-admin-pass-005', OIDC_CLIENT_SECRET: 'Client-secret-0006',
  SMTP_HOST: 'smtp.mail.example.net', SMTP_PORT: '587', SMTP_FROM: 'signin@report.farm', SMTP_AUTH: 'true', SMTP_USER: 'u', SMTP_PASSWORD: 'p',
  JWT_SECRET: 'Jwt-secret-abcdefghijklmnopqrstuvw-0007', RWR_LOCAL_KEK: Buffer.from([...Array(32).keys()]).toString('base64'),
  RESEND_API_KEY: 're_x', EMAIL_FROM: 'Report.Farm <noreply@report.farm>', EMAIL_REPLY_TO: 'help@report.farm', EMAIL_INTERNAL_TO: 'ops@report.farm',
  TURNSTILE_SITE_KEY: 's', TURNSTILE_SECRET_KEY: 't', NWS_CONTACT: 'ops@report.farm', WEBHOOKS_SECRET_KEY: 'Webhooks-key-abcdefghijklmnopqrstu-0008',
});
const run = (changes) => checkSettings({ ...GOOD, ...changes });
const has = (list, re) => list.some((m) => re.test(m));

describe('settings check', () => {
  test('a complete file passes with nothing to fix', () => {
    const { problems } = checkSettings({ ...GOOD });
    assert.deepEqual(problems, []);
  });

  test('an empty file names every required setting', () => {
    const { problems } = checkSettings({});
    for (const k of REQUIRED) assert.ok(has(problems, new RegExp(`^${k} is not set`)), k);
  });

  test('no message ever repeats a value', () => {
    const secretish = { ...GOOD, FARM_API_PASSWORD: 'short-secret', JWT_SECRET: 'farm-dev-secret', RWR_LOCAL_KEK: 'not-base64!!', SMTP_PORT: 'abc', NOT_A_SETTING: 'value-xyz' };
    const { problems, warnings } = checkSettings(secretish);
    for (const m of [...problems, ...warnings]) {
      for (const v of ['short-secret', 'farm-dev-secret', 'not-base64!!', 'value-xyz', GOOD.OIDC_CLIENT_SECRET]) assert.ok(!m.includes(v), m);
    }
  });

  test('the tile cache limits must be whole numbers the app accepts (it would quietly use its default)', () => {
    assert.deepEqual(run({ EOX_TILE_CACHE_MAX_MB: '4096', EOX_TILE_FETCH_PER_SEC: '2', EOX_TILE_FETCH_CONCURRENCY: '1' }).problems, []);
    assert.deepEqual(run({ EOX_TILE_FETCH_PER_SEC: '' }).problems, [], 'empty means the default');
    for (const [k, v] of [['EOX_TILE_FETCH_PER_SEC', '21'], ['EOX_TILE_FETCH_PER_SEC', '0'], ['EOX_TILE_FETCH_CONCURRENCY', '9'], ['EOX_TILE_FETCH_CONCURRENCY', '1.5'], ['EOX_TILE_CACHE_MAX_MB', 'lots']]) {
      assert.ok(has(run({ [k]: v }).problems, new RegExp(`^${k} must be a whole number`)), `${k}=${v}`);
    }
  });

  test('development values, short and repeated secrets are refused', () => {
    assert.ok(has(run({ OIDC_CLIENT_SECRET: 'farm-dev-secret' }).problems, /OIDC_CLIENT_SECRET is a development value/));
    assert.ok(has(run({ POSTGRES_SUPERUSER_PASSWORD: 'farm' }).problems, /development value/));
    assert.ok(has(run({ FARM_API_PASSWORD: 'tooshort' }).problems, /FARM_API_PASSWORD is too short/));
    assert.ok(has(run({ JWT_SECRET: 'x'.repeat(31) }).problems, /JWT_SECRET is too short \(at least 32/));
    assert.ok(has(run({ FARM_API_PASSWORD: GOOD.FARM_OWNER_PASSWORD }).problems, /FARM_API_PASSWORD is the same as FARM_OWNER_PASSWORD/));
    assert.ok(has(run({ FARM_OWNER_PASSWORD: 'has\\backslash-0001' }).problems, /must not contain a backslash/));
  });

  test('secrets must be varied, and no secret or key may be reused for another', () => {
    assert.ok(has(run({ JWT_SECRET: 'a'.repeat(40) }).problems, /JWT_SECRET repeats too few characters/));
    assert.ok(has(run({ FARM_API_PASSWORD: 'abababababababababab' }).problems, /FARM_API_PASSWORD repeats too few/));
    assert.ok(has(run({ WEBHOOKS_SECRET_KEY: 'w'.repeat(40) }).problems, /WEBHOOKS_SECRET_KEY repeats too few/));
    assert.ok(has(run({ WEBHOOKS_SECRET_KEY: GOOD.JWT_SECRET }).problems, /WEBHOOKS_SECRET_KEY is the same as JWT_SECRET/));
    assert.ok(has(run({ OIDC_CLIENT_SECRET: GOOD.RWR_LOCAL_KEK }).problems, /RWR_LOCAL_KEK is the same as OIDC_CLIENT_SECRET/));
    for (const v of [Buffer.alloc(32).toString('base64'), Buffer.alloc(32, 7).toString('base64')]) {
      assert.ok(has(run({ RWR_LOCAL_KEK: v }).problems, /RWR_LOCAL_KEK is not random/), v);
    }
  });

  test('host names: plain, real, and two different ones', () => {
    for (const v of ['https://app.report.farm', 'app.report.farm/', 'app.report.farm:443', 'App.Report.Farm', 'localhost', 'farm']) {
      assert.ok(has(run({ APP_DOMAIN: v }).problems, /APP_DOMAIN must be a plain/), v);
    }
    for (const v of ['app.example.com', 'auth.localhost', 'x.local']) assert.ok(has(run({ AUTH_DOMAIN: v }).problems, /placeholder or local/), v);
    assert.ok(has(run({ AUTH_DOMAIN: GOOD.APP_DOMAIN }).problems, /must be different host names/));
  });

  test('the encryption key must be exactly 32 bytes of base64', () => {
    for (const v of [Buffer.alloc(16).toString('base64'), Buffer.alloc(33).toString('base64'), 'x'.repeat(44), 'abc def']) {
      assert.ok(has(run({ RWR_LOCAL_KEK: v }).problems, /RWR_LOCAL_KEK must be 32 random bytes/), v);
    }
  });

  test('email and mail-server settings', () => {
    assert.ok(has(run({ SMTP_PORT: '70000' }).problems, /SMTP_PORT must be a port/));
    assert.ok(has(run({ SMTP_FROM: 'Report Farm' }).problems, /SMTP_FROM must be an email/));
    assert.ok(has(run({ SMTP_AUTH: 'yes' }).problems, /SMTP_AUTH must be true or false/));
    assert.ok(has(run({ SMTP_USER: '' }).problems, /SMTP_AUTH is true but/));
    assert.deepEqual(run({ SMTP_AUTH: 'false', SMTP_USER: '', SMTP_PASSWORD: '' }).problems, []);
    assert.ok(has(run({ EMAIL_FROM: 'noreply' }).problems, /EMAIL_FROM must be/));
    assert.deepEqual(run({ EMAIL_FROM: 'noreply@report.farm' }).problems, []);
    assert.ok(has(run({ EMAIL_INTERNAL_TO: 'ops' }).problems, /EMAIL_INTERNAL_TO must be an email/));
    assert.ok(has(run({ ACME_EMAIL: 'nobody' }).problems, /ACME_EMAIL must be/));
  });

  test('settings that only work in pairs', () => {
    assert.ok(has(run({ TURNSTILE_SECRET_KEY: '' }).problems, /TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY go together/));
    assert.ok(has(run({ STRIPE_SECRET_KEY: 'sk_live_x' }).problems, /STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET go together/));
    assert.ok(has(run({ ALPHAGEO_GATEWAY_ORIGIN: 'https://gw.example.net' }).problems, /ALPHAGEO_GATEWAY_ORIGIN and ALPHAGEO_HARVEST_TOKEN go together/));
    assert.ok(has(run({ ALPHAGEO_GATEWAY_ORIGIN: 'http://gw.example.net', ALPHAGEO_HARVEST_TOKEN: 't' }).problems, /must be an https:\/\/ address/));
    assert.deepEqual(run({ ALPHAGEO_GATEWAY_ORIGIN: 'https://gw.example.net', ALPHAGEO_HARVEST_TOKEN: 't' }).problems, []);
  });

  test('missing optional parts are warnings that say what is lost', () => {
    const { problems, warnings } = run({ TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '', NWS_CONTACT: '', WEBHOOKS_SECRET_KEY: '' });
    assert.deepEqual(problems, []);
    // What the code does (api/v1/contact.mjs captchaPlan): no secret outside development = refuse.
    assert.ok(has(warnings, /contact form refuses every message in production/));
    assert.ok(!has(warnings, /without a bot check/));
    assert.ok(has(warnings, /self sign-up stays off/));
    assert.ok(!has(run({}).warnings, /placeholder site key/), 'the contact page reads the key from the server now');
    assert.ok(has(warnings, /National Weather Service/));
    assert.ok(has(warnings, /cannot add webhook addresses/));
    assert.ok(has(run({ WEBHOOKS_SECRET_KEY: 'short' }).problems, /WEBHOOKS_SECRET_KEY must be at least 32/));
    assert.ok(has(run({ STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: 'w' }).warnings, /test key/));
  });

  test('the card check, the health token and the file store', () => {
    assert.ok(has(run({}).warnings, /TRIAL_CARD_SECRET is not set/));
    assert.ok(has(run({ TRIAL_CARD_SECRET: 'short' }).problems, /TRIAL_CARD_SECRET must be at least 32/));
    assert.deepEqual(run({ TRIAL_CARD_SECRET: 'Trial-card-secret-abcdefghijklmno-0009' }).problems, []);
    assert.ok(has(run({ HEALTH_TOKEN: 'short' }).problems, /HEALTH_TOKEN must be at least 16/));
    assert.ok(has(run({ MINIO_ENDPOINT: 'files.report.farm' }).problems, /go together: set all three or none/));
    const store = { MINIO_ENDPOINT: 'files.report.farm', MINIO_ACCESS_KEY: 'a', MINIO_SECRET_KEY: 'Store-secret-key-00010', MINIO_SSL: 'true' };
    assert.deepEqual(run(store).problems, []);
    assert.ok(has(run({ ...store, MINIO_ENDPOINT: 'https://files.report.farm' }).problems, /plain host name/));
    assert.ok(has(run({ ...store, MINIO_SSL: 'yes' }).problems, /MINIO_SSL must be true or false/));
    assert.ok(has(run({ ...store, MINIO_SSL: 'false' }).warnings, /unencrypted/));
    assert.ok(has(run({ ...store, MINIO_SECRET_KEY: GOOD.JWT_SECRET }).problems, /is the same as JWT_SECRET/));
    assert.ok(has(run({}).warnings, /No file store/));
    // The gateway machine's MinIO, reached by its Docker service name (compose.gateway-host.yml).
    const local = { ...store, MINIO_ENDPOINT: 'minio', MINIO_PORT: '9000', MINIO_SSL: 'false' };
    assert.deepEqual(run(local).problems, []);
    assert.ok(has(run(local).warnings, /Docker service minio: start the stack with deploy\/compose\.gateway-host\.yml/));
    assert.ok(!has(run(local).warnings, /unencrypted/), 'same machine: no unencrypted warning');
    assert.ok(has(run({ ...store, MINIO_ENDPOINT: 'files.example.com' }).problems, /MINIO_ENDPOINT is still a placeholder/));
    assert.ok(has(run({ ...store, MINIO_ENDPOINT: 'Minio:9000' }).problems, /plain host name, or a Docker service name/));
  });

  test("Keycloak's mail through Resend's SMTP (owner decision 2026-12-29)", () => {
    const resend = { SMTP_HOST: 'smtp.resend.com', SMTP_PORT: '587', SMTP_AUTH: 'true', SMTP_USER: 'resend', SMTP_PASSWORD: 're_test_made_up_key', SMTP_STARTTLS: 'true' };
    assert.deepEqual(run(resend).problems, []);
    assert.ok(has(run({ ...resend, SMTP_USER: 'apikey' }).problems, /SMTP_USER must be the word resend/));
    assert.ok(has(run({ ...resend, SMTP_PASSWORD: 'hunter2-password' }).problems, /Resend API key \(it starts with re_\)/));
    assert.ok(has(run({ ...resend, SMTP_PORT: '465' }).problems, /use SMTP_PORT=587/));
    assert.ok(has(run({ ...resend, SMTP_STARTTLS: 'false' }).problems, /SMTP_STARTTLS must be true/));
    assert.ok(has(run({ ...resend, SMTP_AUTH: 'false' }).problems, /SMTP_AUTH must be true/));
    // Another SMTP server keeps the general rules only.
    assert.deepEqual(run({ SMTP_PORT: '465' }).problems, []);
    assert.ok(has(run({ RESEND_API_KEY: 'sk_live_x' }).warnings, /RESEND_API_KEY does not start with re_/));
    assert.ok(!has(run({}).warnings, /RESEND_API_KEY/));
  });

  test('the example file holds the owner decisions of 2026-12-29 as placeholders, never a real secret', () => {
    const example = parseEnvFile(read(join(DEPLOY, 'production.env.example')));
    assert.equal(example.APP_DOMAIN, 'app.example.com');
    assert.equal(example.AUTH_DOMAIN, 'auth.example.com');
    assert.equal(example.SMTP_HOST, 'smtp.resend.com');
    assert.equal(example.SMTP_PORT, '587');
    assert.equal(example.SMTP_USER, 'resend');
    assert.equal(example.SMTP_STARTTLS, 'true');
    assert.equal(example.MINIO_ENDPOINT, 'minio');
    assert.equal(example.MINIO_PORT, '9000');
    assert.equal(example.NOMINATIM_PBF_URL, 'https://download.geofabrik.de/north-america/us-midwest/us-midwest-latest.osm.pbf');
    assert.equal(example.NOMINATIM_REPLICATION_URL, 'https://download.geofabrik.de/north-america/us-midwest/updates');
    assert.equal(example.CSP_MODE, 'enforce');
    for (const k of ['SMTP_PASSWORD', 'RESEND_API_KEY', 'STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY']) assert.equal(example[k], '', `${k} is empty as shipped`);
    const text = read(join(DEPLOY, 'production.env.example'));
    assert.doesNotMatch(text, /\b(sk|pk|rk)_(test|live)_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9]{8,}|re_[A-Za-z0-9]{8,}/, 'no key-shaped value');
  });

  test("Find my farm's geocoder: our own, never the public server, with what it needs", () => {
    assert.ok(has(run({}).warnings, /NOMINATIM_URL is not set: .*not set up/));
    const geo = { NOMINATIM_URL: 'http://nominatim:8080', NOMINATIM_PBF_URL: 'https://download.geofabrik.de/north-america/us/iowa/iowa-latest.osm.pbf',
      NOMINATIM_REPLICATION_URL: 'https://download.geofabrik.de/north-america/us/iowa/updates', NOMINATIM_DB_PASSWORD: 'Geocoder-db-pass-0011' };
    assert.deepEqual(run(geo).problems, []);
    assert.ok(!has(run(geo).warnings, /NOMINATIM/));
    assert.ok(has(run({ ...geo, NOMINATIM_URL: 'https://nominatim.openstreetmap.org' }).problems, /public server/));
    assert.ok(has(run({ ...geo, NOMINATIM_URL: 'nominatim:8080' }).problems, /NOMINATIM_URL must be/));
    assert.ok(has(run({ ...geo, NOMINATIM_PBF_URL: '' }).problems, /NOMINATIM_PBF_URL .* must be set/));
    assert.ok(has(run({ ...geo, NOMINATIM_DB_PASSWORD: '' }).problems, /NOMINATIM_DB_PASSWORD must be set/));
    assert.ok(has(run({ ...geo, NOMINATIM_DB_PASSWORD: 'qaIACxO6wMR3' }).problems, /development value|published/));
    assert.ok(has(run({ ...geo, NOMINATIM_DB_PASSWORD: "Geocoder-db-pa'ss-0011" }).problems, /quote/));
    assert.ok(has(run({ ...geo, NOMINATIM_DB_PASSWORD: GOOD.FARM_API_PASSWORD }).problems, /is the same as FARM_API_PASSWORD/));
    assert.ok(has(run({ ...geo, NOMINATIM_PBF_URL: 'http://download.geofabrik.de/x-latest.osm.pbf' }).problems, /must be an https/));
    assert.ok(has(run({ ...geo, NOMINATIM_PBF_URL: 'https://download.geofabrik.de/iowa.html' }).problems, /\.osm\.pbf/));
    assert.ok(has(run({ ...geo, NOMINATIM_REPLICATION_URL: '' }).warnings, /keeps the addresses of the day/));
    assert.ok(has(run({ ...geo, NOMINATIM_US_EXTRAS: 'yes' }).problems, /true or false/));
    assert.ok(has(run({ ...geo, NOMINATIM_MEMORY_LIMIT: '6 GB' }).problems, /a size such as/));
    assert.deepEqual(run({ ...geo, NOMINATIM_US_EXTRAS: 'true', NOMINATIM_SHM_SIZE: '2g', NOMINATIM_MEMORY_LIMIT: '12g' }).problems, []);
    assert.ok(has(run({ NOMINATIM_URL: 'http://geo.report.farm:8080' }).warnings, /unencrypted/));
  });

  test('the Content Security Policy mode: report or enforce, empty means enforce', () => {
    for (const v of ['report', 'enforce', '']) assert.deepEqual(run({ CSP_MODE: v }).problems, [], v);
    for (const v of ['Enforce', 'on', 'report-only', '1']) assert.ok(has(run({ CSP_MODE: v }).problems, /^CSP_MODE must be report .* or enforce/), v);
    assert.ok(!has(run({ CSP_MODE: 'enforce' }).warnings, /CSP_MODE/));
    assert.ok(!has(run({ CSP_MODE: '' }).warnings, /CSP_MODE/));
    // Launch is enforced (owner's decision, 2026-12-29): report is allowed, and said.
    assert.ok(has(run({ CSP_MODE: 'report' }).warnings, /CSP_MODE=report: browsers only report/));
  });

  test('self sign-up is a separate choice', () => {
    assert.ok(has(run({ SELF_SIGNUP: 'yes' }).problems, /SELF_SIGNUP must be 0/));
    assert.ok(has(run({ SELF_SIGNUP: '1' }).warnings, /anyone can open an account/));
    assert.ok(has(run({ SELF_SIGNUP: '1', TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' }).warnings, /keeps self sign-up off/));
    assert.deepEqual(run({ SELF_SIGNUP: '0' }).problems, []);
  });

  test('a misspelt or unknown name is pointed out; a line break is refused', () => {
    assert.ok(has(run({ APP_DOMIAN: 'x' }).warnings, /APP_DOMIAN is not a setting the stack reads/));
    assert.ok(has(run({ RESEND_API_KEY: 're_x\nEVIL=1' }).problems, /RESEND_API_KEY contains a line break/));
    assert.ok(has(run({ REPORT_FARM_VERSION: '1.0 beta' }).problems, /REPORT_FARM_VERSION may only hold/));
  });

  test('the file reader: comments, quotes, Windows line endings, no tricks', () => {
    assert.deepEqual(parseEnvFile('# c\r\nA=1\r\n\r\nB="two words"\nC=\'x=y\'\nD=\n'), { A: '1', B: 'two words', C: 'x=y', D: '' });
    assert.throws(() => parseEnvFile('A=1\nA=2'), /set twice/);
    assert.throws(() => parseEnvFile('export A=1'), /not KEY=VALUE/);
    assert.throws(() => parseEnvFile('lower=1'), /not KEY=VALUE/);
  });

  test('the file reader refuses whatever Docker Compose would read differently', () => {
    // Compose: 'VAR=VAL # comment' -> 'VAL', and $X is a variable outside single quotes.
    // Read naively, these would pass the length checks while the containers got 'short' or 'Ab'.
    const cases = {
      'JWT_SECRET=short # rotate this every year, owner decision 2026': /JWT_SECRET \(line 1\) has " #" in an unquoted value/,
      'FARM_API_PASSWORD=Ab$cdefghijklmnop12': /FARM_API_PASSWORD \(line 1\) holds "\$" in an unquoted value/,
      'FARM_API_PASSWORD="Ab${X}cdefghijklmnop"': /holds "\$" inside double quotes/,
      'A="a\\tb"': /backslash/,
      "A='Let\\'s'": /backslash/,
      'A="open': /opens a quote it does not close/,
      "A='a' b": /text after its closing quote/,
    };
    for (const [line, re] of Object.entries(cases)) {
      assert.throws(() => parseEnvFile(line), (e) => re.test(e.message) && !/short|cdefghijklmnop|rotate/.test(e.message), line);
    }
    // What Compose reads literally is accepted, as Compose reads it.
    assert.deepEqual(parseEnvFile("A='Ab$cdefg'\nB=\"x # y\" # note\nC=a#b\nD=  spaced  "), { A: 'Ab$cdefg', B: 'x # y', C: 'a#b', D: 'spaced' });
  });

  test('the example file lists exactly the settings the check knows', () => {
    const example = parseEnvFile(read(join(DEPLOY, 'production.env.example')));
    assert.deepEqual(Object.keys(example).sort(), [...REQUIRED, ...OPTIONAL].sort());
    // As shipped it is empty, so it cannot pass by accident.
    assert.ok(checkSettings(example).problems.length > 0);
  });
});

// --- compose ---------------------------------------------------------------------------
// The block of one top-level key (or one service) as text.
function block(text, name, indent) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `${' '.repeat(indent)}${name}:` || l.startsWith(`${' '.repeat(indent)}${name}: `));
  assert.ok(start >= 0, `no ${name} in compose.yml`);
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (l.trim() && !l.startsWith(' '.repeat(indent + 1)) && !l.trim().startsWith('#')) break;
    out.push(l);
  }
  return out.join('\n');
}
const service = (name) => block(block(compose, 'services', 0), name, 2);
const envKeys = (text, indent) => [...text.matchAll(new RegExp(`^ {${indent}}([A-Z][A-Z0-9_]*):`, 'gm'))].map((m) => m[1]);

// Every setting the API and its config package read, found in the code itself.
function settingsTheCodeReads() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'node_modules') walk(p); continue; }
      if (!/\.m?js$/.test(e.name)) continue;
      for (const m of read(p).matchAll(/\benv\??\.([A-Z][A-Z0-9_]{2,})\b|\benv\[['"]([A-Z][A-Z0-9_]{2,})['"]\]/g)) names.add(m[1] ?? m[2]);
    }
  };
  walk(join(APP, 'api'));
  walk(join(ROOT, 'packages', 'config'));
  return names;
}

describe('compose.yml', () => {
  test('every setting it takes from deploy/.env is one the check knows, and every required one is enforced', () => {
    const used = new Set([...compose.matchAll(/\$\{([A-Z][A-Z0-9_]*)(?::[?-][^}]*)?\}/g)].map((m) => m[1]));
    for (const k of used) assert.ok(REQUIRED.includes(k) || OPTIONAL.includes(k), `${k} is used by compose.yml but unknown to check-settings`);
    for (const k of [...REQUIRED, ...OPTIONAL]) assert.ok(used.has(k), `${k} is checked but compose.yml never uses it`);
    for (const k of REQUIRED) assert.match(compose, new RegExp(`\\$\\{${k}:\\?`), `${k} is required but compose.yml would start without it`);
  });

  test('the app is only given settings its code reads', () => {
    const reads = settingsTheCodeReads();
    const app = block(compose, 'x-app-env', 0);
    const given = [...envKeys(app, 2), ...envKeys(service('web'), 6), ...envKeys(service('worker'), 6), ...envKeys(service('migrate'), 6)];
    assert.ok(given.length > 30);
    for (const k of given) assert.ok(reads.has(k), `${k} is set for the app but nothing in api/ reads it`);
    // The ones sign-in and the startup guard depend on.
    for (const k of ['APP_ORIGIN', 'OIDC_ISSUER_URL', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'TRUST_PROXY', 'RWR_VERTICAL', 'PGUSER']) assert.ok(given.includes(k), k);
  });

  test('production: https origins, no demo sign-in, the right database logins', () => {
    const app = block(compose, 'x-app-env', 0);
    assert.match(app, /NODE_ENV: production/);
    assert.match(app, /APP_ORIGIN: https:\/\//);
    assert.match(app, /OIDC_ISSUER_URL: https:\/\/\$\{AUTH_DOMAIN[^}]*\}\/realms\/report-farm/);
    assert.match(app, /ALLOW_DEV_LOGIN: "0"/);
    assert.match(app, /PGUSER: farm_api/);
    assert.match(service('migrate'), /PGUSER: farm_owner/);
    assert.match(service('db-setup'), /"-U", "farm_owner"/);
    assert.doesNotMatch(compose, /FARM_FEATURES_ONLY|start-dev|SKIP_ACCESS_GATE/);
  });

  test('self sign-up is off unless the owner chooses it', () => {
    assert.match(block(compose, 'x-app-env', 0), /^ {2}SELF_SIGNUP: \$\{SELF_SIGNUP:-0\}$/m);
    // The app reads it exactly so: only '0' switches sign-up off (api/v1/auth-signup.mjs).
    assert.match(read(join(APP, 'api', 'v1', 'auth-signup.mjs')), /process\.env\.SELF_SIGNUP === '0'/);
  });

  test('the database is on an internal network the proxy is not on', () => {
    const nets = block(compose, 'networks', 0);
    assert.match(block(nets, 'data', 2), /internal: true/);
    assert.match(block(nets, 'edge', 2), /subnet: 172\.30\.10\.0\/24/);
    assert.match(service('postgres'), /networks: \[data\]/);
    for (const s of ['migrate', 'db-setup']) assert.match(service(s), /networks: \[data\]/, s);
    const proxyNets = service('proxy').slice(service('proxy').indexOf('    networks:'));
    assert.match(proxyNets, /^ {4}networks:\s+edge:/);
    assert.doesNotMatch(proxyNets, /\bdata\b/);
    for (const s of ['web', 'worker']) assert.match(service(s), /data: \{\}/, s);
    assert.match(service('keycloak'), /networks: \[data, edge\]/);
    // No service is left on the default network.
    for (const s of ['postgres', 'migrate', 'db-setup', 'web', 'worker', 'keycloak', 'proxy']) assert.match(service(s), /networks:/, s);
  });

  test('background work runs in the worker only', () => {
    const web = service('web'); const worker = service('worker');
    assert.match(worker, /SCAN_WORKER: "1"/);
    assert.match(web, /SCAN_WORKER: "0"/);
    for (const off of ['REPORT_SCHEDULER_ENABLED: "0"', 'EVENT_DISPATCH: "0"', 'ACCOUNT_ERASER: "0"', 'EMAIL_DRAIN_DISABLED: "1"']) {
      assert.ok(web.includes(off), off);
      assert.ok(!worker.includes(off.split(':')[0]), `worker must not switch ${off.split(':')[0]}`);
    }
    assert.doesNotMatch(block(compose, 'x-app-env', 0), /SCAN_WORKER|REPORT_SCHEDULER_ENABLED|EVENT_DISPATCH|ACCOUNT_ERASER|EMAIL_DRAIN_DISABLED/);
  });

  test('only 80 and 443 are open to the world; the Keycloak console is on this machine only', () => {
    const ports = [...compose.matchAll(/^\s+- "([^"]+)"$/gm)].map((m) => m[1]).filter((p) => /^\d|^127\./.test(p));
    assert.deepEqual(ports.sort(), ['127.0.0.1:8290:8080', '443:443', '443:443/udp', '80:80'].sort());
    assert.match(service('proxy'), /"80:80"/);
    assert.match(service('keycloak'), /"127\.0\.0\.1:8290:8080"/);
    for (const s of ['postgres', 'web', 'worker', 'migrate', 'db-setup']) assert.doesNotMatch(service(s), /ports:/, s);
  });

  test('start order: database, migrate, grants, then the app', () => {
    assert.match(service('migrate'), /postgres: \{ condition: service_healthy \}/);
    assert.match(service('db-setup'), /migrate: \{ condition: service_completed_successfully \}/);
    for (const s of ['web', 'worker']) assert.match(service(s), /db-setup: \{ condition: service_completed_successfully \}/, s);
    assert.match(service('proxy'), /web: \{ condition: service_healthy \}/);
    for (const s of ['migrate', 'db-setup']) assert.match(service(s), /restart: "no"/, s);
  });

  test('Keycloak runs in production mode on Postgres, with the realm and theme from the repository', () => {
    const kc = service('keycloak');
    assert.match(kc, /command: \["start", "--import-realm"\]/);
    assert.match(kc, /KC_DB: postgres/);
    assert.match(kc, /KC_HOSTNAME: https:\/\//);
    assert.match(kc, /API_ORIGIN: http:\/\/web:4100/);
    // The realm file reads these from the environment when it is imported.
    const realm = read(join(APP, 'infra', 'auth', 'realm', 'report-farm.json'));
    const wanted = new Set([...realm.matchAll(/\$\{([A-Z_]+)(?::[^}]*)?\}/g)].map((m) => m[1]));
    for (const k of wanted) assert.ok(envKeys(kc, 6).includes(k), `realm needs ${k}`);
  });

  test("our own geocoder: optional, pinned, internal, and never on the proxy's networks", () => {
    const n = service('nominatim');
    assert.match(n, /^ {4}image: mediagis\/nominatim:\d+\.\d+\.\d+-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}$/m, 'one exact build, not a moving tag');
    assert.match(n, /profiles: \[geocoder\]/, 'it starts only when asked for');
    assert.doesNotMatch(n, /ports:/);
    assert.match(n, /networks: \[geo\]/);
    assert.match(n, /NOMINATIM_PASSWORD: \$\{NOMINATIM_DB_PASSWORD/, 'never the image\'s published default');
    assert.match(n, /PBF_URL: \$\{NOMINATIM_PBF_URL/);
    assert.match(n, /- nominatim_data:\/var\/lib\/postgresql\/16\/main/);
    assert.match(n, /mem_limit: /);
    assert.match(block(compose, 'volumes', 0), /^ {2}nominatim_data:$/m);
    // Only web talks to it; the proxy, the worker and the database are not on its network.
    assert.match(service('web'), /^ {6}geo: \{\}$/m);
    const settings = (name) => service(name).split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
    for (const s of ['proxy', 'worker', 'postgres', 'keycloak', 'migrate', 'db-setup']) assert.doesNotMatch(settings(s), /\bgeo\b/, s);
    assert.match(block(compose, 'x-app-env', 0), /^ {2}NOMINATIM_URL: \$\{NOMINATIM_URL:-\}$/m);
    assert.doesNotMatch(compose, /nominatim\.openstreetmap\.org/);
    // web does not wait for it: the app runs without a geocoder.
    assert.doesNotMatch(service('web'), /nominatim:/);
  });

  test('the EOX tile cache keeps its tiles on a volume of its own, on web, where the app may write', () => {
    assert.match(block(compose, 'x-app-env', 0), /^ {2}EOX_TILE_CACHE_DIR: \/srv\/eox-tiles$/m);
    assert.match(service('web'), /^ {6}- eox_tiles:\/srv\/eox-tiles$/m);
    assert.match(block(compose, 'volumes', 0), /^ {2}eox_tiles:$/m);
    // A new named volume takes its owner from the folder in the image: node, not root.
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('AS runtime'));
    assert.match(runtime, /chown node:node [^\n]*\/srv\/eox-tiles/);
    // Not under uploads, so the backup's uploads archive cannot carry it.
    assert.doesNotMatch(block(compose, 'x-app-env', 0), /EOX_TILE_CACHE_DIR: \/srv\/app\/uploads/);
    for (const k of ['EOX_TILE_CACHE_MAX_MB', 'EOX_TILE_FETCH_PER_SEC', 'EOX_TILE_FETCH_CONCURRENCY']) {
      assert.match(block(compose, 'x-app-env', 0), new RegExp(`^ {2}${k}: \\$\\{${k}:-\\d+\\}$`, 'm'), k);
    }
    // The limits are per process: the runbook says how to share them out.
    assert.match(compose, /PER API PROCESS/);
  });

  test('every file or folder it mounts or builds from exists', () => {
    const paths = [...compose.matchAll(/^\s+- (\.{1,2}\/[^:]+):/gm)].map((m) => m[1]);
    paths.push(...[...compose.matchAll(/^\s+(?:context|config): (\.{1,2}\/\S+)/gm)].map((m) => m[1]));
    assert.ok(paths.length >= 8);
    for (const p of paths) assert.ok(existsSync(join(DEPLOY, p)), p);
    assert.ok(existsSync(join(APP, 'infra', 'auth', 'theme', 'report-farm', 'login')));
  });
});

// --- Dockerfile ------------------------------------------------------------------------
// Does a .dockerignore line leave this path (relative to app/) out of the build?
function ignored(rel) {
  let out = false;
  for (const raw of dockerignore) {
    const neg = raw.startsWith('!'); const pat = neg ? raw.slice(1) : raw;
    const body = pat.replace(/\*\*\//g, '\u0001').replace(/\*\*/g, '\u0002').replace(/\*/g, '\u0003')
      .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\u0001/g, '(?:.*/)?').replace(/\u0002/g, '.*').replace(/\u0003/g, '[^/]*');
    const re = new RegExp(`^${body}(?:/.*)?$`);
    if (re.test(rel)) out = !neg;
  }
  return out;
}

describe('Dockerfile and .dockerignore', () => {
  const copies = [...dockerfile.matchAll(/^COPY (?!--from)(?:--chown=\S+ )?(.+?) (\S+)$/gm)].map((m) => m[1].split(/\s+/)).flat();

  test('everything it copies from app/ exists and is not left out of the build', () => {
    assert.ok(copies.length >= 8);
    for (const src of copies) {
      if (src === '.') continue;
      assert.ok(existsSync(join(APP, src)), `${src} does not exist`);
      assert.ok(!ignored(src), `${src} is excluded by .dockerignore`);
    }
  });

  test('secrets, tests and local junk stay out; what the build needs stays in', () => {
    for (const p of ['.env', '.env.local', 'node_modules', 'tests/unit/x.test.mjs', 'services/crop-reader/test_crop_reader.py', 'services/land-reader/__pycache__/x.pyc', 'dist/index.html']) {
      assert.ok(ignored(p), `${p} should be excluded`);
    }
    const pages = [...read(join(APP, 'vite.config.js')).matchAll(/resolve\(__dirname, '([^']+\.html)'\)/g)].map((m) => m[1]);
    assert.ok(pages.length > 10);
    for (const p of [...pages, 'src/crm/main.tsx', 'public/robots.txt', 'scripts/gen-role-pack.mjs', 'api/server.mjs', 'services/crop-reader/crop_reader.py',
      'services/land-reader/land_reader.py', 'marketing/site.js', 'vite.config.js', 'tsconfig.json', 'package-lock.json']) {
      if (existsSync(join(APP, p))) assert.ok(!ignored(p), `${p} must reach the build`);
    }
  });

  test('the build makes the farm pack and publishes no source maps', () => {
    assert.match(dockerfile, /RWR_VERTICAL=farm/);
    assert.match(dockerfile, /npm run build && find dist -name '\*\.map' -type f -delete/);
    // The image's layout keeps the API's relative imports working.
    assert.match(read(join(APP, 'api', 'v1', 'index.mjs')), /'\.\.\/\.\.\/\.\.\/packages\/config\/verticals\/index\.mjs'/);
    assert.match(dockerfile, /WORKDIR \/srv\/app/);
    assert.match(dockerfile, /COPY --from=config \. \/srv\/packages\/config/);
  });

  test('the code belongs to root; the app may write only to uploads and the tile cache', () => {
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('AS runtime'));
    assert.doesNotMatch(runtime, /--chown/);
    assert.match(runtime, /chown node:node \/srv\/app\/uploads \/srv\/eox-tiles$/m);
  });

  test('every file the shipped entry points import is in the image, and every package is a production one', () => {
    // What the runtime stage copies, as paths relative to the repository root.
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('AS runtime'));
    const shipped = [];
    for (const m of runtime.matchAll(/^COPY (?:--from=(\S+) )?(.+?) (\S+)$/gm)) {
      if (m[1] === 'config') shipped.push('packages/config');
      else if (!m[1]) for (const src of m[2].split(/\s+/)) shipped.push(`app/${src}`);
    }
    assert.ok(shipped.includes('app/scripts/lib'), 'scripts/lib ships with grant-access.mjs');
    assert.ok(shipped.includes('app/scripts/data'), "FEMA's loader ships (docs/core/hosted-demo-plan.md, F2)");
    assert.ok(!shipped.some((p) => p.startsWith('app/scripts/demo')), 'the demo loader is for the development machine only');
    const inImage = (abs) => { const rel = relative(ROOT, abs).split(sep).join('/'); return shipped.some((p) => rel === p || rel.startsWith(`${p}/`)); };
    const pkg = JSON.parse(read(join(APP, 'package.json')));
    const prod = new Set(Object.keys(pkg.dependencies ?? {}));
    const builtins = new Set(builtinModules);
    const entries = ['api/server.mjs', 'api/v1/db/migrate.mjs', 'scripts/grant-access.mjs',
      'scripts/data/load-fema-structures.mjs', 'scripts/data/fema-refresh.mjs'].map((e) => join(APP, e));
    const seen = new Set(); const queue = [...entries]; const outside = []; const devOnly = new Set();
    const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|^\s*import\s+)(['"])([^'"\n]+)\1/gm;
    while (queue.length) {
      const file = queue.pop();
      if (seen.has(file)) continue;
      seen.add(file);
      if (!inImage(file)) { outside.push(relative(ROOT, file)); continue; }
      // Comments may show example imports; they are not code.
      const code = read(file).replace(/^\s*\/\*[\s\S]*?\*\//gm, '').replace(/^\s*\/\/.*$/gm, '');
      for (const [, , spec] of code.matchAll(SPEC)) {
        if (spec.startsWith('.')) {
          const target = resolve(dirname(file), spec);
          assert.ok(existsSync(target), `${relative(ROOT, file)} imports ${spec}, which does not exist`);
          if (/\.m?js$/.test(target)) queue.push(target); else if (!inImage(target)) outside.push(relative(ROOT, target));
        } else if (!spec.startsWith('node:') && !builtins.has(spec)) {
          const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0];
          if (!prod.has(name)) devOnly.add(`${name} (${relative(APP, file)})`);
        }
      }
    }
    assert.ok(seen.size > 50, `only ${seen.size} files walked`);
    assert.deepEqual(outside, [], 'imported by the shipped code but not copied into the image');
    assert.deepEqual([...devOnly], [], 'imported by the shipped code but left out by npm ci --omit=dev');
  });

  test('the readers get their packages and the API finds them', () => {
    assert.match(dockerfile, /PYTHON_BIN=\/opt\/readers\/bin\/python/);
    for (const r of ['crop-reader', 'land-reader']) assert.ok(dockerfile.includes(`services/${r}/requirements.txt`), r);
    assert.match(read(join(APP, 'api', 'v1', 'farm', 'scans', 'adapters.mjs')), /process\.env\.PYTHON_BIN/);
    assert.match(read(join(APP, 'api', 'v1', 'farm', 'land', 'sources.mjs')), /services\/land-reader\/land_reader\.py/);
  });

  test('runs as a plain user under tini, with a health check on a real route', () => {
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('AS runtime'));
    assert.match(runtime, /^USER node$/m);
    assert.ok(runtime.indexOf('USER node') < runtime.indexOf('CMD ['));
    assert.match(runtime, /ENTRYPOINT \["\/usr\/bin\/tini", "--"\]/);
    assert.match(runtime, /CMD \["node", "api\/server\.mjs"\]/);
    assert.match(runtime, /HEALTHCHECK[\s\S]*\/readyz/);
    assert.match(read(join(APP, 'api', 'server.mjs')), /path === '\/readyz'/);
    // The runtime is the last stage, so a plain `docker build` gives the app.
    assert.equal(dockerfile.match(/^FROM .* AS (\S+)$/gm).at(-1).split(' ').at(-1), 'runtime');
  });

  test('the port the image listens on is the one the proxy forwards to', () => {
    assert.match(dockerfile, /PORT=4100/);
    assert.match(block(compose, 'x-app-env', 0), /PORT: "4100"/);
    assert.equal((caddyfile.match(/reverse_proxy web:4100/g) ?? []).length, 2);
  });
});

// --- Caddyfile and database scripts -------------------------------------------------------
describe('proxy and database scripts', () => {
  test('the proxy: API and live updates to web, screens from disk, nothing else of Keycloak', () => {
    let depth = 0;
    for (const ch of caddyfile.replace(/#.*$/gm, '')) { if (ch === '{') depth++; if (ch === '}') depth--; assert.ok(depth >= 0); }
    assert.equal(depth, 0);
    const app = caddyfile.slice(caddyfile.indexOf('{$APP_DOMAIN} {'), caddyfile.indexOf('{$AUTH_DOMAIN} {'));
    assert.match(app, /handle \/api\/\* \{\s*reverse_proxy web:4100/);
    assert.match(app, /handle \/socket\.io\/\* \{\s*reverse_proxy web:4100/);
    assert.match(app, /root \* \/srv\/site/);
    assert.doesNotMatch(app, /keycloak/);
    assert.match(dockerfile, /COPY --from=build \/srv\/app\/dist \/srv\/site/);
    const auth = caddyfile.slice(caddyfile.indexOf('{$AUTH_DOMAIN} {'));
    assert.match(auth, /@realm path \/realms\/report-farm \/realms\/report-farm\/\* \/resources\/\* \/admin\/realms\/report-farm \/admin\/realms\/report-farm\/\*/);
    assert.match(auth, /handle \{\s*respond 404/);
    assert.doesNotMatch(auth, /\/admin\/\*|\/realms\/master/);
  });

  test('the screens get the same Content Security Policy as the API, enforced unless CSP_MODE=report', () => {
    const snippet = (name) => {
      const m = new RegExp(`^\\(${name}\\) \\{\\n([\\s\\S]*?)^\\}`, 'm').exec(caddyfile);
      assert.ok(m, `no (${name}) snippet`);
      return Object.fromEntries([...m[1].matchAll(/^\theader (\S+) "([^"]*)"$/gm)].map((h) => [h[1].toLowerCase(), h[2]]));
    };
    // One snippet per mode the API accepts, each sending exactly what the API sends in that mode.
    assert.deepEqual([...caddyfile.matchAll(/^\(csp_(\w+)\) \{/gm)].map((m) => m[1]).sort(), [...CSP_MODES].sort());
    for (const mode of CSP_MODES) {
      const api = Object.fromEntries(Object.entries(securityHeaders({ NODE_ENV: 'production', CSP_MODE: mode })).filter(([k]) => k.startsWith('content-security-policy')));
      assert.deepEqual(snippet(`csp_${mode}`), api, mode);
    }
    assert.equal(snippet('csp_report')['content-security-policy-report-only'], CSP_POLICY);
    assert.equal(snippet('csp_enforce')['content-security-policy'], CSP_POLICY);
    // Picked by CSP_MODE (enforce when unset: owner's decision 2026-12-29), on the screens only, so API answers keep the
    // API's own header and never carry two.
    const app = caddyfile.slice(caddyfile.indexOf('{$APP_DOMAIN} {'), caddyfile.indexOf('{$AUTH_DOMAIN} {'));
    const screens = /\thandle \{\n\t\troot \* \/srv\/site\n([\s\S]*?)\n\t\}/.exec(app);
    assert.ok(screens, 'the screens handle');
    assert.match(screens[1], /^\t\timport csp_\{\$CSP_MODE:enforce\}$/m);
    assert.equal(caddyfile.match(/import csp_/g).length, 1);
    assert.doesNotMatch(caddyfile.replace(/^#.*$/gm, '').replace(/^\(csp_\w+\) \{[\s\S]*?^\}/gm, ''), /Content-Security-Policy/i, 'no other CSP header');
    // compose gives the proxy and the app the same setting and never an empty one: Caddy would
    // look for a snippet called csp_ and refuse to start.
    assert.match(service('proxy'), /^ {6}CSP_MODE: \$\{CSP_MODE:-enforce\}$/m);
    assert.match(block(compose, 'x-app-env', 0), /^ {2}CSP_MODE: \$\{CSP_MODE:-enforce\}$/m);
    // Unset, the API on a server enforces too, so the screens and the API agree.
    const unset = securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm' });
    assert.equal(unset['content-security-policy'], CSP_POLICY);
    assert.equal(unset['content-security-policy-report-only'], undefined);
    // No Google Fonts: the fonts are ours (app/public/fonts).
    assert.doesNotMatch(caddyfile, /fonts\.googleapis\.com|fonts\.gstatic\.com/);
  });

  test("Keycloak's user-management API answers only web and worker, at their fixed addresses", () => {
    const auth = caddyfile.slice(caddyfile.indexOf('{$AUTH_DOMAIN} {'));
    const m = /@internal_only \{\s*path ([^\n]+)\n\s*not remote_ip ([^\n]+)\n\s*\}/.exec(auth);
    assert.ok(m, 'an @internal_only matcher');
    for (const p of ['/admin/realms/report-farm', '/admin/realms/report-farm/*', '/realms/report-farm/clients-registrations/*']) assert.ok(m[1].split(/\s+/).includes(p), p);
    const allowed = m[2].trim().split(/\s+/).sort();
    const fixed = ['web', 'worker'].map((s) => /edge: \{ ipv4_address: (\S+) \}/.exec(service(s))?.[1]).sort();
    assert.deepEqual(allowed, fixed);
    // Only single addresses: a range would take in the Docker gateway that outside callers can appear as.
    for (const a of allowed) assert.match(a, /^172\.30\.10\.\d+$/);
    assert.ok(!allowed.includes('172.30.10.1'));
    // It is decided before the realm's paths are passed on.
    assert.ok(auth.indexOf('handle @internal_only') < auth.indexOf('handle @realm'));
    assert.match(auth, /handle @internal_only \{\s*respond 404/);
  });

  test('the API calls only Keycloak paths the proxy lets through', () => {
    const kc = read(join(APP, 'api', 'v1', 'iam', 'keycloak.mjs'));
    assert.match(kc, /replace\('\/realms\/', '\/admin\/realms\/'\)/);   // admin API under /admin/realms/<realm>
    assert.match(kc, /protocol\/openid-connect\//);                      // sign-in under /realms/<realm>
  });

  test('scripts that run inside Linux have Unix line endings and the right roles', () => {
    const files = ['postgres/initdb/10-report-farm.sh', 'postgres/bootstrap.sql', 'postgres/after-migrate.sql', 'Caddyfile', 'compose.yml'];
    for (const f of files) assert.ok(!read(join(DEPLOY, f)).includes('\r'), `${f} has Windows line endings`);
    const boot = read(join(DEPLOY, 'postgres', 'bootstrap.sql'));
    assert.match(boot, /CREATE ROLE farm_owner LOGIN NOSUPERUSER[^;]*CREATEROLE NOBYPASSRLS/);
    assert.match(boot, /CREATE ROLE farm_api LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS/);
    assert.match(boot, /CREATE DATABASE farm OWNER farm_owner/);
    assert.doesNotMatch(boot, /PASSWORD '/);   // passwords only arrive as psql variables
    const sh = read(join(DEPLOY, 'postgres', 'initdb', '10-report-farm.sh'));
    assert.match(sh, /-f \/report-farm\/postgres\/bootstrap\.sql/);
    assert.match(service('postgres'), /\.\/postgres:\/report-farm\/postgres:ro/);
    // bootstrap.sql must not sit in the init folder: the image would run it without its variables.
    assert.deepEqual(readdirSync(join(DEPLOY, 'postgres', 'initdb')), ['10-report-farm.sh']);
  });

  test('the demo customers hidden after migrating are the ones the migrations seed', () => {
    const after = read(join(DEPLOY, 'postgres', 'after-migrate.sql'));
    const listed = new Set([...after.matchAll(/slug IN \(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/'([a-z0-9-]+)'/g)].map((x) => x[1])));
    const seeded = new Set();
    const sqlDir = join(APP, 'api', 'v1', 'db', 'sql');
    for (const f of readdirSync(sqlDir)) {
      for (const m of read(join(sqlDir, f)).matchAll(/INSERT INTO iam\.tenant\s*\([^)]*\)\s*VALUES\s*([\s\S]*?);/g)) {
        for (const s of m[1].matchAll(/\(\s*'([a-z0-9-]+)'/g)) seeded.add(s[1]);
      }
    }
    assert.ok(seeded.size >= 4);
    assert.deepEqual([...listed].sort(), [...seeded].sort());
  });
});

test('the backup script: 35 days, dumps read back before they are kept, pruning last', () => {
  const sh = read(join(DEPLOY, 'backup.sh'));
  assert.ok(!sh.includes('\r'), 'Unix line endings');
  assert.match(sh, /^set -euo pipefail$/m);
  assert.match(sh, /KEEP_DAYS="\$\{BACKUP_KEEP_DAYS:-35\}"/);
  // FEMA's buildings: the tables stay, their rows are left out (owner's decision, 2026-12-29).
  assert.match(sh, /^dump farm farm_owner \\\n  --exclude-table-data='platform\.fema_structure\*' \\\n  --exclude-table-data-and-children='platform\.fema_structure'$/m);
  assert.match(sh, /pg_dump -U "\$login" -d "\$db" -Fc "\$@"/);
  assert.doesNotMatch(sh, /--exclude-table[= ]|--exclude-table-and-children|--schema-only/, 'no FEMA table is dropped from the schema');
  // The gateway machine's MinIO (a Docker service name) is mirrored through its 127.0.0.1 port.
  assert.match(sh, /case "\$endpoint" in \*\.\*\) host="\$endpoint" ;; \*\) host=127\.0\.0\.1 ;; esac/);
  assert.match(sh, /^dump keycloak keycloak$/m);
  assert.match(sh, /pg_restore --list/);
  assert.match(sh, /^umask 077$/m);
  // Pruning comes after every copy, so a failed run (set -e) never deletes older ones.
  assert.ok(sh.indexOf('-mtime +') > sh.lastIndexOf('mv "$tmp"'));
  assert.ok(sh.indexOf('-mtime +') > sh.indexOf('mc mirror'));
  // It never stops, starts or removes anything.
  assert.doesNotMatch(sh, /compose[^\n]*\b(down|up|stop|rm|restart)\b|--remove-orphans|docker (rm|stop|kill)/);
});

test('the demo clean-up: named target, never the development source, one transaction, scoped deletes', () => {
  const sql = read(join(DEPLOY, 'demo-cleanup.sql'));
  assert.ok(!sql.includes('\r'), 'Unix line endings');
  assert.match(sql, /^\\set ON_ERROR_STOP on$/m);
  assert.match(sql, /current_database\(\) = :'target' AND current_database\(\) <> 'farm_demo_test'/);
  assert.ok(sql.indexOf('\\if :target_ok') < sql.indexOf('BEGIN;'), 'the target is checked before anything changes');
  assert.match(sql, /^BEGIN;$/m);
  assert.match(sql, /^COMMIT;$/m);
  // Deletes only development leads, undeliverable queued mail: never FEMA, never the ledger.
  const deletes = [...sql.matchAll(/DELETE FROM (\S+)/g)].map((m) => m[1]);
  assert.deepEqual(deletes.sort(), ['email.outbox', 'sales.lead']);
  assert.match(sql, /DELETE FROM sales\.lead x\s+WHERE x\.tenant_id IN \(SELECT id FROM dev_tenant\)/);
  assert.doesNotMatch(sql, /fema_structure|DISABLE TRIGGER|session_replication_role/);
  // The development customers are the ones db-setup suspends.
  const after = read(join(DEPLOY, 'postgres', 'after-migrate.sql'));
  const dev = /slug IN \(([^)]*)\)/.exec(sql)[1];
  assert.ok(after.includes(dev), 'same development customers as after-migrate.sql');
  // Outside callers that must not run on a public server are paused, the rest fail closed.
  for (const id of ['assistant', 'webhooks', 'gateway-scan']) assert.match(sql, new RegExp(`\\('${id}',\\s+'pause'`), id);
  assert.match(sql, /COALESCE\(r\.verdict, 'pause'\) = 'pause'/);
});

test('the hosting files themselves exist where the runbook says', () => {
  for (const p of ['deploy/compose.yml', 'deploy/Caddyfile', 'deploy/production.env.example', 'deploy/check-settings.mjs',
    'deploy/postgres/bootstrap.sql', 'deploy/backup.sh', 'deploy/demo-cleanup.sql', 'deploy/postgres/after-migrate.sql', 'deploy/postgres/initdb/10-report-farm.sh',
    'app/Dockerfile', 'app/.dockerignore', 'docs/15_DEPLOYMENT.md']) {
    assert.ok(existsSync(join(ROOT, p)) && statSync(join(ROOT, p)).size > 0, p);
  }
  const doc = read(join(ROOT, 'docs', '15_DEPLOYMENT.md'));
  for (const k of [...REQUIRED, ...OPTIONAL]) assert.ok(doc.includes(k), `docs/15_DEPLOYMENT.md does not explain ${k}`);
  assert.ok(relative(ROOT, DEPLOY) === 'deploy');
});
