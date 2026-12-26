// =============================================================================
// notify-ready: "Tell me when it's ready" gets its answer.
// -----------------------------------------------------------------------------
// People press that button on something that is coming soon (platform/catalogue.mjs
// keeps it in platform.capability_interest). This worker finds the ones whose account
// can now use what they asked about, and emails each of them once.
//
//   who    the person who asked, while they are an active member of the account
//   when   platform.access() answers 'ok' for their account: the same answer the
//          Features page shows as usable
//   once   told_at (470) marks a request as answered. It is taken back only when the
//          email could not be queued, so that person is tried again
//
// The table belongs to the operator: a customer's connection may add and remove its
// own rows but not change them. So the mark is written on the plain connection (q),
// and the email is queued on the customer's, like every other email.
//
// No routes, no screens, and no catalogue entry of its own.
// =============================================================================

import { q, withTenantConn, queueEmail, renderEmail } from '../../kit.mjs';
import { readyEmail, tellAll } from './rules.mjs';

const EVERY_MS = 10 * 60_000;
const PEOPLE_PER_RUN = 200;   // anyone beyond this waits for the next run

// The same order of settings as the alert emails (email/templates.mjs).
const origin = () => process.env.APP_ORIGIN ?? process.env.PUBLIC_BASE_URL ?? 'https://report.farm';

// Still being tested: the item itself, or anything it needs, however deep, is in
// 'testing'. Walked the same way as platform.access() (340), so an item that is 'on' but
// rests on something only this account is testing is not called finished. Since access
// is 'ok', a 'testing' state here always means this account is one of the testers.
const TESTING = `EXISTS (
    WITH RECURSIVE need(id) AS (
      SELECT c.id
      UNION
      SELECT d FROM need n JOIN platform.capability k ON k.id = n.id, unnest(k.depends_on) d)
    SELECT 1 FROM need n JOIN platform.capability k ON k.id = n.id WHERE k.state = 'testing')`;

// One row per person, with everything that became usable for them. Staff are left out
// here because queueEmail() never mails them.
const DUE = `
  SELECT i.tenant_id, i.user_id,
         json_agg(json_build_object('id', c.id, 'name', c.name, 'summary', c.summary, 'testing', (${TESTING}))
                  ORDER BY c.kind, c.sort, c.id) AS items
    FROM platform.capability_interest i
    JOIN platform.capability c ON c.id = i.capability_id AND c.visible
    JOIN iam.tenant t ON t.id = i.tenant_id AND t.status IN ('active', 'trial')
    JOIN iam.user_profile u ON u.id = i.user_id AND u.tenant_id = i.tenant_id AND u.status = 'active'
         AND NOT 'platform:admin' = ANY(u.roles)
   WHERE i.told_at IS NULL
     AND platform.access(i.capability_id, i.tenant_id, NULL, false, false) = 'ok'
   GROUP BY i.tenant_id, i.user_id
   ORDER BY min(i.at)
   LIMIT $1`;

const MARK = `
  UPDATE platform.capability_interest SET told_at = now()
   WHERE tenant_id = $1 AND user_id = $2 AND capability_id = ANY($3::text[]) AND told_at IS NULL
  RETURNING capability_id`;

const UNMARK = `
  UPDATE platform.capability_interest SET told_at = NULL
   WHERE tenant_id = $1 AND user_id = $2 AND capability_id = ANY($3::text[])`;

// The three steps of telling one person. rules.mjs keeps them in order.
const steps = {
  // Only rows not marked yet are taken, so of two workers that found the same person
  // one gets them and the other gets nothing.
  mark: async ({ tenant_id: tenant, user_id: user }, ids) => (await q(MARK, [tenant, user, ids])).rows.map((r) => r.capability_id),
  queue: ({ tenant_id: tenant, user_id: user }, items) => withTenantConn({ tenant: { id: tenant } }, (c) =>
    queueEmail(c, tenant, { template: 'notifyReady', vars: { items }, to: [user] })),
  unmark: ({ tenant_id: tenant, user_id: user }, ids) => q(UNMARK, [tenant, user, ids]),
};

// → how many people were emailed
async function run() {
  const { rows } = await q(DUE, [PEOPLE_PER_RUN]);
  return tellAll(rows, steps, (e) => console.warn('[notify-ready] one person could not be told this time:', e?.message ?? e));
}

export default {
  name: 'notify-ready',
  workers: [{ name: 'tell', everyMs: EVERY_MS, run }],
  emails: {
    // null (nothing that can be named) sets the mail aside instead of sending it empty.
    notifyReady: ({ items }) => { const email = readyEmail(items, origin()); return email && renderEmail(email); },
  },
};
