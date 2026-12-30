// =============================================================================
// regional-intel: opt-in regional trends for districts and co-ops (RF2 board, row 12).
// -----------------------------------------------------------------------------
// A farm's side (its own account):
//   GET    /farm/farms/:farmId/regional-share    everyone   where the farm's yes stands, the words, what it adds
//   POST   /farm/farms/:farmId/regional-share    owners     { version }  say yes to the current words
//   DELETE /farm/farms/:farmId/regional-share    owners     stop: the farm's numbers are removed at once
// An organization's side (a district or co-op account that staff gave areas to):
//   GET    /farm/regional-intel                  everyone   the account's areas, and the rule
//   GET    /farm/regional-intel/areas/:areaId    everyone   that area's groups, by measure, crop and stage
// Report.Farm staff:
//   GET    /farm/regional-intel/accounts/:accountId/areas
//   POST   /farm/regional-intel/accounts/:accountId/areas            { name, kind, outline }
//   DELETE /farm/regional-intel/accounts/:accountId/areas/:areaId
//
// The yes is its own agreement (agreement.mjs), never the data agreement (farm-consent):
// that one says the farm's records are not shown to other customers. Measures made from the
// farm's own records need both. Saying yes and stopping follow farm-consent: only an owner,
// as a person, may say yes; owners and staff may stop; stopping works whatever the switch
// says, so the DELETE route has no capability (the platform then lets only owners and staff
// through). Stopping removes the farm's numbers in the same transaction.
//
// The farm's numbers are made by the worker inside the farm's own account (contribute.mjs).
// The organization's groups come from farm.regional_intel_cells() (684), the only place that
// reads across accounts; see the notes there and in docs/features/regional-intel.md.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { q, withTenantConn, readBody, ok, created, badReq, notFound, forbid, send, farmOf, actor, isOperator, recordAudit, scopeOf } from '../../kit.mjs';
import { rf2On, consentOf, CONSENT_VERSION } from '../_rf2/shared.mjs';
import { AGREEMENT, SHARE_VERSION } from './agreement.mjs';
import { readGive, standing, readArea, groupCells, cropName, stageName, HISTORY, MONTHS, MIN_FARMS, MIN_CUSTOMERS, MAX_TOP_SHARE, STEPS, BANDS, MAX_AREAS, MIN_AREA_ACRES, MAX_AREA_ACRES, M2_PER_ACRE } from './rules.mjs';
import { refreshAll, lockFarm } from './contribute.mjs';

const CAP = 'regional-intel';
const BODY = { limit: 2 * 1024 };
const AREA_BODY = { limit: 512 * 1024 };

// The rule, as the screens show it. The same numbers are in the SQL function.
const RULE = Object.freeze({
  min_farms: MIN_FARMS, min_customers: MIN_CUSTOMERS, max_top_share: MAX_TOP_SHARE, months: MONTHS,
  steps: STEPS, bands: BANDS.map(([, words]) => words).reverse(),
});

// A person's name as colleagues see it; staff are not named; someone who left is null.
const who = (col, alias) => `CASE WHEN ${col} IS NULL THEN 'Report.Farm staff' WHEN 'platform:admin' = ANY(${alias}.roles) THEN 'Report.Farm staff' ELSE ${alias}.display_name END`;
const query = (req) => new URL(req.url, 'http://x').searchParams;
const noQuery = (req, res) => { if ([...query(req).keys()].length) { badReq(res, 'unknown_parameter'); return false; } return true; };

// --- the farm's side ---------------------------------------------------------------

async function liveShare(c, farmId, tenantId) {
  const { rows } = await c.query(
    `SELECT id, version, given_at FROM farm.regional_share WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL
      ORDER BY given_at DESC LIMIT 1`, [tenantId, farmId]);
  return rows[0] ?? null;
}

async function showShare(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res)) return;
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const live = await liveShare(c, farmId, t);
    const { rows: history } = await c.query(
      `SELECT k.id, k.version, k.given_at, k.revoked_at,
              ${who('k.given_by', 'g')} AS given_by, CASE WHEN k.revoked_at IS NULL THEN NULL ELSE ${who('k.revoked_by', 'r')} END AS revoked_by
         FROM farm.regional_share k
         LEFT JOIN iam.user_profile g ON g.id = k.given_by AND g.tenant_id = $1
         LEFT JOIN iam.user_profile r ON r.id = k.revoked_by AND r.tenant_id = $1
        WHERE k.tenant_id = $1 AND k.farm_id = $2 ORDER BY k.given_at DESC, k.id LIMIT ${HISTORY}`, [t, farmId]);
    // Someone no longer in the account: their name is gone (the join finds nobody).
    const named = history.map((h) => ({ ...h, given_by: h.given_by ?? null, revoked_by: h.revoked_by ?? null }));
    // What this farm adds: its own rows, this account only (row security and tenant_id).
    const { rows: adds } = await c.query(
      `SELECT to_char(period, 'YYYY-MM-DD') AS month, crop, stage, metric, value, acres, zones, support
         FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2
          AND period >= (date_trunc('month', now()) - make_interval(months => ${MONTHS - 1}))::date
        ORDER BY period DESC, crop, stage, metric LIMIT 500`, [t, farmId]);
    return {
      ...standing(live, named, SHARE_VERSION),
      data_agreement: !!(await consentOf(c, farmId, t)),
      adds: adds.map((a) => ({ ...a, crop_name: cropName(a.crop), stage_name: stageName(a.stage) })),
    };
  });
  if (!out) return notFound(res);
  ok(res, { ...out, agreement_text: AGREEMENT, rule: RULE });
}

async function giveShare(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const body = await readBody(req, BODY).catch(() => undefined);
  const { error } = readGive(body, SHARE_VERSION);
  if (error) return badReq(res, error);
  const by = actor(req);
  // The yes is the farmer's: staff, and tokens with no person, cannot give one.
  if (!by || isOperator(req)) return forbid(res, 'owner_must_agree');
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    await lockFarm(c, farmId);
    const live = await liveShare(c, farmId, t);
    if (live && live.version === SHARE_VERSION) return { changed: false, id: live.id, replaced: null };
    // A yes to older words is stopped as the new one is given, and its numbers go with it.
    if (live) {
      await c.query('UPDATE farm.regional_share SET revoked_at = now(), revoked_by = $3 WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL', [t, farmId, by]);
      await c.query('DELETE FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2', [t, farmId]);
    }
    const { rows: [k] } = await c.query(
      'INSERT INTO farm.regional_share (tenant_id, farm_id, version, given_by) VALUES ($1, $2, $3, $4) RETURNING id', [t, farmId, SHARE_VERSION, by]);
    return { changed: true, id: k.id, replaced: live?.version ?? null };
  });
  if (!out) return notFound(res);
  if (!out.changed) return ok(res, { state: 'given', version: SHARE_VERSION, changed: false });
  recordAudit({ req, action: 'farm.regional_share.given', resource: 'farm.regional_share', resourceId: out.id,
    payload: { farm_id: farmId, version: SHARE_VERSION, replaced_version: out.replaced } });
  created(res, { state: 'given', version: SHARE_VERSION, changed: true });
}

async function stopShare(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res)) return;
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    await lockFarm(c, farmId);
    const { rows } = await c.query(
      'UPDATE farm.regional_share SET revoked_at = now(), revoked_by = $3 WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL RETURNING id, version',
      [t, farmId, actor(req)]);
    // Every number the farm added goes now, in the same transaction: from this moment it is
    // in no result worked out for anyone.
    const { rowCount } = await c.query('DELETE FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2', [t, farmId]);
    return { stopped: rows, removed: rowCount };
  });
  if (!out) return notFound(res);
  for (const k of out.stopped) {
    recordAudit({ req, action: 'farm.regional_share.revoked', resource: 'farm.regional_share', resourceId: k.id,
      payload: { farm_id: farmId, version: k.version, by_staff: isOperator(req), numbers_removed: out.removed } });
  }
  ok(res, { state: 'not_given', changed: out.stopped.length > 0, removed: out.removed });
}

// --- an organization's side --------------------------------------------------------

// Someone who sees only one supplier's farms is refused: these views are not about the
// account's farms at all, and the cautious choice is to grant them nothing more.
const limited = (req, res) => { if (scopeOf(req)) { send(res, 403, { success: false, error: 'whole_account_only' }); return true; } return false; };

const areaRow = (a) => ({ id: a.id, name: a.name, kind: a.kind, acres: Math.round(Number(a.acres)), created_at: a.created_at });

async function areas(req, res) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res) || limited(req, res)) return;
  const rows = await withTenantConn(req, async (c) => (await c.query(
    `SELECT id, name, kind, acres, created_at FROM farm.regional_area WHERE tenant_id = $1 ORDER BY name, id LIMIT ${MAX_AREAS}`, [req.tenant.id])).rows);
  ok(res, { areas: rows.map(areaRow), rule: RULE });
}

async function areaTrends(req, res, { areaId }) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res) || limited(req, res)) return;
  const out = await withTenantConn(req, async (c) => {
    const { rows: [a] } = await c.query('SELECT id, name, kind, acres, created_at FROM farm.regional_area WHERE id = $1 AND tenant_id = $2', [areaId, req.tenant.id]);
    if (!a) return null;
    // The database function answers for this account's own area only, and only with groups
    // that pass the rule. Nothing about a farm comes back through it.
    const { rows } = await c.query('SELECT * FROM farm.regional_intel_cells($1, $2, $3, $4)', [a.id, SHARE_VERSION, CONSENT_VERSION, MONTHS]);
    return { area: areaRow(a), groups: groupCells(rows) };
  });
  if (!out) return notFound(res);
  ok(res, { ...out, rule: RULE, wording_draft: AGREEMENT.draft });
}

// --- staff -------------------------------------------------------------------------

// Staff work on the platform's own connection here (customers.mjs does the same): areas
// may be written by no customer transaction (684 revokes it). Each change names one
// account by id and is one statement.
const about = (req, accountId) => ({ tenant: { id: accountId }, user: req.user, headers: req.headers, requestId: req.requestId, socket: req.socket });
const accountExists = async (id) => (await q('SELECT 1 FROM iam.tenant WHERE id = $1 AND deleted_at IS NULL', [id])).rows.length > 0;

async function staffList(req, res, { accountId }) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res)) return;
  if (!(await accountExists(accountId))) return notFound(res);
  const { rows } = await q(`SELECT id, name, kind, acres, created_at FROM farm.regional_area WHERE tenant_id = $1 ORDER BY name, id LIMIT ${MAX_AREAS}`, [accountId]);
  ok(res, { areas: rows.map(areaRow) });
}

async function staffAdd(req, res, { accountId }) {
  if (!rf2On()) return notFound(res);
  const body = await readBody(req, AREA_BODY).catch(() => undefined);
  const a = readArea(body);
  if (a.error) return badReq(res, a.error);
  if (!(await accountExists(accountId))) return notFound(res);
  let shape;
  try {
    ({ rows: [shape] } = await q(
      `WITH g AS (SELECT ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($1), 4326)) AS g)
       SELECT ST_IsValid(g) AS valid, (ST_Area(g::geography) / ${M2_PER_ACRE})::float8 AS acres FROM g`, [a.outline]));
  } catch { return badReq(res, 'invalid_outline'); }
  if (!shape?.valid) return badReq(res, 'invalid_outline');
  if (!(shape.acres >= MIN_AREA_ACRES)) return badReq(res, 'area_too_small');
  if (shape.acres > MAX_AREA_ACRES) return badReq(res, 'area_too_large');
  const { rows: [row] } = await q(
    `INSERT INTO farm.regional_area (tenant_id, name, kind, outline, acres, created_by)
     SELECT $1, $2, $3, ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($4), 4326))::geography, $5, $6
      WHERE (SELECT count(*) FROM farm.regional_area WHERE tenant_id = $1) < ${MAX_AREAS}
     RETURNING id, name, kind, acres, created_at`, [accountId, a.name, a.kind, a.outline, shape.acres, actor(req)]);
  if (!row) return send(res, 409, { success: false, error: 'too_many_areas' });
  recordAudit({ req: about(req, accountId), action: 'farm.regional_area.created', resource: 'farm.regional_area', resourceId: row.id,
    payload: { name: a.name, kind: a.kind, acres: Math.round(shape.acres) } });
  created(res, areaRow(row));
}

async function staffRemove(req, res, { accountId, areaId }) {
  if (!rf2On()) return notFound(res);
  if (!noQuery(req, res)) return;
  const { rows } = await q('DELETE FROM farm.regional_area WHERE id = $1 AND tenant_id = $2 RETURNING id, name', [areaId, accountId]);
  if (!rows.length) return notFound(res);
  recordAudit({ req: about(req, accountId), action: 'farm.regional_area.removed', resource: 'farm.regional_area', resourceId: areaId, payload: { name: rows[0].name } });
  ok(res, { id: areaId, removed: true });
}

// Every route, for the tests. The feature adds them only with FARM_RF2=1.
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/regional-share', capability: CAP, reading: true, needs: 'view', handler: showShare },
  { method: 'POST', path: '/farm/farms/:farmId/regional-share', capability: CAP, needs: 'owner', handler: giveShare },
  // No capability on purpose: stopping must work whatever the switch or the plan says.
  { method: 'DELETE', path: '/farm/farms/:farmId/regional-share', needs: 'owner', handler: stopShare },
  { method: 'GET', path: '/farm/regional-intel', capability: CAP, reading: true, needs: 'view', handler: areas },
  { method: 'GET', path: '/farm/regional-intel/areas/:areaId', capability: CAP, reading: true, needs: 'view', handler: areaTrends },
  { method: 'GET', path: '/farm/regional-intel/accounts/:accountId/areas', needs: 'operator', handler: staffList },
  { method: 'POST', path: '/farm/regional-intel/accounts/:accountId/areas', needs: 'operator', handler: staffAdd },
  { method: 'DELETE', path: '/farm/regional-intel/accounts/:accountId/areas/:areaId', needs: 'operator', handler: staffRemove },
];

// Every six hours where SCAN_WORKER=1. Only farms whose customer may use regional trends now
// (switched on, in the plan): off or paused, nothing new is made.
export const workers = [{ name: 'contribute', everyMs: 6 * 3_600_000, run: () => (rf2On() ? refreshAll() : 0) }];

export default { name: CAP, routes: rf2On() ? routes : [], workers: rf2On() ? workers : [] };
