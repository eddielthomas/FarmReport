// =============================================================================
// twin-store: the Twin Studio's twins and satellite builds, kept on the server.
// -----------------------------------------------------------------------------
//   GET    /farm/twins                  every twin of the account the caller can see
//   POST   /farm/twins                  add one        { id, farmId, kind, name, geometry, data }
//   PUT    /farm/twins/:twinId          change one     (the same body, and updatedAt: the version last seen)
//   DELETE /farm/twins/:twinId          delete one     (?updatedAt=the version last seen)
//   POST   /farm/twins/import           the one-time upload of twins kept in a browser { twins: [...] }
//
//   GET    /farm/twin-scans             the caller's own satellite builds (scan jobs)
//   PUT    /farm/twin-scans/:jobId      add or change one   { id, farmId, data }
//   DELETE /farm/twin-scans/:jobId      forget one
//   POST   /farm/twin-scans/import      the one-time upload from a browser { jobs: [...] }
//
// Twins belong to the account: everyone in it sees them, owners and managers (who can
// change farms) change them. Scan jobs belong to the person who started the build, as
// the build itself does on the scanning service. A twin on a farm follows the farm's
// supplier: a person limited to one supplier sees and changes only twins on its farms,
// and cannot keep twins that are on no farm (they would read as the whole account's).
// Two people changing one twin: a change or delete names the version it was made on
// (updatedAt, as this server sent it); if the twin was changed since, nothing is written
// and the answer is 409 changed_elsewhere with the twin as it is now, so the studio can ask
// the person which to keep. A change that is already so (sent twice) is simply saved.
// Capability twin-objects. Notes: docs/features/twin-store.md
// =============================================================================

import {
  withTenantConn, acrossAccount, readBody, ok, created, badReq, notFound, send, recordAudit, actor, farmOf, scopeOf,
} from '../../kit.mjs';
import {
  cleanTwin, cleanJob, cleanList, cleanSeen, MAX_TWINS, MAX_JOBS, MAX_IMPORT,
} from './rules.mjs';

const CAP = 'twin-objects';
const ONE = { limit: 512 * 1024 };
const MANY = { limit: 5 * 1024 * 1024 };

async function body(req, res, opts) {
  try { return await readBody(req, opts); } catch (e) {
    if (e?.status === 413) send(res, 413, { success: false, error: 'payload_too_large' });
    else badReq(res, 'invalid_json');
    return undefined;
  }
}

// May this twin or job sit on this farm, for this caller? → 'ok' | 'no_farm' | 'whole_account_only'
async function placeCheck(c, req, farmId) {
  if (!farmId) return scopeOf(req) ? 'whole_account_only' : 'ok';
  return (await farmOf(c, farmId, req.tenant.id)) ? 'ok' : 'no_farm';
}
// A farm that is not there (for this caller) is told apart from a twin that is not: the
// studio takes only the second to mean someone else deleted the twin.
const refusePlace = (res, why) => (why === 'no_farm' ? notFound(res, 'farm_not_found')
  : why === 'no_twin' ? notFound(res) : send(res, 403, { success: false, error: why }));
// The most one account (twins) or one person (builds) may keep: a clear "no" that is not a
// clash with an existing id (409), so the studio does not try the change another way.
const tooMany = (res, error) => send(res, 422, { success: false, error });

// One item of an upload, in a savepoint of its own: an item the database will not take
// is refused by itself and the rest of the upload still goes in. → the row count, or null.
async function insertOne(c, sql, params) {
  await c.query('SAVEPOINT upload_item');
  try {
    const { rowCount } = await c.query(sql, params);
    await c.query('RELEASE SAVEPOINT upload_item');
    return rowCount;
  } catch (err) {
    await c.query('ROLLBACK TO SAVEPOINT upload_item');
    console.error('[twin-store] an uploaded item was not saved:', err?.code ?? err?.message ?? err);
    return null;
  }
}

// Counting what an account keeps and then adding to it is done one request at a time per
// account (and per table): otherwise two requests at the same moment could both find room
// for the last one. Held until the end of the transaction.
const oneAtATime = (c, table, tenantId) => c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [table, tenantId]);

// A twin's version: when it was last changed, to the microsecond, as text. The studio sends
// it back exactly as it got it, and it is only compared as text (rules.mjs cleanSeen).
const VERSION = `to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const TWIN_COLS = `id, farm_id AS "farmId", kind, name, geometry, data, created_at AS "createdAt", ${VERSION} AS "updatedAt"`;
const changedElsewhere = (res, current) => send(res, 409, { success: false, error: 'changed_elsewhere', current });

// --- twins ----------------------------------------------------------------------------
async function listTwins(req, res) {
  const rows = await withTenantConn(req, async (c) => (await c.query(
    `SELECT ${TWIN_COLS} FROM farm.twin WHERE tenant_id = $1 ORDER BY created_at, id LIMIT ${MAX_TWINS}`, [req.tenant.id])).rows);
  ok(res, { twins: rows });
}

const countTwins = (c, tenantId) => acrossAccount(c, () => c.query('SELECT count(*)::int AS n FROM farm.twin WHERE tenant_id = $1', [tenantId]))
  .then((r) => r.rows[0].n);

async function createTwin(req, res) {
  const b = await body(req, res, ONE); if (b === undefined) return;
  const { twin, error } = cleanTwin(b);
  if (error) return badReq(res, error);
  const out = await withTenantConn(req, async (c) => {
    const place = await placeCheck(c, req, twin.farmId);
    if (place !== 'ok') return place;
    await oneAtATime(c, 'farm.twin', req.tenant.id);
    if ((await countTwins(c, req.tenant.id)) >= MAX_TWINS) return 'too_many';
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry, data, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $8) ON CONFLICT (tenant_id, id) DO NOTHING RETURNING ${TWIN_COLS}`,
      [req.tenant.id, twin.id, twin.farmId, twin.kind, twin.name, JSON.stringify(twin.geometry), JSON.stringify(twin.data), actor(req)]);
    return row ?? 'exists';
  });
  if (out === 'exists') return send(res, 409, { success: false, error: 'twin_exists' });
  if (out === 'too_many') return tooMany(res, `at_most_${MAX_TWINS}_twins`);
  if (typeof out === 'string') return refusePlace(res, out);
  recordAudit({ req, action: 'farm.twin.created', resource: 'farm.twin', resourceId: null, payload: { twin: twin.id, kind: twin.kind } });
  created(res, out);
}

async function updateTwin(req, res, { twinId }) {
  const b = await body(req, res, ONE); if (b === undefined) return;
  const { twin, error } = cleanTwin(b, twinId);
  if (error) return badReq(res, error);
  const { seen, error: badSeen } = cleanSeen(b.updatedAt);
  if (badSeen) return badReq(res, badSeen);
  const fields = [req.tenant.id, twin.id, twin.farmId, twin.kind, twin.name, JSON.stringify(twin.geometry), JSON.stringify(twin.data)];
  const out = await withTenantConn(req, async (c) => {
    const place = await placeCheck(c, req, twin.farmId);
    if (place !== 'ok') return { refuse: place };
    if (seen !== undefined) {
      // Locked until the end, so a change in between waits and then finds the new version.
      const { rows: [now] } = await c.query(
        `SELECT ${TWIN_COLS}, (farm_id IS NOT DISTINCT FROM $3::uuid AND kind = $4 AND name = $5 AND geometry = $6::jsonb AND data = $7::jsonb) AS same
           FROM farm.twin WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, fields);
      if (!now) return { refuse: 'no_twin' };
      const { same, ...row } = now;
      if (same) return { row };                          // already so: a change sent twice is saved once
      if (row.updatedAt !== seen) return { changed: row };   // changed since (or never seen): theirs is answered
    }
    // clock_timestamp(): each change gets a version of its own, even two in one moment.
    const { rows: [row] } = await c.query(
      `UPDATE farm.twin SET farm_id = $3, kind = $4, name = $5, geometry = $6::jsonb, data = $7::jsonb, updated_by = $8, updated_at = clock_timestamp()
        WHERE tenant_id = $1 AND id = $2 RETURNING ${TWIN_COLS}`, [...fields, actor(req)]);
    return row ? { row } : { refuse: 'no_twin' };   // not this customer's twin (or not one this person may see): 404
  });
  if (out.refuse) return refusePlace(res, out.refuse);
  if (out.changed) return changedElsewhere(res, out.changed);
  ok(res, out.row);
}

async function deleteTwin(req, res, { twinId }) {
  const asked = new URL(req.url ?? '/', 'http://x').searchParams.get('updatedAt');
  const { seen, error: badSeen } = cleanSeen(asked ?? undefined);
  if (badSeen) return badReq(res, badSeen);
  const out = await withTenantConn(req, async (c) => {
    if (seen !== undefined) {
      const { rows: [now] } = await c.query(`SELECT ${TWIN_COLS} FROM farm.twin WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [req.tenant.id, twinId]);
      if (!now) return null;
      if (now.updatedAt !== seen) return { changed: now };   // changed since the caller saw it: not deleted
    }
    const { rows: [gone] } = await c.query('DELETE FROM farm.twin WHERE tenant_id = $1 AND id = $2 RETURNING kind', [req.tenant.id, twinId]);
    return gone ? { gone } : null;
  });
  if (!out) return notFound(res);
  if (out.changed) return changedElsewhere(res, out.changed);
  recordAudit({ req, action: 'farm.twin.deleted', resource: 'farm.twin', resourceId: null, payload: { twin: twinId, kind: out.gone.kind } });
  ok(res, { deleted: twinId });
}

// Twins a browser kept before they were saved here. Nothing already saved is changed, so
// sending the same list twice adds nothing; the ids already saved are answered (alreadyIds),
// so the browser can keep its own copy where it differs. A twin on a farm that is not (or
// no longer) this customer's is kept, on no farm, for people who see the whole account; for
// a person limited to one supplier it is refused, as is any twin on no farm. Each item goes
// in a savepoint of its own (insertOne), so one the database will not take is refused alone.
async function importTwins(req, res) {
  const b = await body(req, res, MANY); if (b === undefined) return;
  const { items, error } = cleanList(b, 'twins', MAX_IMPORT);
  if (error) return badReq(res, error);
  const limited = !!scopeOf(req);
  const out = await withTenantConn(req, async (c) => {
    await oneAtATime(c, 'farm.twin', req.tenant.id);
    let room = MAX_TWINS - await countTwins(c, req.tenant.id);
    const result = { added: 0, already: 0, alreadyIds: [], refused: [] };
    const farms = new Map();
    for (const item of items) {
      const { twin, error: why } = cleanTwin(item);
      const id = typeof item?.id === 'string' ? item.id.slice(0, 100) : null;
      if (why) { result.refused.push({ id, reason: why }); continue; }
      if (twin.farmId) {
        if (!farms.has(twin.farmId)) farms.set(twin.farmId, !!(await farmOf(c, twin.farmId, req.tenant.id)));
        if (!farms.get(twin.farmId)) {
          if (limited) { result.refused.push({ id, reason: 'farm_not_found' }); continue; }
          twin.farmId = null;
        }
      } else if (limited) { result.refused.push({ id, reason: 'whole_account_only' }); continue; }
      if (room <= 0) { result.refused.push({ id, reason: `at_most_${MAX_TWINS}_twins` }); continue; }
      const rowCount = await insertOne(c,
        `INSERT INTO farm.twin (tenant_id, id, farm_id, kind, name, geometry, data, created_by, updated_by)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $8) ON CONFLICT (tenant_id, id) DO NOTHING`,
        [req.tenant.id, twin.id, twin.farmId, twin.kind, twin.name, JSON.stringify(twin.geometry), JSON.stringify(twin.data), actor(req)]);
      if (rowCount === null) result.refused.push({ id, reason: 'could_not_save' });
      else if (rowCount) { result.added++; room--; } else { result.already++; result.alreadyIds.push(twin.id); }
    }
    return result;
  });
  if (out.added) recordAudit({ req, action: 'farm.twin.imported', resource: 'farm.twin', resourceId: null, payload: { added: out.added } });
  ok(res, out);
}

// --- scan jobs --------------------------------------------------------------------------
const JOB_COLS = `id, farm_id AS "farmId", data, created_at AS "createdAt", updated_at AS "updatedAt"`;
const noPerson = (res) => send(res, 403, { success: false, error: 'person_required' });

async function listJobs(req, res) {
  const me = actor(req);
  if (!me) return ok(res, { jobs: [] });   // staff tokens start no builds of their own here
  const rows = await withTenantConn(req, async (c) => (await c.query(
    `SELECT ${JOB_COLS} FROM farm.twin_scan_job WHERE tenant_id = $1 AND user_id = $2 ORDER BY created_at, id LIMIT ${MAX_JOBS}`,
    [req.tenant.id, me])).rows);
  ok(res, { jobs: rows });
}

const JOB_INSERT = `INSERT INTO farm.twin_scan_job (tenant_id, user_id, id, farm_id, data) VALUES ($1, $2, $3, $4, $5::jsonb)`;
const countJobs = (c, tenantId, me) => c.query('SELECT count(*)::int AS n FROM farm.twin_scan_job WHERE tenant_id = $1 AND user_id = $2', [tenantId, me])
  .then((r) => r.rows[0].n);

async function putJob(req, res, { jobId }) {
  const me = actor(req);
  if (!me) return noPerson(res);
  const b = await body(req, res, ONE); if (b === undefined) return;
  const { job, error } = cleanJob(b, jobId);
  if (error) return badReq(res, error);
  const out = await withTenantConn(req, async (c) => {
    const place = await placeCheck(c, req, job.farmId);
    if (place !== 'ok') return place;
    await oneAtATime(c, 'farm.twin_scan_job', req.tenant.id);
    const { rows: [had] } = await c.query('SELECT 1 FROM farm.twin_scan_job WHERE tenant_id = $1 AND user_id = $2 AND id = $3', [req.tenant.id, me, job.id]);
    if (!had && (await countJobs(c, req.tenant.id, me)) >= MAX_JOBS) return 'too_many';
    const { rows: [row] } = await c.query(
      `${JOB_INSERT} ON CONFLICT (tenant_id, user_id, id) DO UPDATE SET farm_id = EXCLUDED.farm_id, data = EXCLUDED.data, updated_at = now()
       RETURNING ${JOB_COLS}`, [req.tenant.id, me, job.id, job.farmId, JSON.stringify(job.data)]);
    return row;
  });
  if (out === 'too_many') return tooMany(res, `at_most_${MAX_JOBS}_builds`);
  if (typeof out === 'string') return refusePlace(res, out);
  ok(res, out);
}

async function deleteJob(req, res, { jobId }) {
  const me = actor(req);
  if (!me) return noPerson(res);
  const gone = await withTenantConn(req, async (c) => (await c.query(
    'DELETE FROM farm.twin_scan_job WHERE tenant_id = $1 AND user_id = $2 AND id = $3 RETURNING id', [req.tenant.id, me, jobId])).rowCount);
  if (!gone) return notFound(res);
  ok(res, { deleted: jobId });
}

async function importJobs(req, res) {
  const me = actor(req);
  if (!me) return noPerson(res);
  const b = await body(req, res, MANY); if (b === undefined) return;
  const { items, error } = cleanList(b, 'jobs', MAX_JOBS);
  if (error) return badReq(res, error);
  const limited = !!scopeOf(req);
  const out = await withTenantConn(req, async (c) => {
    await oneAtATime(c, 'farm.twin_scan_job', req.tenant.id);
    let room = MAX_JOBS - await countJobs(c, req.tenant.id, me);
    const result = { added: 0, already: 0, alreadyIds: [], refused: [] };
    for (const item of items) {
      const { job, error: why } = cleanJob(item);
      const id = typeof item?.id === 'string' ? item.id.slice(0, 100) : null;
      if (why) { result.refused.push({ id, reason: why }); continue; }
      if (job.farmId && !(await farmOf(c, job.farmId, req.tenant.id))) {
        if (limited) { result.refused.push({ id, reason: 'farm_not_found' }); continue; }
        job.farmId = null;
      } else if (!job.farmId && limited) { result.refused.push({ id, reason: 'whole_account_only' }); continue; }
      if (room <= 0) { result.refused.push({ id, reason: `at_most_${MAX_JOBS}_builds` }); continue; }
      const rowCount = await insertOne(c, `${JOB_INSERT} ON CONFLICT (tenant_id, user_id, id) DO NOTHING`,
        [req.tenant.id, me, job.id, job.farmId, JSON.stringify(job.data)]);
      if (rowCount === null) result.refused.push({ id, reason: 'could_not_save' });
      else if (rowCount) { result.added++; room--; } else { result.already++; result.alreadyIds.push(job.id); }
    }
    return result;
  });
  ok(res, out);
}

export default {
  name: 'twin-store',
  routes: [
    { method: 'GET', path: '/farm/twins', capability: CAP, reading: true, needs: 'view', handler: listTwins },
    { method: 'POST', path: '/farm/twins/import', capability: CAP, needs: 'setup', handler: importTwins },
    { method: 'POST', path: '/farm/twins', capability: CAP, needs: 'setup', handler: createTwin },
    { method: 'PUT', path: '/farm/twins/:twinId(slug)', capability: CAP, needs: 'setup', handler: updateTwin },
    { method: 'DELETE', path: '/farm/twins/:twinId(slug)', capability: CAP, needs: 'setup', handler: deleteTwin },
    { method: 'GET', path: '/farm/twin-scans', capability: CAP, reading: true, needs: 'view', handler: listJobs },
    { method: 'POST', path: '/farm/twin-scans/import', capability: CAP, needs: 'setup', handler: importJobs },
    { method: 'PUT', path: '/farm/twin-scans/:jobId(slug)', capability: CAP, needs: 'setup', handler: putJob },
    { method: 'DELETE', path: '/farm/twin-scans/:jobId(slug)', capability: CAP, needs: 'setup', handler: deleteJob },
  ],
};
