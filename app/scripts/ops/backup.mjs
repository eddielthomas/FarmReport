#!/usr/bin/env node
// =============================================================================
// Nightly backup of the farm database and the Keycloak (sign-in) database.
// -----------------------------------------------------------------------------
//   node --env-file=/etc/report-farm/backup.env scripts/ops/backup.mjs
//
// For each database: a pg_dump (custom format) taken inside one snapshot, together with
// the row count of every table and the list of applied migrations from that same
// snapshot, so a restore can be checked exactly. Then a SHA-256 checksum, a record
// beside the dump (<dump>.json), an encrypted copy off the box, pruning by
// BACKUP_KEEP_DAYS (every database that has dumps, here and off the box, whether or not
// tonight's dump worked; the newest of each is always kept), and BACKUP_DIR/manifest.json
// listing the dumps on this machine. Everything written is readable by this user only.
//
// Exit codes: 0 all done; 1 a dump failed; 2 settings wrong, BACKUP_DIR readable by
// others, or pg_dump missing; 3 dumps made but something is incomplete (no Keycloak
// database set, no off-box target set, the off-box copy, pruning, the manifest or the
// clean-up of a killed restore check failed); 4 another backup or restore check is running.
// Settings and the owner decisions behind them: docs/core/backups.md.
// =============================================================================

import { readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { settingsFrom, dumpName, toPrune, offboxKeys, offboxDumps, offboxLabels, labelsIn, updateManifest } from './backup-rules.mjs';
import {
  encryptFile, sha256File, pgEnv, pgClient, run, tool, tableCounts, migrationState, offboxStore, takeLock, log,
  writeJsonAtomic, verifyArchive, dropLeftoverScratch, privateDir, FILE_MODE,
} from './backup-lib.mjs';

const now = new Date();
let s;
try {
  s = settingsFrom(process.env);
  await privateDir(s.dir);
} catch (e) { log('settings_error', { error: e.message }); process.exit(2); }
for (const n of s.notices) log('notice', { detail: n });

let pgDumpVersion;
try { pgDumpVersion = (await run(tool(s.pgBin, 'pg_dump'), ['--version'], pgEnv(s.targets[0].conn))).out.trim(); } catch (e) {
  log('tool_missing', { error: e.message, hint: 'install the PostgreSQL client tools or set BACKUP_PG_BIN' });
  process.exit(2);
}

const release = await takeLock(s.dir);
if (!release) { log('locked', { dir: s.dir }); process.exit(4); }

const failures = []; const incomplete = [...s.warnings]; const added = [];
for (const w of s.warnings) log('warning', { detail: w });
// A step that fails is reported and the run goes on: one broken step must not stop the
// others (pruning in particular is what keeps the erase promise).
const step = async (what, fn) => {
  try { return await fn(); } catch (e) { incomplete.push(`${what}: ${e.message}`); log('step_failed', { step: what, error: e.message }); return undefined; }
};

try {
  // Left by a run that crashed or was killed; safe to remove while holding the lock.
  await step('clean-up', async () => {
    for (const n of await readdir(s.dir)) {
      if (n.startsWith('.tmp-') || /\.tmp-\d+$/.test(n)) await rm(join(s.dir, n), { force: true });
    }
    await rm(join(s.dir, '.restore-work'), { recursive: true, force: true });   // decrypted copies
  });
  for (const t of s.targets) {
    await step(`${t.label}: dropping throwaway databases a killed restore check left`, async () => {
      const admin = await pgClient(t.conn, 'postgres');
      await admin.connect();
      try {
        for (const n of await dropLeftoverScratch(admin, t.conn.database)) log('scratch_dropped', { database: n });
      } finally { await admin.end().catch(() => {}); }
    });
  }

  const store = s.offbox ? await step('off-box store', () => offboxStore(s.offbox)) : null;

  for (const t of s.targets) {
    let entry;
    try {
      entry = await dumpOne(t);
      added.push(entry);
      log('dump_done', { database: t.label, file: entry.file, bytes: entry.bytes, sha256: entry.sha256, tables: Object.keys(entry.counts).length });
    } catch (e) {
      failures.push(`${t.label}: ${e.message}`);
      log('dump_failed', { database: t.label, error: e.message });
      continue;
    }
    if (store) {
      await step(`${t.label}: off-box copy`, async () => {
        entry.offbox = await copyOff(store, entry);
        log('offbox_done', { database: t.label, key: entry.offbox.key });
      });
    }
  }

  // Pruning: every database that has dumps, configured or not, dump made tonight or not.
  // toPrune always keeps each database's newest dump.
  await step('pruning here', async () => {
    const names = await readdir(s.dir);
    for (const label of labelsIn(names)) {
      for (const name of toPrune(names, label, now, s.keepDays)) {
        await rm(join(s.dir, name), { force: true });
        await rm(join(s.dir, `${name}.json`), { force: true });
        log('pruned', { where: 'local', file: name });
      }
    }
  });
  if (store) {
    await step('pruning off the box', async () => {
      const keys = await store.list('');
      for (const label of offboxLabels(keys)) {
        for (const name of toPrune(offboxDumps(keys, label), label, now, s.keepDays)) {
          const k = offboxKeys(name);
          await store.remove(k.data); await store.remove(k.meta);
          log('pruned', { where: 'offbox', file: name });
        }
      }
    });
  }

  await step('manifest', async () => {
    const file = join(s.dir, 'manifest.json');
    const old = JSON.parse(await readFile(file, 'utf8').catch(() => 'null'));
    const present = new Set((await readdir(s.dir)).filter((n) => n.endsWith('.dump')));
    const summary = added.map(({ counts, migrations, ...rest }) => ({ ...rest, tables: Object.keys(counts).length, migrations: migrations.ids.length }));
    await writeJsonAtomic(file, updateManifest(old, { add: summary, present, keepDays: s.keepDays, now }));
  });
} finally {
  await release();
}

if (failures.length) { log('result', { status: 'failed', detail: [...failures, ...incomplete].join('; ') }); process.exit(1); }
if (incomplete.length) { log('result', { status: 'incomplete', detail: incomplete.join('; ') }); process.exit(3); }
log('result', { status: 'ok' });

// ---------------------------------------------------------------------------------------

async function dumpOne(t) {
  const name = dumpName(t.label, now);
  const final = join(s.dir, name);
  const tmp = join(s.dir, `.tmp-${name}`);
  const env = pgEnv(t.conn);
  const c = await pgClient(t.conn);
  let counts; let migrations; let serverVersion;
  try {
    await c.connect();
    // pg_dump joins this snapshot, so the counts and the dump describe the same moment.
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await c.query('SET LOCAL row_security = off');
    const { rows: [{ snap }] } = await c.query('SELECT pg_export_snapshot() AS snap');
    serverVersion = (await c.query('SHOW server_version')).rows[0].server_version;
    counts = await tableCounts(c);
    migrations = await migrationState(c);
    await run(tool(s.pgBin, 'pg_dump'), ['--format=custom', `--snapshot=${snap}`, '--no-password', '--file', tmp], env);
    await c.query('COMMIT');
    // pg_dump's exit code says the dump was written; reading the whole archive back says
    // every part of it, data included, can be read.
    await verifyArchive(s.pgBin, tmp, env);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  } finally {
    await c.end().catch(() => {});
  }
  const entry = {
    database: t.label, file: name, bytes: (await stat(tmp)).size, sha256: await sha256File(tmp),
    created_at: now.toISOString(), server_version: serverVersion, pg_dump: pgDumpVersion,
    counts, migrations, offbox: null,
  };
  await writeFile(`${final}.json`, `${JSON.stringify(entry, null, 2)}\n`, { mode: FILE_MODE });
  await rename(tmp, final);     // a file with the final name is a complete, checked dump
  return entry;
}

async function copyOff(store, entry) {
  const k = offboxKeys(entry.file);
  const encData = join(s.dir, `.tmp-${entry.file}.enc`);
  const encMeta = join(s.dir, `.tmp-${entry.file}.json.enc`);
  try {
    // Each copy is bound to the name it is kept under (see encryptFile).
    await encryptFile(join(s.dir, entry.file), encData, s.offbox.key, k.data);
    await encryptFile(join(s.dir, `${entry.file}.json`), encMeta, s.offbox.key, k.meta);
    await store.put(k.data, encData);
    await store.put(k.meta, encMeta);   // the record last: a copy with a record is whole
  } finally {
    await rm(encData, { force: true }); await rm(encMeta, { force: true });
  }
  const off = { key: k.data, at: new Date().toISOString() };
  // Note the copy in the record kept beside the dump.
  const local = JSON.parse(await readFile(join(s.dir, `${entry.file}.json`), 'utf8'));
  await writeJsonAtomic(join(s.dir, `${entry.file}.json`), { ...local, offbox: off });
  return off;
}
