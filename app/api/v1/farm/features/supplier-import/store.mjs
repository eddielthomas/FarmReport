// =============================================================================
// supplier-import/store.mjs: everything the import asks of the database.
// -----------------------------------------------------------------------------
// Each function gets the transaction's client and the customer's id, and every
// statement carries `tenant_id = $1`. Text from the file arrives as parameters only.
// handlers.mjs decides what to do.
// =============================================================================

const SQ_M_PER_ACRE = 4046.8564;   // as kit.mjs measures acres

// One import at a time for a customer, so the same file sent twice at once is added once.
// It does not wait: a request that waited would hold one of the shared connections the
// whole time, and a few of them would hold up every other customer. → true when taken
export async function lock(c, tenantId) {
  const { rows: [r] } = await c.query(`SELECT pg_try_advisory_xact_lock(hashtextextended('supplier-import:' || $1::text, 0)) AS got`, [tenantId]);
  return r.got === true;
}

// However large the file, no statement of an import runs longer than this. Ends with the transaction.
export const LIMIT_MS = 30_000;
export const limitTime = (c) => c.query(`SET LOCAL statement_timeout = ${Number(LIMIT_MS)}`);

// What is needed to tell new from already there. It must be complete: a cut-off list
// would let duplicates through.
export async function existing(c, tenantId) {
  const { rows: suppliers } = await c.query(
    'SELECT id, name, sourcing_region_id AS region_id FROM farm.supplier WHERE tenant_id = $1 ORDER BY created_at, id', [tenantId]);
  const { rows: regions } = await c.query('SELECT id, name FROM farm.sourcing_region WHERE tenant_id = $1 ORDER BY created_at, id', [tenantId]);
  // Every farm, with or without a supplier: one added by hand is as much "already there".
  const { rows: farms } = await c.query(
    `SELECT f.name, f.supplier_id, s.name AS supplier FROM farm.farm_profile f
       LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
      WHERE f.tenant_id = $1 ORDER BY f.created_at, f.id`, [tenantId]);
  return { suppliers, regions, farms };
}

// outlines: [{ n, outline }]. → [{ n, valid, acres, first_n, same_as }]: is it a valid
// shape, how many acres, the first outline in the list with the very same shape, and the
// name of a farm already in the account that has it. The same shape means the same
// corners, wherever the ring starts and whichever way round it goes.
export async function measure(c, tenantId, outlines) {
  const { rows } = await c.query(
    `WITH o AS (
       SELECT r.n, farm.supplier_import_outline(r.outline::text) AS geom
         FROM jsonb_to_recordset($2::jsonb) AS r(n int, outline jsonb)
     ), s AS (
       SELECT n, geom, ST_AsEWKB(ST_Normalize(geom)) AS shape FROM o
     )
     SELECT s.n, s.geom IS NOT NULL AS valid, (ST_Area(s.geom::geography) / $3::float8)::float8 AS acres,
            min(s.n) OVER (PARTITION BY s.shape) AS first_n,
            (SELECT f.name FROM farm.farm_profile f
              WHERE f.tenant_id = $1 AND f.boundaries && s.geom::geography
                AND ST_AsEWKB(ST_Normalize(f.boundaries::geometry)) = s.shape
              ORDER BY f.created_at, f.id LIMIT 1) AS same_as
       FROM s ORDER BY s.n`, [tenantId, JSON.stringify(outlines), SQ_M_PER_ACRE]);
  return rows;
}

// regions: [{ id, name }]
export const addRegions = (c, tenantId, regions) => c.query(
  `INSERT INTO farm.sourcing_region (id, tenant_id, name)
   SELECT r.id, $1, r.name FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, name text)`, [tenantId, JSON.stringify(regions)]);

// suppliers: [{ id, region_id, name }]
export const addSuppliers = (c, tenantId, suppliers) => c.query(
  `INSERT INTO farm.supplier (id, tenant_id, sourcing_region_id, name)
   SELECT s.id, $1, s.region_id, s.name FROM jsonb_to_recordset($2::jsonb) AS s(id uuid, region_id uuid, name text)`, [tenantId, JSON.stringify(suppliers)]);

// farms: [{ id, n, name, crops, supplier_id, acres?, outline? }], n counting up in file order.
// Saved as the single-farm form saves a farm (farm/farms.mjs): the area and the box
// around it come from the outline, and with no outline the area is unknown (NULL). Plan
// acres and per-acre credits add up that area, so a number typed in a file must never be
// it. The typed number is kept apart, as a note: custom_context.import.file_acres.
// → how many were saved
export async function addFarms(c, tenantId, farms) {
  const { rowCount } = await c.query(
    `INSERT INTO farm.farm_profile (id, tenant_id, name, crops, supplier_id, boundaries, total_area_ha,
                                    aoi_west, aoi_south, aoi_east, aoi_north, custom_context, created_at, updated_at)
     SELECT r.id, $1, r.name, COALESCE(r.crops, '{}'), r.supplier_id, g.geom::geography,
            ST_Area(g.geom::geography) / 10000.0,
            ST_XMin(g.geom), ST_YMin(g.geom), ST_XMax(g.geom), ST_YMax(g.geom),
            jsonb_build_object('import', jsonb_build_object('file_acres', r.acres)),
            now() + r.n * interval '1 microsecond', now() + r.n * interval '1 microsecond'
       FROM jsonb_to_recordset($2::jsonb) AS r(id uuid, n int, name text, crops text[], supplier_id uuid, acres float8, outline jsonb)
      CROSS JOIN LATERAL (SELECT farm.supplier_import_outline(r.outline::text) AS geom) g
      WHERE r.outline IS NULL OR g.geom IS NOT NULL`, [tenantId, JSON.stringify(farms)]);
  return rowCount;
}

// What does ask() answer with these farms, added a moment ago, taken out again?
// They are put back before this returns.
export async function without(c, tenantId, ids, ask) {
  await c.query('SAVEPOINT supplier_import_fit');
  try {
    await c.query('DELETE FROM farm.farm_profile WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [tenantId, ids]);
    return await ask();
  } finally {
    await c.query('ROLLBACK TO SAVEPOINT supplier_import_fit');
    await c.query('RELEASE SAVEPOINT supplier_import_fit');
  }
}
