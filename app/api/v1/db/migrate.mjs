#!/usr/bin/env node
// =============================================================================
// MVP /api/v1 — idempotent SQL migration runner.
// -----------------------------------------------------------------------------
// Reads every *.sql file in ./sql/, sorted lexicographically, and applies each
// inside a single transaction. Successfully-applied filenames are recorded in
// public._migrations so re-runs are no-ops.
//
// Standalone usage:
//   node api/v1/db/migrate.mjs
//
// Library usage (server.mjs boot):
//   import { runMigrations } from './v1/db/migrate.mjs';
//   await runMigrations(pool);
// =============================================================================

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { dbConfig } from './config.mjs';
import { isDemoSeed, seedDemoWanted } from './demo-seed.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SQL_DIR = join(HERE, 'sql');

async function ensureMigrationsTable(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public._migrations (
      filename    TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function loadApplied(client) {
  const { rows } = await client.query('SELECT filename FROM public._migrations');
  return new Set(rows.map((r) => r.filename));
}

// Is this file part of the run? Feature files are, unless a list of features leaves them out.
export const wantedMigration = (file, only) => {
  const m = /^\d+_feat_([a-z0-9-]+?)(?:__[^.]*)?\.sql$/.exec(file);
  return !m || !only || only.includes(m[1]);
};

// The files this build applies, in order. /readyz compares the ledger with these.
// A feature's migrations are named NNN_feat_<name>.sql (or …_feat_<name>__more.sql).
// With FARM_FEATURES_ONLY=<names>, those of other features are left out, so a test of
// one feature cannot be broken by another that is half written.
export async function shippedMigrations() {
  const only = process.env.FARM_FEATURES_ONLY?.split(',').map((x) => x.trim()).filter(Boolean) ?? null;
  return (await readdir(SQL_DIR))
    .filter((f) => f.endsWith('.sql') && wantedMigration(f, only))
    .sort();
}

// Held for the whole run, so two processes never migrate at once: the second waits,
// then finds nothing left to do. A connection that dies lets go of it.
const LOCK_KEY = `hashtextextended('farm:migrate', 0)`;

export async function runMigrations(pool, opts = {}) {
  const log = opts.log ?? ((...args) => console.log('[migrate]', ...args));
  const files = await shippedMigrations();
  // Demo customers, people and pilot codes only go into development databases.
  const demo = seedDemoWanted();

  const client = await pool.connect();
  try {
    await client.query(`SELECT pg_advisory_lock(${LOCK_KEY})`);
    await ensureMigrationsTable(client);
    const applied = await loadApplied(client);

    for (const file of files) {
      if (applied.has(file)) { log('skip', file); continue; }
      const sql = await readFile(join(SQL_DIR, file), 'utf8');
      if (isDemoSeed(sql)) {
        // Say loudly which database gets (or never gets) demo rows, so a mistaken run shows.
        const { rows: [{ db }] } = await client.query('SELECT current_database() AS db');
        if (!demo) {
          // Recorded as done, so this database never gets the demo rows later.
          await client.query('INSERT INTO public._migrations (filename) VALUES ($1)', [file]);
          log(`skip demo data (NODE_ENV is not development); ${file} is recorded as done in ${db} and will never run there`);
          continue;
        }
        log(`seeding DEMO data into ${db}:`, file);
      }
      log('applying', file);
      try {
        await client.query('BEGIN');
        await client.query(`SELECT set_config('farm.seed_demo', $1, true)`, [demo ? 'on' : 'off']);
        await client.query(sql);
        await client.query('INSERT INTO public._migrations (filename) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log('applied', file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        log('FAILED', file, err?.message ?? err);
        throw err;
      }
    }
    // People limited to one supplier: tables added by later migrations get the same
    // policy as the rest (380_supplier_scope.sql). Safe to run every time.
    await client.query(`DO $$ BEGIN
      IF to_regprocedure('farm.apply_supplier_scope()') IS NOT NULL THEN PERFORM farm.apply_supplier_scope(); END IF;
    END $$`);
    // Archived farms: hidden from customers in tables added by later migrations too
    // (693_core__farm-archive.sql). Safe to run every time.
    await client.query(`DO $$ BEGIN
      IF to_regprocedure('farm.apply_archive_scope()') IS NOT NULL THEN PERFORM farm.apply_archive_scope(); END IF;
    END $$`);
  } finally {
    await client.query(`SELECT pg_advisory_unlock(${LOCK_KEY})`).catch(() => {});
    client.release();
  }
}

// CLI entrypoint
const argv1 = (process.argv[1] ?? '').replace(/\\/g, '/');
if (argv1 && (import.meta.url === `file://${argv1}` || import.meta.url.endsWith(argv1))) {
  const cfg = {
    ...dbConfig(),
  };
  const pool = new pg.Pool(cfg);
  try {
    await runMigrations(pool);
    console.log('[migrate] done');
  } catch (err) {
    console.error('[migrate] failed:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
