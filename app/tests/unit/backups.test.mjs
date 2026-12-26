import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  stampOf, dumpName, parseDumpName, toPrune, parseKeepDays, parseDbUrl, parseKey, offboxFrom,
  settingsFrom, scratchName, isScratchName, compareCounts, compareMigrations, pendingFiles,
  offboxKeys, offboxDumps, updateManifest, newest, ageHours, MAX_AGE_HOURS, DEFAULT_KEEP_DAYS,
  ageOk, labelsIn, offboxLabels, isScratchOf, extensionsIn, sslFor, lockState, LOCK_STALE_HOURS, looseMode,
} from '../../scripts/ops/backup-rules.mjs';
import { encryptFile, decryptFile, sha256File, withoutSetting, pgEnv } from '../../scripts/ops/backup-lib.mjs';

const at = (iso) => new Date(iso);
const name = (label, iso) => dumpName(label, at(iso));

test('dump names round-trip and refuse anything else', () => {
  assert.equal(stampOf(at('2026-12-20T03:15:09.123Z')), '20261220T031509Z');
  const n = name('farm', '2026-12-20T03:15:09Z');
  assert.equal(n, 'farm-20261220T031509Z.dump');
  assert.deepEqual(parseDumpName(n), { label: 'farm', at: at('2026-12-20T03:15:09Z'), name: n });
  for (const bad of ['farm-20261340T000000Z.dump', 'farm-20261220T031509Z.dump.json', '../farm-20261220T031509Z.dump',
    'Farm-20261220T031509Z.dump', 'farm-x-20261220T031509Z.dump', 'notes.txt', '']) {
    assert.equal(parseDumpName(bad), null, bad);
  }
  assert.throws(() => dumpName('../x', new Date()));
});

test('retention: old dumps go, the newest always stays, other databases untouched', () => {
  const now = at('2026-12-20T03:00:00Z');
  const names = [
    name('farm', '2026-12-19T03:00:00Z'), name('farm', '2026-11-20T03:00:00Z'),   // 30 days: kept
    name('farm', '2026-11-10T03:00:00Z'), name('farm', '2026-10-01T03:00:00Z'),   // older than 35: go
    name('keycloak', '2026-10-01T03:00:00Z'), 'farm-latest.dump', 'readme.txt',
  ];
  assert.deepEqual(toPrune(names, 'farm', now, 35).sort(),
    ['farm-20261001T030000Z.dump', 'farm-20261110T030000Z.dump']);
  // Keycloak's only dump is old but is its newest: kept.
  assert.deepEqual(toPrune(names, 'keycloak', now, 35), []);
  // Dumps stopped months ago: everything but the last good one goes, never all of them.
  assert.deepEqual(toPrune([name('farm', '2026-01-01T00:00:00Z'), name('farm', '2026-01-02T00:00:00Z')], 'farm', now, 35),
    ['farm-20260101T000000Z.dump']);
  assert.deepEqual(toPrune([], 'farm', now, 35), []);
});

test('keep days: default, range and junk', () => {
  assert.equal(parseKeepDays(undefined), DEFAULT_KEEP_DAYS);
  assert.equal(parseKeepDays(''), DEFAULT_KEEP_DAYS);
  assert.equal(parseKeepDays('7'), 7);
  for (const bad of ['0', '-1', '3651', '7.5', 'seven', '1e3']) assert.throws(() => parseKeepDays(bad), /BACKUP_KEEP_DAYS/, bad);
});

test('database address', () => {
  assert.deepEqual(parseDbUrl('postgres://kc:p%40ss@db.internal:5433/keycloak'),
    { host: 'db.internal', port: 5433, user: 'kc', password: 'p@ss', database: 'keycloak' });
  assert.equal(parseDbUrl('postgresql://kc@localhost/keycloak').port, 5432);
  for (const bad of ['mysql://a@b/c', 'postgres://a@b/', 'postgres://a@b/x;drop', 'postgres://b/kc', 'nonsense']) {
    assert.throws(() => parseDbUrl(bad), undefined, bad);
  }
});

test('encryption key: 32 bytes only', () => {
  const k = randomBytes(32);
  assert.deepEqual(parseKey(k.toString('hex')), k);
  assert.deepEqual(parseKey(k.toString('base64')), k);
  for (const bad of ['', 'abc', randomBytes(16).toString('hex'), randomBytes(31).toString('base64'), 'z'.repeat(64)]) {
    assert.throws(() => parseKey(bad), /BACKUP_ENCRYPTION_KEY/, bad);
  }
});

test('off-box target: all or nothing, https unless loopback', () => {
  const key = randomBytes(32).toString('hex');
  const full = { BACKUP_S3_ENDPOINT: 'https://s3.example.com', BACKUP_S3_BUCKET: 'farm-backups', BACKUP_S3_ACCESS_KEY: 'a', BACKUP_S3_SECRET_KEY: 's', BACKUP_ENCRYPTION_KEY: key };
  assert.equal(offboxFrom({}), null);
  const o = offboxFrom(full);
  assert.equal(o.endPoint, 's3.example.com'); assert.equal(o.port, 443); assert.equal(o.useSSL, true); assert.equal(o.region, 'us-east-1');
  assert.throws(() => offboxFrom({ ...full, BACKUP_ENCRYPTION_KEY: '' }), /half set up.*BACKUP_ENCRYPTION_KEY/);
  assert.throws(() => offboxFrom({ BACKUP_S3_BUCKET: 'x' }), /half set up/);
  assert.throws(() => offboxFrom({ ...full, BACKUP_S3_ENDPOINT: 'http://s3.example.com' }), /https/);
  const local = offboxFrom({ ...full, BACKUP_S3_ENDPOINT: 'http://127.0.0.1:9123' });
  assert.equal(local.useSSL, false); assert.equal(local.port, 9123);
  assert.throws(() => offboxFrom({ ...full, BACKUP_S3_BUCKET: 'Bad_Bucket' }), /bucket/);
});

test('settings: farm required, Keycloak and off-box missing are warnings', () => {
  const base = { BACKUP_DIR: '/b', PGPORT: '5444', PGUSER: 'farm', PGDATABASE: 'farm' };
  const s = settingsFrom(base);
  assert.equal(s.keepDays, DEFAULT_KEEP_DAYS);
  assert.deepEqual(s.targets.map((t) => t.label), ['farm']);
  assert.equal(s.targets[0].conn.host, 'localhost');
  assert.equal(s.offbox, null);
  assert.equal(s.warnings.length, 2);
  const both = settingsFrom({ ...base, BACKUP_KEYCLOAK_DATABASE_URL: 'postgres://kc:x@h/keycloak' });
  assert.deepEqual(both.targets.map((t) => t.label), ['farm', 'keycloak']);
  assert.throws(() => settingsFrom({ ...base, BACKUP_DIR: '' }), /BACKUP_DIR/);
  assert.throws(() => settingsFrom({ ...base, PGDATABASE: '' }), /PGDATABASE/);
  assert.throws(() => settingsFrom({ ...base, PGDATABASE: 'farm; drop' }), /plain/);
});

test('scratch names always say restore and never equal the source', () => {
  const now = at('2026-12-20T03:15:09Z');
  const n = scratchName('farm', now);
  assert.equal(n, 'farm_restore_20261220t031509z');
  assert.ok(isScratchName(n));
  for (const bad of ['farm', 'farm_restore', 'farm_restore_x', 'postgres', 'farm_restore_20261220t031509z; drop']) {
    assert.equal(isScratchName(bad), false, bad);
  }
  assert.throws(() => scratchName('Farm-DB', now));
  assert.throws(() => scratchName('x'.repeat(50), now));   // too long for Postgres
});

test('row counts must match exactly, table for table', () => {
  const e = { 'farm.farm': 3, 'iam.tenant': 2 };
  assert.deepEqual(compareCounts(e, { ...e }), { ok: true, tables: 2, rows: 5, problems: [] });
  const r = compareCounts(e, { 'farm.farm': 2, 'x.y': 0 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.problems, ['farm.farm: 3 rows backed up, 2 restored', 'iam.tenant: missing after restore', 'x.y: in the restored copy but not in the backup record']);
  assert.equal(compareCounts({}, {}).ok, false, 'an empty record proves nothing');
  // A table called like an Object method is just a table.
  assert.equal(compareCounts({ 'public.constructor': 1 }, {}).ok, false);
});

test('migration state', () => {
  assert.deepEqual(compareMigrations(['a.sql', 'b.sql'], ['b.sql', 'a.sql']), { ok: true, applied: 2, lost: [], extra: [] });
  const r = compareMigrations(['a.sql', 'b.sql'], ['a.sql', 'c.sql']);
  assert.equal(r.ok, false); assert.deepEqual(r.lost, ['b.sql']); assert.deepEqual(r.extra, ['c.sql']);
  assert.equal(compareMigrations([], []).ok, false);
  assert.deepEqual(pendingFiles(['001.sql'], ['002.sql', '001.sql', 'README.md']), ['002.sql']);
});

test('off-box names', () => {
  const n = name('farm', '2026-12-20T03:15:09Z');
  assert.deepEqual(offboxKeys(n), { data: `farm/${n}.enc`, meta: `farm/${n}.json.enc` });
  assert.throws(() => offboxKeys('x.dump'));
  assert.deepEqual(offboxDumps([`farm/${n}.enc`, `farm/${n}.json.enc`, 'farm/other.enc', `keycloak/${n}.enc`, 'farm/farm-x.dump.enc'], 'farm'), [n]);
});

test('manifest keeps only dumps still on disk, newest first', () => {
  const a = { file: 'farm-20261218T000000Z.dump', created_at: '2026-12-18T00:00:00.000Z' };
  const b = { file: 'farm-20261219T000000Z.dump', created_at: '2026-12-19T00:00:00.000Z' };
  const c = { file: 'farm-20261220T000000Z.dump', created_at: '2026-12-20T00:00:00.000Z' };
  const now = at('2026-12-20T01:00:00Z');
  const m = updateManifest({ dumps: [a, b] }, { add: [c], present: new Set([b.file, c.file]), keepDays: 35, now });
  assert.deepEqual(m.dumps.map((d) => d.file), [c.file, b.file]);
  assert.equal(m.keep_days, 35); assert.equal(m.updated_at, now.toISOString());
  assert.deepEqual(updateManifest(null, { present: new Set(), keepDays: 1, now }).dumps, []);
  assert.equal(newest([a.file, c.file, b.file, 'keycloak-20261221T000000Z.dump'], 'farm'), c.file);
  assert.equal(newest([], 'farm'), null);
});

test('encrypted copies decrypt to the same bytes, and tampering is caught', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'backups-unit-'));
  try {
    const key = randomBytes(32);
    const plain = randomBytes(200_000);
    const as = 'farm/farm-20261220T031509Z.dump.enc';
    await writeFile(join(dir, 'a.dump'), plain);
    await encryptFile(join(dir, 'a.dump'), join(dir, 'a.enc'), key, as);
    const enc = await readFile(join(dir, 'a.enc'));
    assert.notDeepEqual(enc.subarray(16, 1016), plain.subarray(0, 1000));
    await decryptFile(join(dir, 'a.enc'), join(dir, 'b.dump'), key, as);
    assert.equal(await sha256File(join(dir, 'b.dump')), await sha256File(join(dir, 'a.dump')));
    await assert.rejects(decryptFile(join(dir, 'a.enc'), join(dir, 'c.dump'), randomBytes(32), as));
    enc[5000] ^= 1;
    await writeFile(join(dir, 'bad.enc'), enc);
    await assert.rejects(decryptFile(join(dir, 'bad.enc'), join(dir, 'd.dump'), key, as));
    await writeFile(join(dir, 'short.enc'), Buffer.from('RFB2'));
    await assert.rejects(decryptFile(join(dir, 'short.enc'), join(dir, 'e.dump'), key, as), /not a Report.Farm backup/);
    // Bound to its name: the same bytes kept under another name (another database's copy
    // moved over, or an old copy renamed to look new) do not decrypt, even with the key.
    await assert.rejects(decryptFile(join(dir, 'a.enc'), join(dir, 'f.dump'), key, 'keycloak/keycloak-20261220T031509Z.dump.enc'), /could not be decrypted/);
    await assert.rejects(decryptFile(join(dir, 'a.enc'), join(dir, 'g.dump'), key, 'farm/farm-29991231T000000Z.dump.enc'), /could not be decrypted/);
    await assert.rejects(encryptFile(join(dir, 'a.dump'), join(dir, 'h.enc'), key), /name/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('restore script: one setting left out of the set-up only, even across chunks', async () => {
  const t = withoutSetting('transaction_timeout');
  let out = '';
  t.on('data', (d) => { out += d; });
  const done = new Promise((r) => t.on('end', r));
  t.write('--\n\\restrict k\nSET statement_timeout = 0;\nSET transac');
  t.write('tion_timeout = 0;\nSELECT pg_catalog.set_config(\'search_path\', \'\', false);\nCREATE TABLE a (t text);\n');
  t.write('COPY a (t) FROM stdin;\nSET transaction_timeout = 0;\n\\.\n');
  t.end();
  await done;
  assert.equal(out, '--\n\\restrict k\nSET statement_timeout = 0;\nSELECT pg_catalog.set_config(\'search_path\', \'\', false);\nCREATE TABLE a (t text);\nCOPY a (t) FROM stdin;\nSET transaction_timeout = 0;\n\\.\n');
});

test('dump age: too old and dated in the future both fail', () => {
  assert.equal(ageHours(at('2026-12-18T00:00:00Z'), at('2026-12-20T00:00:00Z')), 48);
  assert.equal(MAX_AGE_HOURS, 48);
  assert.equal(ageOk(48), true); assert.equal(ageOk(48.1), false);
  assert.equal(ageOk(-0.5), true, 'a little clock drift is fine');
  assert.equal(ageOk(ageHours(at('2999-12-31T00:00:00Z'), at('2026-12-20T00:00:00Z'))), false);
});

test('future-dated names are never the newest, never pruned, never shield old ones', () => {
  const now = at('2026-12-20T03:00:00Z');
  const real = name('farm', '2026-12-20T02:00:00Z');
  const forged = name('farm', '2999-12-31T00:00:00Z');
  assert.equal(newest([real, forged], 'farm', now), real);
  assert.equal(newest([forged], 'farm', now), null);
  // Without the forged name counting as newest, the old real dumps are pruned as usual.
  const old = name('farm', '2026-01-01T00:00:00Z');
  assert.deepEqual(toPrune([forged, old, real], 'farm', now, 35), [old]);
  // Half an hour ahead (clock drift) still counts.
  assert.equal(newest([real, name('farm', '2026-12-20T03:30:00Z')], 'farm', now), 'farm-20261220T033000Z.dump');
});

test('pruning covers every known database that has dumps, set up or not', () => {
  const names = [name('keycloak', '2024-01-01T00:00:00Z'), name('farm', '2026-12-01T00:00:00Z'), 'other-20240101T000000Z.dump', 'notes.txt'];
  assert.deepEqual(labelsIn(names), ['farm', 'keycloak']);
  assert.deepEqual(labelsIn(['notes.txt']), []);
  assert.deepEqual(offboxLabels(['keycloak/x.enc', 'farm/y.enc', 'other/z.enc']), ['farm', 'keycloak']);
});

test('leftover throwaway databases: only this source\'s own', () => {
  assert.equal(isScratchOf('farm_restore_20261220t031509z', 'farm'), true);
  for (const bad of ['farm_restore_20261220t031509z_x', 'farm2_restore_20261220t031509z', 'xfarm_restore_20261220t031509z',
    'farm_s1_test_restore_20261220t031509z', 'farm', 'farm_restore_', 'farm_restore_latest']) {
    assert.equal(isScratchOf(bad, 'farm'), false, bad);
  }
  assert.equal(isScratchOf('farm_s1_test_restore_20261220t031509z', 'farm_s1_test'), true);
  assert.equal(isScratchOf('farm_s10_test_restore_20261220t031509z', 'farm_s1_test'), false);
});

test('extensions named in a pg_restore table of contents', () => {
  const list = ';\n; Archive created at 2026-12-20\n;\n3; 3079 16385 EXTENSION - pgcrypto \n4460; 0 0 COMMENT - EXTENSION pgcrypto \n2; 3079 16422 EXTENSION - postgis \n230; 1259 16500 TABLE public _migrations farm\n';
  assert.deepEqual(extensionsIn(list), ['pgcrypto', 'postgis']);
  assert.deepEqual(extensionsIn(''), []);
});

test('database address keeps its TLS settings and refuses unknown ones', () => {
  const c = parseDbUrl('postgres://kc:pw@db.example.com:5432/keycloak?sslmode=verify-full&sslrootcert=/etc/ssl/rds.pem');
  assert.equal(c.sslmode, 'verify-full'); assert.equal(c.sslrootcert, '/etc/ssl/rds.pem');
  assert.throws(() => parseDbUrl('postgres://kc@h/keycloak?sslmode=sometimes'), /sslmode/);
  assert.throws(() => parseDbUrl('postgres://kc@h/keycloak?ssl=true'), /ssl/);
  assert.equal('sslmode' in parseDbUrl('postgres://kc@h/keycloak'), false);
  // The tools get it through the environment.
  const env = pgEnv(c);
  assert.equal(env.PGSSLMODE, 'verify-full'); assert.equal(env.PGSSLROOTCERT, '/etc/ssl/rds.pem');
  // node-pg gets the libpq meaning.
  assert.equal(sslFor(undefined), undefined);
  assert.equal(sslFor('disable'), false);
  assert.deepEqual(sslFor('require'), { rejectUnauthorized: false });
  assert.deepEqual(sslFor('verify-full'), {});
  const ca = Buffer.from('ca');
  assert.deepEqual(sslFor('verify-full', ca), { ca });
  assert.equal(typeof sslFor('verify-ca', ca).checkServerIdentity, 'function');
  assert.equal(sslFor('verify-ca', ca).rejectUnauthorized, undefined, 'verify-ca still checks the certificate');
  // A remote Keycloak database without TLS is called out; loopback is not.
  const base = { BACKUP_DIR: '/b', PGPORT: '5444', PGUSER: 'farm', PGDATABASE: 'farm' };
  assert.match(settingsFrom({ ...base, BACKUP_KEYCLOAK_DATABASE_URL: 'postgres://kc:x@db.example.com/keycloak' }).notices.join(), /without TLS/);
  assert.deepEqual(settingsFrom({ ...base, BACKUP_KEYCLOAK_DATABASE_URL: 'postgres://kc:x@db.example.com/keycloak?sslmode=require' }).notices, []);
  assert.deepEqual(settingsFrom({ ...base, BACKUP_KEYCLOAK_DATABASE_URL: 'postgres://kc:x@127.0.0.1/keycloak' }).notices, []);
});

test('the Postgres tools never see the backup\'s own secrets', () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { BACKUP_ENCRYPTION_KEY: 'k', BACKUP_S3_SECRET_KEY: 's', BACKUP_KEYCLOAK_DATABASE_URL: 'postgres://a:b@c/d', PGPASSWORD: 'other' });
    const env = pgEnv({ host: 'h', port: 5432, user: 'u', password: 'p', database: 'd' });
    assert.equal(Object.keys(env).some((k) => k.startsWith('BACKUP_')), false);
    assert.equal(env.PGPASSWORD, 'p');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('the run lock: a reused process id cannot block backups for ever', () => {
  const now = at('2026-12-20T03:00:00Z');
  const alive = () => true; const dead = () => false;
  const fresh = { pid: 42, host: 'box', started_at: '2026-12-20T02:00:00.000Z' };
  assert.equal(lockState(fresh, now, now, 'box', alive), 'held');
  assert.equal(lockState(fresh, now, now, 'box', dead), 'stale');
  assert.equal(lockState(fresh, now, now, 'other-box', dead), 'held', 'another machine\'s process cannot be asked');
  // Older than the limit: stale even if that id is alive now (reused after a reboot).
  const old = { ...fresh, started_at: new Date(now.getTime() - (LOCK_STALE_HOURS + 1) * 3_600_000).toISOString() };
  assert.equal(lockState(old, now, now, 'box', alive), 'stale');
  assert.equal(lockState(old, now, now, 'other-box', alive), 'stale');
  // No owner written yet: held for a minute (another run is just starting), then stale.
  assert.equal(lockState(null, new Date(now.getTime() - 5_000), now, 'box', alive), 'held');
  assert.equal(lockState(null, new Date(now.getTime() - 120_000), now, 'box', alive), 'stale');
  assert.equal(lockState({ pid: 'x' }, new Date(now.getTime() - 120_000), now, 'box', alive), 'stale');
});

test('a backup folder others can read is refused', () => {
  assert.equal(looseMode(0o40700), false);
  assert.equal(looseMode(0o40750), true);
  assert.equal(looseMode(0o40755), true);
  assert.equal(looseMode(0o100600), false);
  assert.equal(looseMode(0o100644), true);
});
