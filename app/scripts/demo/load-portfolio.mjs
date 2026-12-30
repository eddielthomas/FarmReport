#!/usr/bin/env node
// Loads the sales demonstration portfolio: seven demo accounts, one per plan, and the
// public reference farms described in demo/portfolio/<ID>.json. Notes and the file
// format: docs/core/demo-portfolio.md.
//
//   DEMO_PORTFOLIO=1 node --env-file=.env.local scripts/demo/load-portfolio.mjs --database farm_demo_test
//   ... --manifests <folder>   another folder of property files (default: <repo>/demo/portfolio)
//   ... --dev                  allows the development database "farm" as --database
//   ... --remove               removes every demo account and everything in it, nothing else
//   node scripts/demo/load-portfolio.mjs --check [--manifests <folder>]
//                              checks the files only; connects to nothing
//
// It writes only with the demo switch on (DEMO_PORTFOLIO=1, NODE_ENV=development), only to
// the database named with --database, and only on this computer (scripts/demo/target.mjs).
// It sends nothing to anyone: the demo people's addresses end in .invalid and have no
// sign-in. Running it twice changes nothing; a changed file updates its farm, and a
// changed outline makes a new geometry version.
import { parseArgs } from 'node:util';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { orExit } from '../lib/safety.mjs';
import { demoTarget } from './target.mjs';
import {
  SCENARIOS, SCENARIO_ORDER, LABEL, accountSlug, accountName, demoPerson, checkManifest,
  fingerprint, geometryOf, outlineSources, outlineConfidence,
} from '../../api/v1/platform/demo-portfolio.mjs';

const NAME = 'load-portfolio';
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ACRE_M2 = 4046.8564224;
const geoText = (g) => JSON.stringify(g);
// The farm's outline: every parcel together, as one multipolygon.
const OUTLINE = `WITH g AS (SELECT ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(ST_SetSRID(ST_GeomFromGeoJSON(x), 4326))), 3)) AS geom FROM unnest($1::text[]) x)`;
const crops = (m) => [...new Set(m.zones.map((z) => z.crop).filter(Boolean))].sort();

const { values: a } = parseArgs({ options: {
  database: { type: 'string' }, manifests: { type: 'string' },
  dev: { type: 'boolean', default: false }, remove: { type: 'boolean', default: false }, check: { type: 'boolean', default: false },
} });
const dir = resolve(a.manifests ?? join(REPO, 'demo', 'portfolio'));

// ---- the files ------------------------------------------------------------------------
async function readManifests(folder) {
  let names;
  try { names = (await readdir(folder)).filter((n) => n.toLowerCase().endsWith('.json')).sort(); }
  catch { return { manifests: [], errors: [`no folder of property files at ${folder}`], skipped: [] }; }
  const manifests = []; const errors = []; const skipped = [];
  for (const n of names) {
    if (!/^RF-\d{2,3}\.json$/.test(n)) { skipped.push(n); continue; }
    let parsed;
    try { parsed = JSON.parse((await readFile(join(folder, n), 'utf8')).replace(/^\uFEFF/, '')); }
    catch (e) { errors.push(`${n}: not valid JSON (${e.message})`); continue; }
    const { value, errors: wrong } = checkManifest(parsed, n);
    if (wrong.length) errors.push(...wrong.map((w) => `${n}: ${w}`)); else manifests.push(value);
  }
  return { manifests, errors, skipped };
}

const files = await readManifests(dir);
for (const s of files.skipped) console.log(`[${NAME}] ignored ${s}: not named like RF-07.json`);
if (a.check) {
  for (const e of files.errors) console.error(`[${NAME}] ${e}`);
  console.log(`[${NAME}] ${files.manifests.length} file(s) ready, ${files.errors.length} problem(s) in ${dir}`);
  process.exit(files.errors.length ? 1 : 0);
}

// ---- where ----------------------------------------------------------------------------
const cfg = orExit(NAME, () => demoTarget(process.env, { database: a.database, dev: a.dev }));
// App modules imported below (roles, erasing) open their pool from these settings: the
// same database, never another. They are only imported, never used to connect.
Object.assign(process.env, { PGDATABASE: cfg.database, PGHOST: cfg.host, PGPORT: String(cfg.port) });
delete process.env.FARM_SCRIPT_ALLOW_REMOTE_DB;

if (!a.remove && files.errors.length) {
  for (const e of files.errors) console.error(`[${NAME}] ${e}`);
  console.error(`[${NAME}] nothing was loaded: fix the files above first (check them with --check).`);
  process.exit(1);
}

const pg = (await import('pg')).default;
const c = new pg.Client(cfg);
await c.connect();
let appPool = null;
let code = 0;
try {
  const { rows: [have] } = await c.query(`SELECT to_regclass('platform.demo_account') AS d, to_regclass('farm.public_reference') AS p`);
  if (!have.d || !have.p) throw Object.assign(new Error(`refusing: ${cfg.database} has no demo tables. Migrate it first (640_demo_portfolio.sql).`), { refusal: true });
  if (a.remove) await removeAll();
  else await loadAll(files.manifests);
} catch (e) {
  await c.query('ROLLBACK').catch(() => {});
  console.error(`[${NAME}] ${e.refusal ? '' : 'failed, nothing was changed: '}${e.message}`);
  code = e.refusal ? 2 : 1;
} finally {
  await c.end().catch(() => {});
  if (appPool) await appPool.end().catch(() => {});
}
process.exit(code);

// ---- removing -------------------------------------------------------------------------
async function removeAll() {
  const { rows } = await c.query(`SELECT d.tenant_id, d.scenario FROM platform.demo_account d ORDER BY d.scenario`);
  const close = await import('../../api/v1/iam/close-account.mjs');
  appPool = (await import('../../api/v1/db/pool.mjs')).pool;
  await c.query('BEGIN');
  const kept = [];
  for (const r of rows) {
    const out = await close.eraseAccountData(c, r.tenant_id);
    if (out.kept.length) {
      // Append-only records (the audit log of staff looking in) refuse deletion on purpose.
      // Their account row stays, renamed by eraseAccountData, and is closed here so
      // nobody can use it.
      await c.query(`UPDATE iam.tenant SET status = 'suspended', deleted_at = COALESCE(deleted_at, now()), updated_at = now() WHERE id = $1`, [r.tenant_id]);
      kept.push(`${r.scenario} (${out.kept.join(', ')})`);
    }
  }
  const { rows: [left] } = await c.query('SELECT (SELECT count(*) FROM platform.demo_account)::int AS accounts, (SELECT count(*) FROM farm.public_reference)::int AS farms');
  if (left.accounts || left.farms) throw new Error(`after removing, ${left.accounts} demo account(s) and ${left.farms} public reference farm(s) are still there`);
  await c.query('COMMIT');
  console.log(`[${NAME}] removed ${rows.length} demo account(s) and everything in them from ${cfg.database}.`);
  if (kept.length) console.log(`[${NAME}] append-only records were kept, with their account row renamed "Erased account" and closed: ${kept.join('; ')}`);
  await removeUploads(rows.map((r) => r.tenant_id));
}

// Files staff uploaded while looking into a demo account (field photos and the like), under
// tenant=<id>/ in the field bucket, as close-account.mjs removes a closed account's. Only
// from storage on this computer, and only when uploads are set up (MINIO_ENDPOINT), as there.
// A failure is reported, not fatal: the database is already clean.
const LOCAL_STORAGE = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
async function removeUploads(tenantIds) {
  if (!tenantIds.length) return;
  const endpoint = String(process.env.MINIO_ENDPOINT ?? '').trim().toLowerCase();
  if (!endpoint) { console.log(`[${NAME}] note: MINIO_ENDPOINT is not set, so no uploaded files were looked for.`); return; }
  if (!LOCAL_STORAGE.has(endpoint)) {
    console.log(`[${NAME}] note: uploaded files were not removed: MINIO_ENDPOINT (${endpoint}) is not this computer. Remove tenant=<id>/ for: ${tenantIds.join(', ')}`);
    return;
  }
  const { removePrefix, getFieldBucketName } = await import('../../api/v1/lib/minio.mjs');
  let n = 0;
  for (const id of tenantIds) {
    n += await removePrefix(getFieldBucketName(), `tenant=${id}/`)
      .catch((e) => { console.log(`[${NAME}] note: uploaded files of ${id} not removed: ${e?.message ?? e}`); return 0; });
  }
  console.log(`[${NAME}] removed ${n} uploaded file(s) of the demo accounts.`);
}

// ---- loading --------------------------------------------------------------------------
async function loadAll(manifests) {
  const { TEAM_ROLES } = await import('../../api/v1/iam/team.mjs');
  appPool = (await import('../../api/v1/db/pool.mjs')).pool;
  // Reads only. Every invalid outline of every file is listed before anything is written.
  const warnings = []; const invalid = [];
  for (const m of manifests) { const o = await checkOutlines(m); warnings.push(...o.notes); invalid.push(...o.bad); }
  if (invalid.length) throw new Error(`invalid outline(s), not repaired:\n  ${invalid.join('\n  ')}`);
  await c.query('BEGIN');
  const accounts = await ensureAccounts(TEAM_ROLES);
  const results = [];
  for (const m of manifests) results.push(await loadProperty(accounts, m));
  warnings.push(...await planWarnings(accounts));
  await c.query('COMMIT');
  for (const r of results) console.log(`[${NAME}] ${r.id} ${r.name} (${accountName(r.plan)}): ${r.outcome}`);
  for (const w of warnings) console.log(`[${NAME}] note: ${w}`);
  console.log(`[${NAME}] ${SCENARIO_ORDER.length} demo accounts and ${manifests.length} propert${manifests.length === 1 ? 'y' : 'ies'} in ${cfg.database}.`);
}

// Every outline must be valid as drawn: it is refused, never repaired. Also notes (never
// changes) mapped acres that differ from the file's, and zones that reach outside the parcels.
async function checkOutlines(m) {
  const bad = [];
  for (const [what, list] of [['parcel', m.parcels], ['zone', m.zones]]) {
    for (const x of list) {
      const { rows: [r] } = await c.query(
        `SELECT ST_IsValid(g) AS ok, ST_IsValidReason(g) AS why FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g) x`, [geoText(x.geometry)]);
      if (!r.ok) bad.push(`${m.id} ${what} "${x.name}": ${r.why}`);
    }
  }
  if (bad.length) return { bad, notes: [] };
  const notes = [];
  const { rows: [p] } = await c.query(
    `SELECT ST_Area(ST_UnaryUnion(ST_Collect(ST_SetSRID(ST_GeomFromGeoJSON(x), 4326)))::geography) / $2 AS acres
       FROM unnest($1::text[]) x`, [m.parcels.map((x) => geoText(x.geometry)), ACRE_M2]);
  if (m.mapped_acres != null && Math.abs(p.acres - m.mapped_acres) > Math.max(1, 0.02 * m.mapped_acres)) {
    notes.push(`${m.id}: the parcels measure ${p.acres.toFixed(1)} acres here; the file says mapped_acres ${m.mapped_acres}. Stored as the file says.`);
  }
  for (const z of m.zones) {
    const { rows: [o] } = await c.query(
      `WITH p AS (SELECT ST_UnaryUnion(ST_Collect(ST_SetSRID(ST_GeomFromGeoJSON(x), 4326))) AS g FROM unnest($1::text[]) x),
            z AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($2), 4326) AS g)
       SELECT ST_Area(ST_Difference(z.g, p.g)::geography) / NULLIF(ST_Area(z.g::geography), 0) AS outside FROM p, z`,
      [m.parcels.map((x) => geoText(x.geometry)), geoText(z.geometry)]);
    if (o.outside > 0.01) notes.push(`${m.id}: zone "${z.name}" is ${(o.outside * 100).toFixed(0)}% outside the parcels`);
  }
  return { bad, notes };
}

// The seven accounts, each with its plan set directly (no Stripe), a demo owner and a demo viewer.
async function ensureAccounts(TEAM_ROLES) {
  const out = {};
  for (const sc of SCENARIO_ORDER) {
    const slug = accountSlug(sc); const name = accountName(sc); const plan = SCENARIOS[sc].plan;
    const { rows: [d] } = await c.query(
      `SELECT d.tenant_id, t.display_name, t.plan, t.status, t.deleted_at FROM platform.demo_account d JOIN iam.tenant t ON t.id = d.tenant_id WHERE d.scenario = $1`, [sc]);
    let id = d?.tenant_id;
    if (!d) {
      const { rows: [taken] } = await c.query('SELECT 1 FROM iam.tenant WHERE lower(slug) = $1', [slug]);
      if (taken) throw Object.assign(new Error(`refusing: an account called ${slug} already exists and is not marked as a demo account. Nothing was changed.`), { refusal: true });
      ({ rows: [{ id }] } = await c.query(`INSERT INTO iam.tenant (slug, display_name, plan, status) VALUES ($1, $2, $3, 'active') RETURNING id`, [slug, name, plan]));
      await c.query('INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, $2)', [id, sc]);
    } else if (d.display_name !== name || d.plan !== plan || d.status !== 'active' || d.deleted_at) {
      await c.query(`UPDATE iam.tenant SET display_name = $2, plan = $3, status = 'active', deleted_at = NULL, updated_at = now() WHERE id = $1`, [id, name, plan]);
    }
    for (const role of ['owner', 'viewer']) {
      const p = demoPerson(sc, role);
      await c.query(
        `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles) VALUES ($1, $2, $3, $4::text[]) ON CONFLICT (tenant_id, email) DO NOTHING`,
        [id, p.email, p.name, TEAM_ROLES[role]]);
    }
    out[sc] = id;
  }
  return out;
}

// A buyer's property is one supplier's farm. The supplier is found again by the property's id.
async function ensureSupplier(tenantId, m) {
  const name = `${m.name} (public reference)`;
  const { rows: [s] } = await c.query(`SELECT id, name FROM farm.supplier WHERE tenant_id = $1 AND metadata->>'public_reference' = $2`, [tenantId, m.id]);
  if (s) {
    if (s.name !== name) await c.query('UPDATE farm.supplier SET name = $3, updated_at = now() WHERE id = $1 AND tenant_id = $2', [s.id, tenantId, name]);
    return s.id;
  }
  const { rows: [made] } = await c.query(
    `INSERT INTO farm.supplier (tenant_id, name, status, metadata) VALUES ($1, $2, 'active', jsonb_build_object('public_reference', $3::text)) RETURNING id`, [tenantId, name, m.id]);
  return made.id;
}

async function loadProperty(accounts, m) {
  const tenantId = accounts[m.plan];
  const geometry = geometryOf(m);
  const geometryHash = fingerprint(geometry);
  const manifestHash = fingerprint(m);
  const said = { id: m.id, name: m.name, plan: m.plan };
  const { rows: [old] } = await c.query(
    `SELECT farm_id, tenant_id, manifest_hash, geometry_hash, geometry_version FROM farm.public_reference WHERE property_id = $1`, [m.id]);
  if (old && old.tenant_id !== tenantId) {
    throw Object.assign(new Error(`refusing: ${m.id} is in another demo account than its file's plan (${m.plan}). Run with --remove, then load again.`), { refusal: true });
  }
  if (old && old.manifest_hash === manifestHash) return { ...said, outcome: 'unchanged' };

  const supplierId = m.plan === 'buyer' ? await ensureSupplier(tenantId, m) : null;
  const parcels = m.parcels.map((p) => geoText(p.geometry));
  let farmId = old?.farm_id;
  let version = old?.geometry_version ?? 1;
  let prevZones = {};
  let outcome;
  if (!old) {
    ({ rows: [{ id: farmId }] } = await c.query(
      `${OUTLINE}
       INSERT INTO farm.farm_profile (tenant_id, name, crops, boundaries, total_area_ha, aoi_west, aoi_south, aoi_east, aoi_north, supplier_id)
       SELECT $2, $3, $4::text[], g.geom::geography, ST_Area(g.geom::geography) / 10000.0,
              ST_XMin(g.geom), ST_YMin(g.geom), ST_XMax(g.geom), ST_YMax(g.geom), $5 FROM g RETURNING id`,
      [parcels, tenantId, m.name, crops(m), supplierId]));
    outcome = 'created';
  } else {
    const { rows: [prev] } = await c.query('SELECT geometry FROM farm.public_reference_version WHERE farm_id = $1 AND version = $2', [farmId, version]);
    prevZones = Object.fromEntries((prev?.geometry?.zones ?? []).map((z) => [z.name, fingerprint(z.geometry)]));
    if (old.geometry_hash !== geometryHash) {
      await c.query(
        `${OUTLINE}
         UPDATE farm.farm_profile fp SET name = $3, crops = $4::text[], supplier_id = $5, boundaries = g.geom::geography,
                total_area_ha = ST_Area(g.geom::geography) / 10000.0,
                aoi_west = ST_XMin(g.geom), aoi_south = ST_YMin(g.geom), aoi_east = ST_XMax(g.geom), aoi_north = ST_YMax(g.geom), updated_at = now()
           FROM g WHERE fp.id = $6 AND fp.tenant_id = $2`,
        [parcels, tenantId, m.name, crops(m), supplierId, farmId]);
      await c.query(`DELETE FROM farm.parcel WHERE farm_id = $1 AND tenant_id = $2 AND 'public-reference' = ANY(tags)`, [farmId, tenantId]);
      version += 1;
      outcome = `outline changed: geometry version ${version}`;
    } else {
      await c.query(
        `UPDATE farm.farm_profile SET name = $3, crops = $4::text[], supplier_id = $5, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND (name, crops, supplier_id) IS DISTINCT FROM ($3, $4::text[], $5::uuid)`,
        [farmId, tenantId, m.name, crops(m), supplierId]);
      outcome = 'details updated, outline unchanged';
    }
  }
  if (!old || old.geometry_hash !== geometryHash) {
    for (const p of m.parcels) {
      await c.query(
        `INSERT INTO farm.parcel (tenant_id, farm_id, name, geom, area_ha, tags)
         SELECT $1, $2, CASE WHEN count(*) OVER () > 1 THEN $3 || ' (part ' || d.path[1] || ')' ELSE $3 END,
                d.geom::geography, ST_Area(d.geom::geography) / 10000.0, ARRAY['public-reference']
           FROM ST_Dump(ST_SetSRID(ST_GeomFromGeoJSON($4), 4326)) d`,
        [tenantId, farmId, p.name, geoText(p.geometry)]);
    }
    await c.query(
      `INSERT INTO farm.public_reference_version (farm_id, tenant_id, version, geometry, manifest_hash) VALUES ($1, $2, $3, $4::jsonb, $5)`,
      [farmId, tenantId, version, JSON.stringify(geometry), manifestHash]);
  }
  await syncZones(tenantId, farmId, m.zones, prevZones);
  await c.query(
    `INSERT INTO farm.public_reference (farm_id, tenant_id, property_id, label, country, region, published_acres, published_source,
        mapped_acres, zone_acres, acreage_note, outline_confidence, outline_sources, missing, sources_tried, manifest_hash, geometry_hash, geometry_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb, $16, $17, $18)
     ON CONFLICT (farm_id) DO UPDATE SET label = EXCLUDED.label, country = EXCLUDED.country, region = EXCLUDED.region,
        published_acres = EXCLUDED.published_acres, published_source = EXCLUDED.published_source, mapped_acres = EXCLUDED.mapped_acres,
        zone_acres = EXCLUDED.zone_acres, acreage_note = EXCLUDED.acreage_note, outline_confidence = EXCLUDED.outline_confidence,
        outline_sources = EXCLUDED.outline_sources, missing = EXCLUDED.missing, sources_tried = EXCLUDED.sources_tried,
        manifest_hash = EXCLUDED.manifest_hash, geometry_hash = EXCLUDED.geometry_hash, geometry_version = EXCLUDED.geometry_version, updated_at = now()`,
    [farmId, tenantId, m.id, LABEL, m.country, m.region, m.published_acres, m.published_source, m.mapped_acres, m.zone_acres, m.acreage_note,
      outlineConfidence(m.parcels), JSON.stringify(outlineSources(m)), JSON.stringify(m.missing), JSON.stringify(m.sources_tried),
      manifestHash, geometryHash, version]);
  return { ...said, outcome };
}

// Zones made by the loader are found again by name. A zone whose outline is unchanged
// keeps its id and its readings; a changed outline is a new zone, so readings taken on the
// old outline are never shown as the new one's. Zones people drew by hand are left alone.
async function syncZones(tenantId, farmId, zones, prevZones) {
  const { rows: have } = await c.query(
    `SELECT z.id, z.name FROM farm.zone z JOIN farm.public_reference_zone r ON r.zone_id = z.id WHERE z.farm_id = $1 AND z.tenant_id = $2`, [farmId, tenantId]);
  const byName = new Map(have.map((z) => [z.name, z.id]));
  const wanted = new Set(zones.map((z) => z.name));
  for (const z of have) if (!wanted.has(z.name)) await c.query('DELETE FROM farm.zone WHERE id = $1 AND tenant_id = $2', [z.id, tenantId]);
  for (const z of zones) {
    let id = byName.get(z.name);
    if (id && prevZones[z.name] !== fingerprint(z.geometry)) {
      await c.query('DELETE FROM farm.zone WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
      id = null;
    }
    if (!id) {
      ({ rows: [{ id }] } = await c.query(
        `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, tags)
         SELECT $1, $2, $3, $4, ST_SetSRID(ST_GeomFromGeoJSON($5), 4326)::geography, ARRAY['public-reference'] RETURNING id`,
        [tenantId, farmId, z.name, z.kind, geoText(z.geometry)]));
    } else {
      await c.query('UPDATE farm.zone SET type = $3 WHERE id = $1 AND tenant_id = $2 AND type IS DISTINCT FROM $3', [id, tenantId, z.kind]);
    }
    await c.query(
      `INSERT INTO farm.public_reference_zone (zone_id, farm_id, tenant_id, kind, crop, source, source_url, licence, confidence, why)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (zone_id) DO UPDATE SET kind = EXCLUDED.kind, crop = EXCLUDED.crop, source = EXCLUDED.source, source_url = EXCLUDED.source_url,
         licence = EXCLUDED.licence, confidence = EXCLUDED.confidence, why = EXCLUDED.why
       WHERE (farm.public_reference_zone.kind, farm.public_reference_zone.crop, farm.public_reference_zone.source, farm.public_reference_zone.source_url,
              farm.public_reference_zone.licence, farm.public_reference_zone.confidence, farm.public_reference_zone.why)
             IS DISTINCT FROM (EXCLUDED.kind, EXCLUDED.crop, EXCLUDED.source, EXCLUDED.source_url, EXCLUDED.licence, EXCLUDED.confidence, EXCLUDED.why)`,
      [id, farmId, tenantId, z.kind, z.crop, z.source, z.source_url, z.licence, z.confidence, z.why]);
  }
}

// The loader does not enforce plan limits (a demo shows the land as it is), but says when
// an account holds more than its plan allows, because the app will say so too.
async function planWarnings(accounts) {
  const out = [];
  for (const sc of SCENARIO_ORDER) {
    const { rows: [r] } = await c.query(
      `SELECT p.limits, (SELECT count(*) FROM farm.farm_profile f WHERE f.tenant_id = $1)::int AS farms,
              (SELECT count(*) FROM farm.zone z WHERE z.tenant_id = $1)::int AS zones,
              (SELECT COALESCE(sum(f.total_area_ha), 0) FROM farm.farm_profile f WHERE f.tenant_id = $1)::float8 * 2.4710538 AS acres
         FROM platform.plan_version p WHERE p.id = platform.plan_for($1)`, [accounts[sc]]);
    if (!r) { out.push(`${accountName(sc)} has no plan in this database (plan ${SCENARIOS[sc].plan} not found)`); continue; }
    const l = r.limits ?? {};
    if (typeof l.farms === 'number' && r.farms > l.farms) out.push(`${accountName(sc)} has ${r.farms} farms; its plan allows ${l.farms}`);
    if (typeof l.zones === 'number' && r.zones > l.zones) out.push(`${accountName(sc)} has ${r.zones} zones; its plan allows ${l.zones}`);
    if (typeof l.farm_acres === 'number' && r.acres > l.farm_acres) out.push(`${accountName(sc)} covers ${Math.round(r.acres)} acres; its plan allows ${l.farm_acres}`);
  }
  return out;
}
