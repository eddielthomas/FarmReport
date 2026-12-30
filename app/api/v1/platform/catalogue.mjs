// =============================================================================
// platform/catalogue.mjs: what a customer may use, and what they see.
// -----------------------------------------------------------------------------
//   access() / requireCapability()   the gate in front of every farm route
//   GET    /farm/catalogue                 everything, with this customer's status
//   POST   /farm/catalogue/:id/interest    "tell me when it's ready"
//   DELETE /farm/catalogue/:id/interest
//   GET    /catalogue/public               approved plans, and only what is switched on
//
// The decision itself is one SQL function, platform.access() (340, 620). If it cannot be
// asked, the answer is no. It also obeys the account's payment state (620,
// docs/core/pay-lifecycle.md): a read-only account (trial ended, or lapsed) may look at
// everything and do nothing new; a trial runs no scan, and uses nothing that calls an
// outside service (platform.capability.calls_outside, 625_card_gate.sql), until its card is
// checked: 402 card_check_required (docs/core/card-gate.md).
// =============================================================================

import { acrossAccount, q, withTenantConn } from '../db/pool.mjs';
import { ok, notFound, send } from '../http.mjs';
import { settledStatus } from './account-state.mjs';
import { readOnlyDetail, cardRequiredDetail } from './account-rules.mjs';
import { cardCheckConfigured } from '../billing/trial-card-rules.mjs';
import { mayPay } from '../billing/rules.mjs';

// The words a trial with no checked card is refused with: who may check it depends on the person.
const cardDetail = (req) => cardRequiredDetail(cardCheckConfigured(), { canStart: mayPay(req?.user, req?.tenant?.id) });

export const isOperator = (req) =>
  (req.user?.roles ?? []).includes('platform:admin') || !!req.user?.permissions?.has?.('platform.admin.all');

// → 'ok' | 'not_released' | 'paused' | 'retired' | 'not_in_plan' | 'read_only' | 'card_required'
//   | 'account_closed' | 'check_failed'
// `reading`: the work only reads what exists (it goes on while the feature is paused).
// `looking`: the request only shows something (a GET); a read-only account may look.
export async function access(req, capability, { farmId = null, reading = false, looking = false } = {}) {
  try {
    const { rows } = await q('SELECT platform.access($1, $2, $3, $4, $5, $6) AS r',
      [capability, req.tenant.id, farmId, isOperator(req), reading, looking]);
    return rows[0]?.r ?? 'check_failed';
  } catch (err) {
    console.error('[catalogue] access check failed:', capability, err?.message ?? err);
    return 'check_failed';
  }
}

// A GET only looks, unless the caller says otherwise.
export async function requireCapability(req, res, capability, opts = {}) {
  const reason = await access(req, capability, { ...opts, looking: opts.looking ?? req?.method === 'GET' });
  if (reason === 'ok') return true;
  if (reason === 'read_only') { await refuseReadOnly(req, res); return false; }
  if (reason === 'card_required') {
    send(res, 402, { success: false, error: 'card_check_required', feature: capability, reason, detail: cardDetail(req) });
    return false;
  }
  const status = reason === 'not_in_plan' ? 402 : reason === 'check_failed' ? 503 : 403;
  send(res, status, { success: false, error: reason === 'not_in_plan' ? 'feature_not_in_plan' : 'feature_not_available', feature: capability, reason });
  return false;
}

// 402 with plain words: what still works, and what to do.
export async function refuseReadOnly(req, res) {
  const s = await settledStatus(req.tenant.id).catch(() => null);
  send(res, 402, { success: false, error: 'account_read_only', state: s?.state ?? null, closes_at: s?.closes_at ?? null, detail: readOnlyDetail(s) });
}

// --- which capability each farm route belongs to ----------------------------------
// A farm route that is not listed here is refused, so a new one cannot be forgotten.
const UUID = '([0-9a-f-]{36})';
const ROUTES = [
  // [method or *, path, capability, reading?, looking?]. The first group, if any, is the farm id.
  // looking: may a read-only account (trial ended, lapsed) use it? Unset: only a GET may.
  // false: the route does new work even on a GET (it asks an outside service), so it is refused.
  ['*', `^/farm/catalogue(/[^/]+/interest)?$`, null],
  ['GET', `^/farm/farms/${UUID}/crop-health$`, 'crop-health', true],
  ['POST', `^/farm/farms/${UUID}/crop-health/refresh$`, 'crop-health'],
  ['*', `^/farm/farms(?:/archived|/${UUID}(?:/parcels|/zones|/restore)?)?$`, 'farm-setup'],
  ['GET', `^/farm/observations$`, 'crop-health', true],
  ['GET', `^/farm/farms/${UUID}/zone-rules$`, 'zone-rules', true],
  ['PUT', `^/farm/farms/${UUID}/zone-rules/[0-9a-f-]{36}$`, 'zone-rules'],
  ['*', `^/farm/alerts(?:/[0-9a-f-]{36}/(?:ack|resolve))?$`, null],   // the handler checks: two features make alerts
  ['*', `^/farm/alert-emails$`, null],
  ['GET', `^/farm/farms/${UUID}/weather$`, 'weather-alerts'],
  ['PUT', `^/farm/farms/${UUID}/weather-rules$`, 'weather-alerts'],
  ['GET', `^/farm/farms/${UUID}/land$`, 'land-profile'],
  ['GET', `^/farm/portfolio/(?:rollup|suppliers|regions)$`, 'buyer-portfolio'],
  ['GET', `^/farm/reports(?:/[0-9a-f-]{36}|/schedules)?$`, 'reports', true],
  ['*', `^/farm/reports/[0-9a-f-]{36}/share$`, 'reports', true],
  ['DELETE', `^/farm/reports/share/[0-9a-f-]{36}$`, 'reports', true],     // so is closing a link
  ['DELETE', `^/farm/reports/schedule/[0-9a-f-]{36}$`, 'reports', true],   // stopping is always allowed
  ['POST', `^/farm/reports/(?:generate|schedule)$`, 'reports'],            // the handler also checks the report itself
  ['*', `^/farm/gw/(?:parcel|parcel-by-address|aoi/from-geom|vision/(?:segment|segment/refine|delineate))$`, 'auto-trace', false, false],
  ['GET', `^/farm/geo/(?:search|reverse)$`, 'auto-trace', false, false],   // address lookup (farm/geocoder.mjs)
  ['*', `^/farm/gw/(?:twins/[^/]+|signals-by-bbox|surface/menu|scan|jobs/[^/]+(?:/events)?)$`, 'gateway-scan', false, false],
].map(([method, re, capability, reading = false, looking]) => ({ method, re: new RegExp(re, 'i'), capability, reading, looking }));

export function routeCapability(method, path) {
  for (const r of ROUTES) {
    if (r.method !== '*' && r.method !== method) continue;
    const m = path.match(r.re);
    if (m) return { capability: r.capability, reading: r.reading, looking: r.looking, farmId: r.capability ? (m[1] ?? null) : null };
  }
  return null;
}

// Runs once, before any /farm handler. Returns false when it has already answered.
export async function gateFarmRoute(req, res, method, path) {
  const r = routeCapability(method, path);
  if (!r) { notFound(res); return false; }
  if (r.capability === null) return true;
  return requireCapability(req, res, r.capability, { farmId: r.farmId, reading: r.reading, looking: r.looking });
}

// --- plan limits ---------------------------------------------------------------
export async function planFor(client, tenantId) {
  const { rows } = await client.query(
    `SELECT p.* FROM platform.plan_version p WHERE p.id = platform.plan_for($1)`, [tenantId]);
  return rows[0] ?? null;
}

// Called inside the transaction that adds a farm or zone, AFTER the insert, so what it
// counts is what would be saved. Returns null or { limit, allowed } to refuse with.
export async function overLimit(client, req) {
  if (isOperator(req)) return null;
  // Two requests at once would each see room for one more.
  await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('limits:' || $1, 0))`, [req.tenant.id]);
  const plan = await planFor(client, req.tenant.id);
  if (!plan) return { limit: 'plan', allowed: 0 };
  // Limits are the whole account's, also when the person sees only one supplier's farms.
  // Archived farms (693) do not count: their row policy hides them and their zones, and the
  // farm counts say so as well.
  const { rows: [n] } = await acrossAccount(client, () => client.query(
    `SELECT (SELECT count(*)::int FROM farm.farm_profile WHERE tenant_id = $1 AND archived_at IS NULL) AS farms,
            (SELECT COALESCE(sum(total_area_ha), 0) * 2.4710538 FROM farm.farm_profile WHERE tenant_id = $1 AND archived_at IS NULL)::float8 AS farm_acres,
            (SELECT count(*)::int FROM farm.zone WHERE tenant_id = $1) AS zones,
            (SELECT COALESCE(sum(ST_Area(geom)), 0) / 4046.8564 FROM farm.zone WHERE tenant_id = $1)::float8 AS zone_acres`,
    [req.tenant.id]));
  const L = plan.limits ?? {};
  const slack = 1.02; // outlines are drawn by hand; do not refuse 25.1 acres
  for (const [limit, used] of [['farms', n.farms], ['zones', n.zones], ['farm_acres', n.farm_acres / slack],
    ['zone_acres', n.zone_acres / slack]]) {
    if (L[limit] != null && used > L[limit]) return { limit, allowed: L[limit] };
  }
  // Measuring more land than the plan covers is the same overrun by another door.
  if (L.farm_acres != null && n.zone_acres / slack > L.farm_acres) return { limit: 'farm_acres', allowed: L.farm_acres };
  // One free trial per piece of land: refuses land another trial measured, claims the rest (350).
  if (plan.plan_key === 'trial') {
    // One card, one trial (decision 2): no zone is drawn until the card is checked. Asked on
    // the platform connection: the check reads records customer connections cannot.
    if (n.zones > 0) {
      const { rows: [card] } = await q('SELECT platform.trial_card_checked($1) AS ok', [req.tenant.id]);
      if (!card?.ok) return { limit: 'card_check', allowed: 0 };
    }
    const { rows: [taken] } = await client.query('SELECT kind, id, name, share FROM platform.trial_land_check($1)', [req.tenant.id]);
    if (taken) return { limit: 'trial_land', allowed: 0, zone: taken.name };
  }
  return null;
}

const TRIAL_LAND = 'This land has already had a free trial in the last year. Choose a paid plan to watch it, or tell us if you think this is a mistake.';
// `req` gives the refusal words for a missing card check (who may check it); without it, an owner's.
export const refuseLimit = (res, over, req = null) => over.limit === 'trial_land'
  ? send(res, 402, { success: false, error: 'trial_land_taken', limit: over.limit, allowed: 0, detail: TRIAL_LAND })
  : over.limit === 'card_check'
    ? send(res, 402, { success: false, error: 'card_check_required', limit: over.limit, allowed: 0, detail: req ? cardDetail(req) : cardRequiredDetail(cardCheckConfigured()) })
    : send(res, 402, { success: false, error: 'plan_limit_reached', limit: over.limit, allowed: over.allowed });

// --- what the customer sees -------------------------------------------------------
// read_only: the account may look, not use (trial ended, or lapsed).
// card_required: a trial with no checked card, on a capability that calls an outside service
// (calls_outside, 625): every request would answer 402, so screens are told, with `detail`
// saying what to do, instead of opening a panel that can only fail (docs/core/card-gate.md).
// An unmarked scan stays 'available': its history may be looked at, and only running it asks
// for the card (the run answers 402 card_check_required, which the screens explain).
const STATUS = { ok: 'available', paused: 'paused', not_in_plan: 'upgrade', not_released: 'coming_soon', check_failed: 'unavailable',
  read_only: 'read_only', card_required: 'available', account_closed: 'unavailable' };
export const statusOf = (reason, callsOutside) =>
  (reason === 'card_required' && callsOutside ? 'card_required' : STATUS[reason] ?? 'unavailable');

export async function list(req, res) {
  const { rows } = await q(
    `SELECT c.id, c.kind, c.name, c.summary, platform.credits_for(c.id, $1) AS credits, c.unit, c.state, c.calls_outside,
            (c.credits > 0 AND platform.credits_for(c.id, $1) = 0) AS included,
            CASE WHEN c.state IN ('on','testing','paused') THEN c.limits_text ELSE '' END AS limits,
            CASE WHEN a.r = 'read_only' THEN COALESCE(NULLIF(platform.access(c.id, $1, NULL, $2, false, true), 'ok'), 'read_only')
                 ELSE a.r END AS reason,
            EXISTS (SELECT 1 FROM platform.capability_interest i
                     WHERE i.capability_id = c.id AND i.tenant_id = $1 AND i.user_id = $3) AS interested,
            (SELECT min(p.name) FROM (
               SELECT v.name, v.sort FROM platform.plan_capability pc JOIN platform.plan_version v ON v.id = pc.plan_version_id
                WHERE pc.capability_id = c.id AND v.status IN ('approved','draft') AND v.plan_key <> 'trial'
                ORDER BY v.sort LIMIT 1) p) AS from_plan
       FROM platform.capability c
      CROSS JOIN LATERAL (SELECT platform.access(c.id, $1, NULL, $2, false) AS r) a
      WHERE c.visible AND c.state <> 'retired'
      ORDER BY c.kind, c.sort`, [req.tenant.id, isOperator(req), req.user?.sub ?? null]);
  const card = rows.some((r) => statusOf(r.reason, r.calls_outside) === 'card_required') ? cardDetail(req) : null;
  ok(res, rows.map(({ reason, state, calls_outside: callsOutside, ...c }) => {
    const status = statusOf(reason, callsOutside);
    return {
      ...c,
      status,
      testing: reason === 'ok' && state === 'testing',
      from_plan: reason === 'not_in_plan' ? c.from_plan : null,
      detail: status === 'card_required' ? card : null,   // what to do about it, in plain words
    };
  }));
}

export async function setInterest(req, res, id, wanted) {
  const found = await withTenantConn(req, async (c) => {
    const cap = await c.query(`SELECT 1 FROM platform.capability WHERE id = $1 AND visible AND state <> 'retired'`, [id]);
    if (!cap.rows.length) return false;
    await c.query(wanted
      ? `INSERT INTO platform.capability_interest (capability_id, tenant_id, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`
      : `DELETE FROM platform.capability_interest WHERE capability_id = $1 AND tenant_id = $2 AND user_id = $3`,
    [id, req.tenant.id, req.user.sub]);
    return true;
  });
  if (!found) return notFound(res);
  ok(res, { id, interested: wanted });
}

// The plan and what works in it, for the signed-in customer.
export async function entitlements(req, res) {
  const plan = await withTenantConn(req, (c) => planFor(c, req.tenant.id));
  const { rows } = await q(
    `SELECT id FROM platform.capability WHERE platform.access(id, $1, NULL, $2, false) = 'ok' ORDER BY sort`,
    [req.tenant.id, isOperator(req)]);
  ok(res, { plan_key: plan?.plan_key ?? null, plan_label: plan?.name ?? 'No plan', features: rows.map((r) => r.id) });
}

// Plans as shown to buyers: approved ones only, listing only what is switched on. `note` is
// the plan's own words about an item (platform.plan_capability.note), e.g. 'Needs a credit
// pack' (693), or null.
export async function sellablePlans({ includeDrafts = false } = {}) {
  const { rows } = await q(
    `SELECT p.plan_key AS key, p.name, p.audience, p.status, p.price, p.limits, p.credits,
            COALESCE((SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'note', NULLIF(pc.note, '')) ORDER BY c.sort)
                        FROM platform.plan_capability pc JOIN platform.capability c ON c.id = pc.capability_id
                       WHERE pc.plan_version_id = p.id AND c.state = 'on' AND c.visible AND c.kind <> 'scan'), '[]') AS includes
       FROM platform.plan_version p
      WHERE p.status = 'approved' OR ($1 AND p.status = 'draft'
            AND NOT EXISTS (SELECT 1 FROM platform.plan_version a WHERE a.plan_key = p.plan_key AND a.status = 'approved'))
      ORDER BY p.sort`, [includeDrafts]);
  return rows;
}

export async function publicCatalogue(_req, res) {
  ok(res, { plans: await sellablePlans() });
}
