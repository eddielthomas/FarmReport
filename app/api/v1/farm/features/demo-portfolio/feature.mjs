// =============================================================================
// demo-portfolio: the staff "Switch demo plan" menu's list of demo accounts.
// -----------------------------------------------------------------------------
//   GET /farm/demo/accounts   Report.Farm staff only: the seven demo accounts, one per
//                             plan, that scripts/demo/load-portfolio.mjs made.
//
// The route exists only while the demo switch is on (DEMO_PORTFOLIO=1 on a development
// server, platform/demo-portfolio.mjs). Off, the feature adds nothing and the address
// answers 404, so the menu never shows. Staff move into an account with the existing
// staff account switch (TenantSwitcher); this only says which accounts are the demo ones.
// Notes: docs/core/demo-portfolio.md.
// =============================================================================

import { ok, q } from '../../kit.mjs';
import { demoPortfolioOn, SCENARIO_ORDER, SCENARIOS } from '../../../platform/demo-portfolio.mjs';

async function accounts(req, res) {
  // Switch off (or not development): an empty list, so staff pages ask without an error.
  if (!demoPortfolioOn(process.env)) return ok(res, []);
  const { rows } = await q(
    `SELECT d.scenario, t.id, t.slug, t.display_name
       FROM platform.demo_account d JOIN iam.tenant t ON t.id = d.tenant_id
      WHERE t.deleted_at IS NULL AND t.status = 'active'`);
  rows.sort((a, b) => SCENARIO_ORDER.indexOf(a.scenario) - SCENARIO_ORDER.indexOf(b.scenario));
  ok(res, rows.map((r) => ({ scenario: r.scenario, plan: SCENARIOS[r.scenario]?.name ?? r.scenario, id: r.id, slug: r.slug, display_name: r.display_name })));
}

/** Staff only. With the demo switch off it answers an empty list, so the menu draws nothing
 *  and staff pages log no error. */
export const routesFor = () => [{ method: 'GET', path: '/farm/demo/accounts', needs: 'operator', reading: true, handler: accounts }];

export default { name: 'demo-portfolio', routes: routesFor() };
