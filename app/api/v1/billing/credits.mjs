// =============================================================================
// billing/credits.mjs: paying for work in credits.
// -----------------------------------------------------------------------------
//   hold()     before work starts: set credits aside, or refuse
//   settle()   when it ends: keep what it used, return the rest (0 when it failed)
//   GET /billing/credits   balance and recent use
//
// Credits come in lots with an expiry date, and the one expiring soonest goes first
// (among packs, which all last 12 months, that is the oldest first). An expired lot
// no longer counts: it cannot be held, it is not in the balance, and credits a hold
// gives back to it after it expired stay expired.
// Every movement is a billing.credit_entry row, so a lot's `remaining` always equals
// the sum of its entries.
//
// While a customer's plan is a DRAFT nothing is charged: a hold is recorded with
// charged = false, which shows what the work would have cost.
// =============================================================================

import { acrossAccount, q, withTenantConn } from '../db/pool.mjs';
import { scopeOf } from '../farm/supplier-scope.mjs';
import { ok } from '../http.mjs';
import { planFor } from '../platform/catalogue.mjs';
import { PACK_VALID_MONTHS } from './pricing.mjs';

const lock = (c, tenantId) =>
  c.query(`SELECT pg_advisory_xact_lock(hashtextextended('credits:' || $1, 0))`, [tenantId]);

const band = (bands, acres) => (bands.find((b) => acres <= b.up_to) ?? bands.at(-1))?.credits ?? 0;

// The credits that come with the plan, added the first time they are needed in each
// period. Monthly credits last until the end of the following month.
// Plan credits follow the whole account's farms, also when someone limited to one supplier
// is the first to ask this month.
const ensurePlanCredits = (c, tenantId, plan) => acrossAccount(c, () => grantPlanCredits(c, tenantId, plan));
async function grantPlanCredits(c, tenantId, plan) {
  const k = plan.credits ?? {};
  const month = new Date().toISOString().slice(0, 7);
  const grant = (ref, credits, expires) => credits > 0 && c.query(
    `WITH lot AS (
       INSERT INTO billing.credit_lot (tenant_id, source, ref, credits, remaining, expires_at)
       VALUES ($1, 'plan', $2, $3, $3, ${expires}) ON CONFLICT (tenant_id, ref) DO NOTHING RETURNING id, tenant_id, credits)
     INSERT INTO billing.credit_entry (tenant_id, lot_id, kind, delta) SELECT tenant_id, id, 'grant', credits FROM lot`,
    [tenantId, ref, Math.round(credits)]);
  const endOfNextMonth = `date_trunc('month', now()) + interval '2 months'`;

  if (k.once) return grant(`plan:once:${plan.plan_key}`, k.once, `now() + interval '30 days'`);
  if (k.per_supplier_farm_year) {
    // One lot per supplier farm and year, so a farm added in June brings its own.
    await c.query(
      `WITH lot AS (
         INSERT INTO billing.credit_lot (tenant_id, source, ref, credits, remaining, expires_at)
         SELECT $1, 'plan', 'plan:' || $2 || ':' || id, $3, $3, date_trunc('year', now()) + interval '13 months'
           FROM farm.farm_profile WHERE tenant_id = $1 AND supplier_id IS NOT NULL AND archived_at IS NULL
         ON CONFLICT (tenant_id, ref) DO NOTHING RETURNING id, tenant_id, credits)
       INSERT INTO billing.credit_entry (tenant_id, lot_id, kind, delta) SELECT tenant_id, id, 'grant', credits FROM lot`,
      [tenantId, month.slice(0, 4), k.per_supplier_farm_year]);
    return;
  }
  const { rows: [{ acres }] } = await c.query(
    `SELECT (COALESCE(sum(total_area_ha), 0) * 2.4710538)::float8 AS acres FROM farm.farm_profile WHERE tenant_id = $1 AND archived_at IS NULL`, [tenantId]);
  const monthly = k.per_month ?? (k.per_month_by_acres ? band(k.per_month_by_acres, acres)
    : k.per_acre_year ? Math.max(k.month_minimum ?? 0, (acres * k.per_acre_year) / 12) : 0);
  return grant(`plan:${month}`, monthly, endOfNextMonth);
}

const openLots = async (c, tenantId) => (await c.query(
  `SELECT id, remaining FROM billing.credit_lot
    WHERE tenant_id = $1 AND remaining > 0 AND expires_at > now() ORDER BY expires_at, created_at FOR UPDATE`, [tenantId])).rows;

// A paid credit pack (billing/packs.mjs, from the Stripe webhook): one lot, once per
// `ref` (the checkout session), expiring 12 months after `boughtAt` (unix seconds).
// Runs on the platform connection: the webhook has no customer session.
// → true when granted now, false when it had been granted already.
export async function grantPack(tenantId, { ref, credits, boughtAt }) {
  const { rows } = await q(
    `WITH lot AS (
       INSERT INTO billing.credit_lot (tenant_id, source, ref, credits, remaining, expires_at, created_at)
       VALUES ($1, 'pack', $2, $3, $3, COALESCE(to_timestamp($4::float8), now()) + make_interval(months => $5), COALESCE(to_timestamp($4::float8), now()))
       ON CONFLICT (tenant_id, ref) DO NOTHING RETURNING id, tenant_id, credits)
     INSERT INTO billing.credit_entry (tenant_id, lot_id, kind, delta) SELECT tenant_id, id, 'grant', credits FROM lot
     RETURNING lot_id`,
    [tenantId, ref, Math.round(credits), boughtAt, PACK_VALID_MONTHS]);
  return rows.length > 0;
}

// Set credits aside. `ref` names the work and can be held once.
//   max  the most it could cost; min  refuse if fewer than this are left
// → { id, held, charged } or { refused: true, available }
export async function hold(req, { capability, farmId = null, ref, min, max }) {
  const t = req.tenant.id;
  return withTenantConn(req, async (c) => {
    await lock(c, t);
    const plan = await planFor(c, t);
    const charged = plan?.status === 'approved' || plan?.status === 'superseded';
    let take = 0; let lots = [];
    if (charged) {
      await ensurePlanCredits(c, t, plan);
      lots = await openLots(c, t);
      const available = lots.reduce((a, l) => a + l.remaining, 0);
      if (available < min) return { refused: true, available };
      take = Math.min(max, available);
    }
    const { rows: [h] } = await c.query(
      `INSERT INTO billing.credit_hold (tenant_id, capability_id, farm_id, ref, charged, held)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [t, capability, farmId, ref, charged, take]);
    for (const lot of lots) {
      if (take === 0) break;
      const n = Math.min(take, lot.remaining);
      await c.query('UPDATE billing.credit_lot SET remaining = remaining - $2 WHERE id = $1 AND tenant_id = $3', [lot.id, n, t]);
      await c.query(`INSERT INTO billing.credit_entry (tenant_id, lot_id, hold_id, kind, delta) VALUES ($1, $2, $3, 'hold', $4)`, [t, lot.id, h.id, -n]);
      take -= n;
    }
    return { id: h.id, charged };
  });
}

// Finish a hold. Safe to call twice: the second call does nothing. If the work came to
// more than was held, the customer pays only what was held.
export async function settle(req, holdId, used) {
  const t = req.tenant.id;
  return withTenantConn(req, async (c) => {
    await lock(c, t);
    const { rows: [h] } = await c.query(
      `UPDATE billing.credit_hold SET status = 'settled', settled_at = now(),
              used = CASE WHEN charged THEN LEAST($3::int, held) ELSE $3::int END
        WHERE id = $1 AND tenant_id = $2 AND status = 'held' RETURNING held, used, charged`, [holdId, t, Math.max(0, Math.round(used))]);
    if (!h) return null;
    let back = h.charged ? h.held - h.used : 0;
    // Give back the longest-lived credits first; the ones used were those about to expire.
    const { rows: parts } = await c.query(
      `SELECT e.lot_id, -e.delta AS n FROM billing.credit_entry e JOIN billing.credit_lot l ON l.id = e.lot_id
        WHERE e.hold_id = $1 AND e.tenant_id = $2 AND e.kind = 'hold' ORDER BY l.expires_at DESC, e.id DESC`, [holdId, t]);
    for (const p of parts) {
      if (back === 0) break;
      const n = Math.min(back, p.n);
      await c.query('UPDATE billing.credit_lot SET remaining = remaining + $2 WHERE id = $1 AND tenant_id = $3', [p.lot_id, n, t]);
      await c.query(`INSERT INTO billing.credit_entry (tenant_id, lot_id, hold_id, kind, delta) VALUES ($1, $2, $3, 'return', $4)`, [t, p.lot_id, holdId, n]);
      back -= n;
    }
    return { used: h.used, charged: h.charged };
  });
}

// Work whose process died never settles. Nothing runs for six hours, so give it back.
export async function returnAbandoned() {
  const { rows } = await q(
    `SELECT id, tenant_id FROM billing.credit_hold WHERE status = 'held' AND created_at < now() - interval '6 hours' LIMIT 200`);
  for (const h of rows) await settle({ tenant: { id: h.tenant_id } }, h.id, 0);
  return rows.length;
}

// GET /billing/credits
export async function balance(req, res) {
  const t = req.tenant.id;
  ok(res, await withTenantConn(req, async (c) => {
    await lock(c, t);
    const plan = await planFor(c, t);
    const charging = plan?.status === 'approved' || plan?.status === 'superseded';
    if (charging) await ensurePlanCredits(c, t, plan);
    const lots = await c.query(
      `SELECT source, credits, remaining, created_at, expires_at FROM billing.credit_lot
        WHERE tenant_id = $1 AND remaining > 0 AND expires_at > now() ORDER BY expires_at, created_at`, [t]);
    const recent = await c.query(
      `SELECT h.created_at AS at, k.name, f.name AS farm, h.used, h.charged, h.status
         FROM billing.credit_hold h JOIN platform.capability k ON k.id = h.capability_id
         LEFT JOIN farm.farm_profile f ON f.id = h.farm_id AND f.tenant_id = h.tenant_id
        WHERE h.tenant_id = $1 AND ($2::boolean OR h.farm_id IS NULL OR f.id IS NOT NULL)   -- one supplier's: not the others' farms
        ORDER BY h.created_at DESC LIMIT 50`, [t, !scopeOf(req)]);
    return { charging, available: lots.rows.reduce((a, l) => a + l.remaining, 0), lots: lots.rows, recent: recent.rows };
  }));
}
