// =============================================================================
// scan-forecast/store.mjs: the SQL. Every query names the tenant and runs on the
// connection withTenantConn gave, so row security (tenant and supplier) applies too.
// =============================================================================

export const MAX_ZONES = 200;
const LIST_MAX = 500;

// Is this a demonstration account (platform.demo_account, 640)? Only they see simulated
// or public reference forecasts, and always labelled.
export async function isDemo(c, tenantId) {
  const { rows } = await c.query('SELECT 1 FROM platform.demo_account WHERE tenant_id = $1', [tenantId]);
  return rows.length > 0;
}

// The fields of a farm with their outlines, for the gateway: [{ id, name, acres, geometry }]
export async function zonesWithShape(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT id, name, (ST_Area(geom) / 4046.8564)::float8 AS acres, ST_AsGeoJSON(geom, 6)::json AS geometry
       FROM farm.zone WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at, id LIMIT ${MAX_ZONES}`, [farmId, tenantId]);
  return rows;
}

// Keeps one checked issue (contract.check()). zoneOf: label → our zone id, which must be
// one of this farm's (it came from our own request). → how many rows were new.
export async function save(c, tenantId, farmId, checked, zoneOf) {
  const { rows: zones } = await c.query('SELECT id FROM farm.zone WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  const ours = new Set(zones.map((z) => z.id));
  let fresh = 0;
  for (const f of checked.forecasts) {
    const zoneId = zoneOf(f.zone);
    if (!ours.has(zoneId)) continue;
    for (const [variable, x] of Object.entries(f.variables)) {
      if (!x) continue;   // not given: missing, so nothing is stored
      const abstain = x.abstain ?? null;
      const ranges = abstain ? null
        : variable === 'greenness' ? { horizon: x.horizon, steps: x.steps }
        : { p10: x.p10, p50: x.p50, p90: x.p90 };
      const unit = variable === 'greenness' ? 'index' : variable === 'harvest_window' ? 'date' : (x.unit ?? null);
      const { rowCount } = await c.query(
        `INSERT INTO farm.crop_forecast (tenant_id, farm_id, zone_id, variable, issued_at, model_name, model_version, contract_version,
            tier, tier_label, origin, history_seasons, abstain, crop, unit, season, ranges, basis)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb)
         ON CONFLICT (tenant_id, zone_id, variable, issued_at, model_version) DO NOTHING`,
        [tenantId, farmId, zoneId, variable, checked.issued_at, checked.model.name, checked.model.version, checked.version,
          f.tier, f.label, f.origin, f.history_seasons, abstain, x.crop ?? null, abstain ? null : unit, x.season ?? null,
          ranges === null ? null : JSON.stringify(ranges), JSON.stringify(f.basis)]);
      fresh += rowCount;
    }
  }
  return fresh;
}

const ROW = `f.zone_id, f.variable, f.issued_at, f.model_name, f.model_version, f.tier, f.tier_label AS label, f.origin,
             f.history_seasons, f.abstain, f.crop, f.unit, f.season, f.ranges, f.basis`;

// The newest issue of each variable for each field of a farm.
export async function latest(c, tenantId, farmId) {
  const { rows } = await c.query(
    `SELECT DISTINCT ON (f.zone_id, f.variable) ${ROW}
       FROM farm.crop_forecast f
      WHERE f.tenant_id = $1 AND f.farm_id = $2
      ORDER BY f.zone_id, f.variable, f.issued_at DESC, f.received_at DESC`, [tenantId, farmId]);
  return rows;
}

// --- contracts -----------------------------------------------------------------------
export async function contracts(c, tenantId, { season = null } = {}) {
  const { rows } = await c.query(
    `SELECT k.id, k.supplier_id, s.name AS supplier, k.crop, k.season, k.volume::float8 AS volume, k.unit, k.updated_at
       FROM farm.supply_contract k JOIN farm.supplier s ON s.id = k.supplier_id AND s.tenant_id = k.tenant_id
      WHERE k.tenant_id = $1 AND ($2::int IS NULL OR k.season = $2)
      ORDER BY k.season DESC, s.name, k.crop LIMIT ${LIST_MAX}`, [tenantId, season]);
  return rows;
}

export async function supplierOf(c, tenantId, supplierId) {
  const { rows: [s] } = await c.query('SELECT id, name FROM farm.supplier WHERE id = $1 AND tenant_id = $2', [supplierId, tenantId]);
  return s ?? null;
}

export async function suppliers(c, tenantId) {
  const { rows } = await c.query(`SELECT id, name FROM farm.supplier WHERE tenant_id = $1 ORDER BY name LIMIT ${LIST_MAX}`, [tenantId]);
  return rows;
}

export async function upsertContract(c, tenantId, v, actor) {
  const { rows: [row] } = await c.query(
    `INSERT INTO farm.supply_contract (tenant_id, supplier_id, crop, season, volume, unit, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id, supplier_id, crop, season) DO UPDATE
       SET volume = EXCLUDED.volume, unit = EXCLUDED.unit, updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE farm.supply_contract.volume IS DISTINCT FROM EXCLUDED.volume OR farm.supply_contract.unit IS DISTINCT FROM EXCLUDED.unit
     RETURNING id, (xmax = 0) AS inserted`, [tenantId, v.supplier_id, v.crop, v.season, v.volume, v.unit, actor]);
  if (row) return { id: row.id, changed: true, inserted: row.inserted };
  const { rows: [same] } = await c.query(
    'SELECT id FROM farm.supply_contract WHERE tenant_id = $1 AND supplier_id = $2 AND crop = $3 AND season = $4', [tenantId, v.supplier_id, v.crop, v.season]);
  return { id: same.id, changed: false, inserted: false };
}

export async function deleteContract(c, tenantId, id) {
  const { rowCount } = await c.query('DELETE FROM farm.supply_contract WHERE id = $1 AND tenant_id = $2', [id, tenantId]);
  return rowCount > 0;
}

// For one contract: the supplier's farms that list the crop or have a yield forecast for
// it in the season, with each field's acres and newest yield forecast row for that crop
// and season (null when the field has none). → [{ farm_id, name, fields: [{ zone_id, acres, row }] }]
export async function contractFarms(c, tenantId, { supplierId, crop, season }) {
  const { rows } = await c.query(
    `WITH farms AS (
       SELECT f.id, f.name FROM farm.farm_profile f
        WHERE f.tenant_id = $1 AND f.supplier_id = $2
          AND (EXISTS (SELECT 1 FROM unnest(f.crops) x WHERE lower(trim(x)) = $3)
               OR EXISTS (SELECT 1 FROM farm.crop_forecast y WHERE y.tenant_id = $1 AND y.farm_id = f.id AND y.variable = 'yield'
                            AND (y.crop = $3 OR y.abstain IS NOT NULL) AND (y.season = $4 OR y.season IS NULL)))
        LIMIT ${LIST_MAX})
     SELECT fa.id AS farm_id, fa.name, z.id AS zone_id, (ST_Area(z.geom) / 4046.8564)::float8 AS acres,
            CASE WHEN l.variable IS NULL THEN NULL ELSE row_to_json(l) END AS row
       FROM farms fa
       LEFT JOIN farm.zone z ON z.farm_id = fa.id AND z.tenant_id = $1
       LEFT JOIN LATERAL (
         SELECT ${ROW} FROM farm.crop_forecast f
          WHERE f.tenant_id = $1 AND f.zone_id = z.id AND f.variable = 'yield'
            AND ((f.crop = $3 AND f.season = $4) OR (f.abstain IS NOT NULL AND f.crop IS NULL))
          ORDER BY f.issued_at DESC, f.received_at DESC LIMIT 1) l ON true
      ORDER BY fa.name, fa.id, z.created_at, z.id`, [tenantId, supplierId, crop, season]);
  const farms = new Map();
  for (const r of rows) {
    if (!farms.has(r.farm_id)) farms.set(r.farm_id, { farm_id: r.farm_id, name: r.name, fields: [] });
    if (r.zone_id) farms.get(r.farm_id).fields.push({ zone_id: r.zone_id, acres: r.acres, row: r.row });
  }
  return [...farms.values()];
}
