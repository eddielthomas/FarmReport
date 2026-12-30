#!/usr/bin/env node
// Loads FEMA's USA Structures state files into platform.fema_structure, the copy the
// structures feature reads its buildings from (owner decision 2026-12-28: no more Esri).
// Notes: docs/features/structures.md, "Loading FEMA's files".
//
//   PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/load-fema-structures.mjs --state IA --file D:/data/IA_Structures_20260913.zip
//   ... --state IA --file IA.geojsonl                       already converted (no GDAL needed)
//   ... --state VA --file D:/tmp/VA.geojsonl --source-name Deliverable20250606VA.zip
//                                                           converted by fema-convert.py: records the zip and its address
//   ... --state IA --state NE --download                    lists the newest file of each, with its size; downloads nothing
//   ... --state IA --state NE --download --yes --dir D:/data   downloads them, then loads them
//   node scripts/data/load-fema-structures.mjs --help
//
// What it does for each state: reads the file (FEMA's zip or .gdb through GDAL's ogr2ogr, or
// GeoJSON / GeoJSONSeq as it is), keeps six fields and the footprint, loads them into a table
// of their own beside the live one, indexes it, then swaps it in and records the edition in
// one transaction. A reader sees the old buildings or the new ones, never half of each; a
// file that fails part way changes nothing. Running it twice gives the same table.
// Where it may write: scripts/data/fema-structures.mjs, loaderTarget.
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, stat, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { orExit } from '../lib/safety.mjs';
import {
  BUCKET, PREFIX, USAGE, DIRECT, NEEDS_GDAL, loaderArgs, loaderTarget, editionFromName, stateFromName,
  parseListing, newestFor, mb, featureRow, missingFields, lineFeature, ogrArgs, partitionOf, sourceOf, sizeLine,
} from './fema-structures.mjs';

const NAME = 'load-fema-structures';
const BATCH = 2000;
const WHOLE_FILE_MAX = 64 * 1024 * 1024;   // a GeoJSON file up to this size may be one pretty-printed collection
const AGENT = 'ReportFarm';
const say = (...m) => console.log(`[${NAME}]`, ...m);

const a = orExit(NAME, () => loaderArgs(process.argv.slice(2)));
if (a.help) { console.log(USAGE); process.exit(0); }

const hasOgr = spawnSync('ogr2ogr', ['--version'], { encoding: 'utf8' }).status === 0;
const CONVERT = 'python -E -P scripts/data/fema-convert.py IA_Structures_20260913.zip IA.geojsonl   (or, with GDAL: ogr2ogr -f GeoJSONSeq IA.geojsonl /vsizip/IA_Structures_20260913.zip -t_srs EPSG:4326 -dim XY -select OCC_CLS,PRIM_OCC,SQFEET,IMAGE_DATE,LATITUDE,LONGITUDE -lco RS=NO)';

// ---- what to load -----------------------------------------------------------------------
async function listBucket() {
  const items = []; let token = null;
  for (let page = 0; page < 20; page++) {
    const u = new URL(`${BUCKET}/`);
    u.searchParams.set('list-type', '2'); u.searchParams.set('prefix', PREFIX);
    if (token) u.searchParams.set('continuation-token', token);
    const r = await fetch(u, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`FEMA's bucket answered ${r.status}`);
    const got = parseListing(await r.text());
    items.push(...got.items);
    if (!got.truncated || !got.next) return items;
    token = got.next;
  }
  throw new Error("FEMA's bucket listing did not end");
}

async function download(f, dir) {
  await mkdir(dir, { recursive: true });
  const to = join(dir, f.name);
  const have = await stat(to).catch(() => null);
  if (have?.size === f.size) { say(`${f.name}: already downloaded at ${to}`); return to; }
  say(`${f.name}: downloading ${mb(f.size)} to ${to}`);
  const r = await fetch(f.url, { headers: { 'user-agent': AGENT } });
  if (!r.ok || !r.body) throw new Error(`${f.name}: FEMA's bucket answered ${r.status}`);
  const part = `${to}.part`;
  await pipeline(Readable.fromWeb(r.body), createWriteStream(part));
  const got = (await stat(part)).size;
  if (got !== f.size) { await rm(part, { force: true }); throw new Error(`${f.name}: got ${got} bytes, the listing says ${f.size}`); }
  await rename(part, to);
  return to;
}

async function plan() {
  if (!a.download) {
    return a.states.map((state, i) => ({ state, file: resolve(a.files[i]), ...sourceOf({ state, file: a.files[i], sourceName: a.sourceName, sourceUrl: a.sourceUrl }) }));
  }
  const items = await listBucket();
  const picked = a.states.map((state) => ({ state, f: newestFor(items, state) }));
  for (const { state, f } of picked) {
    if (!f) throw new Error(`refusing: no file for ${state} in FEMA's bucket`);
    say(`${state}  ${f.name}  ${mb(f.size)}  edition ${f.edition ?? 'not in the name'}  ${f.url}`);
  }
  const total = picked.reduce((n, p) => n + p.f.size, 0);
  if (!a.yes) {
    say(`nothing downloaded. Add --yes to download ${picked.length} file(s), ${mb(total)} in all.`);
    return [];
  }
  const dir = resolve(a.dir ?? join(tmpdir(), 'report-farm-fema-structures'));
  const out = [];
  for (const { state, f } of picked) out.push({ state, file: await download(f, dir), name: f.name, url: f.url, edition: f.edition });
  if (!hasOgr) {
    say(`downloaded. ogr2ogr is not on this computer, so the zips cannot be read here. Convert each, e.g.\n  ${CONVERT}\nthen run again with --state <XX> --file <the .geojsonl> --source-name <the zip>.`);
    return [];
  }
  return out;
}

// ---- reading a file ---------------------------------------------------------------------
async function* lines(stream) {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) { n++; const f = lineFeature(line, n); if (f) yield f; }
}

async function* features(file) {
  if (DIRECT.test(file)) {
    const size = (await stat(file)).size;
    if (size <= WHOLE_FILE_MAX) {
      let whole = null;
      try { whole = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { /* one feature a line */ }
      if (whole?.type === 'FeatureCollection' && Array.isArray(whole.features)) {
        const crs = whole.crs?.properties?.name;
        if (crs && !/CRS84|EPSG::?4326/i.test(crs)) throw new Error(`refusing: ${basename(file)} is in ${crs}, not longitude/latitude. Convert it with ogr2ogr -t_srs EPSG:4326.`);
        yield* whole.features; return;
      }
      if (whole?.type === 'Feature') { yield whole; return; }
    }
    yield* lines(createReadStream(file, 'utf8'));
    return;
  }
  if (!NEEDS_GDAL.test(file)) throw new Error(`refusing: ${basename(file)} is not a file this loader reads (FEMA's .zip or .gdb with ogr2ogr, or .geojson / .geojsonl)`);
  if (!hasOgr) throw new Error(`refusing: ${basename(file)} needs GDAL's ogr2ogr, which is not on this computer. Convert it where GDAL is (for example the server), e.g.\n  ${CONVERT}\nthen give the .geojsonl with --file and the zip's name with --source-name.`);
  const child = spawn('ogr2ogr', ogrArgs(file, a.layer), { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
  const done = new Promise((ok) => { child.on('close', (code) => ok(code)); });
  yield* lines(child.stdout);
  const code = await done;
  if (code !== 0) throw new Error(`ogr2ogr stopped with code ${code}: ${err.trim()}`);
}

// ---- loading one state --------------------------------------------------------------------
const INSERT = (table) => `
  INSERT INTO platform.${table} (state, edition, occ_cls, prim_occ, sqfeet, image_date, latitude, longitude, geom)
  SELECT $1, $2::date, r.occ_cls, r.prim_occ, r.sqfeet, r.image_date,
         CASE WHEN r.middle THEN r.latitude ELSE ST_Y(ST_Centroid(g.g)) END,
         CASE WHEN r.middle THEN r.longitude ELSE ST_X(ST_Centroid(g.g)) END, g.g
    FROM jsonb_to_recordset($3::jsonb) AS r(occ_cls text, prim_occ text, sqfeet float8, image_date date, latitude float8, longitude float8, middle boolean, geometry jsonb)
   CROSS JOIN LATERAL (SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Force2D(ST_SetSRID(ST_GeomFromGeoJSON(r.geometry::text), 4326))), 3)) AS g) g
   WHERE NOT ST_IsEmpty(g.g)`;

async function loadOne(c, job) {
  const { state, file, name } = job;
  const edition = a.edition ?? job.edition ?? editionFromName(name) ?? editionFromName(basename(file));
  if (!edition) throw new Error(`refusing: ${name} does not say its edition. Pass --edition YYYY-MM-DD.`);
  for (const n of new Set([name, basename(file)])) {
    const named = stateFromName(n);
    if (named && named !== state) throw new Error(`refusing: ${n} is ${named}'s file, not ${state}'s`);
  }
  const { part, load } = partitionOf(state);

  if (c) {
    const { rows: [had] } = await c.query(`SELECT to_char(edition, 'YYYY-MM-DD') AS edition FROM platform.fema_structure_edition WHERE state = $1`, [state]);
    if (had && had.edition > edition && !a.allowOlder) throw new Error(`refusing: ${state} has the ${had.edition} edition loaded and ${name} is ${edition}. Pass --allow-older to load it anyway.`);
    await c.query('SELECT pg_advisory_lock(hashtext($1))', [`fema-structures:${state}`]);
    await c.query(`DROP TABLE IF EXISTS platform.${load}`);
    await c.query(`CREATE TABLE platform.${load} (LIKE platform.fema_structure INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
    await c.query(`ALTER TABLE platform.${load} ADD CONSTRAINT ${load}_state CHECK (state = '${state}')`);
  }
  say(`${state}: reading ${basename(file)} (edition ${edition}${name !== basename(file) ? `, from ${name}` : ''}${job.url ? ` at ${job.url}` : ''})`);
  let read = 0; let kept = 0; let skipped = 0; let batch = []; let checked = false;
  const flush = async () => {
    if (!batch.length) return;
    if (c) {
      const r = await c.query(INSERT(load), [state, edition, JSON.stringify(batch)]);
      kept += r.rowCount; skipped += batch.length - r.rowCount;
    } else kept += batch.length;
    batch = [];
  };
  try {
    for await (const f of features(file)) {
      read++;
      if (!checked) {
        const missing = missingFields(f);
        if (missing) throw new Error(`refusing: ${name} has no ${missing.join(', ')} field(s). Is it FEMA's USA Structures file?`);
        checked = true;
      }
      const row = featureRow(f);
      if (!row) { skipped++; continue; }
      batch.push(row);
      if (batch.length >= BATCH) await flush();
      if (read % 100_000 === 0) say(`${state}: ${read.toLocaleString('en-US')} read`);
    }
    await flush();
    if (!kept) throw new Error(`refusing: ${name} gave no buildings; nothing changed for ${state}`);
    if (!c) { say(`${state}: ${kept.toLocaleString('en-US')} buildings would be loaded, ${skipped} skipped (dry run)`); return; }

    say(`${state}: ${kept.toLocaleString('en-US')} buildings loaded beside the live table, ${skipped} skipped; indexing`);
    await c.query(`CREATE INDEX ${load}_geom_idx ON platform.${load} USING gist (geom)`);
    await c.query(`ANALYZE platform.${load}`);
    const sizeOf = async (table) => Number((await c.query(`SELECT pg_total_relation_size(to_regclass($1)) AS n`, [`platform.${table}`])).rows[0].n ?? 0);
    const { rows: [{ had: wasLive }] } = await c.query(`SELECT to_regclass($1) IS NOT NULL AS had`, [`platform.${part}`]);
    const before = wasLive ? await sizeOf(part) : null;
    await c.query('BEGIN');
    try {
      const { rows: [{ live }] } = await c.query(`SELECT to_regclass($1) IS NOT NULL AS live`, [`platform.${part}`]);
      if (live) {
        await c.query(`ALTER TABLE platform.fema_structure DETACH PARTITION platform.${part}`);
        await c.query(`DROP TABLE platform.${part}`);
      }
      await c.query(`ALTER TABLE platform.${load} RENAME TO ${part}`);
      await c.query(`ALTER TABLE platform.${part} RENAME CONSTRAINT ${load}_state TO ${part}_state`);
      await c.query(`ALTER INDEX platform.${load}_geom_idx RENAME TO ${part}_geom_idx`);
      await c.query(`ALTER TABLE platform.fema_structure ATTACH PARTITION platform.${part} FOR VALUES IN ('${state}')`);
      await c.query(
        `INSERT INTO platform.fema_structure_edition (state, edition, file_name, source_url, rows, skipped, loaded_at)
         VALUES ($1, $2, $3, $4, $5, $6, now())
         ON CONFLICT (state) DO UPDATE SET edition = EXCLUDED.edition, file_name = EXCLUDED.file_name, source_url = EXCLUDED.source_url,
           rows = EXCLUDED.rows, skipped = EXCLUDED.skipped, loaded_at = EXCLUDED.loaded_at`,
        [state, edition, name.slice(0, 200), job.url, kept, skipped]);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
    say(`${state}: live. ${kept.toLocaleString('en-US')} buildings, edition ${edition}`);
    const { rows: [{ total }] } = await c.query(
      `SELECT coalesce(sum(pg_total_relation_size(inhrelid)), 0) AS total FROM pg_inherits WHERE inhparent = 'platform.fema_structure'::regclass`);
    say(sizeLine(state, { before, after: await sizeOf(part), total: Number(total) }));
  } finally {
    if (c) {
      await c.query(`DROP TABLE IF EXISTS platform.${load}`).catch(() => {});
      await c.query('SELECT pg_advisory_unlock(hashtext($1))', [`fema-structures:${state}`]).catch(() => {});
    }
  }
}

// ---- run ----------------------------------------------------------------------------------
// Listing what would be downloaded needs no database; anything else checks where it writes
// before it downloads or reads anything. No process.exit after a fetch: on Windows that can
// trip libuv while the connection is closing.
const listOnly = a.download && !a.yes;
const cfg = a.dryRun || listOnly ? null : orExit(NAME, () => loaderTarget(process.env, { allowDevDb: a.allowDevDb }));
let client = null;
try {
  const jobs = await plan();
  if (cfg && jobs.length) {
    client = new pg.Client(cfg);
    await client.connect();
    const { rows: [{ ok }] } = await client.query(`SELECT to_regclass('platform.fema_structure') IS NOT NULL AND to_regclass('platform.fema_structure_edition') IS NOT NULL AS ok`);
    if (!ok) throw new Error(`refusing: ${cfg.database} has no platform.fema_structure. Apply the migrations first (673_feat_structures__fema-buildings.sql).`);
    say(`loading into ${cfg.database} on ${cfg.host}:${cfg.port}`);
  }
  for (const job of jobs) await loadOne(client, job);
} catch (e) {
  console.error(`[${NAME}] ${e?.message ?? e}`);
  process.exitCode = /^refusing:/.test(String(e?.message)) ? 2 : 1;
} finally {
  await client?.end().catch(() => {});
}
