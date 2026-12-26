// Backups and the restore check, end to end, on this run's own throwaway databases.
//
//   node scripts/dev/test.mjs tests/integration/backups.test.mjs
//
// Needs the PostgreSQL client tools (pg_dump, pg_restore): on PATH, in BACKUP_PG_BIN, or
// in a standard Windows install folder. Skipped when they are not found. The off-box
// store is a small in-memory S3 stand-in on this run's own port; nothing leaves the machine.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { verifyArchive } from '../../scripts/ops/backup-lib.mjs';
import { stampOf } from '../../scripts/ops/backup-rules.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DB = {
  host: process.env.TEST_PGHOST ?? '127.0.0.1',
  port: Number(process.env.TEST_PGPORT ?? 5444),
  user: process.env.TEST_PGUSER ?? 'farm',
  password: process.env.TEST_PGPASSWORD ?? 'farm',
};
const NAME = process.env.TEST_PGDATABASE ?? 'farm_test';
const KC = NAME.replace(/_test$/, '_kc_test');
if (!/_test$/.test(NAME) || !/_test$/.test(KC)) throw new Error(`refusing to use database "${NAME}": the name must end in _test`);
if (DB.port === 5434) throw new Error('refusing to use port 5434: that is the RWR database');
const S3_PORT = Number(process.env.TEST_PORT_BASE ?? 5600) + 1;
// Two short-lived login roles for the role checks; dropped in after().
const NOSUPER = `${NAME}_nosu`; const NOCREATE = `${NAME}_nocr`;

function findPgBin() {
  if (process.env.BACKUP_PG_BIN) return process.env.BACKUP_PG_BIN;
  if (spawnSync('pg_dump', ['--version']).status === 0) return '';
  const root = 'C:/Program Files/PostgreSQL';
  if (existsSync(root)) {
    for (const v of readdirSync(root).sort((a, b) => Number(b) - Number(a))) {
      if (existsSync(join(root, v, 'bin', 'pg_dump.exe'))) return join(root, v, 'bin');
    }
  }
  return null;
}
const PG_BIN = findPgBin();
const skip = PG_BIN === null ? 'pg_dump not found (set BACKUP_PG_BIN)' : false;

// ---- an in-memory S3 stand-in: PUT, HEAD, GET, DELETE and ListObjectsV2 -------------------
const objects = new Map();   // key -> { body, at }
let s3;
const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const etag = (b) => `"${createHash('md5').update(b).digest('hex')}"`;
function startS3() {
  s3 = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const [, bucket, ...rest] = u.pathname.split('/');
    const key = decodeURIComponent(rest.join('/'));
    const chunks = []; for await (const c of req) chunks.push(c);
    if (bucket !== 'farm-backups') { res.writeHead(404); return res.end(); }
    if (!key && req.method === 'GET' && u.searchParams.get('list-type') === '2') {
      const prefix = u.searchParams.get('prefix') ?? '';
      const list = [...objects].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
      res.writeHead(200, { 'content-type': 'application/xml' });
      return res.end(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${list.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${
        list.map(([k, o]) => `<Contents><Key>${esc(k)}</Key><LastModified>${o.at.toISOString()}</LastModified><ETag>${esc(etag(o.body))}</ETag><Size>${o.body.length}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')
      }</ListBucketResult>`);
    }
    const o = objects.get(key);
    if (req.method === 'PUT') { const body = Buffer.concat(chunks); objects.set(key, { body, at: new Date() }); res.writeHead(200, { etag: etag(body) }); return res.end(); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    if (!o) { res.writeHead(404, { 'content-type': 'application/xml' }); return res.end(req.method === 'HEAD' ? undefined : '<Error><Code>NoSuchKey</Code></Error>'); }
    const headers = { 'content-length': o.body.length, etag: etag(o.body), 'last-modified': o.at.toUTCString(), 'content-type': 'application/octet-stream' };
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : o.body);
  });
  return new Promise((r) => s3.listen(S3_PORT, '127.0.0.1', r));
}

// ---- helpers ---------------------------------------------------------------------------
let dir; let farm; const KEY = randomBytes(32).toString('hex');
const baseEnv = () => {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(PG|BACKUP_)/.test(k)));
  return {
    ...env, PGHOST: DB.host, PGPORT: String(DB.port), PGUSER: DB.user, PGPASSWORD: DB.password, PGDATABASE: NAME,
    BACKUP_DIR: dir, BACKUP_PG_BIN: PG_BIN ?? '',
    BACKUP_KEYCLOAK_DATABASE_URL: `postgres://${DB.user}:${DB.password}@${DB.host}:${DB.port}/${KC}`,
    BACKUP_S3_ENDPOINT: `http://127.0.0.1:${S3_PORT}`, BACKUP_S3_BUCKET: 'farm-backups',
    BACKUP_S3_ACCESS_KEY: 'test-access', BACKUP_S3_SECRET_KEY: 'test-secret', BACKUP_ENCRYPTION_KEY: KEY,
  };
};
function script(file, args = [], env = baseEnv()) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join('scripts', 'ops', file), ...args], { cwd: APP, env });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}
const backup = (env) => script('backup.mjs', [], env);
const check = (args, env) => script('restore-check.mjs', args, env);
const dumps = async (label) => (await readdir(dir)).filter((n) => n.startsWith(`${label}-`) && n.endsWith('.dump')).sort();
// Only this run's own databases: other test runs share the server.
const scratchLeft = async () => (await farm.query(`SELECT datname FROM pg_database WHERE datname LIKE '%\\_restore\\_%' AND (starts_with(datname, $1) OR starts_with(datname, $2))`, [`${NAME}_`, `${KC}_`])).rows.map((r) => r.datname);
const checksKept = async () => (await readdir(join(dir, 'restore-checks')).catch(() => [])).length;
const tick = () => new Promise((r) => setTimeout(r, 1100));   // dump names carry whole seconds

async function adminQuery(sql) {
  const c = new pg.Client({ ...DB, database: 'postgres' });
  await c.connect();
  try { await c.query(sql); } finally { await c.end(); }
}

before(async () => {
  if (skip) return;
  dir = await mkdtemp(join(tmpdir(), 'backups-it-'));
  await startS3();
  for (const n of [NAME, KC]) {
    await adminQuery(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`);
    await adminQuery(`CREATE DATABASE ${n}`);
  }
  farm = new pg.Pool({ ...DB, database: NAME, max: 2 });
  await farm.query('CREATE EXTENSION IF NOT EXISTS postgis; CREATE EXTENSION IF NOT EXISTS pgcrypto;');
  const { runMigrations } = await import('../../api/v1/db/migrate.mjs');
  await runMigrations(farm, { log: () => {} });
  // A stand-in for Keycloak's database: its Liquibase ledger and one table of its own.
  const kc = new pg.Client({ ...DB, database: KC });
  await kc.connect();
  await kc.query(`CREATE TABLE databasechangelog (id text, author text, filename text);
    INSERT INTO databasechangelog VALUES ('1.0.0.Final-KEYCLOAK-5461', 'sthorger', 'META-INF/jpa-changelog-1.0.0.Final.xml'), ('26.0.0-x', 'keycloak', 'META-INF/jpa-changelog-26.0.0.xml');
    CREATE TABLE realm (id text PRIMARY KEY, name text); INSERT INTO realm VALUES ('a', 'master'), ('b', 'report-farm');`);
  await kc.end();
}, { timeout: 300_000 });

after(async () => {
  if (skip) return;
  await farm?.end().catch(() => {});
  for (const r of [NOSUPER, NOCREATE]) await adminQuery(`DROP ROLE IF EXISTS ${r}`).catch(() => {});
  for (const n of [NAME, KC]) await adminQuery(`DROP DATABASE IF EXISTS ${n} WITH (FORCE)`).catch(() => {});
  await new Promise((r) => (s3 ? s3.close(r) : r()));
  if (dir) await rm(dir, { recursive: true, force: true });
});

// ---- tests -----------------------------------------------------------------------------

test('a backup run dumps both databases, records them and copies them off encrypted', { skip, timeout: 300_000 }, async () => {
  const r = await backup();
  assert.equal(r.code, 0, r.err);
  const [f] = await dumps('farm'); const [k] = await dumps('keycloak');
  assert.ok(f && k, 'both dumps are on disk');
  const rec = JSON.parse(await readFile(join(dir, `${f}.json`), 'utf8'));
  assert.match(rec.sha256, /^[0-9a-f]{64}$/);
  assert.ok(rec.counts['platform.capability'] > 0, 'row counts recorded');
  assert.equal(rec.migrations.table, 'public._migrations');
  assert.ok(rec.migrations.ids.includes('341_platform_catalogue_seed.sql'));
  assert.equal(rec.offbox.key, `farm/${f}.enc`);
  const krec = JSON.parse(await readFile(join(dir, `${k}.json`), 'utf8'));
  assert.equal(krec.migrations.table, 'public.databasechangelog');
  assert.deepEqual(krec.counts, { 'public.databasechangelog': 2, 'public.realm': 2 });

  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.dumps.map((d) => d.file).sort(), [f, k].sort());
  assert.equal(manifest.keep_days, 35);
  assert.ok(manifest.dumps.every((d) => d.offbox && !d.counts), 'the manifest is a summary');

  assert.deepEqual([...objects.keys()].sort(), [`farm/${f}.enc`, `farm/${f}.json.enc`, `keycloak/${k}.enc`, `keycloak/${k}.json.enc`].sort());
  for (const [key, o] of objects) {
    assert.equal(o.body.subarray(0, 4).toString(), 'RFB2', key);
    assert.ok(!o.body.includes('PGDMP') && !o.body.includes('platform.capability'), `${key} is not readable off the box`);
  }
  assert.doesNotMatch(r.err, /test-secret|password=farm/, 'no secret in the log');
  assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith('.')), [], 'no temp files or lock left');
});

test('the restore check loads the newest dumps into throwaway databases and finds them whole', { skip, timeout: 300_000 }, async () => {
  // Rows added after the backup must not matter: the check compares with the dump's own moment.
  await farm.query(`INSERT INTO platform.capability_check (capability_id, gate, evidence) SELECT id, 'tests', 'after the backup' FROM platform.capability LIMIT 3 ON CONFLICT DO NOTHING`);
  const r = await check([]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /PASS farm row counts \d+ tables, \d+ rows, all as backed up/);
  assert.match(r.out, /PASS farm migrations \d+ applied/);
  assert.match(r.out, /INFO farm code the backup has every migration in this code/);
  assert.match(r.out, /PASS keycloak row counts 2 tables, 4 rows/);
  assert.match(r.out, /PASS keycloak migrations 2 applied/);
  assert.match(r.out, /RESULT: PASS/);
  assert.deepEqual(await scratchLeft(), [], 'throwaway databases are dropped');
  const saved = await readdir(join(dir, 'restore-checks'));
  assert.equal(saved.length, 1);
  assert.equal(JSON.parse(await readFile(join(dir, 'restore-checks', saved[0]), 'utf8')).ok, true);
});

test('the restore check works from the off-box copy, and only with the right key', { skip, timeout: 300_000 }, async () => {
  const r = await check(['--offbox']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(r.out, /PASS farm row counts/);
  assert.match(r.out, /PASS keycloak row counts/);
  const wrong = await check(['--offbox'], { ...baseEnv(), BACKUP_ENCRYPTION_KEY: randomBytes(32).toString('hex') });
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /FAIL farm found .*could not be decrypted/);
  assert.deepEqual(await scratchLeft(), []);
  assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith('.')), []);
});

test('retention prunes old dumps here and off the box, and leaves other files alone', { skip, timeout: 300_000 }, async () => {
  const old = 'farm-20250101T000000Z.dump';
  await writeFile(join(dir, old), 'old'); await writeFile(join(dir, `${old}.json`), '{}');
  await writeFile(join(dir, 'notes.txt'), 'keep me');
  objects.set(`farm/${old}.enc`, { body: Buffer.from('x'), at: new Date() });
  objects.set(`farm/${old}.json.enc`, { body: Buffer.from('x'), at: new Date() });
  objects.set('farm/unrelated.bin', { body: Buffer.from('x'), at: new Date() });
  await tick();
  const r = await backup();
  assert.equal(r.code, 0, r.err);
  const files = await readdir(dir);
  assert.ok(!files.includes(old) && !files.includes(`${old}.json`), 'old local dump pruned');
  assert.ok(files.includes('notes.txt'));
  assert.equal((await dumps('farm')).length, 2, 'both recent dumps kept');
  assert.ok(!objects.has(`farm/${old}.enc`) && !objects.has(`farm/${old}.json.enc`), 'old off-box copy pruned');
  assert.ok(objects.has('farm/unrelated.bin'));
  objects.delete('farm/unrelated.bin');
  // Dumps younger than the retention are never pruned, however short it is.
  await tick();
  const short = await backup({ ...baseEnv(), BACKUP_KEEP_DAYS: '1' });
  assert.equal(short.code, 0, short.err);
  assert.equal((await dumps('farm')).length, 3, 'nothing is under a day old enough to prune');
});

test('a damaged dump fails the check, and the throwaway database is still dropped', { skip, timeout: 300_000 }, async () => {
  const f = (await dumps('farm')).at(-1);
  const file = join(dir, f);
  const good = await readFile(file);
  try {
    const bad = Buffer.from(good); bad[Math.floor(bad.length / 2)] ^= 0xff;
    await writeFile(file, bad);
    let r = await check([]);
    assert.equal(r.code, 1);
    assert.match(r.out, /FAIL farm checksum/);
    assert.match(r.out, /PASS keycloak row counts/);

    // Cut short with a matching checksum: pg_restore itself must fail.
    const cut = good.subarray(0, Math.floor(good.length / 3));
    await writeFile(file, cut);
    const rec = JSON.parse(await readFile(`${file}.json`, 'utf8'));
    await writeFile(`${file}.json`, JSON.stringify({ ...rec, sha256: createHash('sha256').update(cut).digest('hex') }));
    r = await check([]);
    assert.equal(r.code, 1);
    assert.match(r.out, /FAIL farm restore/);
    assert.deepEqual(await scratchLeft(), []);
    await writeFile(`${file}.json`, JSON.stringify(rec));
  } finally { await writeFile(file, good); }
});

test('settings: wrong ones stop the run, missing ones make it incomplete, a running one blocks', { skip, timeout: 300_000 }, async () => {
  assert.equal((await backup({ ...baseEnv(), BACKUP_DIR: '' })).code, 2);
  assert.equal((await backup({ ...baseEnv(), BACKUP_S3_SECRET_KEY: '' })).code, 2, 'half an off-box setting');
  assert.equal((await backup({ ...baseEnv(), BACKUP_KEEP_DAYS: 'forever' })).code, 2);
  assert.equal((await backup({ ...baseEnv(), BACKUP_PG_BIN: join(dir, 'nowhere') })).code, 2, 'pg_dump missing');
  assert.equal((await check(['--offbox'], { ...baseEnv(), BACKUP_S3_ENDPOINT: '', BACKUP_S3_BUCKET: '', BACKUP_S3_ACCESS_KEY: '', BACKUP_S3_SECRET_KEY: '', BACKUP_ENCRYPTION_KEY: '' })).code, 2);
  assert.equal((await check(['--everything'])).code, 2);

  await tick();
  const before = (await dumps('farm')).length;
  const bare = await backup({ ...baseEnv(), BACKUP_KEYCLOAK_DATABASE_URL: '', BACKUP_S3_ENDPOINT: '', BACKUP_S3_BUCKET: '', BACKUP_S3_ACCESS_KEY: '', BACKUP_S3_SECRET_KEY: '', BACKUP_ENCRYPTION_KEY: '' });
  assert.equal(bare.code, 3, 'dumped, but incomplete');
  assert.match(bare.err, /sign-in database was not backed up/);
  assert.match(bare.err, /no copy left this machine/);
  assert.equal((await dumps('farm')).length, before + 1);

  const owner = (o) => writeFile(join(dir, '.backup.lock', 'owner.json'), JSON.stringify({ host: hostname(), started_at: new Date().toISOString(), ...o }));
  await mkdir(join(dir, '.backup.lock'));
  await owner({ pid: process.pid });                    // this process is alive
  assert.equal((await backup()).code, 4);
  assert.equal((await check([])).code, 4);
  await owner({ pid: 999999 });                         // gone: taken over
  await tick();
  assert.equal((await backup()).code, 0);
  // A live process id in a lock older than 12 hours (an id reused after a crash or reboot)
  // does not block backups for ever.
  await mkdir(join(dir, '.backup.lock'));
  await owner({ pid: process.pid, started_at: new Date(Date.now() - 13 * 3_600_000).toISOString() });
  await tick();
  const r = await backup();
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /lock_taken_over/);
});

test('a dump cut short near its end is caught by reading the whole archive', { skip, timeout: 300_000 }, async () => {
  const f = (await dumps('farm')).at(-1);
  const good = await readFile(join(dir, f));
  const env = { ...process.env, PGPASSWORD: DB.password };
  await verifyArchive(PG_BIN, join(dir, f), env);
  const cutFile = join(dir, 'cut95.bin');
  try {
    await writeFile(cutFile, good.subarray(0, Math.floor(good.length * 0.95)));
    await assert.rejects(verifyArchive(PG_BIN, cutFile, env), /pg_restore failed/);
  } finally { await rm(cutFile, { force: true }); }
});

test('pruning still happens for a database that is not set up, and when a dump fails', { skip, timeout: 300_000 }, async () => {
  const kOld = ['keycloak-20240101T000000Z.dump', 'keycloak-20240102T000000Z.dump']; const fOld = 'farm-20240101T000000Z.dump';
  for (const n of [...kOld, fOld]) { await writeFile(join(dir, n), 'old'); await writeFile(join(dir, `${n}.json`), '{}'); }
  objects.set(`keycloak/${kOld[0]}.enc`, { body: Buffer.from('x'), at: new Date() });
  objects.set(`keycloak/${kOld[0]}.json.enc`, { body: Buffer.from('x'), at: new Date() });
  // No Keycloak setting, and the farm dump fails (its database does not exist).
  await tick();
  const r = await backup({ ...baseEnv(), BACKUP_KEYCLOAK_DATABASE_URL: '', PGDATABASE: `${NAME}_gone_test` });
  assert.equal(r.code, 1, r.err);
  const files = await readdir(dir);
  for (const n of [...kOld, fOld]) assert.ok(!files.includes(n) && !files.includes(`${n}.json`), `${n} pruned`);
  assert.ok(!objects.has(`keycloak/${kOld[0]}.enc`) && !objects.has(`keycloak/${kOld[0]}.json.enc`), 'old off-box copy pruned');
  assert.ok((await dumps('keycloak')).length >= 1 && (await dumps('farm')).length >= 1, 'the newest of each is kept');
});

test('an off-box copy moved under another name is refused; a future-dated one is ignored', { skip, timeout: 300_000 }, async () => {
  const k = [...objects.keys()].filter((x) => /^keycloak\/.*\.dump\.enc$/.test(x)).sort().at(-1);
  const forge = (stamp) => {
    const n = `farm/farm-${stamp}.dump`;
    objects.set(`${n}.enc`, objects.get(k)); objects.set(`${n}.json.enc`, objects.get(k.replace(/\.enc$/, '.json.enc')));
    return n;
  };
  await tick();
  const recent = forge(stampOf(new Date()));            // would be the newest farm copy
  let r = await check(['--offbox']);
  assert.equal(r.code, 1, r.out + r.err);
  assert.match(r.out, /FAIL farm found .*could not be decrypted/);
  assert.match(r.out, /PASS keycloak row counts/);
  objects.delete(`${recent}.enc`); objects.delete(`${recent}.json.enc`);

  const future = forge('29991231T000000Z');
  r = await check(['--offbox']);
  assert.equal(r.code, 0, r.out + r.err);
  assert.doesNotMatch(r.out, /29991231/);
  objects.delete(`${future}.enc`); objects.delete(`${future}.json.enc`);
});

test('a killed restore check leaves nothing for good: the next run drops it', { skip, timeout: 300_000 }, async () => {
  const left = `${NAME}_restore_20200101t000000z`; const notOurs = `${NAME}_restore_keep_test`;
  await adminQuery(`CREATE DATABASE ${left}`);
  await adminQuery(`CREATE DATABASE ${notOurs}`);
  try {
    await mkdir(join(dir, '.restore-work'), { recursive: true });
    await writeFile(join(dir, '.restore-work', 'farm-20200101T000000Z.dump'), 'decrypted customer data');
    const r = await check([]);
    assert.equal(r.code, 0, r.out + r.err);
    assert.match(r.out, new RegExp(`INFO farm leftovers dropped ${left}`));
    assert.deepEqual(await scratchLeft(), [notOurs], 'only names a restore check makes are dropped');
    assert.ok(!existsSync(join(dir, '.restore-work')), 'decrypted copies removed');

    // A real kill, mid-restore: the next run clears what it left.
    const child = spawn(process.execPath, [join('scripts', 'ops', 'restore-check.mjs')], { cwd: APP, env: baseEnv() });
    const exited = new Promise((res) => child.on('close', res));
    let seen = [];
    for (let i = 0; i < 200 && !seen.some((n) => n !== notOurs); i += 1) { await new Promise((res) => setTimeout(res, 100)); seen = await scratchLeft(); }
    assert.ok(seen.some((n) => n !== notOurs), 'the check was killed while its throwaway database existed');
    child.kill();
    await exited;
    // Its lock names a process that is gone, so the next run takes it over.
    const r2 = await check([]);
    assert.equal(r2.code, 0, r2.out + r2.err);
    assert.deepEqual(await scratchLeft(), [notOurs]);
  } finally {
    await adminQuery(`DROP DATABASE IF EXISTS ${left} WITH (FORCE)`);
    await adminQuery(`DROP DATABASE IF EXISTS ${notOurs} WITH (FORCE)`);
  }
});

test('a role that cannot do the restore gets a plain FAIL, every database is still checked and the result kept', { skip, timeout: 300_000 }, async () => {
  for (const r of [NOSUPER, NOCREATE]) await adminQuery(`DROP ROLE IF EXISTS ${r}`);
  await adminQuery(`CREATE ROLE ${NOSUPER} LOGIN PASSWORD 'pw' NOSUPERUSER CREATEDB`);
  await adminQuery(`CREATE ROLE ${NOCREATE} LOGIN PASSWORD 'pw' NOSUPERUSER NOCREATEDB`);
  try {
    let before = await checksKept();
    let r = await check([], { ...baseEnv(), PGUSER: NOSUPER, PGPASSWORD: 'pw' });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /FAIL farm restore the dump creates the extension\(s\) postgis, which only a superuser may create/);
    assert.doesNotMatch(r.out, /pgcrypto, which/, 'a trusted extension is not blamed');
    assert.match(r.out, /PASS keycloak row counts/);
    assert.match(r.out, /RESULT: FAIL/);
    assert.equal(await checksKept(), before + 1);
    assert.deepEqual(await scratchLeft(), []);

    await tick();   // result files are named to the second
    before = await checksKept();
    r = await check([], { ...baseEnv(), PGUSER: NOCREATE, PGPASSWORD: 'pw' });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /FAIL farm restore the role \S+ may not create databases/);
    assert.match(r.out, /RESULT: FAIL/);
    assert.equal(await checksKept(), before + 1);

    // Any other error (here: a role that does not exist) is still a FAIL line, not a crash.
    await tick();
    before = await checksKept();
    r = await check([], { ...baseEnv(), PGUSER: `${NAME}_nobody` });
    assert.equal(r.code, 1, r.out + r.err);
    assert.match(r.out, /FAIL farm connect/);
    assert.match(r.out, /PASS keycloak row counts/);
    assert.match(r.out, /RESULT: FAIL/);
    assert.doesNotMatch(r.err, /at async/, 'no stack trace');
    assert.equal(await checksKept(), before + 1);
  } finally {
    for (const x of [NOSUPER, NOCREATE]) await adminQuery(`DROP ROLE IF EXISTS ${x}`);
  }
});
