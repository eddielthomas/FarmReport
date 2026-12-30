// Every setting the code reads is listed once in api/v1/lib/settings-catalogue.mjs, the
// development example lists them, and NODE_ENV=production refuses to start without the
// required ones (names only, never values).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SETTINGS, REQUIRED_IN_PRODUCTION, requiredProblems } from '../../api/v1/lib/settings-catalogue.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(p, 'utf8');

function namesTheCodeReads() {
  const names = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!['node_modules', '__pycache__', '.venv'].includes(e.name)) walk(p); continue; }
      if (/\.m?js$/.test(e.name)) {
        for (const m of read(p).matchAll(/process\.env\??\.([A-Z][A-Z0-9_]+)\b|process\.env\[['"]([A-Z][A-Z0-9_]+)['"]\]|\benv\??\.([A-Z][A-Z0-9_]{2,})\b/g)) names.add(m[1] ?? m[2] ?? m[3]);
      } else if (e.name.endsWith('.py')) {
        for (const m of read(p).matchAll(/os\.environ(?:\.get\(|\[)\s*['"]([A-Z][A-Z0-9_]+)['"]/g)) names.add(m[1]);
      }
    }
  };
  for (const d of ['api', 'scripts', 'services']) walk(join(APP, d));
  return names;
}

// Production settings that are all there (made-up values).
const FULL = Object.freeze(Object.fromEntries([['NODE_ENV', 'production'], ...REQUIRED_IN_PRODUCTION.map((k) => [k, `value-for-${k.toLowerCase()}`])]));

describe('the settings catalogue', () => {
  test('lists every setting the code reads', () => {
    const missing = [...namesTheCodeReads()].filter((k) => !Object.hasOwn(SETTINGS, k)).sort();
    assert.deepEqual(missing, [], `add these to api/v1/lib/settings-catalogue.mjs: ${missing.join(', ')}`);
  });
  test('every entry says what it is for and how much it is needed', () => {
    for (const [k, v] of Object.entries(SETTINGS)) {
      assert.ok(['required', 'wanted', 'optional', 'stack', 'dev', 'ops'].includes(v.need), k);
      assert.ok(v.about.length > 5, k);
      assert.equal(typeof v.secret, 'boolean', k);
    }
  });
  test('the required ones are the database, the addresses, sign-in and the two app secrets', () => {
    assert.deepEqual([...REQUIRED_IN_PRODUCTION].sort(), ['APP_ORIGIN', 'JWT_SECRET', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET', 'OIDC_ISSUER_URL',
      'PGDATABASE', 'PGHOST', 'PGPASSWORD', 'PGPORT', 'PGUSER', 'RWR_LOCAL_KEK'].sort());
    for (const k of ['PGPASSWORD', 'OIDC_CLIENT_SECRET', 'JWT_SECRET', 'RWR_LOCAL_KEK', 'STRIPE_SECRET_KEY', 'RESEND_API_KEY', 'MINIO_SECRET_KEY']) assert.equal(SETTINGS[k].secret, true, k);
  });
  test('app/.env.example names every setting a server or laptop may set', () => {
    const example = new Set([...read(join(APP, '.env.example')).matchAll(/^#?\s?([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]));
    const left = Object.keys(SETTINGS).filter((k) => !example.has(k)).sort();
    assert.deepEqual(left, [], `add to app/.env.example (empty value): ${left.join(', ')}`);
  });
  test('the deploy settings the stack gives the app are all catalogued', () => {
    const compose = read(join(APP, '..', 'deploy', 'compose.yml'));
    const app = compose.slice(compose.indexOf('x-app-env:'), compose.indexOf('\nservices:'));
    for (const m of app.matchAll(/^ {2}([A-Z][A-Z0-9_]*):/gm)) assert.ok(Object.hasOwn(SETTINGS, m[1]), m[1]);
    for (const k of REQUIRED_IN_PRODUCTION) assert.match(app, new RegExp(`^ {2}${k}:`, 'm'), `compose.yml must give the app ${k}`);
  });
});

describe('refusing to start in production', () => {
  test('nothing missing: no problem', () => assert.deepEqual(requiredProblems(FULL), []));
  test('each missing or blank required setting is named, values never', () => {
    for (const k of REQUIRED_IN_PRODUCTION) {
      for (const gone of [undefined, '', '   ']) {
        const env = { ...FULL }; if (gone === undefined) delete env[k]; else env[k] = gone;
        const p = requiredProblems(env);
        assert.equal(p.length, 1, k);
        assert.match(p[0], new RegExp(`required production settings are not set: .*\\b${k}\\b`));
      }
    }
    const p = requiredProblems({ NODE_ENV: 'production' });
    assert.match(p[0], /PGPASSWORD/);
    assert.doesNotMatch(requiredProblems({ ...FULL, JWT_SECRET: '' }).join(' '), /value-for/);
  });
  test('only NODE_ENV=production: laptops, tests and scripts are not stopped', () => {
    for (const NODE_ENV of [undefined, '', 'development', 'test', 'staging']) assert.deepEqual(requiredProblems({ NODE_ENV }), [], String(NODE_ENV));
  });
  test('a file store without its keys is refused; without a file store none are needed', () => {
    assert.deepEqual(requiredProblems({ ...FULL, MINIO_ENDPOINT: 'files.internal' }).length, 1);
    assert.match(requiredProblems({ ...FULL, MINIO_ENDPOINT: 'files.internal', MINIO_ACCESS_KEY: 'a' })[0], /MINIO_SECRET_KEY must be too/);
    assert.deepEqual(requiredProblems({ ...FULL, MINIO_ENDPOINT: 'files.internal', MINIO_ACCESS_KEY: 'a', MINIO_SECRET_KEY: 'b' }), []);
    assert.deepEqual(requiredProblems({ ...FULL, MINIO_ENDPOINT: '' }), []);
  });
  test('the server applies it before it listens', () => {
    const server = read(join(APP, 'api', 'server.mjs'));
    assert.match(server, /requiredProblems\(process\.env\)/);
    assert.ok(server.indexOf('requiredProblems(process.env)') < server.indexOf('server.listen('));
  });
});

test('every page in app/ is built (vite.config.js), apart from the unused legacy page', () => {
  const config = read(join(APP, 'vite.config.js'));
  const pages = readdirSync(APP).filter((f) => f.endsWith('.html') && f !== 'login_page.html');
  for (const p of pages) assert.match(config, new RegExp(`resolve\\(__dirname, '${p.replace('.', '\\.')}'\\)`), p);
});
