// Where the demo portfolio loader may write, as one pure rule (unit tested in
// tests/unit/demo-portfolio.test.mjs). Notes: docs/core/demo-portfolio.md.
//
//   - the demo switch is on: DEMO_PORTFOLIO=1 and NODE_ENV=development;
//   - the database is named on the command line (--database), never taken from a default;
//   - it is a Report.Farm database on this computer (scripts/lib/safety.mjs), and here
//     FARM_SCRIPT_ALLOW_REMOTE_DB does not lift that: demo accounts never go to another
//     machine;
//   - "farm", the development database, only with --dev.
import { farmDbConfig } from '../lib/safety.mjs';
import { demoPortfolioOn } from '../../api/v1/platform/demo-portfolio.mjs';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * @param {Record<string,string|undefined>} env
 * @param {{ database?: string, dev?: boolean }} args
 * @returns the connection settings for the named database; throws `refusing: …` otherwise.
 */
export function demoTarget(env, { database, dev = false } = {}) {
  if (!demoPortfolioOn(env)) {
    throw new Error('refusing: the demo switch is off. Set DEMO_PORTFOLIO=1 with NODE_ENV=development (this computer only).');
  }
  if (typeof database !== 'string' || !database.trim()) {
    throw new Error('refusing: name the database to load into with --database <name> (for example farm_demo_test).');
  }
  const host = String(env.PGHOST ?? 'localhost').toLowerCase();
  if (!LOOPBACK.has(host)) throw new Error(`refusing: database host "${env.PGHOST}" is not this computer. The demo portfolio is loaded on this computer only.`);
  const { FARM_SCRIPT_ALLOW_REMOTE_DB, ...rest } = env;   // never lifted for demo data
  const cfg = farmDbConfig({ ...rest, PGDATABASE: database.trim() });
  if (cfg.database === 'farm' && !dev) {
    throw new Error('refusing: "farm" is the development database. Load the demo into its own database (for example farm_demo_test), or pass --dev to load it into "farm" on purpose.');
  }
  return cfg;
}
