// =============================================================================
// data-export/files.mjs: reads one customer's data and writes it out as files.
// -----------------------------------------------------------------------------
// Every query here has `tenant_id = $1` and runs on the connection withTenantConn
// gave the caller, so the database's own row rules apply as well. Nothing is written.
//
// A file is read through a cursor that is closed as soon as the file is full
// (rules.mjs LIMITS), so a very large account costs one request no more than a small
// one. A file too large for that comes in parts: part N reads past the parts before it,
// counting them the same way, and keeps only its own rows. What the rows turn into is
// decided in rules.mjs.
// =============================================================================

import { ACRES_PER_HA, checkSeries } from '../../kit.mjs';
import { FILES, READINGS, SCAN_JOBS, SHAPES, SHEETS, TWINS, collection, csv, feature, line, twinGeometry, withChecks } from './rules.mjs';

const M2_PER_ACRE = 4046.8564;
const DIGITS = 7;   // decimals of a degree in an outline: about half an inch

// Outlines are fetched a few at a time, because one can be megabytes; table rows by the thousand.
const FEW = 20; const MANY = 2000;
// What one row adds to its file: the text actually written for it, and its separator.
const outline = (file) => (r) => Buffer.byteLength(feature(r.geometry, SHAPES[file](r))) + 2;
const tableRow = (file) => (r) => Buffer.byteLength(line(SHEETS[file].row(r))) + 2;   // the line itself

// file → how many there are, the rows in the file's order, and what one row weighs.
// `prepare` (optional) turns a row as read into the row the file is written from.
// The order decides what is kept when a file is cut off: rules.mjs FILES[file].first.
const READ = {
  'farms.geojson': {
    count: 'SELECT count(*)::int AS n FROM farm.farm_profile WHERE tenant_id = $1',
    rows: `SELECT ST_AsGeoJSON(f.boundaries, ${DIGITS}) AS geometry, f.id AS farm_id, f.name, f.status, f.crops, f.farm_types,
                  round(COALESCE(f.total_area_ha * ${ACRES_PER_HA}, ST_Area(f.boundaries) / ${M2_PER_ACRE})::numeric, 2)::float8 AS acres,
                  f.timezone, s.name AS supplier, g.name AS sourcing_region, f.created_at
             FROM farm.farm_profile f
             LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
             LEFT JOIN farm.sourcing_region g ON g.id = s.sourcing_region_id AND g.tenant_id = f.tenant_id
            WHERE f.tenant_id = $1
            ORDER BY f.created_at, f.id`,
    batch: FEW, weigh: outline('farms.geojson'),
  },
  'parcels.geojson': {
    count: 'SELECT count(*)::int AS n FROM farm.parcel WHERE tenant_id = $1',
    rows: `SELECT ST_AsGeoJSON(p.geom, ${DIGITS}) AS geometry, p.id AS parcel_id, p.name, p.farm_id, f.name AS farm,
                  round(COALESCE(p.area_ha * ${ACRES_PER_HA}, ST_Area(p.geom) / ${M2_PER_ACRE})::numeric, 2)::float8 AS acres,
                  p.tags, p.created_at
             FROM farm.parcel p
             JOIN farm.farm_profile f ON f.id = p.farm_id AND f.tenant_id = p.tenant_id
            WHERE p.tenant_id = $1
            ORDER BY f.created_at, f.id, p.created_at, p.id`,
    batch: FEW, weigh: outline('parcels.geojson'),
  },
  'zones.geojson': {
    count: 'SELECT count(*)::int AS n FROM farm.zone WHERE tenant_id = $1',
    rows: `SELECT ST_AsGeoJSON(z.geom, ${DIGITS}) AS geometry, z.id AS zone_id, z.name, z.type, z.farm_id, f.name AS farm, z.parcel_id,
                  round((ST_Area(z.geom) / ${M2_PER_ACRE})::numeric, 2)::float8 AS acres, z.intent AS settings, z.tags, z.created_at
             FROM farm.zone z
             JOIN farm.farm_profile f ON f.id = z.farm_id AND f.tenant_id = z.tenant_id
            WHERE z.tenant_id = $1
            ORDER BY f.created_at, f.id, z.created_at, z.id`,
    batch: FEW, weigh: outline('zones.geojson'),
  },
  // The readings the farm page shows: NDVI, for zones that still exist. Zone by zone and
  // oldest first inside a zone, which is what withChecks() needs.
  [READINGS]: {
    count: `SELECT count(*)::int AS n FROM farm.observation
             WHERE tenant_id = $1 AND measurement = 'ndvi' AND zone_id IS NOT NULL AND acquired_at IS NOT NULL
               AND acquired_at >= (SELECT platform.history_from($1))`,
    rows: `SELECT f.name AS farm, z.name AS zone, o.acquired_at, o.value::float8 AS value, o.props->'p10' AS low, o.props->'p90' AS high,
                  o.cloud_pct::float8 AS cloud_pct, o.collection, o.scene_id, z.farm_id, o.zone_id
             FROM farm.observation o
             JOIN farm.zone z ON z.id = o.zone_id AND z.tenant_id = o.tenant_id
             JOIN farm.farm_profile f ON f.id = z.farm_id AND f.tenant_id = z.tenant_id
            WHERE o.tenant_id = $1 AND o.measurement = 'ndvi' AND o.acquired_at IS NOT NULL
              AND o.acquired_at >= (SELECT platform.history_from($1))   -- the plan's history_years
            ORDER BY f.created_at, f.id, z.created_at, z.id, o.acquired_at, o.id`,
    batch: MANY, weigh: (r) => tableRow(READINGS)(r) + 40,   // the check is not known yet: room for its longest wording
    run: (r) => r.zone_id,   // a reading is judged with the passes before it in its zone
  },
  'alerts.csv': {
    count: 'SELECT count(*)::int AS n FROM farm.alert WHERE tenant_id = $1',
    rows: `SELECT f.name AS farm, z.name AS zone, a.created_at, a.category, a.severity, a.title, a.summary, a.status, a.closed_at,
                  a.close_reason, a.close_note, a.evidence, a.farm_id, a.zone_id, a.id AS alert_id
             FROM farm.alert a
             JOIN farm.farm_profile f ON f.id = a.farm_id AND f.tenant_id = a.tenant_id
             LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
            WHERE a.tenant_id = $1
            ORDER BY a.created_at DESC, a.id`,
    batch: MANY, weigh: tableRow('alerts.csv'),
  },
  // A report about the whole account has no farm.
  'reports.csv': {
    count: 'SELECT count(*)::int AS n FROM farm.report WHERE tenant_id = $1',
    rows: `SELECT r.title, r.sections->>'kind' AS kind, f.name AS farm, r.period_start, r.period_end, r.created_at, r.type, r.status,
                  r.summary, r.farm_id, r.id AS report_id
             FROM farm.report r
             LEFT JOIN farm.farm_profile f ON f.id = r.farm_id AND f.tenant_id = r.tenant_id
            WHERE r.tenant_id = $1
            ORDER BY r.created_at DESC, r.id`,
    batch: MANY, weigh: tableRow('reports.csv'),
  },
  // Twin Studio twins (feature twin-store, 668_feat_twin-store.sql). A twin may be on no
  // farm (kept after its farm was deleted): those come last. Its shape is kept as the
  // studio's own JSON, not as an outline the database can draw, so `prepare` turns it
  // into GeoJSON (rules.mjs twinGeometry).
  // `table`: the file reads a table another feature adds. Where that feature's migrations
  // were not run (a test of this feature alone), the file is there and empty.
  [TWINS]: {
    table: 'farm.twin',
    count: 'SELECT count(*)::int AS n FROM farm.twin WHERE tenant_id = $1',
    rows: `SELECT t.geometry AS shape, t.id AS twin_id, t.name, t.kind, t.farm_id, f.name AS farm, t.data AS details, t.created_at, t.updated_at
             FROM farm.twin t
             LEFT JOIN farm.farm_profile f ON f.id = t.farm_id AND f.tenant_id = t.tenant_id
            WHERE t.tenant_id = $1
            ORDER BY f.created_at NULLS LAST, f.id NULLS LAST, t.created_at, t.id`,
    batch: FEW, weigh: outline(TWINS),
    prepare: (r) => { const g = twinGeometry(r.shape); return { ...r, geometry: g ? JSON.stringify(g) : null }; },
  },
  // Satellite builds. Each is kept for the person who started it, and the database's own
  // row rule (670 scan_job_owner) shows a person only theirs: whoever downloads (an owner
  // in the full download, anyone in the account in their own, feature.mjs) gets their own
  // builds, never another person's. The query says so too, so it would not
  // widen if the rule changed.
  [SCAN_JOBS]: {
    table: 'farm.twin_scan_job',
    count: `SELECT count(*)::int AS n FROM farm.twin_scan_job
             WHERE tenant_id = $1 AND user_id = (SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid)`,
    rows: `SELECT f.name AS farm, j.data, j.farm_id, j.id AS build_id, j.created_at
             FROM farm.twin_scan_job j
             LEFT JOIN farm.farm_profile f ON f.id = j.farm_id AND f.tenant_id = j.tenant_id
            WHERE j.tenant_id = $1 AND j.user_id = (SELECT NULLIF(current_setting('app.actor_id', true), '')::uuid)
            ORDER BY j.created_at DESC, j.id`,
    batch: MANY, weigh: tableRow(SCAN_JOBS),
  },
};

// Is the table a file reads there? Only files with `table` ask.
async function there(c, read) {
  if (!read.table) return true;
  const { rows: [{ found }] } = await c.query('SELECT to_regclass($1) IS NOT NULL AS found', [read.table]);
  return found === true;
}

// Reads rows until part `part` of the file is full. Each part takes its first row
// whatever it weighs, so no part is empty because one outline is larger than the limit.
// → { rows, next, skipped, before } for that part, or null when the file has no such part.
//   `next` is the first row of the part after it, or null when this is the last part.
//   `skipped` is how many rows the parts before it hold.
//   `before` are the rows before it in the same run (read.run), which judge its first rows.
async function take(c, read, tenantId, limits, part) {
  await c.query(`DECLARE data_export NO SCROLL CURSOR FOR ${read.rows}`, [tenantId]);
  let p = 1; let rows = []; let n = 0; let bytes = 0; let next = null; let skipped = 0;
  let run = []; let before = [];
  try {
    for (let more = true; more && !next;) {
      const { rows: got } = await c.query(`FETCH ${read.batch} FROM data_export`);
      for (const raw of got) {
        const r = read.prepare ? read.prepare(raw) : raw;
        const size = read.weigh(r);
        if (n >= limits.rows || (n > 0 && bytes + size > limits.bytes)) {
          if (p === part) { next = r; break; }
          skipped += n; p++; n = 0; bytes = 0;   // a part before the one asked for is full
          if (p === part && read.run) before = run.filter((x) => read.run(x) === read.run(r));
        }
        if (p < part && read.run) {
          if (run.length && read.run(run[0]) !== read.run(r)) run = [];
          run.push(r);
        }
        if (p === part) rows.push(r);
        n++; bytes += size;
      }
      more = got.length === read.batch;
    }
  } finally {
    await c.query('CLOSE data_export').catch(() => {});   // after a failed query there is nothing left to close
  }
  if (p < part || (part > 1 && rows.length === 0)) return null;
  return { rows, next, skipped, before };
}

// One download at a time for an account, also across server processes. Held until the
// connection's transaction ends. → true when this request may go ahead.
export async function claim(c, tenantId) {
  const { rows: [{ got }] } = await c.query(
    "SELECT pg_try_advisory_xact_lock(hashtext('farm.data_export'), hashtext($1::text)) AS got", [tenantId]);
  return got === true;
}

// → how many rows one file has for this customer (for scan-jobs.csv: for the caller).
export async function count(c, tenantId, file) {
  return (await there(c, READ[file])) ? (await c.query(READ[file].count, [tenantId])).rows[0].n : 0;
}

// → { 'farms.geojson': 3, … }: how many of each this customer has.
export async function counts(c, tenantId) {
  const out = {};
  for (const file of Object.keys(FILES)) out[file] = await count(c, tenantId, file);
  return out;
}

// One file, or one part of it, as text. `file` must be a key of FILES; `limits` is
// { rows, bytes }; `part` counts from 1.
// → { file, part, first, included, total, cut, text }, or null when there is no such part.
//   `first` is the number of the part's first row in the whole file, counting from 1.
//   `cut` means more parts follow.
export async function build(c, tenantId, file, limits, part = 1) {
  const read = READ[file];
  const present = await there(c, read);
  const n = present ? (await c.query(read.count, [tenantId])).rows[0].n : 0;
  const got = present ? await take(c, read, tenantId, limits, part) : part === 1 ? { rows: [], next: null, skipped: 0, before: [] } : null;
  if (!got) return null;
  const { rows, next, skipped, before } = got;
  // The count and the rows are two looks at the database. When nothing was left out,
  // the rows are the whole truth.
  const seen = skipped + rows.length;
  const about = { file, part, first: skipped + 1, included: rows.length, total: next ? Math.max(n, seen + 1) : seen, cut: next !== null };
  if (FILES[file].kind === 'geojson') {
    return { ...about, text: collection(file.slice(0, file.lastIndexOf('.')), rows.map((r) => feature(r.geometry, SHAPES[file](r))), about) };
  }
  const checked = file === READINGS ? withChecks(rows, next, checkSeries, before) : rows;
  return { ...about, text: csv(SHEETS[file].head, checked.map(SHEETS[file].row)) };
}
