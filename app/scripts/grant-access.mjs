#!/usr/bin/env node
// Gives the first person access to a customer's account, before anyone there can invite.
// After that, owners invite people on the Team page.
//
//   node --env-file=.env.local scripts/grant-access.mjs --customer demo-buyer --email a@b.com --name "Ann Bee" --role owner
//   ... --role platform-admin       Report.Farm's own staff: sees every customer
//
// They are emailed a link to choose a password unless they already have one.
//
// It writes accounts and sends email, so it runs only against a Report.Farm database on
// this machine. On the production server, set FARM_SCRIPT_ALLOW_REMOTE_DB=1 if the
// database is not on localhost (docs/core/scripts-safety.md).
import { parseArgs } from 'node:util';
import { farmDbConfig, orExit } from './lib/safety.mjs';

orExit('grant-access', () => farmDbConfig());
const { pool, q } = await import('../api/v1/db/pool.mjs');
const { TEAM_ROLES } = await import('../api/v1/iam/team.mjs');
const kc = await import('../api/v1/iam/keycloak.mjs');

const { values: a } = parseArgs({ options: { customer: { type: 'string' }, email: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' } } });
const roles = { ...TEAM_ROLES, 'platform-admin': ['platform:admin'] }[a.role];
const stop = (why) => { console.error(why); process.exit(1); };
if (!a.customer || !a.email?.includes('@') || !a.name || !roles) stop('Needs --customer <slug> --email <address> --name <name> --role owner|manager|viewer|platform-admin');
if (!kc.configured()) stop('Sign-in is not configured: set OIDC_ISSUER_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and APP_ORIGIN');

const email = a.email.trim().toLowerCase();
const { rows: [tenant] } = await q('SELECT id, display_name FROM iam.tenant WHERE slug = $1', [a.customer]);
if (!tenant) stop(`No customer called ${a.customer}`);
const account = await kc.ensureUser({ email, name: a.name });
await q(
  `INSERT INTO iam.user_profile (tenant_id, email, display_name, roles, keycloak_user_id, invited_at)
   VALUES ($1, $2, $3, $4::text[], $5, now())
   ON CONFLICT (tenant_id, email) DO UPDATE SET roles = EXCLUDED.roles, status = 'active', keycloak_user_id = EXCLUDED.keycloak_user_id`,
  [tenant.id, email, a.name, roles, account.id]);
const ready = await kc.hasPassword(account.id);
const sent = ready ? false : await kc.sendSetupEmail(account.id);
console.log(`${email} is now ${a.role} of ${tenant.display_name}. ${ready ? 'They already have a password.' : sent ? 'Setup email sent.' : 'The setup email could NOT be sent.'}`);
await pool.end();
process.exit(0);
