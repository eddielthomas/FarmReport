// =============================================================================
// canal-watch/store.mjs: the feature's reads. Every query runs inside withTenantConn and
// names tenant_id itself. Writes are in feature.mjs beside the routes that make them.
// =============================================================================

import { FT_PER_M, GROUND_KIND } from './rules.mjs';

const LEN_FT = (expr) => `(ST_Length(${expr}) * ${FT_PER_M})::float8`;

export const SECTION_COLS = `s.id, s.name, s.kind, s.lining, s.note, s.path_from, s.from_twin_name,
  (s.path IS NOT NULL) AS has_path, CASE WHEN s.path IS NULL THEN NULL ELSE ${LEN_FT('s.path')} END AS length_ft,
  s.created_at, s.updated_at`;

export async function sectionsOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT ${SECTION_COLS} FROM farm.canal_section s WHERE s.tenant_id = $1 AND s.farm_id = $2 ORDER BY s.name, s.id LIMIT 200`,
    [tenantId, farmId]);
  return rows;
}

export async function sectionOf(c, tenantId, farmId, sectionId) {
  const { rows: [s] } = await c.query(
    `SELECT ${SECTION_COLS} FROM farm.canal_section s WHERE s.tenant_id = $1 AND s.farm_id = $2 AND s.id = $3`,
    [tenantId, farmId, sectionId]);
  return s ?? null;
}

export async function structuresOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT id, section_id, name, kind, station_ft, note FROM farm.canal_structure
      WHERE tenant_id = $1 AND farm_id = $2 ORDER BY section_id NULLS LAST, station_ft NULLS LAST, name, id LIMIT 1000`,
    [tenantId, farmId]);
  return rows;
}

export async function plansOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT section_id, due_day::text AS due_day, planned_at FROM farm.canal_survey_plan WHERE tenant_id = $1 AND farm_id = $2`,
    [tenantId, farmId]);
  return new Map(rows.map((p) => [p.section_id, p]));
}

// The zones each section's line runs through, with how much of the line lies in each.
// A line that only touches a zone at a point does not run through it.
export async function crossingsOf(c, tenantId, farmId, sectionId = null) {
  const { rows } = await c.query(
    `SELECT s.id AS section_id, z.id AS zone_id, z.name AS zone_name, ${LEN_FT('ST_Intersection(s.path, z.geom)')} AS length_ft
       FROM farm.canal_section s
       JOIN farm.zone z ON z.tenant_id = s.tenant_id AND z.farm_id = s.farm_id AND ST_Intersects(s.path, z.geom)
      WHERE s.tenant_id = $1 AND s.farm_id = $2 AND s.path IS NOT NULL AND ($3::uuid IS NULL OR s.id = $3::uuid)
      ORDER BY s.id, z.created_at, z.id`,
    [tenantId, farmId, sectionId]);
  const out = new Map();
  for (const r of rows) {
    if (!(r.length_ft > 0.01)) continue;
    if (!out.has(r.section_id)) out.set(r.section_id, []);
    out.get(r.section_id).push({ zone_id: r.zone_id, zone_name: r.zone_name, length_ft: r.length_ft });
  }
  return out;
}

// The newest ground estimate per zone, from the newest import, among the origins this caller
// may see. The same choice as ground-iq/feature.mjs latest() (keep the two alike).
export async function groundOf(c, tenantId, farmId, origins) {
  const { rows } = await c.query(
    `SELECT DISTINCT ON (e.zone_id) e.zone_id, e.value, e.uncertainty, e.null_reason, e.observed_at,
            e.local_day::text AS local_day, e.maturity, e.contract_version, e.origin, e.source_digest
       FROM farm.science_estimate e
       LEFT JOIN farm.science_import i ON i.tenant_id = e.tenant_id AND i.farm_id = e.farm_id AND i.source_digest = e.source_digest
      WHERE e.tenant_id = $1 AND e.farm_id = $2 AND e.kind = $3 AND e.origin = ANY($4::text[])
      ORDER BY e.zone_id, i.created_at DESC NULLS LAST, e.observed_at DESC NULLS LAST, e.local_day DESC NULLS LAST, e.id`,
    [tenantId, farmId, GROUND_KIND, origins]);
  return new Map(rows.map((r) => [r.zone_id, r]));
}

const SURVEY_COLS = `id, section_id, point_label, station_ft, measured, source, elevation_ft, accuracy_ft, datum,
  surveyed_on::text AS surveyed_on, method, origin, entered_at`;
const BALANCE_COLS = `id, section_id, from_day::text AS from_day, to_day::text AS to_day, inflow_af, outflow_af, taken_out_af,
  in_accuracy_pct, out_accuracy_pct, taken_out_accuracy_pct, in_structure_id, out_structure_id, note, origin, entered_at`;

const group = (rows) => {
  const out = new Map();
  for (const r of rows) { if (!out.has(r.section_id)) out.set(r.section_id, []); out.get(r.section_id).push(r); }
  return out;
};

export async function surveysOf(c, tenantId, farmId, origins, sectionId = null) {
  const { rows } = await c.query(
    `SELECT ${SURVEY_COLS} FROM farm.canal_survey_point
      WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3::text[]) AND ($4::uuid IS NULL OR section_id = $4::uuid)
      ORDER BY section_id, surveyed_on, entered_at, id LIMIT 20000`,
    [tenantId, farmId, origins, sectionId]);
  return group(rows);
}

export async function balancesOf(c, tenantId, farmId, origins, sectionId = null) {
  const { rows } = await c.query(
    `SELECT ${BALANCE_COLS} FROM farm.canal_balance
      WHERE tenant_id = $1 AND farm_id = $2 AND origin = ANY($3::text[]) AND ($4::uuid IS NULL OR section_id = $4::uuid)
      ORDER BY section_id, from_day, to_day, id LIMIT 5000`,
    [tenantId, farmId, origins, sectionId]);
  return group(rows);
}

// The Studio's lines on this farm (twin-store, 668). Read only: this feature never changes a twin.
export async function studioLinesOf(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT id, name, kind, geometry FROM farm.twin
      WHERE tenant_id = $1 AND farm_id = $2 AND geometry->>'type' = 'polyline' ORDER BY name, id LIMIT 200`,
    [tenantId, farmId]);
  return rows;
}

export async function studioLineOf(c, tenantId, farmId, twinId) {
  const { rows: [t] } = await c.query(
    `SELECT id, name, geometry FROM farm.twin WHERE tenant_id = $1 AND farm_id = $2 AND id = $3`, [tenantId, farmId, twinId]);
  return t ?? null;
}

const COUNTED = new Set(['canal_section', 'canal_structure', 'canal_survey_point', 'canal_balance']);
export async function countOf(c, table, tenantId, farmId) {
  if (!COUNTED.has(table)) throw new Error(`canal-watch: not a table of this feature: ${table}`);
  const { rows: [n] } = await c.query(`SELECT count(*)::int AS n FROM farm.${table} WHERE tenant_id = $1 AND farm_id = $2`, [tenantId, farmId]);
  return n.n;
}
