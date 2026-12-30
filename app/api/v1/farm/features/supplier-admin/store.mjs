// =============================================================================
// supplier-admin/store.mjs: everything this feature asks of the database.
// -----------------------------------------------------------------------------
// Each function gets the transaction's client and the customer's id, and every
// statement carries `tenant_id = $1`. Names arrive as parameters only.
// =============================================================================

// One change to the account's supplier and region names at a time, shared with the
// supplier import (its store.mjs takes the very same key), so two names that are the
// same cannot both be saved, whether typed here or read from a file. It does not wait:
// a waiting request would hold a shared connection while an import runs.
// → true when taken
export async function lockNames(c, tenantId) {
  const { rows: [r] } = await c.query(`SELECT pg_try_advisory_xact_lock(hashtextextended('supplier-import:' || $1::text, 0)) AS got`, [tenantId]);
  return r.got === true;
}

// What uses each supplier. `people` are those still on the team; `removed_people` were
// removed from it but keep their limit (rules.mjs supplierInUse says why).
const SUPPLIER_USE = `
  (SELECT count(*) FROM farm.farm_profile f WHERE f.tenant_id = $1 AND f.supplier_id = s.id)::int AS farms,
  (SELECT count(*) FROM iam.user_profile u WHERE u.tenant_id = $1 AND u.supplier_id = s.id AND u.status <> 'inactive')::int AS people,
  (SELECT count(*) FROM iam.user_profile u WHERE u.tenant_id = $1 AND u.supplier_id = s.id AND u.status = 'inactive')::int AS removed_people,
  (SELECT count(*) FROM farm.report_schedule rs WHERE rs.tenant_id = $1 AND rs.supplier_id = s.id AND rs.active)::int AS schedules`;

// → { suppliers, regions, cut }: by name, at most `limit` of each. `cut` says there are more.
export async function list(c, tenantId, limit) {
  const { rows: suppliers } = await c.query(
    `SELECT s.id, s.name, s.sourcing_region_id AS region_id, r.name AS region_name, ${SUPPLIER_USE}
       FROM farm.supplier s
       LEFT JOIN farm.sourcing_region r ON r.id = s.sourcing_region_id AND r.tenant_id = s.tenant_id
      WHERE s.tenant_id = $1 ORDER BY lower(s.name), s.id LIMIT $2`, [tenantId, limit + 1]);
  const { rows: regions } = await c.query(
    `SELECT r.id, r.name,
            (SELECT count(*) FROM farm.supplier s WHERE s.tenant_id = $1 AND s.sourcing_region_id = r.id)::int AS suppliers
       FROM farm.sourcing_region r
      WHERE r.tenant_id = $1 ORDER BY lower(r.name), r.id LIMIT $2`, [tenantId, limit + 1]);
  return {
    suppliers: suppliers.slice(0, limit), regions: regions.slice(0, limit),
    cut: { suppliers: suppliers.length > limit, regions: regions.length > limit },
  };
}

// Every name, to tell whether one is taken. It must be complete: a cut-off list would let a duplicate in.
const TABLES = { supplier: 'farm.supplier', region: 'farm.sourcing_region' };
export async function names(c, tenantId, kind) {
  if (!Object.hasOwn(TABLES, kind)) throw new Error(`supplier-admin: no table for ${kind}`);
  const { rows } = await c.query(`SELECT id, name FROM ${TABLES[kind]} WHERE tenant_id = $1`, [tenantId]);
  return rows;
}

// With `lock`, the row is locked for the rest of the transaction FIRST, and only then are
// its uses counted, in a statement of their own. The order matters. A farm, person or
// schedule being pointed at the row holds a key-share lock on it until it commits; taking
// FOR UPDATE waits for that, and a later statement then sees what was committed (READ
// COMMITTED takes a fresh snapshot per statement). Counting in the locking statement itself
// would use the snapshot from before the wait and miss it. Once locked, nothing new can
// point at the row until this transaction ends.
async function lockRow(c, table, tenantId, id) {
  const { rowCount } = await c.query(`SELECT 1 FROM ${table} WHERE id = $2 AND tenant_id = $1 FOR UPDATE`, [tenantId, id]);
  return rowCount === 1;
}

export async function supplier(c, tenantId, id, { lock = false } = {}) {
  if (lock && !(await lockRow(c, 'farm.supplier', tenantId, id))) return null;
  const { rows: [s] } = await c.query(
    `SELECT s.id, s.name, s.sourcing_region_id AS region_id, ${SUPPLIER_USE}
       FROM farm.supplier s WHERE s.id = $2 AND s.tenant_id = $1`, [tenantId, id]);
  return s ?? null;
}

export async function region(c, tenantId, id, { lock = false } = {}) {
  if (lock && !(await lockRow(c, 'farm.sourcing_region', tenantId, id))) return null;
  const { rows: [r] } = await c.query(
    `SELECT r.id, r.name,
            (SELECT count(*) FROM farm.supplier s WHERE s.tenant_id = $1 AND s.sourcing_region_id = r.id)::int AS suppliers
       FROM farm.sourcing_region r WHERE r.id = $2 AND r.tenant_id = $1`, [tenantId, id]);
  return r ?? null;
}

export async function addSupplier(c, tenantId, { name, regionId }) {
  const { rows: [s] } = await c.query(
    `INSERT INTO farm.supplier (tenant_id, name, sourcing_region_id) VALUES ($1, $2, $3)
     RETURNING id, name, sourcing_region_id AS region_id`, [tenantId, name, regionId ?? null]);
  return s;
}

// Only what is given changes. → the row as it now is
export async function changeSupplier(c, tenantId, id, { name, regionId }) {
  const { rows: [s] } = await c.query(
    `UPDATE farm.supplier SET
        name = CASE WHEN $3::boolean THEN $4 ELSE name END,
        sourcing_region_id = CASE WHEN $5::boolean THEN $6::uuid ELSE sourcing_region_id END,
        updated_at = now()
      WHERE id = $2 AND tenant_id = $1
      RETURNING id, name, sourcing_region_id AS region_id`,
    [tenantId, id, name !== undefined, name ?? null, regionId !== undefined, regionId ?? null]);
  return s ?? null;
}

// Only after supplier(…, { lock: true }) found nothing using it. Nobody's limit is cleared:
// a supplier someone is (or was) limited to is never deleted (rules.mjs supplierInUse).
export async function deleteSupplier(c, tenantId, id) {
  const { rowCount } = await c.query('DELETE FROM farm.supplier WHERE id = $2 AND tenant_id = $1', [tenantId, id]);
  return rowCount === 1;
}

export async function addRegion(c, tenantId, { name }) {
  const { rows: [r] } = await c.query(
    'INSERT INTO farm.sourcing_region (tenant_id, name) VALUES ($1, $2) RETURNING id, name', [tenantId, name]);
  return r;
}

export async function renameRegion(c, tenantId, id, { name }) {
  const { rows: [r] } = await c.query(
    'UPDATE farm.sourcing_region SET name = $3 WHERE id = $2 AND tenant_id = $1 RETURNING id, name', [tenantId, id, name]);
  return r ?? null;
}

export async function deleteRegion(c, tenantId, id) {
  const { rowCount } = await c.query('DELETE FROM farm.sourcing_region WHERE id = $2 AND tenant_id = $1', [tenantId, id]);
  return rowCount === 1;
}
