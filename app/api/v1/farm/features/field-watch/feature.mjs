// =============================================================================
// field-watch: the newest qualified greenness reading of every zone, and its history.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/field-watch                    every zone: newest clear reading, recent history
//   GET /farm/farms/:farmId/field-watch/zones/:zoneId      one zone: its whole history the plan shows (?limit=1..500)
//
// Read only: nothing is stored. Readings come from the kit's cropHealthByZone, which
// checks them and keeps to the plan's history limit. Public satellite data already in
// crop health, so no farm consent is asked (contract, docs/features/rf2-contract.md).
// The crop stage is shown only where the grower stored one (irrigation planning).
// Part of RF2: every route answers 404 unless FARM_RF2=1.
// =============================================================================

import { withTenantConn, q, ok, badReq, notFound, farmOf, zonesOf, cropHealthByZone, historyFrom } from '../../kit.mjs';
import { rf2On, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { watchZone, zoneAnswer, LONG_GAP_DAYS, STALE_DAYS, MAX_HISTORY, LIST_HISTORY } from './rules.mjs';

const CAP = 'field-watch';
const STAGES = new Set(['initial', 'development', 'mid', 'late']);

// The query string, refusing anything we do not understand. → { params } or { error }
function query(req, allowed) {
  const sp = new URL(req.url, 'http://x').searchParams;
  for (const k of sp.keys()) if (!allowed.includes(k)) return { error: 'unknown_parameter' };
  for (const k of allowed) if (sp.getAll(k).length > 1) return { error: `invalid_${k}` };
  return { params: Object.fromEntries(allowed.filter((k) => sp.has(k)).map((k) => [k, sp.get(k)])) };
}

// A farm loaded as a public reference (640) is shown only to demonstration accounts.
async function originOf(c, farmId, tenantId) {
  const { rows } = await c.query('SELECT 1 FROM farm.public_reference WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return rows.length ? 'public_reference' : 'observed';
}

// The crop stage the grower chose in irrigation planning, if that table exists. → Map(zoneId → { stage, set_at })
async function stagesOf(c, farmId, tenantId) {
  const { rows: [t] } = await c.query(`SELECT to_regclass('farm.irrigation_zone') IS NOT NULL AS present`);
  if (!t?.present) return new Map();
  const { rows } = await c.query(
    'SELECT zone_id, stage, updated_at FROM farm.irrigation_zone WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return new Map(rows.filter((r) => STAGES.has(r.stage)).map((r) => [r.zone_id, { stage: r.stage, set_at: r.updated_at.toISOString() }]));
}

// Whether this account may see rows of this origin. Observed rows: always. Anything else
// only in a demonstration account (visibleOrigins). The tenant role may not read
// platform.demo_account, so that one question goes through the pool, with the tenant id
// from the signed-in request only (reported to the platform: a GRANT would let it run in
// the tenant connection like everything else).
const mayShow = async (origin, tenantId, c = null) => origin === 'observed'
  || (await visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId)).includes(origin);

const HIDDEN = { note: 'This is a public reference farm. It is shown in demonstration accounts only.' };

async function load(c, req, farmId, zoneId = null, limit = MAX_HISTORY) {
  const tenantId = req.tenant.id;
  if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
  const zones = await zonesOf(c, farmId, tenantId);
  if (zoneId && !zones.some((z) => z.id === zoneId)) return null;
  const origin = await originOf(c, farmId, tenantId);
  const shown = await mayShow(origin, tenantId, c);
  const byZone = shown ? new Map((await cropHealthByZone(c, { tenantId, farmId })).map((z) => [z.zone_id, z.readings])) : new Map();
  const stages = await stagesOf(c, farmId, tenantId);
  const now = new Date().toISOString();
  const list = zones.filter((z) => !zoneId || z.id === zoneId).map((z) => {
    const stage = stages.get(z.id) ?? null;
    if (!shown) return { zone_id: z.id, name: z.name, type: z.type, stage, result: unavailable('simulated_only', HIDDEN), history: [], more: false };
    const w = watchZone(byZone.get(z.id) ?? [], { limit: zoneId ? limit : LIST_HISTORY });
    return {
      zone_id: z.id, name: z.name, type: z.type, stage,
      result: zoneAnswer(w, { now, stage }),
      latest: w.latest, count: w.count, first: w.first, history: w.history, more: w.more,
      set_aside: w.set_aside, longest_gap_days: w.longest_gap_days, long_gaps: w.long_gaps,
    };
  });
  return {
    origin, history_from: await historyFrom(c, tenantId),
    rules: { long_gap_days: LONG_GAP_DAYS, stale_days: STALE_DAYS, provisional: true },
    zones: list,
  };
}

async function farmList(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const asked = query(req, []);
  if (asked.error) return badReq(res, asked.error);
  const out = await withTenantConn(req, (c) => load(c, req, farmId));
  if (!out) return notFound(res);
  ok(res, out);
}

async function zoneHistory(req, res, { farmId, zoneId }) {
  if (!rf2On()) return notFound(res);
  const asked = query(req, ['limit']);
  if (asked.error) return badReq(res, asked.error);
  let limit = MAX_HISTORY;
  if (asked.params.limit !== undefined) {
    if (!/^[0-9]{1,4}$/.test(asked.params.limit)) return badReq(res, 'invalid_limit');
    limit = Number(asked.params.limit);
    if (limit < 1 || limit > MAX_HISTORY) return badReq(res, 'invalid_limit');
  }
  const out = await withTenantConn(req, (c) => load(c, req, farmId, String(zoneId).toLowerCase(), limit));
  if (!out) return notFound(res);
  const { zones: [zone], ...rest } = out;
  ok(res, { ...rest, zone });
}

// The routes, also when FARM_RF2 is off (tests call the handlers to see them answer 404).
export const routes = [
  { method: 'GET', path: '/farm/farms/:farmId/field-watch', capability: CAP, reading: true, needs: 'view', handler: farmList },
  { method: 'GET', path: '/farm/farms/:farmId/field-watch/zones/:zoneId', capability: CAP, reading: true, needs: 'view', handler: zoneHistory },
];

// With FARM_RF2 off no route is added at all, so the platform answers 404 before any
// capability check; each handler also answers 404 when the flag is off.
export default { name: CAP, routes: rf2On() ? routes : [] };
