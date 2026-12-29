// Startup guard and response hardening: the pure rules. Nothing connects.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  isDevelopment, isProduction, startupProblems, corsOrigin, securityHeaders, publicBody, clientIp, DEV_ONLY,
  CSP_POLICY, CSP_MODES, cspMode,
} from '../../api/v1/lib/hardening.mjs';

const GOOD = Object.freeze({
  NODE_ENV: 'production', APP_ORIGIN: 'https://app.report.farm', OIDC_ISSUER_URL: 'https://auth.report.farm/realms/report-farm',
  OIDC_CLIENT_ID: 'report-farm', OIDC_CLIENT_SECRET: 's', RWR_VERTICAL: 'farm', TRUST_PROXY: '1',
  RESEND_API_KEY: 'k', EMAIL_FROM: 'a@b.c', TURNSTILE_SECRET_KEY: 't', TURNSTILE_SITE_KEY: 't', NWS_CONTACT: 'ops@b.c',
  RWR_LOCAL_KEK: 'k', WEBHOOKS_SECRET_KEY: 'k'.repeat(32), STRIPE_SECRET_KEY: 'k',
  TRIAL_CARD_SECRET: 'k'.repeat(32), EOX_TILE_CACHE_DIR: '/srv/eox-tiles',
});
const problems = (over, facts) => startupProblems({ ...GOOD, ...over }, facts);

describe('which kind of server this is', () => {
  test('only development is development; only development and test are not production', () => {
    assert.equal(isDevelopment({ NODE_ENV: 'development' }), true);
    for (const NODE_ENV of ['production', 'staging', 'test', '', undefined, 'Development', 'dev', 'development ']) {
      assert.equal(isDevelopment({ NODE_ENV }), false, String(NODE_ENV));
    }
    for (const NODE_ENV of ['production', 'staging', 'prod', '', undefined, 'Development', 'TEST']) {
      assert.equal(isProduction({ NODE_ENV }), true, String(NODE_ENV));
    }
    assert.equal(isProduction({ NODE_ENV: 'development' }), false);
    assert.equal(isProduction({ NODE_ENV: 'test' }), false);
  });
});

describe('starting up', () => {
  test('a complete production setup starts with nothing to say', () => {
    assert.deepEqual(problems({}), { errors: [], warnings: [] });
  });

  test('development is never stopped, whatever is set', () => {
    const env = { NODE_ENV: 'development', ALLOW_DEV_LOGIN: '1', CORS_ORIGIN: '*', FARM_FEATURES_ONLY: 'a' };
    assert.deepEqual(startupProblems(env, { signInConfigured: false }), { errors: [], warnings: [] });
  });

  test('each development-only setting stops a production server, and is named', () => {
    for (const k of Object.keys(DEV_ONLY)) {
      const { errors } = problems({ [k]: '1' });
      assert.equal(errors.length, 1, k);
      assert.match(errors[0], new RegExp(`development-only settings.*${k}`));
    }
    const { errors } = problems({ ALLOW_DEV_LOGIN: '1', SCAN_ADAPTERS: 'x.mjs' });
    assert.match(errors[0], /ALLOW_DEV_LOGIN, SCAN_ADAPTERS/);
  });

  test('for the 1/0 switches, empty or 0 counts as unset', () => {
    assert.deepEqual(problems({ ALLOW_DEV_LOGIN: '0', SKIP_ACCESS_GATE: '', EMAIL_RESEND_DISABLED: ' ' }).errors, []);
  });

  test('the list settings are refused with any value, even empty or 0 (FARM_FEATURES_ONLY= loads no features)', () => {
    for (const k of ['FARM_FEATURES_ONLY', 'FARM_FEATURES_EXTRA', 'SCAN_ADAPTERS', 'WEBHOOKS_TEST_RECEIVER']) {
      for (const v of ['', '0', ' ', ',']) {
        assert.match(problems({ [k]: v }).errors.join(), new RegExp(`development-only settings.*${k}`), `${k}=${JSON.stringify(v)}`);
      }
    }
  });

  test('a staging or unnamed server is held to production rules', () => {
    for (const NODE_ENV of ['staging', undefined, '']) {
      assert.match(problems({ NODE_ENV, ALLOW_DEV_LOGIN: '1' }).errors.join(), /ALLOW_DEV_LOGIN/, String(NODE_ENV));
      assert.match(problems({ NODE_ENV, CORS_ORIGIN: '*' }).errors.join(), /CORS_ORIGIN/, String(NODE_ENV));
    }
  });

  test('NODE_ENV=test still refuses development settings and needs sign-in, but is not production', () => {
    assert.match(problems({ NODE_ENV: 'test', ALLOW_DEV_LOGIN: '1' }).errors.join(), /ALLOW_DEV_LOGIN/);
    assert.match(problems({ NODE_ENV: 'test' }, { signInConfigured: false }).errors.join(), /sign-in is not configured/);
    const t = problems({ NODE_ENV: 'test', CORS_ORIGIN: '*', RWR_VERTICAL: '' });
    assert.deepEqual(t.errors, []);
    assert.match(t.warnings.join(), /NODE_ENV=test with an https APP_ORIGIN/, 'test rules on what looks public are called out');
    assert.deepEqual(problems({ NODE_ENV: 'test', APP_ORIGIN: 'http://localhost:5275' }).warnings, []);
  });

  test('sign-in and https are still required outside development', () => {
    assert.match(problems({}, { signInConfigured: false }).errors[0], /sign-in is not configured/);
    assert.match(problems({ APP_ORIGIN: 'http://app.report.farm' }).errors[0], /must use https/);
    assert.match(problems({ OIDC_ISSUER_URL: 'http://auth/realms/x' }).errors[0], /must use https/);
  });

  test('CORS * and the wrong product are refused in production', () => {
    assert.match(problems({ CORS_ORIGIN: '*' }).errors[0], /CORS_ORIGIN must not be \*/);
    assert.match(problems({ CORS_ORIGIN: 'https://a.b, *' }).errors[0], /CORS_ORIGIN/);
    // Unset means the farm product (the loader's default), so nothing to refuse.
    assert.ok(!problems({ RWR_VERTICAL: '' }).errors.some((e) => /RWR_VERTICAL/.test(e)));
    assert.match(problems({ RWR_VERTICAL: 'rwr' }).errors[0], /RWR_VERTICAL/);
    assert.deepEqual(problems({ RWR_VERTICAL: '', OPERATIONSOS_VERTICAL: 'farm' }).errors, []);
  });

  test('CORS_ORIGIN in production is one https origin', () => {
    assert.deepEqual(problems({ CORS_ORIGIN: 'https://b.report.farm' }).errors, []);
    assert.deepEqual(problems({ CORS_ORIGIN: 'https://b.report.farm/' }).errors, []);
    for (const v of ['http://evil.example', 'https://a.test,https://b.test', 'https://a.test/path', 'not a url']) {
      assert.match(problems({ CORS_ORIGIN: v }).errors.join(), /CORS_ORIGIN must be one https origin/, v);
    }
  });

  test('the bot check cannot be pointed at a stand-in in production', () => {
    assert.deepEqual(problems({ TURNSTILE_VERIFY_URL: 'https://challenges.cloudflare.com/turnstile/v0/siteverify' }).errors, []);
    for (const v of ['http://127.0.0.1:9/always-yes', 'https://challenges.cloudflare.com.evil.test/', '']) {
      assert.match(problems({ TURNSTILE_VERIFY_URL: v }).errors.join(), /TURNSTILE_VERIFY_URL/, v);
    }
  });

  test('TRUST_PROXY is 0 or 1', () => {
    assert.deepEqual(problems({ TRUST_PROXY: '0' }).errors, []);
    assert.deepEqual(problems({ TRUST_PROXY: undefined }).errors, []);
    assert.match(problems({ TRUST_PROXY: 'true' }).errors[0], /TRUST_PROXY/);
  });

  test('an unstated TRUST_PROXY warns in production: behind a proxy everyone would share one address', () => {
    assert.match(problems({ TRUST_PROXY: undefined }).warnings.join(), /TRUST_PROXY is not set/);
    assert.match(problems({ TRUST_PROXY: '' }).warnings.join(), /TRUST_PROXY is not set/);
    assert.deepEqual(problems({ TRUST_PROXY: '0' }).warnings, []);
  });

  test('missing optional settings warn, naming what will not work', () => {
    const { errors, warnings } = problems({ RESEND_API_KEY: '', TURNSTILE_SECRET_KEY: undefined });
    assert.deepEqual(errors, []);
    assert.equal(warnings.length, 2);
    assert.match(warnings.join('\n'), /RESEND_API_KEY is not set: no email/);
    assert.match(warnings.join('\n'), /TURNSTILE_SECRET_KEY is not set: self sign-up is switched off/);
  });

  test('no folder for the EOX tile cache warns (its default is inside the read-only code), never stops the server', () => {
    for (const EOX_TILE_CACHE_DIR of [undefined, '', '  ']) {
      const { errors, warnings } = problems({ EOX_TILE_CACHE_DIR });
      assert.deepEqual(errors, []);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /EOX_TILE_CACHE_DIR is not set: .*stays off/);
    }
  });
});

describe('which pages may read our answers', () => {
  test('APP_ORIGIN, as an origin', () => {
    assert.equal(corsOrigin({ NODE_ENV: 'production', APP_ORIGIN: 'https://app.report.farm/' }), 'https://app.report.farm');
    assert.equal(corsOrigin({ NODE_ENV: 'development', APP_ORIGIN: 'http://localhost:5275' }), 'http://localhost:5275');
  });
  test('CORS_ORIGIN wins when set', () => {
    assert.equal(corsOrigin({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm', CORS_ORIGIN: 'https://b.farm' }), 'https://b.farm');
  });
  test('never * in production', () => {
    assert.equal(corsOrigin({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm', CORS_ORIGIN: '*' }), 'https://a.farm');
    assert.equal(corsOrigin({ NODE_ENV: 'staging', CORS_ORIGIN: '*' }), '');
    assert.equal(corsOrigin({}), '');
    assert.equal(corsOrigin({ NODE_ENV: 'production', APP_ORIGIN: 'not a url' }), '');
  });
  test('* only in development or tests with nothing set', () => {
    assert.equal(corsOrigin({ NODE_ENV: 'development' }), '*');
    assert.equal(corsOrigin({ NODE_ENV: 'test', CORS_ORIGIN: '*' }), '*');
  });
});

describe('headers on every answer', () => {
  test('the basic set, everywhere', () => {
    const h = securityHeaders({ NODE_ENV: 'development' });
    assert.equal(h['x-content-type-options'], 'nosniff');
    assert.equal(h['referrer-policy'], 'strict-origin-when-cross-origin');
    assert.equal(h['x-frame-options'], 'DENY');
    assert.equal(h['content-security-policy'], "frame-ancestors 'none'");
    assert.match(h['permissions-policy'], /camera=\(\)/);
    assert.equal(h['strict-transport-security'], undefined, 'no HSTS in development');
  });
  test('in development the full policy only reports, and allows what the maps need', () => {
    const csp = securityHeaders({ NODE_ENV: 'development' })['content-security-policy-report-only'];
    for (const host of ['https://tiles.maps.eox.at', 'https://basemap.nationalmap.gov', 'https://challenges.cloudflare.com']) {
      assert.ok(csp.includes(host), host);
    }
    // The fonts are ours (app/public/fonts, owner's decision 2026-12-29): no Google host at all.
    assert.doesNotMatch(csp, /fonts\.googleapis\.com|fonts\.gstatic\.com|google/i);
    assert.match(csp, /style-src 'self' 'unsafe-inline';/);
    assert.match(csp, /font-src 'self' data:;/);
    assert.match(csp, /object-src 'none'/);
    // Hosts the older map screens use (found by grep of src/ and dashboard.html).
    assert.match(csp, /frame-src[^;]*https:\/\/www\.mapillary\.com/);
    assert.match(csp, /connect-src[^;]*https:\/\/graph\.mapillary\.com/);
    // Road directions and road lines go through our API (lib/osm-services.mjs); label glyphs
    // come from OpenFreeMap. None of these public servers may be reached from a page.
    assert.doesNotMatch(csp, /overpass|project-osrm|demotiles\.maplibre|fonts\.openmaptiles/);
    // Street maps: OpenFreeMap; the OSM tile server only at its one allowed address (HD 3D).
    for (const dir of ['img-src', 'connect-src']) {
      assert.match(csp, new RegExp(`${dir}[^;]*https://tiles\\.openfreemap\\.org`), dir);
      assert.match(csp, new RegExp(`${dir}[^;]*https://tile\\.openstreetmap\\.org`), dir);
    }
    assert.doesNotMatch(csp, /carto|fastly|\*\.tile\.openstreetmap/, 'CARTO and the a/b/c OSM names are gone');
    // Find my farm asks our own API for addresses (farm/geocoder.mjs), never Nominatim directly.
    assert.doesNotMatch(csp, /nominatim/);
  });
  test('no eval and no blob: scripts; unpkg.com only for pictures (browser check, 2026-12-29)', () => {
    const dir = (name) => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(CSP_POLICY)?.[1] ?? '';
    // The build takes Cesium's eval and blob: workers out (scripts/vite/cesium-csp.mjs).
    assert.doesNotMatch(dir('script-src'), /'unsafe-eval'|blob:|\*/);
    assert.match(dir('script-src'), /'wasm-unsafe-eval'/, "Cesium's workers compile WebAssembly");
    // The three-globe textures are images; no page loads a script from unpkg.
    assert.doesNotMatch(dir('script-src'), /unpkg/);
    assert.match(dir('img-src'), /https:\/\/unpkg\.com/);
    assert.match(dir('worker-src'), /^'self' blob:$/, 'MapLibre starts its worker from a blob:');
    assert.match(CSP_POLICY, /frame-ancestors 'none'/);
  });
  test('CSP_MODE: enforce by default on a server, report in development and tests, report on request', () => {
    assert.deepEqual([...CSP_MODES], ['report', 'enforce']);
    // Unset or empty: a server enforces (owner's decision 2026-12-29); a laptop and tests report.
    for (const v of [undefined, '']) {
      for (const env of ['production', 'staging', undefined]) assert.equal(cspMode({ NODE_ENV: env, CSP_MODE: v }), 'enforce', `${env}: ${v}`);
      for (const env of ['development', 'test']) assert.equal(cspMode({ NODE_ENV: env, CSP_MODE: v }), 'report', `${env}: ${v}`);
    }
    for (const env of ['production', 'development', 'test']) {
      assert.equal(cspMode({ NODE_ENV: env, CSP_MODE: 'enforce' }), 'enforce', env);
      // report: the way back on a server if a page breaks.
      assert.equal(cspMode({ NODE_ENV: env, CSP_MODE: 'report' }), 'report', env);
    }
    // Any other word means report (in development; a server refuses to start, below).
    for (const v of ['Enforce', 'on', '1']) assert.equal(cspMode({ NODE_ENV: 'development', CSP_MODE: v }), 'report', v);
    const unset = securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm' });
    assert.equal(unset['content-security-policy'], CSP_POLICY, 'a server enforces when CSP_MODE is unset');
    assert.equal(unset['content-security-policy-report-only'], undefined);
    const report = securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm', CSP_MODE: 'report' });
    assert.equal(report['content-security-policy'], "frame-ancestors 'none'");
    assert.equal(report['content-security-policy-report-only'], CSP_POLICY);
    const enforce = securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm', CSP_MODE: 'enforce' });
    assert.equal(enforce['content-security-policy'], CSP_POLICY);
    assert.equal(enforce['content-security-policy-report-only'], undefined, 'one policy, enforced');
    assert.equal(enforce['x-frame-options'], 'DENY');
  });
  test('an unknown CSP_MODE stops a server, never a laptop', () => {
    for (const v of ['Enforce', 'enforced', 'report-only', 'on', '1']) {
      assert.ok(startupProblems({ ...GOOD, CSP_MODE: v }).errors.some((e) => /^CSP_MODE must be report or enforce/.test(e)), v);
      assert.ok(startupProblems({ ...GOOD, NODE_ENV: 'test', CSP_MODE: v }).errors.some((e) => /CSP_MODE/.test(e)), `test: ${v}`);
      assert.deepEqual(startupProblems({ NODE_ENV: 'development', CSP_MODE: v }).errors, [], `development: ${v}`);
    }
    for (const v of [undefined, '', 'report', 'enforce']) assert.ok(!startupProblems({ ...GOOD, CSP_MODE: v }).errors.some((e) => /CSP_MODE/.test(e)), String(v));
  });
  test('HSTS only in production over https', () => {
    assert.equal(securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'https://a.farm' })['strict-transport-security'], 'max-age=15552000');
    assert.equal(securityHeaders({ NODE_ENV: 'production', APP_ORIGIN: 'http://a.farm' })['strict-transport-security'], undefined);
    assert.equal(securityHeaders({ NODE_ENV: 'test', APP_ORIGIN: 'https://a.farm' })['strict-transport-security'], undefined);
  });
});

describe('internal error text', () => {
  const body = { success: false, error: 'internal_error', detail: 'relation "x" does not exist', message: 'Please try again.' };
  test('kept in development', () => {
    assert.deepEqual(publicBody(500, body, { NODE_ENV: 'development' }), { body, withheld: null });
  });
  test('taken out of 5xx answers everywhere else, and handed back for the log', () => {
    for (const NODE_ENV of ['production', 'staging', 'test', undefined]) {
      const r = publicBody(502, body, { NODE_ENV });
      assert.deepEqual(r.body, { success: false, error: 'internal_error', message: 'Please try again.' }, String(NODE_ENV));
      assert.deepEqual(r.withheld, { detail: 'relation "x" does not exist' });
    }
    assert.deepEqual(publicBody(500, body, { NODE_ENV: 'production' }, ['detail', 'message']).body, { success: false, error: 'internal_error' });
  });
  test('answers below 500 and odd bodies are left alone', () => {
    const bad = { success: false, error: 'missing_columns', detail: 'supplier' };
    assert.equal(publicBody(400, bad, { NODE_ENV: 'production' }).body, bad);
    for (const b of [null, 'text', [1], { error: 'x' }]) assert.deepEqual(publicBody(500, b, {}), { body: b, withheld: null });
    assert.equal(body.detail, 'relation "x" does not exist', 'the original is not changed');
  });
});

describe('the caller\'s address', () => {
  const req = (fwd, remote = '10.0.0.9') => ({ headers: fwd === undefined ? {} : { 'x-forwarded-for': fwd }, socket: { remoteAddress: remote } });
  test('without TRUST_PROXY the header is ignored', () => {
    for (const TRUST_PROXY of [undefined, '', '0', 'true', 'yes']) {
      assert.equal(clientIp(req('1.2.3.4'), { TRUST_PROXY }), '10.0.0.9', String(TRUST_PROXY));
    }
  });
  test('with TRUST_PROXY=1 the address our proxy added (the last) is used, not what the caller wrote', () => {
    const env = { TRUST_PROXY: '1' };
    assert.equal(clientIp(req('1.2.3.4'), env), '1.2.3.4');
    assert.equal(clientIp(req('6.6.6.6, 1.2.3.4'), env), '1.2.3.4');
    assert.equal(clientIp(req(['6.6.6.6', '1.2.3.4']), env), '1.2.3.4');
    assert.equal(clientIp(req(' , '), env), '10.0.0.9');
    assert.equal(clientIp(req(undefined), env), '10.0.0.9');
    assert.equal(clientIp(req('x'.repeat(500)), env).length, 64);
  });
  test('no socket, no address', () => {
    assert.equal(clientIp({ headers: {} }, {}), null);
    assert.equal(clientIp(undefined, {}), null);
  });
});
