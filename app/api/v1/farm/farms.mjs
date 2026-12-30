// =============================================================================
// /api/v1/farm/farms — FarmProfile CRUD + parcels + zones (Wave-2 Lane 2).
// -----------------------------------------------------------------------------
// The functional farm-domain substrate over farm.farm_profile / farm.parcel /
// farm.zone. Geometry is validated on write with PostGIS (ST_IsValid): a self-
// intersecting or wrong-typed polygon is rejected with 422 {error:'invalid_
// geometry'}. Areas are computed server-side via ST_Area(geography)/10000 so the
// client can never spoof hectares. Every statement carries an explicit tenant_id
// predicate, and withTenantConn runs it as a role that RLS (210_farm_rls.sql)
// applies to, so either control alone keeps customers apart.
//
// Routes (dispatched from api/v1/index.mjs):
//   GET/POST                 /farm/farms
//   GET/PUT/DELETE           /farm/farms/:id       (DELETE archives the farm: 693)
//   GET                      /farm/farms/archived  owners: the archived farms
//   POST                     /farm/farms/:id/restore  owners
//   GET/POST                 /farm/farms/:id/parcels
//   GET/POST                 /farm/farms/:id/zones
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { overLimit, refuseLimit } from '../platform/catalogue.mjs';
import { scopeOf, supplierForNewFarm, supplierChangeRefusal } from './supplier-scope.mjs';
import { publicReference } from '../platform/demo-portfolio.mjs';

// Thrown inside the transaction, so what went over the plan's limit is never saved.
class OverLimit extends Error { constructor(over) { super('plan_limit_reached'); this.over = over; } }
async function withinPlan(client, req) {
  const over = await overLimit(client, req);
  if (over) throw new OverLimit(over);
}

// Scalar farm_profile columns + boundaries rendered back as GeoJSON, the owning
// supplier's name, and the latest rollup risk (if the worker has computed any).
const FARM_SELECT = `
  fp.id, fp.tenant_id, fp.name, fp.timezone, fp.language, fp.currency,
  fp.farm_types, fp.crops, fp.total_area_ha, fp.signal_source,
  fp.aoi_west, fp.aoi_south, fp.aoi_east, fp.aoi_north,
  fp.status, fp.supplier_id, fp.profiles, fp.custom_context,
  fp.created_at, fp.updated_at,
  ST_AsGeoJSON(fp.boundaries)::json AS boundaries,
  s.name AS supplier_name,
  flr.score AS latest_risk_score, flr.band AS latest_risk_band, flr.bucket_date AS latest_risk_date,
  CASE WHEN pr.farm_id IS NULL THEN NULL
       ELSE jsonb_build_object('outline_confidence', pr.outline_confidence, 'outline_sources', pr.outline_sources) END AS public_reference`;

const FARM_FROM = `
  FROM farm.farm_profile fp
  LEFT JOIN farm.supplier s ON s.id = fp.supplier_id AND s.tenant_id = fp.tenant_id
  LEFT JOIN farm.v_farm_latest_risk flr
    ON flr.farm_id = fp.id AND flr.tenant_id = fp.tenant_id
  LEFT JOIN farm.public_reference pr ON pr.farm_id = fp.id AND pr.tenant_id = fp.tenant_id`;

// A public reference farm (docs/core/demo-portfolio.md) carries the banner's words; every
// other farm carries null, and the page shows no banner.
const shaped = (row) => (row ? { ...row, public_reference: publicReference(row.public_reference) } : row);

const PARCEL_SELECT = `
  id, tenant_id, farm_id, name, area_ha, tags, created_at,
  ST_AsGeoJSON(geom)::json AS geom`;

const ZONE_SELECT = `
  id, tenant_id, farm_id, parcel_id, name, type, intent, tags, created_by, created_at,
  ST_AsGeoJSON(geom)::json AS geom`;

// Postgres raises SQLSTATE 22023 (invalid_parameter_value) / XX000 for malformed
// GeoJSON, and 22023 for a geometry-vs-column type mismatch. Any of these means
// the client sent bad geometry → 422, never a 500.
const GEOM_ERRCODES = new Set(['22023', 'XX000', '2203F', '54000']);
function isGeomError(err) {
  if (err && GEOM_ERRCODES.has(err.code)) return true;
  const m = String(err?.message ?? '').toLowerCase();
  return m.includes('geojson') || m.includes('geometry') || m.includes('invalid');
}

function strOrNull(v, max = 200) {
  if (v == null) return null;
  const s = String(v).trim();
  return s.length ? s.slice(0, max) : null;
}
function strArray(v) {
  if (!Array.isArray(v)) return [];
  return v.filter((x) => typeof x === 'string' && x.length).map((x) => x.slice(0, 120));
}

// --- LIST -------------------------------------------------------------------
export async function list(req, res) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  const rows = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${FARM_SELECT} ${FARM_FROM}
        WHERE fp.tenant_id = $1
        ORDER BY fp.created_at DESC
        LIMIT 500`,
      [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows.map(shaped));
}

// --- GET ONE ----------------------------------------------------------------
export async function get(req, res, id) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_farm_id');
  const row = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${FARM_SELECT} ${FARM_FROM} WHERE fp.id = $1 AND fp.tenant_id = $2`,
      [id, req.tenant.id]);
    return r.rows[0] ?? null;
  });
  if (!row) return notFound(res);
  ok(res, shaped(row));
}

// --- CREATE -----------------------------------------------------------------
// {name, farmTypes[], crops[], boundaries GeoJSON MultiPolygon, timezone?, supplier_id?}
export async function create(req, res) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  const body = (await readBody(req)) || {};
  const name = strOrNull(body.name);
  if (!name) return badReq(res, 'name_required');

  const farmTypes = strArray(body.farmTypes ?? body.farm_types);
  const crops     = strArray(body.crops);
  const timezone  = strOrNull(body.timezone, 64) ?? 'UTC';
  // A person limited to one supplier adds farms only to it.
  const placed = supplierForNewFarm(scopeOf(req), UUID_RE.test(String(body.supplier_id ?? '')) ? body.supplier_id : null);
  if (placed.error) return send(res, 403, { success: false, error: placed.error });
  const supplierId = placed.supplierId;

  if (supplierId && !(await ownedBy(req, 'supplier', supplierId))) return badReq(res, 'unknown_supplier');

  // boundaries: GeoJSON MultiPolygon (a lone Polygon is accepted and promoted).
  const boundaries = body.boundaries ?? null;
  const hasGeom = boundaries && typeof boundaries === 'object';
  const geomJson = hasGeom ? JSON.stringify(boundaries) : null;

  try {
    const row = await withTenantConn(req, async (client) => {
      // Validate + insert in one statement. When boundaries are supplied, the
      // WHERE ST_IsValid guard yields zero rows for a self-intersecting polygon,
      // which we surface as 422 below.
      if (hasGeom) {
        const r = await client.query(
          `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($6), 4326) AS geom)
           INSERT INTO farm.farm_profile
             (tenant_id, name, timezone, farm_types, crops, supplier_id,
              boundaries, total_area_ha,
              aoi_west, aoi_south, aoi_east, aoi_north)
           SELECT $1, $2, $3, $4::text[], $5::text[], $7,
                  ST_Multi(g.geom)::geography,
                  ST_Area(ST_Multi(g.geom)::geography) / 10000.0,
                  ST_XMin(g.geom), ST_YMin(g.geom), ST_XMax(g.geom), ST_YMax(g.geom)
             FROM g
            WHERE ST_IsValid(g.geom)
              AND GeometryType(g.geom) IN ('POLYGON', 'MULTIPOLYGON')
           RETURNING id`,
          [req.tenant.id, name, timezone, farmTypes, crops, geomJson, supplierId]);
        if (r.rows.length === 0) return { invalid: true };
        await withinPlan(client, req);
        return { id: r.rows[0].id };
      }
      const r = await client.query(
        `INSERT INTO farm.farm_profile
           (tenant_id, name, timezone, farm_types, crops, supplier_id)
         VALUES ($1, $2, $3, $4::text[], $5::text[], $6)
         RETURNING id`,
        [req.tenant.id, name, timezone, farmTypes, crops, supplierId]);
      await withinPlan(client, req);
      return { id: r.rows[0].id };
    });

    if (row.invalid) return send(res, 422, { success: false, error: 'invalid_geometry' });

    const full = await withTenantConn(req, async (client) => {
      const r = await client.query(
        `SELECT ${FARM_SELECT} ${FARM_FROM} WHERE fp.id = $1 AND fp.tenant_id = $2`,
        [row.id, req.tenant.id]);
      return r.rows[0];
    });
    recordAudit({ req, action: 'farm.profile.create', resource: 'farm.farm_profile',
      resourceId: full.id, payload: { after: { name: full.name, farm_types: full.farm_types } } });
    return created(res, shaped(full));
  } catch (err) {
    if (err instanceof OverLimit) return refuseLimit(res, err.over);
    if (isGeomError(err)) return send(res, 422, { success: false, error: 'invalid_geometry' });
    throw err;
  }
}

// --- UPDATE -----------------------------------------------------------------
export async function update(req, res, id) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_farm_id');
  const body = (await readBody(req)) || {};
  if (typeof body !== 'object' || Array.isArray(body)) return badReq(res, 'invalid_body');
  const moving = Object.hasOwn(body, 'supplier_id') ? supplierChangeRefusal(scopeOf(req), body.supplier_id ?? null) : null;
  if (moving) return send(res, 403, { success: false, error: moving });
  if (UUID_RE.test(String(body.supplier_id ?? '')) && !(await ownedBy(req, 'supplier', body.supplier_id))) {
    return badReq(res, 'unknown_supplier');
  }

  try {
    const outcome = await withTenantConn(req, async (client) => {
      const before = await client.query(
        `SELECT id FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2`,
        [id, req.tenant.id]);
      if (before.rows.length === 0) return { kind: 'not_found' };

      // $1 = id, $2 = tenant_id (the isolation predicate); dynamic SET starts at $3.
      const fields = []; const params = [id, req.tenant.id]; let i = 3;
      if ('name' in body) {
        const n = strOrNull(body.name);
        if (!n) return { kind: 'invalid', field: 'name' };
        fields.push(`name = $${i++}`); params.push(n);
      }
      if ('timezone' in body)  { fields.push(`timezone = $${i++}`);  params.push(strOrNull(body.timezone, 64) ?? 'UTC'); }
      if ('farmTypes' in body || 'farm_types' in body) {
        fields.push(`farm_types = $${i++}::text[]`); params.push(strArray(body.farmTypes ?? body.farm_types));
      }
      if ('crops' in body) { fields.push(`crops = $${i++}::text[]`); params.push(strArray(body.crops)); }
      if ('status' in body) {
        // Archiving has its own door (DELETE) and its own record; restoring is an owner's.
        const st = strOrNull(body.status, 32) ?? 'active';
        if (st === 'archived') return { kind: 'invalid', field: 'status' };
        fields.push(`status = $${i++}`); params.push(st);
      }
      if ('supplier_id' in body) {
        fields.push(`supplier_id = $${i++}`);
        params.push(UUID_RE.test(String(body.supplier_id ?? '')) ? body.supplier_id : null);
      }
      if ('boundaries' in body && body.boundaries && typeof body.boundaries === 'object') {
        // Re-validate + recompute area/AOI from the new geometry in place.
        const gjson = JSON.stringify(body.boundaries);
        const chk = await client.query(
          `SELECT ST_IsValid(g.geom) AS valid,
                  GeometryType(g.geom) AS gtype
             FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS geom) g`, [gjson]);
        const c = chk.rows[0];
        if (!c?.valid || !['POLYGON', 'MULTIPOLYGON'].includes(c.gtype)) return { kind: 'bad_geom' };
        fields.push(`boundaries = ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))::geography`);
        fields.push(`total_area_ha = ST_Area(ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))::geography) / 10000.0`);
        fields.push(`aoi_west  = ST_XMin(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))`);
        fields.push(`aoi_south = ST_YMin(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))`);
        fields.push(`aoi_east  = ST_XMax(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))`);
        fields.push(`aoi_north = ST_YMax(ST_SetSRID(ST_GeomFromGeoJSON($${i}), 4326))`);
        params.push(gjson); i++;
      }
      if (fields.length === 0) return { kind: 'no_fields' };
      fields.push('updated_at = now()');
      await client.query(
        `UPDATE farm.farm_profile SET ${fields.join(', ')} WHERE id = $1 AND tenant_id = $2`, params);
      if ('boundaries' in body) await withinPlan(client, req);
      const r = await client.query(
        `SELECT ${FARM_SELECT} ${FARM_FROM} WHERE fp.id = $1 AND fp.tenant_id = $2`,
      [id, req.tenant.id]);
      return { kind: 'ok', after: r.rows[0] };
    });

    if (outcome.kind === 'not_found') return notFound(res);
    if (outcome.kind === 'bad_geom')  return send(res, 422, { success: false, error: 'invalid_geometry' });
    if (outcome.kind === 'invalid')   return badReq(res, 'invalid_' + outcome.field);
    if (outcome.kind === 'no_fields') return badReq(res, 'no_fields_to_update');

    recordAudit({ req, action: 'farm.profile.update', resource: 'farm.farm_profile',
      resourceId: id, payload: { after: { name: outcome.after.name } } });
    return ok(res, shaped(outcome.after));
  } catch (err) {
    if (err instanceof OverLimit) return refuseLimit(res, err.over);
    if (isGeomError(err)) return send(res, 422, { success: false, error: 'invalid_geometry' });
    throw err;
  }
}

// --- DELETE: archive ---------------------------------------------------------
// Deleting a farm archives it (owner decision 2026-12-29, 693_core__farm-archive.sql). The
// farm and everything held about it stay, hidden from customers (row policy farm_archive)
// and skipped by workers (status 'archived'). Reports already made and credits are kept.
// An owner can restore it. It is removed for good only when the account is closed and
// erased (iam/close-account.mjs), as before.
export async function remove(req, res, id) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_farm_id');
  const by = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;
  const archived = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `UPDATE farm.farm_profile
          SET status_before_archive = status, status = 'archived', archived_at = now(), archived_by = $3, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL
        RETURNING id, name, archived_at`,
      [id, req.tenant.id, by]);
    return r.rows[0] ?? null;
  });
  if (!archived) return notFound(res);
  recordAudit({ req, action: 'farm.profile.archive', resource: 'farm.farm_profile',
    resourceId: id, payload: { name: archived.name } });
  ok(res, { id, archived: true, archived_at: archived.archived_at });
}

const isOwner = (req) => (req.user?.roles ?? []).includes('account:owner') || (req.user?.roles ?? []).includes('platform:admin')
  || !!req.user?.permissions?.has?.('platform.admin.all');
// Inside the transaction: see archived farms too, until it ends or seeArchived(c, false).
export const seeArchived = (client, on = true) =>
  client.query(`SELECT set_config('rwr.show_archived', $1, true)`, [on ? 'on' : 'off']);

// --- archived farms (owners) ---------------------------------------------------
export async function listArchived(req, res) {
  if (!isOwner(req)) return send(res, 403, { success: false, error: 'account_owner_required' });
  const rows = await withTenantConn(req, async (client) => {
    await seeArchived(client);
    const r = await client.query(
      `SELECT fp.id, fp.name, fp.crops, fp.total_area_ha, fp.archived_at, s.name AS supplier_name,
              (SELECT u.display_name FROM iam.user_profile u WHERE u.id = fp.archived_by AND u.tenant_id = fp.tenant_id) AS archived_by_name,
              (SELECT count(*)::int FROM farm.report r WHERE r.farm_id = fp.id AND r.tenant_id = fp.tenant_id) AS reports
         FROM farm.farm_profile fp
         LEFT JOIN farm.supplier s ON s.id = fp.supplier_id AND s.tenant_id = fp.tenant_id
        WHERE fp.tenant_id = $1 AND fp.archived_at IS NOT NULL
        ORDER BY fp.archived_at DESC, fp.id
        LIMIT 500`,
      [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}

// Puts an archived farm back as it was, with everything held about it. It counts toward
// the plan's limits again, so a plan that is already full refuses it (402, nothing changes).
export async function restore(req, res, id) {
  if (!isOwner(req)) return send(res, 403, { success: false, error: 'account_owner_required' });
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_farm_id');
  try {
    const row = await withTenantConn(req, async (client) => {
      await seeArchived(client);
      const r = await client.query(
        `UPDATE farm.farm_profile
            SET status = COALESCE(NULLIF(status_before_archive, 'archived'), 'active'), status_before_archive = NULL,
                archived_at = NULL, archived_by = NULL, updated_at = now()
          WHERE id = $1 AND tenant_id = $2 AND archived_at IS NOT NULL
          RETURNING id, name`,
        [id, req.tenant.id]);
      if (!r.rows.length) return null;
      // Counted as the account is now: archived farms (others) are not.
      await seeArchived(client, false);
      await withinPlan(client, req);
      return r.rows[0];
    });
    if (!row) return notFound(res);
    recordAudit({ req, action: 'farm.profile.restore', resource: 'farm.farm_profile',
      resourceId: id, payload: { name: row.name } });
    const full = await withTenantConn(req, async (client) => (await client.query(
      `SELECT ${FARM_SELECT} ${FARM_FROM} WHERE fp.id = $1 AND fp.tenant_id = $2`, [id, req.tenant.id])).rows[0] ?? null);
    return ok(res, full ? shaped(full) : { id });
  } catch (err) {
    if (err instanceof OverLimit) return refuseLimit(res, err.over, req);
    throw err;
  }
}

// --- references must belong to the caller ------------------------------------
// A foreign key only proves the row exists, not that it is the caller's.
// `table` is one of two literals in this file, never request input.
async function ownedBy(req, table, id, farmId = null) {
  return withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT 1 FROM farm.${table} WHERE id = $1 AND tenant_id = $2${farmId ? ' AND farm_id = $3' : ''}`,
      farmId ? [id, req.tenant.id, farmId] : [id, req.tenant.id]);
    return r.rows.length > 0;
  });
}

// --- ensure the farm exists in the caller's tenant ---------------------------
async function farmExists(req, farmId) {
  return withTenantConn(req, async (client) => {
    const r = await client.query(`SELECT id FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2`,
      [farmId, req.tenant.id]);
    return r.rows.length > 0;
  });
}

// --- PARCELS ----------------------------------------------------------------
export async function listParcels(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.read', 'farm:view')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const rows = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${PARCEL_SELECT} FROM farm.parcel
        WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 1000`,
      [farmId, req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}

// {name, geom GeoJSON Polygon}
export async function createParcel(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.write', 'farm:onboard')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const body = (await readBody(req)) || {};
  const name = strOrNull(body.name);
  if (!name) return badReq(res, 'name_required');
  if (!body.geom || typeof body.geom !== 'object') return badReq(res, 'geom_required');
  if (!(await farmExists(req, farmId))) return notFound(res);

  const geomJson = JSON.stringify(body.geom);
  const tags = strArray(body.tags);
  try {
    const row = await withTenantConn(req, async (client) => {
      const r = await client.query(
        `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($4), 4326) AS geom)
         INSERT INTO farm.parcel (tenant_id, farm_id, name, geom, area_ha, tags)
         SELECT $1, $2, $3, g.geom::geography,
                ST_Area(g.geom::geography) / 10000.0, $5::text[]
           FROM g
          WHERE ST_IsValid(g.geom) AND GeometryType(g.geom) = 'POLYGON'
         RETURNING ${PARCEL_SELECT}`,
        [req.tenant.id, farmId, name, geomJson, tags]);
      return r.rows[0] ?? null;
    });
    if (!row) return send(res, 422, { success: false, error: 'invalid_geometry' });
    recordAudit({ req, action: 'farm.parcel.create', resource: 'farm.parcel',
      resourceId: row.id, payload: { farm_id: farmId, name } });
    return created(res, row);
  } catch (err) {
    if (err instanceof OverLimit) return refuseLimit(res, err.over);
    if (isGeomError(err)) return send(res, 422, { success: false, error: 'invalid_geometry' });
    throw err;
  }
}

// --- ZONES ------------------------------------------------------------------
export async function listZones(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.read', 'farm:view')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const rows = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${ZONE_SELECT} FROM farm.zone
        WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT 1000`,
      [farmId, req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}

// {name, type, intent JSONB, geom GeoJSON Polygon, parcel_id?}
export async function createZone(req, res, farmId) {
  if (!farmGate(req, res, 'farm.zone.write', 'farm:onboard')) return;
  if (!UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');
  const body = (await readBody(req)) || {};
  const name = strOrNull(body.name);
  const type = strOrNull(body.type, 64);
  if (!name) return badReq(res, 'name_required');
  if (!type) return badReq(res, 'type_required');
  if (!body.geom || typeof body.geom !== 'object') return badReq(res, 'geom_required');
  if (!(await farmExists(req, farmId))) return notFound(res);

  const parcelId = UUID_RE.test(String(body.parcel_id ?? '')) ? body.parcel_id : null;
  if (parcelId && !(await ownedBy(req, 'parcel', parcelId, farmId))) return badReq(res, 'unknown_parcel');
  const intent = (body.intent && typeof body.intent === 'object') ? body.intent : {};
  const geomJson = JSON.stringify(body.geom);
  const tags = strArray(body.tags);
  const createdBy = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;

  try {
    const row = await withTenantConn(req, async (client) => {
      const r = await client.query(
        `WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($5), 4326) AS geom)
         INSERT INTO farm.zone
           (tenant_id, farm_id, parcel_id, name, type, intent, geom, tags, created_by)
         SELECT $1, $2, $3, $4, $6, $7::jsonb, g.geom::geography, $8::text[], $9
           FROM g
          WHERE ST_IsValid(g.geom) AND GeometryType(g.geom) = 'POLYGON'
         RETURNING ${ZONE_SELECT}`,
        [req.tenant.id, farmId, parcelId, name, geomJson, type,
         JSON.stringify(intent), tags, createdBy]);
      if (r.rows.length) await withinPlan(client, req);
      return r.rows[0] ?? null;
    });
    if (!row) return send(res, 422, { success: false, error: 'invalid_geometry' });
    recordAudit({ req, action: 'farm.zone.create', resource: 'farm.zone',
      resourceId: row.id, payload: { farm_id: farmId, name, type } });
    return created(res, row);
  } catch (err) {
    if (err instanceof OverLimit) return refuseLimit(res, err.over);
    if (isGeomError(err)) return send(res, 422, { success: false, error: 'invalid_geometry' });
    throw err;
  }
}
