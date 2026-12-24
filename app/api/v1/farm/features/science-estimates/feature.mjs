// =============================================================================
// science-estimates: bringing in the AGEO experimenter's zone estimates. For Report.Farm staff.
// -----------------------------------------------------------------------------
//   POST /farm/farms/:farmId/science-estimates   {document, zone_map, origin}   import one document
//   GET  /farm/farms/:farmId/science-estimates   the documents imported for this farm, newest first
//
// The experimenter works out heat contrast, soil-electrical moisture and ground movement
// and says how far each is qualified; this app stores and shows them (owner, 2026-12-23;
// decision D1). The document is the experimenter's "zone_science" contract, version 1
// (contract.mjs checks it). The operator maps each of its zone labels to one of this
// farm's zones. ThermalIQ, ElectricalIQ and GroundIQ read what is stored here.
//
// No catalogue row of its own: staff only. The whole RF2 family is off unless FARM_RF2=1,
// and then these routes do not exist (404).
// Contract: docs/features/rf2-contract.md. Notes: docs/features/science-estimates.md.
// =============================================================================

import { withTenantConn, readBody, ok, created, notFound, send, recordAudit, actor, UUID_RE, farmOf } from '../../kit.mjs';
import { rf2On, ORIGINS } from '../_rf2/shared.mjs';
import { check, checkMap, digestOf, rowsOf, CONTRACT } from './contract.mjs';

const BODY_LIMIT = 4 * 1024 * 1024;
const LIST = 50;
const refused = (res, error, at = null) => send(res, 400, { success: false, error, ...(at ? { at } : {}) });

const IMPORT_COLUMNS = `i.id, i.contract, i.contract_version, i.generated::text AS generated, i.source_digest,
  i.origin, i.zone_count, i.created_at`;

async function list(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rows } = await c.query(
      `SELECT ${IMPORT_COLUMNS},
              (SELECT count(*)::int FROM farm.science_estimate e
                WHERE e.tenant_id = i.tenant_id AND e.farm_id = i.farm_id AND e.source_digest = i.source_digest) AS rows
         FROM farm.science_import i
        WHERE i.tenant_id = $1 AND i.farm_id = $2
        ORDER BY i.created_at DESC, i.id LIMIT ${LIST}`, [req.tenant.id, farmId]);
    return { imports: rows };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function add(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  let body;
  try { body = await readBody(req, { limit: BODY_LIMIT }); } catch (e) {
    return e?.status === 413 ? send(res, 413, { success: false, error: 'payload_too_large' }) : refused(res, 'invalid_body');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return refused(res, 'invalid_body');
  const { document: doc, zone_map: zoneMap, origin } = body;
  if (typeof origin !== 'string' || !ORIGINS.includes(origin)) return refused(res, 'invalid_origin', 'origin');
  const shape = check(doc);
  if (!shape.ok) return refused(res, shape.error, shape.at);
  const mapped = checkMap(doc, zoneMap, UUID_RE);
  if (!mapped.ok) return refused(res, mapped.error, mapped.at);
  const digest = digestOf(doc);

  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const ids = [...mapped.map.values()];
    if (ids.length) {
      const { rows } = await c.query(
        'SELECT id FROM farm.zone WHERE id = ANY($1::uuid[]) AND farm_id = $2 AND tenant_id = $3', [ids, farmId, req.tenant.id]);
      if (rows.length !== ids.length) return null;   // a zone that is not this farm's: as if it were not there
    }
    const { rows: fresh } = await c.query(
      `INSERT INTO farm.science_import AS i (tenant_id, farm_id, contract, contract_version, generated, source_digest,
              origin, zone_map, reason_codes, zone_count, imported_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)
       ON CONFLICT (tenant_id, farm_id, source_digest) DO NOTHING RETURNING ${IMPORT_COLUMNS}`,
      [req.tenant.id, farmId, CONTRACT, doc.version, doc.generated, digest, origin,
        JSON.stringify(Object.fromEntries(mapped.map)), JSON.stringify(doc.reason_codes), doc.zones.length, actor(req)]);
    if (!fresh.length) {
      // The same document again changes nothing. With another mapping or origin it is refused:
      // the first import stands.
      const { rows: [was] } = await c.query(
        `SELECT ${IMPORT_COLUMNS}, i.zone_map FROM farm.science_import i
          WHERE i.tenant_id = $1 AND i.farm_id = $2 AND i.source_digest = $3`, [req.tenant.id, farmId, digest]);
      const same = was.origin === origin && JSON.stringify(Object.entries(was.zone_map).sort())
        === JSON.stringify([...mapped.map.entries()].sort());
      const { zone_map: _drop, ...shown } = was;
      return { fresh: false, same, import: shown };
    }
    let rows = 0;
    for (const r of rowsOf(doc, mapped.map, { digest, origin })) {
      const { rowCount } = await c.query(
        `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, null_reason,
                observed_at, local_day, maturity, contract_version, source_digest, origin)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (tenant_id, zone_id, kind, source_digest) DO NOTHING`,
        [req.tenant.id, farmId, r.zone_id, r.kind, r.value, r.uncertainty, r.null_reason,
          r.observed_at, r.local_day, r.maturity, r.contract_version, r.source_digest, r.origin]);
      rows += rowCount;
    }
    return { fresh: true, same: true, import: { ...fresh[0], rows } };
  });
  if (!out) return notFound(res);
  if (!out.same) return send(res, 409, { success: false, error: 'already_imported', import: out.import });
  if (!out.fresh) return ok(res, { ...out.import, already: true });
  recordAudit({ req, action: 'farm.science_estimates.import', resource: 'farm.science_import', resourceId: out.import.id,
    payload: { farm_id: farmId, contract_version: out.import.contract_version, source_digest: out.import.source_digest, origin, zones: out.import.zone_count } });
  created(res, { ...out.import, already: false });
}

const ROUTES = [
  { method: 'GET', path: '/farm/farms/:farmId/science-estimates', needs: 'operator', reading: true, handler: list },
  { method: 'POST', path: '/farm/farms/:farmId/science-estimates', needs: 'operator', handler: add },
];

export default {
  name: 'science-estimates',
  // With FARM_RF2 off the routes are not there at all. The handlers check again.
  routes: rf2On() ? ROUTES : [],
};
