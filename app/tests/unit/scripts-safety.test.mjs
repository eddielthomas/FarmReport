// Scripts safety: the build writes only the farm role pack, and no script in app/scripts
// can reach another product's folder, database or production host.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { spawnSync, execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { dirname, join, resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { farmVertical, farmDbConfig, localUrl, assertFarmServer, FARM_VERTICAL } from '../../scripts/lib/safety.mjs';

const APP = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPTS = join(APP, 'scripts');
const GATE_PACK = join(APP, 'public', 'role-gate-pack.js');
const TS_PACK = join(APP, 'src', 'crm', 'lib', 'solution-pack.generated.ts');
const lf = (s) => s.replace(/\r\n/g, '\n');
const db = (extra) => ({ PGPORT: '5444', PGUSER: 'u', ...extra });

describe('which vertical the build may generate', () => {
  test('unset means farm', () => {
    assert.equal(farmVertical({}), FARM_VERTICAL);
    assert.equal(farmVertical({ RWR_VERTICAL: '' }), 'farm');
  });
  test('farm is allowed', () => assert.equal(farmVertical({ RWR_VERTICAL: 'farm' }), 'farm'));
  test('any other vertical is refused, by either setting', () => {
    assert.throws(() => farmVertical({ RWR_VERTICAL: 'rwr' }), /refusing: the active vertical is "rwr"/);
    assert.throws(() => farmVertical({ OPERATIONSOS_VERTICAL: 'pipeline' }), /refusing/);
    assert.throws(() => farmVertical({ RWR_VERTICAL: 'Farm' }), /refusing/);
  });
});

describe('which database a script may use', () => {
  test('farm databases on this machine are allowed', () => {
    assert.equal(farmDbConfig(db({ PGDATABASE: 'farm' })).database, 'farm');
    assert.equal(farmDbConfig(db({ PGDATABASE: 'farm_test' })).database, 'farm_test');
    assert.equal(farmDbConfig(db({ PGDATABASE: 'farm_s2_test' })).database, 'farm_s2_test');
    for (const h of ['localhost', '127.0.0.1', '::1', 'LOCALHOST']) assert.equal(farmDbConfig(db({ PGDATABASE: 'farm', PGHOST: h })).host, h);
  });
  test('another product\'s database is refused', () => {
    for (const name of ['rwr', 'postgres', 'farmer', 'alphageo', 'rwr_farm', 'farm-x', 'farm_rwr', 'farm_staging']) {
      assert.throws(() => farmDbConfig(db({ PGDATABASE: name })), /not a Report\.Farm database/, name);
    }
  });
  test('the other product\'s port is refused, even with a farm name', () => {
    assert.throws(() => farmDbConfig(db({ PGDATABASE: 'farm', PGPORT: '5434' })), /refusing: port 5434/);
    assert.throws(() => farmDbConfig(db({ PGDATABASE: 'farm', PGPORT: '5434', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' })), /refusing: port 5434/);
  });
  test('a database on another machine is refused unless asked for on purpose', () => {
    for (const h of ['db.example.com', '10.0.0.5', '203.0.113.7']) {
      assert.throws(() => farmDbConfig(db({ PGDATABASE: 'farm', PGHOST: h })), /is not this machine/, h);
    }
    assert.equal(farmDbConfig(db({ PGDATABASE: 'farm', PGHOST: 'db.example.com', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' })).host, 'db.example.com');
    assert.throws(() => farmDbConfig(db({ PGDATABASE: 'farm', PGHOST: 'db.example.com', FARM_SCRIPT_ALLOW_REMOTE_DB: 'yes' })), /is not this machine/);
  });
  test('there is no default database', () => {
    assert.throws(() => farmDbConfig({ PGPORT: '5444', PGUSER: 'u' }), /PGDATABASE/);
  });
});

describe('which addresses a script may call', () => {
  test('this machine is allowed', () => {
    for (const u of ['http://localhost:5180/api/v1', 'http://127.0.0.1:5275', 'https://localhost:5275', 'http://[::1]:5180']) assert.equal(localUrl(u), u);
  });
  test('anything else is refused', () => {
    for (const u of ['https://alphageo.eddiethomas.space/api/v1', 'http://localhost.example.com', 'http://10.0.0.5:5180', 'http://user@evil.com', 'ftp://localhost', 'not an address', '']) {
      assert.throws(() => localUrl(u), /refusing/, u);
    }
  });
});

// A stand-in server on this machine that answers /api/v1/vertical as a given product.
async function fakeProduct(answer) {
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/vertical' && answer) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: { id: answer } }));
    } else {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: false, error: 'vertical_unavailable' }));
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

describe('which product a local server must be', () => {
  test('a server that answers as farm is accepted', async () => {
    const s = await fakeProduct('farm');
    try { assert.equal(await assertFarmServer(`${s.origin}/api/v1`), true); } finally { await s.close(); }
  });
  test('a server that answers as another product is refused', async () => {
    const s = await fakeProduct('rwr');
    try { await assert.rejects(assertFarmServer(`${s.origin}/api/v1/`), /refusing: the server at .* answers as "rwr"/); } finally { await s.close(); }
  });
  test('a server that cannot say which product it is is refused', async () => {
    const s = await fakeProduct(null);
    try { await assert.rejects(assertFarmServer(`${s.origin}/api/v1`), /refusing/); } finally { await s.close(); }
  });
  test('nothing listening is refused', async () => {
    await assert.rejects(assertFarmServer('http://127.0.0.1:1/api/v1'), /refusing: could not confirm/);
  });
  test('another machine is refused before any request', async () => {
    let called = false;
    await assert.rejects(assertFarmServer('https://example.com/api/v1', { fetchImpl: async () => { called = true; } }), /not on this machine/);
    assert.equal(called, false);
  });
});

// Runs a script with only the given settings (no database or server settings from
// this shell), and returns its exit code and output. Async, so a stand-in server in
// this process can still answer it.
const SCRUB = /^(PG|API|BASE_URL|PREVIEW_URL|RWR_|OPERATIONSOS_|FARM_SCRIPT_|RESEND|EMAIL_|OIDC_|KEYCLOAK)/;
function runScript(file, extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !SCRUB.test(k)));
  Object.assign(env, { EMAIL_RESEND_DISABLED: '1' }, extra);
  return new Promise((done) => {
    execFile(process.execPath, [`scripts/${file}`], { cwd: APP, env, timeout: 30000 }, (err, stdout, stderr) => {
      done({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr });
    });
  });
}
const refused = (r, what) => {
  assert.equal(r.code, 2, `${what}: exit ${r.code}\n${r.stderr}${r.stdout}`);
  assert.match(r.stderr, /^\[[\w-]+\] refusing: /m, what);
  assert.doesNotMatch(r.stderr, /^\s+at /m, `${what}: printed a stack trace`);
  assert.doesNotMatch(r.stderr + r.stdout, /ECONNREFUSED/, `${what}: tried to connect`);
};

describe('the scripts that use a database refuse the wrong one before connecting', () => {
  // Port 1 has nothing listening: a script that got past its check would fail with
  // ECONNREFUSED instead of "refusing", and nothing real can be reached.
  const BAD = {
    'another product\'s database': { PGHOST: '127.0.0.1', PGPORT: '1', PGUSER: 'u', PGDATABASE: 'rwr' },
    'the other product\'s port': { PGHOST: '127.0.0.1', PGPORT: '5434', PGUSER: 'u', PGDATABASE: 'farm' },
    'another machine': { PGHOST: '203.0.113.7', PGPORT: '1', PGUSER: 'u', PGDATABASE: 'farm' },
    'no settings': {},
  };
  for (const file of ['qa-rls.mjs', 'analytics-rollup.mjs', 'email-drain-once.mjs', 'grant-access.mjs']) {
    for (const [what, env] of Object.entries(BAD)) {
      test(`${file}: ${what}`, async () => {
        const r = await runScript(file, env);
        if (what === 'no settings') {
          assert.notEqual(r.code, 0);
          assert.match(r.stderr, /database settings missing/);
          assert.doesNotMatch(r.stderr + r.stdout, /ECONNREFUSED/);
        } else refused(r, `${file} with ${what}`);
      });
    }
  }
});

describe('the scripts that call a server refuse anything but Report.Farm on this machine', () => {
  const CASES = [
    ['smoke-rbac-matrix.mjs', 'API', '/api/v1'],
    ['smoke-customer.mjs', 'API', ''],
    ['api-parity-check.mjs', 'API_BASE', ''],
    ['capture-screenshots.mjs', 'BASE_URL', ''],
  ];
  for (const [file, key, suffix] of CASES) {
    test(`${file}: another machine`, async () => refused(await runScript(file, { [key]: `https://example.com${suffix}` }), file));
    test(`${file}: another product on a local port`, async () => {
      const s = await fakeProduct('rwr');
      try {
        const r = await runScript(file, { [key]: `${s.origin}${suffix}` });
        refused(r, file);
        assert.match(r.stderr, /answers as "rwr"/);
      } finally { await s.close(); }
    });
  }
  test('qa-s7b-snap.mjs: another machine', async () => refused(await runScript('qa-s7b-snap.mjs', { PREVIEW_URL: 'https://example.com' }), 'qa-s7b-snap'));
});

describe('every script that opens a database checks it first', () => {
  const opensDb = /db\/pool\.mjs|from ['"]pg['"]|api\/v1\/(analytics|email)\//;
  test('each one uses farmDbConfig from scripts/lib/safety.mjs', () => {
    const missing = [];
    for (const name of readdirSync(SCRIPTS).filter((n) => n.endsWith('.mjs'))) {
      const src = readFileSync(join(SCRIPTS, name), 'utf8');
      if (opensDb.test(src) && !(/from '\.\/lib\/safety\.mjs'/.test(src) && /farmDbConfig\(/.test(src))) missing.push(name);
    }
    assert.deepEqual(missing, []);
  });
});


describe('the role pack generator', () => {
  test('importing it writes nothing', async () => {
    const before = [statSync(GATE_PACK).mtimeMs, statSync(TS_PACK).mtimeMs];
    await import('../../scripts/gen-role-pack.mjs');
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual([statSync(GATE_PACK).mtimeMs, statSync(TS_PACK).mtimeMs], before);
  });

  test('the farm pack renders exactly the committed files', async () => {
    const { buildClientPack, renderGatePack, renderTsPack } = await import('../../scripts/gen-role-pack.mjs');
    const { loadVertical } = await import('../../../packages/config/verticals/loader.mjs');
    const client = buildClientPack(loadVertical('farm'));
    assert.equal(client.id, 'farm');
    assert.equal(lf(renderGatePack(client, 'farm')), lf(readFileSync(GATE_PACK, 'utf8')));
    assert.equal(lf(renderTsPack(client, 'farm')), lf(readFileSync(TS_PACK, 'utf8')));
  });

  test('run with another vertical it fails clearly and writes nothing', () => {
    const before = [readFileSync(GATE_PACK, 'utf8'), readFileSync(TS_PACK, 'utf8'), statSync(GATE_PACK).mtimeMs, statSync(TS_PACK).mtimeMs];
    const env = { ...process.env, RWR_VERTICAL: 'rwr' };
    delete env.OPERATIONSOS_VERTICAL;
    const r = spawnSync(process.execPath, ['scripts/gen-role-pack.mjs'], { cwd: APP, env, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /refusing: the active vertical is "rwr"/);
    assert.deepEqual([readFileSync(GATE_PACK, 'utf8'), readFileSync(TS_PACK, 'utf8'), statSync(GATE_PACK).mtimeMs, statSync(TS_PACK).mtimeMs], before);
  });
});

describe('nothing in app/scripts points at another product', () => {
  // dev/ (the test runner and type-check) and ops/ (backup and restore) belong to other
  // engineers and are reviewed with their own work; .md files are notes, not scripts.
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) { if (dir === SCRIPTS && (name === 'dev' || name === 'ops')) continue; walk(p); }
      else if (['.mjs', '.js', '.cjs', '.py', '.ps1', '.sh', '.ts'].includes(extname(name))) files.push(p);
    }
  };
  walk(SCRIPTS);
  const FORBIDDEN = [
    [/Projects[\\/]+(RWR|AlphaGeoCore|alphageoserver)\b/i, 'another product\'s folder'],
    [/eddiethomas\.space/i, 'another product\'s production host'],
    [/NODE_TLS_REJECT_UNAUTHORIZED/, 'TLS checks turned off'],
    [/rejectUnauthorized\s*:\s*false/, 'TLS checks turned off'],
    [/PGDATABASE\s*(\?\?|\|\|)\s*['"`]/, 'a default database'],
    [/MINIO_[A-Z_]+\s*(\?\?|\|\|)\s*['"`]rwr/, 'another product\'s storage'],
    [/(\?\?|\|\|)\s*['"`]?5434\b/, 'the other product\'s database port as a default'],
    [/PGUSER\s*(\?\?|\|\|)/, 'a default database user'],
    [/RWR_RLS_TEST_PASSWORD|PASSWORD\s*(\?\?|\|\|)\s*['"`]/, 'a fixed default password'],
  ];
  test('there are scripts to check', () => assert.ok(files.length > 10));
  for (const [re, what] of FORBIDDEN) {
    test(`no ${what}`, () => {
      const hits = files.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => f.slice(APP.length + 1));
      assert.deepEqual(hits, []);
    });
  }
});

describe('npm scripts and the dev server', () => {
  const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
  test('every script file an npm script names exists', () => {
    const missing = [];
    for (const [k, cmd] of Object.entries(pkg.scripts)) {
      for (const m of cmd.matchAll(/scripts\/[\w./-]+\.(mjs|js|py)/g)) if (!existsSync(join(APP, m[0]))) missing.push(`${k}: ${m[0]}`);
    }
    assert.deepEqual(missing, []);
  });
  test('the build generates the role pack with the local settings when they exist', () => {
    assert.equal(pkg.scripts.prebuild, 'node --env-file-if-exists=.env.local scripts/gen-role-pack.mjs');
  });
  test('the Vite dev server listens on this machine unless DEV_HOST says otherwise', () => {
    const src = readFileSync(join(APP, 'vite.config.js'), 'utf8');
    const lines = src.split(/\r?\n/).filter((l) => /^\s{4}host:/.test(l));
    assert.equal(lines.length, 1);
    assert.match(lines[0], /host: process\.env\.DEV_HOST \|\| '127\.0\.0\.1',/);
  });
});
