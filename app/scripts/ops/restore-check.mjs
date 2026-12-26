#!/usr/bin/env node
// =============================================================================
// Restore check: proves the newest backup of each database can be loaded and is whole.
// -----------------------------------------------------------------------------
//   node --env-file=/etc/report-farm/backup.env scripts/ops/restore-check.mjs            newest dump on this machine
//   node --env-file=/etc/report-farm/backup.env scripts/ops/restore-check.mjs --offbox   newest off-box copy
//
// For each database: checks the checksum, loads the dump into a new throwaway database
// on the same server (<name>_restore_<time>), compares the row count of every table and
// the applied migrations with what was recorded inside the dump's own snapshot, then
// drops the throwaway database, whatever happened. It never writes to the source.
//
// Before anything else it drops throwaway databases and decrypted copies that a killed
// earlier run left behind. On SIGINT/SIGTERM it drops the one it is using and stops.
//
// Prints one PASS/FAIL/INFO line per check and keeps the result in
// BACKUP_DIR/restore-checks/<time>.json, whatever went wrong. Exit codes: 0 every check
// passed; 1 a check failed; 2 settings wrong (or BACKUP_DIR readable by others); 4 a
// backup is running. The farm database's dump creates the postgis extension, so its
// check needs a superuser role. Notes: docs/core/backups.md.
// =============================================================================

import { mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  settingsFrom, newest, offboxDumps, offboxKeys, parseDumpName, scratchName, isScratchName,
  compareCounts, compareMigrations, pendingFiles, stampOf, ageHours, ageOk, MAX_AGE_HOURS,
} from './backup-rules.mjs';
import {
  decryptFile, sha256File, restoreInto, tableCounts, migrationState, offboxStore, takeLock, log, writeJsonAtomic,
  pgClient, pgEnv, dumpExtensions, dropLeftoverScratch, privateDir,
} from './backup-lib.mjs';

const SQL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'api', 'v1', 'db', 'sql');
const args = process.argv.slice(2);
if (args.some((a) => a !== '--offbox')) { console.error('usage: node scripts/ops/restore-check.mjs [--offbox]'); process.exit(2); }
const fromOffbox = args.includes('--offbox');

const now = new Date();
let s;
try {
  s = settingsFrom(process.env);
  if (fromOffbox && !s.offbox) throw new Error('BACKUP_S3_* is not set, so there is no off-box copy to check');
  await privateDir(s.dir);
} catch (e) { log('settings_error', { error: e.message }); process.exit(2); }
for (const n of s.notices) log('notice', { detail: n });
const release = await takeLock(s.dir);
if (!release) { log('locked', { dir: s.dir }); process.exit(4); }

const work = join(s.dir, '.restore-work');
// The throwaway database in use, so a signal can drop it: { scratch, conn }.
let current = null;
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    log('stopping', { signal: sig, scratch: current?.scratch ?? '' });
    try { if (current) await dropScratch(current.conn, current.scratch); } catch (e) { log('scratch_drop_failed', { database: current.scratch, error: e.message }); }
    await rm(work, { recursive: true, force: true }).catch(() => {});
    await release().catch(() => {});
    process.exit(sig === 'SIGINT' ? 130 : 143);
  });
}

const results = [];
try {
  await rm(work, { recursive: true, force: true });   // decrypted copies a killed run left
  for (const t of s.targets) {
    try { results.push(await checkOne(t)); } catch (e) {
      // Whatever went wrong, every database gets its line and the result is kept.
      results.push({ database: t.label, ok: false, checks: [{ status: 'FAIL', name: 'restore', detail: e.message }] });
    }
  }
} finally {
  await rm(work, { recursive: true, force: true }).catch(() => {});
  await release();
}
for (const w of s.warnings) if (/KEYCLOAK/.test(w)) results.push({ database: 'keycloak', ok: false, checks: [{ status: 'FAIL', name: 'configured', detail: w }] });

const ok = results.every((r) => r.ok);
for (const r of results) for (const c of r.checks) console.log(`${c.status} ${r.database} ${c.name}${c.detail ? ` ${c.detail}` : ''}`);
console.log(`RESULT: ${ok ? 'PASS' : 'FAIL'}`);
await mkdir(join(s.dir, 'restore-checks'), { recursive: true });
await writeJsonAtomic(join(s.dir, 'restore-checks', `${stampOf(now)}.json`), { checked_at: now.toISOString(), from: fromOffbox ? 'offbox' : 'local', ok, results });
process.exit(ok ? 0 : 1);

// ---------------------------------------------------------------------------------------

async function dropScratch(conn, scratch) {
  if (!isScratchName(scratch)) return;
  const admin = await pgClient(conn, 'postgres');
  await admin.connect();
  try { await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(scratch)} WITH (FORCE)`); } finally { await admin.end().catch(() => {}); }
}

async function checkOne(t) {
  const checks = [];
  const add = (pass, name, detail = '') => checks.push({ status: pass === null ? 'INFO' : pass ? 'PASS' : 'FAIL', name, detail });
  const done = (extra = {}) => ({ database: t.label, ok: checks.every((c) => c.status !== 'FAIL'), checks, ...extra });
  const env = pgEnv(t.conn);

  const admin = await pgClient(t.conn, 'postgres');
  try {
    await admin.connect();
  } catch (e) { add(false, 'connect', `cannot reach the server: ${e.message}`); return done(); }
  try {
    // A run that was killed cannot drop its own throwaway database: do it now.
    try {
      const dropped = await dropLeftoverScratch(admin, t.conn.database);
      if (dropped.length) add(null, 'leftovers', `dropped ${dropped.join(', ')}, left by an earlier check that did not finish`);
    } catch (e) { add(false, 'leftovers', `could not drop what an earlier check left: ${e.message}`); }

    let file; let meta; let name;
    try {
      ({ file, meta, name } = fromOffbox ? await fetchOffbox(t.label) : await findLocal(t.label));
    } catch (e) { add(false, 'found', e.message); return done(); }
    if (!name) { add(false, 'found', fromOffbox ? 'no off-box copy of this database' : `no dump of this database in ${s.dir}`); return done(); }
    add(true, 'found', name);

    // The record must be this dump's record: a copy renamed or swapped in is refused.
    if (meta?.database !== t.label || meta?.file !== name) {
      add(false, 'record', `the record is for ${meta?.database ?? '?'} ${meta?.file ?? '?'}, not this dump`);
      return done({ file: name });
    }

    const age = ageHours(parseDumpName(name).at, now);
    add(ageOk(age), 'age', age < 0 ? `dated ${-age} hours in the future` : `${age} hours old (limit ${MAX_AGE_HOURS})`);

    const sha = await sha256File(file);
    add(sha === meta.sha256, 'checksum', sha === meta.sha256 ? '' : 'the dump does not match the checksum recorded when it was made');
    if (sha !== meta.sha256) return done({ file: name });

    // Say plainly when this role cannot do the restore, instead of failing half way.
    const { rows: [role] } = await admin.query('SELECT rolsuper, rolcreatedb FROM pg_roles WHERE rolname = current_user');
    if (!role?.rolsuper && !role?.rolcreatedb) {
      add(false, 'restore', `the role ${t.conn.user} may not create databases: the restore check needs CREATEDB (and a superuser for the farm database)`);
      return done({ file: name });
    }
    if (!role.rolsuper) {
      const exts = await dumpExtensions(s.pgBin, file, env);
      const { rows: ok } = exts.length ? await admin.query(
        'SELECT name FROM pg_available_extension_versions WHERE name = ANY($1) GROUP BY name HAVING bool_or(trusted)', [exts]) : { rows: [] };
      const blocked = exts.filter((x) => !ok.some((r) => r.name === x));
      if (blocked.length) {
        add(false, 'restore', `the dump creates the extension(s) ${blocked.join(', ')}, which only a superuser may create; run the restore check as a superuser role (docs/core/backups.md, "The database roles")`);
        return done({ file: name });
      }
    }

    const scratch = scratchName(t.conn.database, now);
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [scratch]);
    if (exists.rowCount) { add(false, 'scratch', `${scratch} already exists; not touching it`); return done({ file: name }); }
    current = { scratch, conn: t.conn };
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(scratch)}`);
    try {
      const started = Date.now();
      const version = Number((await admin.query('SHOW server_version_num')).rows[0].server_version_num);
      await restoreInto(s.pgBin, file, { ...t.conn, database: scratch }, version);
      add(true, 'restore', `loaded in ${Math.round((Date.now() - started) / 1000)} s`);

      const rc = await pgClient(t.conn, scratch);
      await rc.connect();
      let counts; let mig;
      try {
        await rc.query('BEGIN READ ONLY');
        await rc.query('SET LOCAL row_security = off');
        counts = await tableCounts(rc);
        mig = await migrationState(rc);
        await rc.query('COMMIT');
      } finally { await rc.end().catch(() => {}); }

      const cc = compareCounts(meta.counts, counts);
      add(cc.ok, 'row counts', cc.ok ? `${cc.tables} tables, ${cc.rows} rows, all as backed up` : cc.problems.slice(0, 10).join('; '));
      const cm = compareMigrations(meta.migrations.ids, mig.ids);
      add(cm.ok, 'migrations', cm.ok ? `${cm.applied} applied, as backed up (${mig.table})`
        : `${cm.applied} backed up; lost: ${cm.lost.slice(0, 5).join(', ') || 'none'}; unexpected: ${cm.extra.slice(0, 5).join(', ') || 'none'}`);
      if (t.label === 'farm' && mig.table === 'public._migrations') {
        const pending = pendingFiles(mig.ids, await readdir(SQL_DIR));
        add(null, 'code', pending.length ? `${pending.length} migration files in this code are newer than the backup; the server applies them when it starts` : 'the backup has every migration in this code');
      }
    } catch (e) {
      add(false, 'restore', e.message);
    } finally {
      try {
        if (isScratchName(scratch)) await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(scratch)} WITH (FORCE)`);
        current = null;
      } catch (e) { add(false, 'cleanup', `${scratch} could not be dropped: ${e.message}; the next check drops it`); }
    }
    return done({ file: name });
  } finally { await admin.end().catch(() => {}); }
}

async function findLocal(label) {
  const name = newest(await readdir(s.dir), label, now);
  if (!name) return {};
  const meta = JSON.parse(await readFile(join(s.dir, `${name}.json`), 'utf8').catch(() => { throw new Error(`${name} has no record beside it (${name}.json)`); }));
  return { name, file: join(s.dir, name), meta };
}

async function fetchOffbox(label) {
  const store = await offboxStore(s.offbox);
  const name = newest(offboxDumps(await store.list(`${label}/`), label), label, now);
  if (!name) return {};
  const k = offboxKeys(name);
  await mkdir(work, { recursive: true });
  const enc = join(work, `${name}.enc`); const encMeta = join(work, `${name}.json.enc`);
  const file = join(work, name); const metaFile = join(work, `${name}.json`);
  await store.get(k.data, enc);
  await store.get(k.meta, encMeta).catch(() => { throw new Error(`${name} has no record off the box; the upload may have stopped half way`); });
  // Each copy only decrypts under the name it was uploaded as.
  await decryptFile(enc, file, s.offbox.key, k.data); await rm(enc, { force: true });
  await decryptFile(encMeta, metaFile, s.offbox.key, k.meta);
  return { name, file, meta: JSON.parse(await readFile(metaFile, 'utf8')) };
}
