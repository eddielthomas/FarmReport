// =============================================================================
// Farm details: rename a farm, change its crops and its supplier.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/details[?find=text]
//                                     { name, crops, supplier, suppliers, suppliers_cut, may_move }
//   PUT /farm/farms/:farmId/details   { name?, crops?, supplier_id? }  → the same as GET, and `changed`
//
// Managers and owners only (needs: 'setup'), under the farm-setup capability, like the
// platform's own PUT /farm/farms/:id. This route accepts only the three fields above,
// so the outline, the farm's status and deleting it cannot be reached from here:
// what those do to readings, alerts, reports, share links and credits is for the
// owner to decide (docs/features/farm-settings.md).
//
// A person limited to one supplier's farms may rename them and change their crops,
// but not move them to another supplier or to none. Nothing is asked of an outside service.
// =============================================================================

import { ok, badReq, notFound, send, readBody, withTenantConn, recordAudit, scopeOf } from '../../kit.mjs';
import { readEdit, readFind, likeAnywhere, supplierRefusal, changes } from './rules.mjs';

const CAP = 'farm-setup';
const SUPPLIERS_MAX = 500;

// → { name, crops, supplier: { id, name } | null, suppliers: [{ id, name }], suppliers_cut, may_move }
// or null. The database shows a limited person only their own supplier, so for them
// `suppliers` is empty: they cannot move the farm.
// The list holds at most SUPPLIERS_MAX suppliers, by name, those whose name contains
// `find` when it is given. Without `find`, the farm's own supplier always comes first, so
// the form never shows a supplier the farm does not have. `suppliers_cut` says more
// matched than are listed.
async function detailsOf(c, farmId, tenantId, scope, find = '') {
  const { rows: [f] } = await c.query(
    `SELECT f.name, f.crops, f.supplier_id, s.name AS supplier_name
       FROM farm.farm_profile f
       LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
      WHERE f.id = $1 AND f.tenant_id = $2`, [farmId, tenantId]);
  if (!f) return null;
  let suppliers = []; let cut = false;
  if (!scope) {
    const params = [tenantId];
    let where = '';
    if (find) { params.push(likeAnywhere(find)); where = ` AND name ILIKE $${params.length}`; }
    const { rows } = await c.query(
      `SELECT id, name FROM farm.supplier WHERE tenant_id = $1${where} ORDER BY lower(name), id LIMIT ${SUPPLIERS_MAX + 1}`, params);
    cut = rows.length > SUPPLIERS_MAX;
    suppliers = rows.slice(0, SUPPLIERS_MAX);
    // In the first list (no search), the farm's own supplier always comes first.
    if (!find && f.supplier_id) {
      suppliers = [{ id: f.supplier_id, name: f.supplier_name ?? null }, ...suppliers.filter((s) => s.id !== f.supplier_id)];
    }
  }
  return {
    name: f.name,
    crops: f.crops ?? [],
    supplier: f.supplier_id ? { id: f.supplier_id, name: f.supplier_name ?? null } : null,
    suppliers,
    suppliers_cut: cut,
    may_move: !scope,
  };
}

async function show(req, res, { farmId }) {
  const find = readFind(new URL(req.url, 'http://x').searchParams.get('find'));
  if (find === null) return badReq(res, 'invalid_find');
  const d = await withTenantConn(req, (c) => detailsOf(c, farmId, req.tenant.id, scopeOf(req), find));
  if (!d) return notFound(res);   // not this customer's farm, or another supplier's
  ok(res, d);
}

async function save(req, res, { farmId }) {
  const body = await readBody(req, { limit: 16 * 1024 }).catch(() => undefined);
  const read = body === undefined || Buffer.isBuffer(body) || typeof body === 'string' ? { error: 'invalid_body' } : readEdit(body);
  if (read.error) return badReq(res, read.error);
  const { edit } = read;
  const tenantId = req.tenant.id;
  const scope = scopeOf(req);

  const out = await withTenantConn(req, async (c) => {
    const { rows: [f] } = await c.query(
      'SELECT name, crops, supplier_id FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2 FOR UPDATE', [farmId, tenantId]);
    if (!f) return { status: 404 };
    if (Object.hasOwn(edit, 'supplierId')) {
      // Refused before the supplier is looked up, so a limited person cannot probe ids.
      const refused = supplierRefusal(scope, f.supplier_id, edit.supplierId);
      if (refused) return { status: 403, error: refused };
      if (edit.supplierId) {
        const { rows } = await c.query('SELECT 1 FROM farm.supplier WHERE id = $1 AND tenant_id = $2', [edit.supplierId, tenantId]);
        if (!rows.length) return { status: 400, error: 'unknown_supplier' };
      }
    }
    const before = { name: f.name, crops: f.crops ?? [], supplierId: f.supplier_id };
    const diff = changes(before, edit);
    const sets = []; const params = [farmId, tenantId];
    if (Object.hasOwn(diff, 'name')) { params.push(diff.name); sets.push(`name = $${params.length}`); }
    if (Object.hasOwn(diff, 'crops')) { params.push(diff.crops); sets.push(`crops = $${params.length}::text[]`); }
    if (Object.hasOwn(diff, 'supplierId')) { params.push(diff.supplierId); sets.push(`supplier_id = $${params.length}::uuid`); }
    if (sets.length) {
      await c.query(`UPDATE farm.farm_profile SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 AND tenant_id = $2`, params);
    }
    return { status: 200, before, diff, details: await detailsOf(c, farmId, tenantId, scope) };
  });

  if (out.status === 404) return notFound(res);
  if (out.status !== 200) return send(res, out.status, { success: false, error: out.error });
  const changed = Object.keys(out.diff).map((k) => (k === 'supplierId' ? 'supplier' : k));
  if (changed.length) {
    const was = Object.fromEntries(Object.keys(out.diff).map((k) => [k, out.before[k]]));
    recordAudit({ req, action: 'farm.profile.details', resource: 'farm.farm_profile', resourceId: farmId, payload: { before: was, after: out.diff } });
  }
  // A limited person who moved nothing still sees the farm; details is never null here.
  ok(res, { ...out.details, changed });
}

export default {
  name: 'farm-settings',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/details', capability: CAP, reading: true, needs: 'setup', handler: show },
    { method: 'PUT', path: '/farm/farms/:farmId/details', capability: CAP, needs: 'setup', handler: save },
  ],
};
