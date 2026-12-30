// Puts buildings straight into our copy of FEMA's USA Structures (platform.fema_structure),
// for tests of the structures feature that are not about the loader. Rows have the shape of
// BUILDINGS in ../structures-sources.mjs; each gets a small square footprint around its
// middle (or around `at` when the row has no middle).
export async function setBuildings(db, rows, { state = 'IA', edition = '2026-09-13' } = {}) {
  const part = `fema_structure_${state.toLowerCase()}`;
  await db.query(`CREATE TABLE IF NOT EXISTS platform.${part} PARTITION OF platform.fema_structure FOR VALUES IN ('${state}')`);
  await db.query(`TRUNCATE platform.${part}`);
  const list = rows.map((b) => ({
    occ_cls: b.OCC_CLS ?? null, prim_occ: b.PRIM_OCC ?? null, sqfeet: b.SQFEET ?? null,
    image_date: Number.isFinite(b.IMAGE_DATE) ? new Date(b.IMAGE_DATE).toISOString().slice(0, 10) : null,
    latitude: b.LATITUDE ?? null, longitude: b.LONGITUDE ?? null,
    x: b.LONGITUDE ?? b.at?.[0] ?? -93.68, y: b.LATITUDE ?? b.at?.[1] ?? 42.0,
  }));
  await db.query(
    `INSERT INTO platform.fema_structure (state, edition, occ_cls, prim_occ, sqfeet, image_date, latitude, longitude, geom)
     SELECT $1, $2::date, r.occ_cls, r.prim_occ, r.sqfeet, r.image_date, r.latitude, r.longitude,
            ST_Multi(ST_MakeEnvelope(r.x - 0.00002, r.y - 0.00002, r.x + 0.00002, r.y + 0.00002, 4326))
       FROM jsonb_to_recordset($3::jsonb) r(occ_cls text, prim_occ text, sqfeet float8, image_date date, latitude float8, longitude float8, x float8, y float8)`,
    [state, edition, JSON.stringify(list)]);
  await loaded(db, state, edition, list.length);
}

// Marks a state's file as loaded (or, with null, as not loaded).
export async function loaded(db, state, edition = '2026-09-13', rows = 0) {
  if (edition === null) { await db.query('DELETE FROM platform.fema_structure_edition WHERE state = $1', [state]); return; }
  await db.query(
    `INSERT INTO platform.fema_structure_edition (state, edition, file_name, rows) VALUES ($1, $2, $3, $4)
     ON CONFLICT (state) DO UPDATE SET edition = EXCLUDED.edition, file_name = EXCLUDED.file_name, rows = EXCLUDED.rows`,
    [state, edition, `${state}_Structures_${edition.replace(/-/g, '')}.zip`, rows]);
}
