// =============================================================================
// supplier-admin: add, rename and delete a buyer's suppliers and sourcing regions.
// -----------------------------------------------------------------------------
//   GET    /farm/supplier-admin                          every supplier and region, with what uses each
//                                                        (people and schedule counts for owners and managers only)
//   POST   /farm/supplier-admin/suppliers                { name, region_id? }
//   PUT    /farm/supplier-admin/suppliers/:supplierId    { name?, region_id? }  (region_id null: no region)
//   DELETE /farm/supplier-admin/suppliers/:supplierId    only when no farm, person (on the team or removed) or running schedule uses it
//   POST   /farm/supplier-admin/regions                  { name }
//   PUT    /farm/supplier-admin/regions/:regionId        { name }
//   DELETE /farm/supplier-admin/regions/:regionId        only when no supplier belongs to it
//
// Part of 'buyer-portfolio'. Changes need 'setup' (owners and managers). People who see
// one supplier's farms are refused all of it: adding, renaming or deleting suppliers is
// about the whole account (docs/core/suppliers.md).
//
//   rules.mjs   names, bodies, when a delete is refused (pure, unit-tested)
//   store.mjs   the SQL
// Notes: docs/features/supplier-admin.md
// =============================================================================

import { readBody, ok, created, badReq, notFound, send, withTenantConn, recordAudit, scopeOf } from '../../kit.mjs';
import { LIMITS, readSupplier, readRegion, nameTaken, supplierInUse, regionInUse } from './rules.mjs';
import * as store from './store.mjs';

const CAPABILITY = 'buyer-portfolio';

const refuse = (res, status, error, extra = {}) => send(res, status, { success: false, error, ...extra });

// Adding, renaming and deleting suppliers is for people who see the whole account.
const wholeAccount = (step) => (req, res, params) => (scopeOf(req) ? refuse(res, 403, 'whole_account_only') : step(req, res, params));

// → the body, or undefined after answering 400
async function body(req, res) {
  try { return await readBody(req, { limit: LIMITS.body }); } catch { badReq(res, 'invalid_body'); return undefined; }
}

// An answer decided inside the transaction, sent after it ends.
const answer = (status, data) => ({ status, data });
function reply(res, a) {
  if (a.status === 200) return ok(res, a.data);
  if (a.status === 201) return created(res, a.data);
  if (a.status === 404) return notFound(res);
  return refuse(res, a.status, a.data.error, a.data.extra);
}
const busy = answer(409, { error: 'busy_try_again' });

// May this caller change suppliers? The same test the platform makes for needs: 'setup'
// (farm/features.mjs NEEDS.setup, farm/gate.mjs), repeated here because it is not in the kit.
function maySetUp(req) {
  const perms = req.user?.permissions;
  if (perms && (perms.has?.('platform.admin.all') || perms.has?.('farm.zone.write'))) return true;
  const roles = req.user?.roles ?? [];
  return roles.includes('platform:admin') || roles.includes('farm:onboard');
}

// Who is limited to which supplier, and the report schedules, are for the people who can
// act on them (owners and managers, as on the Team page). Others get the farms only.
const PEOPLE_COUNTS = ['people', 'removed_people', 'schedules'];

async function show(req, res) {
  const data = await withTenantConn(req, (c) => store.list(c, req.tenant.id, LIMITS.list));
  if (!maySetUp(req)) {
    data.suppliers = data.suppliers.map((s) => Object.fromEntries(Object.entries(s).filter(([k]) => !PEOPLE_COUNTS.includes(k))));
  }
  ok(res, data);
}

// A foreign key refused the delete (23503): something began using the row after all. The
// lock in store.supplier/region should prevent it; this keeps the answer plain if not.
async function guarded(work, inUseError) {
  try { return await work(); } catch (err) {
    if (err?.code === '23503') return answer(409, { error: inUseError });
    throw err;
  }
}

// region_id given: it must be one of the account's regions.
async function regionOk(c, tenantId, regionId) {
  return regionId === undefined || regionId === null || !!(await store.region(c, tenantId, regionId));
}

async function addSupplier(req, res) {
  const b = await body(req, res); if (b === undefined) return;
  const s = readSupplier(b);
  if (s.error) return badReq(res, s.error);
  const a = await withTenantConn(req, async (c) => {
    if (!(await store.lockNames(c, req.tenant.id))) return busy;
    if (!(await regionOk(c, req.tenant.id, s.regionId))) return answer(400, { error: 'unknown_region' });
    if (nameTaken(await store.names(c, req.tenant.id, 'supplier'), s.name)) return answer(409, { error: 'name_taken' });
    return answer(201, await store.addSupplier(c, req.tenant.id, s));
  });
  if (a.status === 201) recordAudit({ req, action: 'farm.supplier_admin.supplier_added', resource: 'farm.supplier', resourceId: a.data.id });
  reply(res, a);
}

async function changeSupplier(req, res, { supplierId }) {
  const b = await body(req, res); if (b === undefined) return;
  const s = readSupplier(b, { partial: true });
  if (s.error) return badReq(res, s.error);
  const a = await withTenantConn(req, async (c) => {
    if (!(await store.lockNames(c, req.tenant.id))) return busy;
    const was = await store.supplier(c, req.tenant.id, supplierId, { lock: true });
    if (!was) return answer(404);
    if (!(await regionOk(c, req.tenant.id, s.regionId))) return answer(400, { error: 'unknown_region' });
    if (s.name !== undefined && nameTaken(await store.names(c, req.tenant.id, 'supplier'), s.name, supplierId)) return answer(409, { error: 'name_taken' });
    const same = (s.name === undefined || s.name === was.name) && (s.regionId === undefined || s.regionId === was.region_id);
    if (same) return answer(200, { id: was.id, name: was.name, region_id: was.region_id, changed: false });
    return answer(200, { ...(await store.changeSupplier(c, req.tenant.id, supplierId, s)), changed: true });
  });
  if (a.status === 200 && a.data.changed) recordAudit({ req, action: 'farm.supplier_admin.supplier_changed', resource: 'farm.supplier', resourceId: supplierId, payload: { renamed: s.name !== undefined, region_set: s.regionId !== undefined } });
  reply(res, a);
}

async function deleteSupplier(req, res, { supplierId }) {
  const a = await guarded(() => withTenantConn(req, async (c) => {
    const s = await store.supplier(c, req.tenant.id, supplierId, { lock: true });
    if (!s) return answer(404);
    const inUse = supplierInUse(s);
    if (inUse) return answer(409, { error: inUse.error, extra: { in_use: inUse.in_use } });
    if (!(await store.deleteSupplier(c, req.tenant.id, supplierId))) return answer(404);
    return answer(200, { id: supplierId, deleted: true });
  }), 'supplier_in_use');
  if (a.status === 200) recordAudit({ req, action: 'farm.supplier_admin.supplier_deleted', resource: 'farm.supplier', resourceId: supplierId });
  reply(res, a);
}

async function addRegion(req, res) {
  const b = await body(req, res); if (b === undefined) return;
  const r = readRegion(b);
  if (r.error) return badReq(res, r.error);
  const a = await withTenantConn(req, async (c) => {
    if (!(await store.lockNames(c, req.tenant.id))) return busy;
    if (nameTaken(await store.names(c, req.tenant.id, 'region'), r.name)) return answer(409, { error: 'name_taken' });
    return answer(201, await store.addRegion(c, req.tenant.id, r));
  });
  if (a.status === 201) recordAudit({ req, action: 'farm.supplier_admin.region_added', resource: 'farm.sourcing_region', resourceId: a.data.id });
  reply(res, a);
}

async function renameRegion(req, res, { regionId }) {
  const b = await body(req, res); if (b === undefined) return;
  const r = readRegion(b);
  if (r.error) return badReq(res, r.error);
  const a = await withTenantConn(req, async (c) => {
    if (!(await store.lockNames(c, req.tenant.id))) return busy;
    const was = await store.region(c, req.tenant.id, regionId, { lock: true });
    if (!was) return answer(404);
    if (nameTaken(await store.names(c, req.tenant.id, 'region'), r.name, regionId)) return answer(409, { error: 'name_taken' });
    if (was.name === r.name) return answer(200, { id: was.id, name: was.name, changed: false });
    return answer(200, { ...(await store.renameRegion(c, req.tenant.id, regionId, r)), changed: true });
  });
  if (a.status === 200 && a.data.changed) recordAudit({ req, action: 'farm.supplier_admin.region_renamed', resource: 'farm.sourcing_region', resourceId: regionId });
  reply(res, a);
}

async function deleteRegion(req, res, { regionId }) {
  const a = await guarded(() => withTenantConn(req, async (c) => {
    const r = await store.region(c, req.tenant.id, regionId, { lock: true });
    if (!r) return answer(404);
    const inUse = regionInUse(r);
    if (inUse) return answer(409, { error: inUse.error, extra: { in_use: inUse.in_use } });
    if (!(await store.deleteRegion(c, req.tenant.id, regionId))) return answer(404);
    return answer(200, { id: regionId, deleted: true });
  }), 'region_in_use');
  if (a.status === 200) recordAudit({ req, action: 'farm.supplier_admin.region_deleted', resource: 'farm.sourcing_region', resourceId: regionId });
  reply(res, a);
}

const route = (method, path, handler, extra = {}) => ({ method, path, capability: CAPABILITY, needs: 'setup', handler: wholeAccount(handler), ...extra });

export default {
  name: 'supplier-admin',
  routes: [
    // Reading the list is for everyone in the account, and keeps working while paused.
    route('GET', '/farm/supplier-admin', show, { needs: 'view', reading: true }),
    route('POST', '/farm/supplier-admin/suppliers', addSupplier),
    route('PUT', '/farm/supplier-admin/suppliers/:supplierId', changeSupplier),
    route('DELETE', '/farm/supplier-admin/suppliers/:supplierId', deleteSupplier),
    route('POST', '/farm/supplier-admin/regions', addRegion),
    route('PUT', '/farm/supplier-admin/regions/:regionId', renameRegion),
    route('DELETE', '/farm/supplier-admin/regions/:regionId', deleteRegion),
  ],
};
