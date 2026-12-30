// =============================================================================
// /api/v1/farm/portfolio — buyer supply-chain rollups (Wave-2 Lane 2, docs/06 D2).
// -----------------------------------------------------------------------------
//   GET /farm/portfolio/rollup     v_buyer_rollup for the caller's tenant (buyer)
//   GET /farm/portfolio/suppliers  v_supplier_rollup rows (+ region name)
//   GET /farm/portfolio/regions    v_region_rollup rows
//
// The rollup VIEWS aggregate supplier → region → buyer over the risk_score /
// yield_at_risk store. That store is empty until the rollup worker computes from
// real observations, so risk and revenue figures come back as NULL: the supplier
// and region *structure* (seeded chain) is real, the risk numbers are honestly
// absent until P2/P3.5.
//
// revenue_at_risk_usd: the views add up every stored row with COALESCE(…, 0), so they say
// 0 for "nothing calculated", count a farm with no figure as 0 inside a total, and add
// up every month ever stored. They are not used for it. Here each farm's figure is its
// latest bucket (summed across crops on that date), and a buyer, supplier or region gets
// a figure only when EVERY farm it counts has one; otherwise null. A real, calculated 0
// stays 0. revenue_farms_known says how many of its farms have a figure, so a screen can
// say "1 of 2 farms calculated" when the total is withheld.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { ok, send } from '../http.mjs';
import { farmGate } from './gate.mjs';
import { accountView, scopeOf } from './supplier-scope.mjs';

// One row per farm counted by the views (a farm with a supplier), with its latest revenue
// at risk, or null when none has been calculated. $1 is the tenant.
const FARM_REVENUE = `farm_rev AS (
  SELECT fp.id AS farm_id, fp.supplier_id, s.sourcing_region_id, l.usd
    FROM farm.farm_profile fp
    JOIN farm.supplier s ON s.id = fp.supplier_id
    LEFT JOIN LATERAL (
      SELECT sum(y.revenue_at_risk_usd) AS usd
        FROM farm.yield_at_risk y
       WHERE y.tenant_id = $1 AND y.subject_type = 'farm' AND y.subject_id = fp.id
         AND y.bucket_date = (SELECT max(y2.bucket_date) FROM farm.yield_at_risk y2
                               WHERE y2.tenant_id = $1 AND y2.subject_type = 'farm' AND y2.subject_id = fp.id)
    ) l ON true
   WHERE fp.tenant_id = $1)`;

// The total only when every farm behind it has a figure; never a partial sum as the whole.
const REVENUE_COLS = (a) => `CASE WHEN ${a}.n > 0 AND ${a}.known = ${a}.n THEN ${a}.usd END AS revenue_at_risk_usd,
              COALESCE(${a}.known, 0) AS revenue_farms_known`;
const REVENUE_AGG = 'count(*) AS n, count(usd) AS known, sum(usd) AS usd';

// A person limited to one supplier: their part would read as the buyer's whole.
function wholeAccountOnly(req, res, view) {
  if (accountView(view, scopeOf(req)) !== 'refuse') return false;
  send(res, 403, { success: false, error: 'whole_account_only' });
  return true;
}

// GET /farm/portfolio/rollup — one buyer row for the current tenant.
export async function rollup(req, res) {
  if (!farmGate(req, res, 'farm.portfolio.view', 'farm:view')) return;
  if (wholeAccountOnly(req, res, 'portfolio.rollup')) return;
  const row = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `WITH ${FARM_REVENUE},
            rev AS (SELECT ${REVENUE_AGG} FROM farm_rev)
       SELECT b.tenant_id, b.buyer_slug, b.buyer_name,
              b.supplier_count, b.region_count, b.farm_count,
              b.avg_risk_score, b.max_risk_score,
              ${REVENUE_COLS('rev')}
         FROM farm.v_buyer_rollup b CROSS JOIN rev
        WHERE b.tenant_id = $1`, [req.tenant.id]);
    return r.rows[0] ?? null;
  });
  // A brand-new buyer with no suppliers still gets an honest zeroed rollup.
  ok(res, row ?? {
    tenant_id: req.tenant.id, buyer_slug: req.tenant.slug ?? null, buyer_name: null,
    supplier_count: 0, region_count: 0, farm_count: 0,
    avg_risk_score: null, max_risk_score: null, revenue_at_risk_usd: null, revenue_farms_known: 0,
  });
}

// GET /farm/portfolio/suppliers — supplier rollup rows + owning region name. A person
// limited to one supplier gets that supplier's row only (row security does it).
export async function suppliers(req, res) {
  if (!farmGate(req, res, 'farm.portfolio.view', 'farm:view')) return;
  const rows = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `WITH ${FARM_REVENUE},
            rev AS (SELECT supplier_id, ${REVENUE_AGG} FROM farm_rev GROUP BY supplier_id)
       SELECT sr.supplier_id, sr.supplier_name, sr.sourcing_region_id,
              rg.name AS region_name,
              sr.farm_count, sr.avg_risk_score, sr.max_risk_score,
              ${REVENUE_COLS('rev')}
         FROM farm.v_supplier_rollup sr
         LEFT JOIN farm.sourcing_region rg ON rg.id = sr.sourcing_region_id
         LEFT JOIN rev ON rev.supplier_id = sr.supplier_id
        WHERE sr.tenant_id = $1
        ORDER BY sr.max_risk_score DESC NULLS LAST, sr.supplier_name`, [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}

// GET /farm/portfolio/regions — region rollup rows.
export async function regions(req, res) {
  if (!farmGate(req, res, 'farm.portfolio.view', 'farm:view')) return;
  if (wholeAccountOnly(req, res, 'portfolio.regions')) return;
  const rows = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `WITH ${FARM_REVENUE},
            rev AS (SELECT sourcing_region_id, ${REVENUE_AGG} FROM farm_rev GROUP BY sourcing_region_id)
       SELECT rr.sourcing_region_id, rr.region_name,
              rr.supplier_count, rr.farm_count,
              rr.avg_risk_score, rr.max_risk_score,
              ${REVENUE_COLS('rev')}
         FROM farm.v_region_rollup rr
         LEFT JOIN rev ON rev.sourcing_region_id = rr.sourcing_region_id
        WHERE rr.tenant_id = $1
        ORDER BY rr.max_risk_score DESC NULLS LAST, rr.region_name`, [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
}
