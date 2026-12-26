// =============================================================================
// farm-consent: one agreement per farm for using its own records (RF2, 2026-12-23).
// -----------------------------------------------------------------------------
// RF2 only: every route answers 404 unless FARM_RF2=1 (_rf2/shared.mjs).
//
//   GET    /farm/farms/:farmId/consent   everyone   where the agreement stands, and its words
//   POST   /farm/farms/:farmId/consent   owners     { version }  agree to the current words
//   DELETE /farm/farms/:farmId/consent   owners     withdraw
//
// The table is farm.farm_consent (650). A new row each time it is given; withdrawing
// stamps revoked_at. The live agreement is the newest row not withdrawn (liveAgreement in
// _rf2/shared.mjs). Views ask consentOf, which counts it only when it is to the current words.
//
// Agreeing must come from an owner of the account, as a person: Report.Farm staff
// cannot agree on a farm's behalf. Withdrawing is open to owners and to staff (acting
// on a farmer's request), and it works even when this feature is paused or switched
// off: a farm must always be able to take its agreement back. So the DELETE route has no
// capability; the platform then lets only owners and staff through.
// Every change is written to the audit log.
// =============================================================================

import { ok, created, badReq, notFound, forbid, readBody, withTenantConn, farmOf, actor, recordAudit, isOperator } from '../../kit.mjs';
import { rf2On, liveAgreement, CONSENT_VERSION } from '../_rf2/shared.mjs';
import { AGREEMENT } from './agreement.mjs';
import { standing, readGive, HISTORY } from './rules.mjs';

const CAP = 'farm-consent';
const BODY = { limit: 2 * 1024 };
const lock = (c, farmId) => c.query(`SELECT pg_advisory_xact_lock(hashtextextended('farm-consent:' || $1, 0))`, [farmId]);

// A person's name as colleagues see it; staff are not named; someone who left is null.
const who = (col, alias) => `CASE WHEN ${col} IS NULL THEN 'Report.Farm staff' WHEN 'platform:admin' = ANY(${alias}.roles) THEN 'Report.Farm staff' ELSE ${alias}.display_name END`;

async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const live = await liveAgreement(c, farmId, t);
    const { rows } = await c.query(
      `SELECT k.id, k.version, k.given_at, k.revoked_at,
              ${who('k.given_by', 'g')} AS given_by, CASE WHEN k.revoked_at IS NULL THEN NULL ELSE ${who('k.revoked_by', 'r')} END AS revoked_by
         FROM farm.farm_consent k
         LEFT JOIN iam.user_profile g ON g.id = k.given_by AND g.tenant_id = $1
         LEFT JOIN iam.user_profile r ON r.id = k.revoked_by AND r.tenant_id = $1
        WHERE k.tenant_id = $1 AND k.farm_id = $2 ORDER BY k.given_at DESC, k.id LIMIT ${HISTORY}`, [t, farmId]);
    // Someone no longer in the account: their id is kept, their name is gone.
    const named = rows.map((r) => ({ ...r, given_by: r.given_by ?? null, revoked_by: r.revoked_by ?? null }));
    return standing(live, named, CONSENT_VERSION);
  });
  if (!out) return notFound(res);
  ok(res, { ...out, agreement_text: AGREEMENT });
}

async function give(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const body = await readBody(req, BODY).catch(() => undefined);
  const { error } = readGive(body, CONSENT_VERSION);
  if (error) return badReq(res, error);
  const by = actor(req);
  // An agreement is the farmer's: staff, and tokens with no person, cannot give one.
  if (!by || isOperator(req)) return forbid(res, 'owner_must_agree');
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    await lock(c, farmId);
    const live = await liveAgreement(c, farmId, t);
    if (live && live.version === CONSENT_VERSION) return { changed: false, id: live.id, replaced: null };
    // An older version is withdrawn as the new one is given, so one row is live at a time.
    if (live) await c.query('UPDATE farm.farm_consent SET revoked_at = now(), revoked_by = $3 WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL', [t, farmId, by]);
    const { rows: [k] } = await c.query(
      'INSERT INTO farm.farm_consent (tenant_id, farm_id, version, given_by) VALUES ($1, $2, $3, $4) RETURNING id', [t, farmId, CONSENT_VERSION, by]);
    return { changed: true, id: k.id, replaced: live?.version ?? null };
  });
  if (!out) return notFound(res);
  if (!out.changed) return ok(res, { state: 'given', version: CONSENT_VERSION, changed: false });
  recordAudit({ req, action: 'farm.consent.given', resource: 'farm.farm_consent', resourceId: out.id,
    payload: { farm_id: farmId, version: CONSENT_VERSION, replaced_version: out.replaced } });
  created(res, { state: 'given', version: CONSENT_VERSION, changed: true });
}

async function revoke(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    await lock(c, farmId);
    const { rows } = await c.query(
      'UPDATE farm.farm_consent SET revoked_at = now(), revoked_by = $3 WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL RETURNING id, version',
      [t, farmId, actor(req)]);
    return rows;
  });
  if (!out) return notFound(res);
  for (const k of out) {
    recordAudit({ req, action: 'farm.consent.revoked', resource: 'farm.farm_consent', resourceId: k.id,
      payload: { farm_id: farmId, version: k.version, by_staff: isOperator(req) } });
  }
  ok(res, { state: 'not_given', changed: out.length > 0 });
}

// Every route, for the tests. The feature adds them only with FARM_RF2=1.
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/consent', capability: CAP, reading: true, needs: 'view', handler: show },
  { method: 'POST', path: '/farm/farms/:farmId/consent', capability: CAP, needs: 'owner', handler: give },
  // No capability on purpose: withdrawing must work whatever the switch says (see above).
  { method: 'DELETE', path: '/farm/farms/:farmId/consent', needs: 'owner', handler: revoke },
];

export default { name: CAP, routes: rf2On() ? routes : [] };
