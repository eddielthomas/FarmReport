// =============================================================================
// supplier-import/handlers.mjs: the check and the commit.
// -----------------------------------------------------------------------------
// Both do the same work in one transaction: add the rows that have no problem, then
// ask the database what only it knows (is the outline a valid shape, how big is it,
// does the account still fit its plan). The check then undoes all of it. So the check
// and the commit cannot disagree, and the plan limit is the very check the single-farm
// form uses (farm/farms.mjs), run on the same saved rows.
//
// What it is built from is handed in (feature.mjs does that). It is tested against
// the real database: tests/integration/supplier-import.test.mjs.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { readFile, plan, toCreate, report, LIMITS } from './rules.mjs';

const ADDS_FARMS = 'farm-setup';
// The file travels inside JSON, where quotes and line breaks take two bytes each.
const BODY = { limit: 5 * 1024 * 1024 };

// Thrown inside the transaction so that nothing is saved.
class Undo extends Error { constructor(result) { super('supplier_import_undone'); this.result = result; } }
class Busy extends Error { constructor() { super('import_running'); } }

export function handlers({ kit, store, overLimit, refuseLimit }) {
  const { readBody, ok, created, send, withTenantConn, access, recordAudit } = kit;
  // Customers with an import running in this process. A second one for the same customer
  // is answered at once, before it borrows a database connection, so one account cannot
  // tie up the connections every other customer needs. The database lock (store.lock)
  // does the same across processes.
  const running = new Set();
  const busy = (res) => send(res, 409, { success: false, error: 'import_running' });

  // What only the database can tell about an outline.
  async function measure(c, tenantId, rows) {
    const drawn = rows.map((r, n) => ({ n, outline: r.outline })).filter((x) => x.outline);
    if (!drawn.length) return;
    for (const m of await store.measure(c, tenantId, drawn)) {
      const row = rows[m.n];
      if (!m.valid) { row.problems.push({ code: 'outline_invalid' }); continue; }
      row.measured = m.acres;
      // The same sanity limit as typed acres: a box drawn round half the globe is a slip.
      if (!(m.acres <= LIMITS.acres)) row.problems.push({ code: 'outline_too_large' });
      if (m.same_as !== null && m.same_as !== undefined) row.problems.push({ code: 'outline_same_as_farm', farm: m.same_as });
      if (m.first_n !== m.n) row.problems.push({ code: 'outline_same_as_row', line: rows[m.first_n].line });
    }
  }

  // Adds the rows that have no problem, with the suppliers and regions they need.
  // → { ids, rows }: the new farms and their rows, both in file order.
  async function add(c, tenantId, planned) {
    const make = toCreate(planned);
    if (!make.farms.length) return { ids: [], rows: [] };
    const regionId = new Map([...planned.regions].map(([key, r]) => [key, r.id]));
    for (const r of make.regions) regionId.set(r.key, randomUUID());
    if (make.regions.length) await store.addRegions(c, tenantId, make.regions.map((r) => ({ id: regionId.get(r.key), name: r.name })));
    const supplierId = new Map(make.suppliers.map((s) => [s.key, randomUUID()]));
    if (make.suppliers.length) {
      await store.addSuppliers(c, tenantId, make.suppliers.map((s) => ({ id: supplierId.get(s.key), region_id: s.regionKey ? regionId.get(s.regionKey) : null, name: s.name })));
    }
    const farms = make.farms.map((r, n) => ({
      id: randomUUID(), n, name: r.farm, crops: r.crops, supplier_id: r.supplierId ?? supplierId.get(r.supplierKey),
      acres: r.acres ?? undefined, outline: r.outline ?? undefined,
    }));
    if ((await store.addFarms(c, tenantId, farms)) !== farms.length) throw new Error('supplier-import: an outline that was valid a moment ago could not be saved');
    return { ids: farms.map((f) => f.id), rows: make.farms };
  }

  // Do the rows that were added fit the plan? Asked of the single-farm form's own check,
  // with the rows in. If they do not all fit: farms and acres only go up as rows are
  // added, so halving finds how many, in file order, do. The rest are marked.
  // → what was over, or null
  async function fit(c, req, tenantId, { ids, rows }) {
    if (!ids.length) return null;
    let over = await overLimit(c, req);
    if (!over) return null;
    let fits = 0; let fails = ids.length;   // the first `fails` rows are known not to fit together
    while (fails - fits > 1) {
      const mid = (fits + fails) >> 1;
      const o = await store.without(c, tenantId, ids.slice(mid), () => overLimit(c, req));
      if (o) { fails = mid; over = o; } else fits = mid;
    }
    for (const r of rows.slice(fits)) r.problems.push({ code: 'over_limit', limit: over.limit, allowed: over.allowed });
    return over;
  }

  async function run(req, res, commit) {
    // Importing adds farms. Where adding farms is off, paused or not in the plan, so is this.
    const reason = await access(req, ADDS_FARMS);
    if (reason !== 'ok') {
      return send(res, reason === 'not_in_plan' ? 402 : reason === 'check_failed' ? 503 : 403,
        { success: false, error: reason === 'not_in_plan' ? 'feature_not_in_plan' : 'feature_not_available', feature: ADDS_FARMS, reason });
    }
    const body = await readBody(req, BODY).catch((e) => ({ unread: e?.message }));
    if (body?.unread === 'payload_too_large') return send(res, 413, { success: false, error: 'file_too_large' });
    const file = readFile(body && typeof body === 'object' && !Buffer.isBuffer(body) ? body.text : undefined);
    if (file.error) return send(res, file.error === 'file_too_large' ? 413 : 400, { success: false, error: file.error, ...(file.detail ? { detail: file.detail } : {}) });

    const tenantId = req.tenant.id;
    if (running.has(tenantId)) return busy(res);
    running.add(tenantId);
    let done;
    try {
      done = await withTenantConn(req, async (c) => {
        if (!(await store.lock(c, tenantId))) throw new Busy();
        await store.limitTime(c);
        const planned = plan(file.rows, await store.existing(c, tenantId));
        await measure(c, tenantId, planned.rows);
        const over = await fit(c, req, tenantId, await add(c, tenantId, planned));
        const result = { report: report(file, planned), over };
        if (!commit || !result.report.ready) throw new Undo(result);
        return result;
      });
    } catch (e) {
      if (e instanceof Busy) return busy(res);
      // store.LIMIT_MS ran out (query_canceled). Nothing was saved.
      if (e?.code === '57014') return send(res, 503, { success: false, error: 'import_took_too_long' });
      if (!(e instanceof Undo)) throw e;
      const { report: r, over } = e.result;
      if (!commit) return ok(res, r);
      // Only the plan stands in the way: the same answer as one farm too many added by hand.
      if (over && r.rows.every((row) => row.problems.every((p) => p.code === 'over_limit'))) return refuseLimit(res, over);
      return send(res, 422, { success: false, error: 'import_has_problems', data: r });
    } finally {
      running.delete(tenantId);
    }
    const added = { farms: done.report.create.farms, suppliers: done.report.create.suppliers.length, regions: done.report.create.regions.length };
    recordAudit({ req, action: 'farm.supplier_import.commit', resource: 'farm.farm_profile', payload: { format: file.format, ...added } });
    return created(res, added);
  }

  return { check: (req, res) => run(req, res, false), commit: (req, res) => run(req, res, true) };
}
