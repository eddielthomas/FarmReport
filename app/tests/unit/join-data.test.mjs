// join-data: the platform changes wave three asked for (docs/core/join-data.md).
// Database TLS, the readers' environment, the vertical loader, the import's formula
// check, the ops scripts' database check, and the settings and files that point at them.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbConfig, sslOption } from '../../api/v1/db/config.mjs';
import { readerEnv, runReader } from '../../api/v1/farm/scans/adapters.mjs';
import { loadVertical, DEFAULT_VERTICAL_ID } from '../../../packages/config/verticals/loader.mjs';
import { looksLikeFormula, readFile } from '../../api/v1/farm/features/supplier-import/rules.mjs';
import { settingsFrom } from '../../scripts/ops/backup-rules.mjs';
import { pgEnv } from '../../scripts/ops/backup-lib.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = join(APP, '..');
const read = (...p) => readFileSync(join(...p), 'utf8');
const DB = { PGPORT: '5444', PGUSER: 'farm', PGDATABASE: 'farm' };

describe('database TLS (PGSSLMODE)', () => {
  const noCa = () => { throw new Error('no file should be read'); };
  test('unset: nothing added, as before', () => {
    assert.equal(sslOption({}, noCa), undefined);
    assert.equal(sslOption({ PGSSLMODE: '' }, noCa), undefined);
    assert.equal('ssl' in dbConfig(DB), false);
  });
  test('disable is a plain connection', () => assert.equal(dbConfig({ ...DB, PGSSLMODE: 'disable' }).ssl, false));
  test('require and verify-full check the certificate and the host name', () => {
    for (const mode of ['require', 'verify-full']) {
      const ssl = sslOption({ PGSSLMODE: mode }, noCa);
      assert.deepEqual(ssl, { rejectUnauthorized: true }, mode);
    }
  });
  test('verify-ca checks the certificate but not the host name', () => {
    const ssl = sslOption({ PGSSLMODE: 'verify-ca' }, noCa);
    assert.equal(ssl.rejectUnauthorized, true);
    assert.equal(ssl.checkServerIdentity('db.example.com', {}), undefined);
  });
  test('PGSSLROOTCERT is read as the CA', () => {
    const dir = mkdtempSync(join(tmpdir(), 'join-data-'));
    try {
      const file = join(dir, 'ca.pem');
      writeFileSync(file, '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n');
      const cfg = dbConfig({ ...DB, PGSSLMODE: 'verify-full', PGSSLROOTCERT: file });
      assert.match(cfg.ssl.ca, /BEGIN CERTIFICATE/);
      assert.equal(cfg.ssl.rejectUnauthorized, true);
      assert.throws(() => dbConfig({ ...DB, PGSSLMODE: 'require', PGSSLROOTCERT: join(dir, 'missing.pem') }), /ENOENT/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('PGSSLROOTCERT=system: the public authorities, no file read, never with verify-ca', () => {
    for (const mode of ['require', 'verify-full']) assert.deepEqual(sslOption({ PGSSLMODE: mode, PGSSLROOTCERT: 'system' }, noCa), { rejectUnauthorized: true }, mode);
    assert.throws(() => sslOption({ PGSSLMODE: 'verify-ca', PGSSLROOTCERT: 'system' }, noCa), /verify-full/);
  });
  test('anything that would mean "maybe encrypted" is refused', () => {
    for (const mode of ['prefer', 'allow', 'no-verify', 'Require', 'true', 'verify_full']) {
      assert.throws(() => dbConfig({ ...DB, PGSSLMODE: mode }), /PGSSLMODE .* is not supported/, mode);
    }
  });
});

describe("the Python readers never see the server's secrets", () => {
  const SECRETS = {
    PGPASSWORD: 's1', JWT_SECRET: 's2', RWR_LOCAL_KEK: 's3', OIDC_CLIENT_SECRET: 's4', STRIPE_SECRET_KEY: 's5',
    STRIPE_WEBHOOK_SECRET: 's6', RESEND_API_KEY: 's7', ANTHROPIC_API_KEY: 's8', WEBHOOKS_SECRET_KEY: 's9',
    TURNSTILE_SECRET_KEY: 's10', KEYCLOAK_ADMIN_CLIENT_SECRET: 's11', MINIO_SECRET_KEY: 's12', ASTERRA_PASSWORD: 's13',
    ALPHAGEO_HARVEST_TOKEN: 's14', AWS_SECRET_ACCESS_KEY: 's15', AWS_ACCESS_KEY_ID: 's16', BACKUP_ENCRYPTION_KEY: 's17',
    PGUSER: 'farm', PGHOST: 'db', DATABASE_URL: 'postgres://x:y@h/d', NODE_OPTIONS: '--require x', SOMETHING_NEW: 'x',
  };
  test('only what Python, the map library and the readers read is passed', () => {
    const env = readerEnv({
      ...SECRETS, NODE_ENV: 'production', Path: 'C:\\py', SystemRoot: 'C:\\Windows', TEMP: 'C:\\t', HOME: '/h',
      GDAL_CACHEMAX: '512', CPL_DEBUG: 'ON', CROP_READER_THREADS: '4', ELEVATION_TILES: 'http://x/{t}.tif',
      http_proxy: 'http://proxy:3128', CURL_CA_BUNDLE: '/ca.pem', PYTHONPATH: '/p', VIRTUAL_ENV: '/v',
      FAKE_READER_LOG: '/log', LIFECYCLE_READER_MARK: '/m',
    });
    for (const k of Object.keys(SECRETS)) assert.equal(env[k], undefined, k);
    assert.deepEqual(Object.keys(env).sort(), ['CPL_DEBUG', 'CROP_READER_THREADS', 'CURL_CA_BUNDLE', 'ELEVATION_TILES', 'GDAL_CACHEMAX',
      'HOME', 'PYTHONPATH', 'Path', 'SystemRoot', 'TEMP', 'VIRTUAL_ENV', 'http_proxy'].sort());
  });
  test("the test stand-ins' settings are not passed in production", () => {
    const stand = { FAKE_READER_MODE_FILE: '/a', FAKE_READER_LOG: '/b', FAKE_LAND_MODE_FILE: '/c', LIFECYCLE_READER_MARK: '/d' };
    for (const NODE_ENV of ['development', 'test', undefined]) assert.deepEqual(readerEnv({ ...stand, NODE_ENV }), { ...stand }, String(NODE_ENV));
    assert.deepEqual(readerEnv({ ...stand, NODE_ENV: 'production' }), {});
  });
  test('a secret set in the server is not visible to a real reader process', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'join-data-'));
    const saved = { ...process.env };
    try {
      const script = join(dir, 'show-env.mjs');
      writeFileSync(script, [
        "process.stdin.resume(); process.stdin.on('end', () => {",
        "  console.log(JSON.stringify({ type: 'env', keys: Object.keys(process.env) }));",
        "  console.log(JSON.stringify({ type: 'done' }));",
        '});', 'process.stdin.on(\'data\', () => {});',
      ].join('\n'));
      Object.assign(process.env, SECRETS, { GDAL_CACHEMAX: '256' });
      let row = null;
      await runReader(process.execPath, [script], { zones: [] }, (r) => { row = r; });
      assert.equal(row?.type, 'env');
      const seen = new Set(row.keys.map((k) => k.toUpperCase()));
      for (const k of Object.keys(SECRETS)) assert.equal(seen.has(k), false, `${k} reached the reader`);
      assert.ok(seen.has('PATH'), 'PATH is passed');
      assert.ok(seen.has('GDAL_CACHEMAX'), 'map library settings are passed');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
      rmSync(dir, { recursive: true, force: true });
    }
  });
  test('the readers spawn with that environment', () => {
    const src = read(APP, 'api', 'v1', 'farm', 'scans', 'adapters.mjs');
    assert.equal((src.match(/spawn\(/g) ?? []).length, 1, 'one spawn, in runReader');
    assert.match(src, /spawn\(command, args, \{[^}]*env: readerEnv\(\)/);
    assert.match(read(APP, 'api', 'v1', 'farm', 'land', 'sources.mjs'), /import \{ runReader \} from '\.\.\/scans\/adapters\.mjs'/);
  });
});

describe('the vertical loader', () => {
  test('defaults to farm', () => {
    assert.equal(DEFAULT_VERTICAL_ID, 'farm');
    assert.equal(loadVertical().id, 'farm');
    assert.equal(loadVertical('').id, 'farm');
    assert.equal(loadVertical(undefined).id, 'farm');
    assert.equal(loadVertical(' FARM ').id, 'farm');
  });
  test('a known pack still loads', () => assert.equal(loadVertical('rwr').id, 'rwr'));
  test('an unknown id throws instead of becoming another product', () => {
    for (const id of ['farms', 'bogus', '../farm', 'farm.yaml', 'solution-pack.schema']) {
      assert.throws(() => loadVertical(id), /unknown vertical/, id);
    }
  });
  test('the active vertical is farm when nothing is set', async () => {
    const saved = [process.env.RWR_VERTICAL, process.env.OPERATIONSOS_VERTICAL];
    delete process.env.RWR_VERTICAL; delete process.env.OPERATIONSOS_VERTICAL;
    try {
      const { activeVerticalId, getActiveVertical } = await import('../../../packages/config/verticals/index.mjs');
      assert.equal(activeVerticalId(), 'farm');
      assert.equal(getActiveVertical().id, 'farm');
    } finally {
      if (saved[0] !== undefined) process.env.RWR_VERTICAL = saved[0];
      if (saved[1] !== undefined) process.env.OPERATIONSOS_VERTICAL = saved[1];
    }
  });
});

describe("the import's formula check runs on the name as it is stored", () => {
  test('marks the cleaner keeps, and look-alike signs, do not hide a formula', () => {
    for (const bad of ['\u2066=SUM(1)', '\u2067+1', '\u2069@A1', '\u061C=1', '\u00A0=1', '\u3000=1', '\uFE66HYPERLINK("x")', '\u207C1', '\uFE62 1', '\uFE63Farm']) {
      assert.ok(looksLikeFormula(bad), JSON.stringify(bad));
    }
    for (const fine of ['Farm = good', 'Hill-Farm', 'A+B Growers', 'x@y', '', '\u2066Hill Farm', 7, null]) assert.ok(!looksLikeFormula(fine), JSON.stringify(fine));
  });
  test('a control character or direction mark in front is caught in a file', () => {
    const head = 'supplier,farm name,crops,acres,region';
    for (const lead of ['\u0001', '\u202E', '\u2066', '\u200F\u0007']) {
      const f = readFile(`${head}\n${lead}=SUM(1),Hill Farm,corn,10,West\nAcme,${lead}@cmd,corn,10,West\n`);
      assert.equal(f.error, undefined);
      for (const row of f.rows) assert.ok(row.problems.some((p) => p.code === 'looks_like_formula'), `${JSON.stringify(lead)} line ${row.line}`);
    }
  });
});

describe('the ops scripts check their database like every other script', () => {
  const base = { BACKUP_DIR: '/b', ...DB };
  test('a Report.Farm database on this machine is fine', () => {
    assert.equal(settingsFrom(base).targets[0].conn.database, 'farm');
    assert.equal(settingsFrom({ ...base, PGHOST: '127.0.0.1', PGDATABASE: 'farm_s2_test' }).targets[0].conn.database, 'farm_s2_test');
  });
  test("the other product's port, another database name, or another machine is refused", () => {
    assert.throws(() => settingsFrom({ ...base, PGPORT: '5434' }), /refusing: port 5434/);
    assert.throws(() => settingsFrom({ ...base, PGDATABASE: 'rwr' }), /not a Report\.Farm database/);
    assert.throws(() => settingsFrom({ ...base, PGHOST: 'postgres' }), /is not this machine/);
  });
  test('the production server allows its own database on purpose', () => {
    assert.equal(settingsFrom({ ...base, PGHOST: 'postgres', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' }).targets[0].conn.host, 'postgres');
  });
  test('the refusal says what the production server needs', () => {
    assert.throws(() => settingsFrom({ ...base, PGHOST: 'postgres' }), /FARM_SCRIPT_ALLOW_REMOTE_DB=1 in the backup settings file/);
  });
  test('PGSSLMODE means the same to the backup as to the API: require is checked', () => {
    const remote = { ...base, PGHOST: 'db.example.com', FARM_SCRIPT_ALLOW_REMOTE_DB: '1' };
    const farm = settingsFrom({ ...remote, PGSSLMODE: 'require' }).targets[0].conn;
    assert.equal(farm.sslmode, 'verify-full', "libpq's require would check nothing");
    assert.equal(pgEnv(farm).PGSSLMODE, 'verify-full', 'pg_dump and pg_restore are given verify-full');
    assert.equal(settingsFrom({ ...remote, PGSSLMODE: 'require', PGSSLROOTCERT: 'system' }).targets[0].conn.sslrootcert, 'system');
    assert.equal(settingsFrom({ ...remote, PGSSLMODE: 'verify-ca' }).targets[0].conn.sslmode, 'verify-ca');
    assert.equal(settingsFrom({ ...remote, PGSSLMODE: 'disable' }).targets[0].conn.sslmode, 'disable');
    assert.equal('sslmode' in settingsFrom(base).targets[0].conn, false, 'unset: nothing added');
    // Half-encrypted modes are refused here too; the CA file is the tools' to read.
    for (const mode of ['prefer', 'allow']) assert.throws(() => settingsFrom({ ...base, PGSSLMODE: mode }), /PGSSLMODE .* is not supported/, mode);
    assert.equal(settingsFrom({ ...base, PGSSLMODE: 'verify-full', PGSSLROOTCERT: '/nowhere/ca.pem' }).targets[0].conn.sslrootcert, '/nowhere/ca.pem');
    // The Keycloak database: without its own sslmode it follows PGSSLMODE; with one, libpq's meaning.
    const kc = (url) => settingsFrom({ ...remote, PGSSLMODE: 'require', BACKUP_KEYCLOAK_DATABASE_URL: url }).targets[1].conn.sslmode;
    assert.equal(kc('postgres://kc:x@db.example.com/keycloak'), 'verify-full');
    assert.equal(kc('postgres://kc:x@db.example.com/keycloak?sslmode=require'), 'require');
  });
  test('both scripts go through it', () => {
    for (const f of ['backup.mjs', 'restore-check.mjs']) assert.match(read(APP, 'scripts', 'ops', f), /settingsFrom\(process\.env\)/, f);
  });
});

describe('settings and files that point the way', () => {
  test('.env.example names every setting the packages asked for', () => {
    const text = read(APP, '.env.example');
    for (const k of ['DEV_HOST', 'FARM_SCRIPT_ALLOW_REMOTE_DB', 'RWR_VERTICAL=farm', 'PGHOST', 'PGPORT', 'PGUSER', 'PGPASSWORD', 'PGDATABASE',
      'PGSSLMODE', 'PGSSLROOTCERT', 'API_HOST', 'MIGRATE_ON_BOOT', 'TURNSTILE_SECRET_KEY', 'TURNSTILE_VERIFY_URL',
      'BACKUP_DIR', 'BACKUP_KEYCLOAK_DATABASE_URL', 'BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY',
      'BACKUP_S3_SECRET_KEY', 'BACKUP_S3_REGION', 'BACKUP_ENCRYPTION_KEY', 'BACKUP_KEEP_DAYS', 'BACKUP_PG_BIN']) {
      assert.match(text, new RegExp(`^#? ?${k}`, 'm'), k);
    }
    assert.match(text, /contact form answers 503/);
    assert.match(text, /contact limits/, 'TRUST_PROXY says the contact limit depends on it');
    assert.doesNotMatch(text, /unset means rwr/);
  });
  test('npm run backup and backup:check', () => {
    const { scripts } = JSON.parse(read(APP, 'package.json'));
    assert.equal(scripts.backup, 'node scripts/ops/backup.mjs');
    assert.equal(scripts['backup:check'], 'node scripts/ops/restore-check.mjs');
  });
  test('the Dockerfile and .dockerignore keep Unix line endings', () => {
    const rules = read(ROOT, '.gitattributes');
    assert.match(rules, /^app\/Dockerfile text eol=lf$/m);
    assert.match(rules, /^app\/\.dockerignore text eol=lf$/m);
  });
  test('the README and the clone plan no longer send people to the removed seed scripts', () => {
    const readme = read(APP, 'README.md');
    assert.doesNotMatch(readme, /seed-postgis\.mjs +#|npm run seed\b/);
    assert.match(readme, /docs\/core\/scripts-safety\.md/);
    assert.match(read(ROOT, 'docs', '01_CLONE_PLAN.md'), /docs\/core\/scripts-safety\.md/);
  });
  test('the two migrations are in place', () => {
    const sql = (f) => read(APP, 'api', 'v1', 'db', 'sql', f);
    assert.match(sql('392_gateway_ref.sql'), /CREATE TABLE IF NOT EXISTS farm\.gateway_ref/);
    assert.match(sql('392_gateway_ref.sql'), /CREATE POLICY tenant_iso ON farm\.gateway_ref/);
    assert.match(sql('393_report_library_index.sql'), /CREATE INDEX IF NOT EXISTS farm_report_tenant_created_idx\s+ON farm\.report \(tenant_id, created_at DESC, id DESC\)/);
  });
});
