// An account notice ("your trial ends on …") to an owner whose address can never receive
// mail (a demo account's owner@….demo-portfolio.invalid) is set aside by the email queue,
// never sent and never retried; the same notice to the account's other owner is sent.
// The rule itself: tests/unit/email-reserved.test.mjs.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import * as H from './harness.mjs';

const { start, stop, login } = H;
const RESERVED = 'owner@demo-plan-trial.demo-portfolio.invalid';
let owner, drainOnce, sendNotice;
const rows = async () => (await H.db.query(
  `SELECT recipient_email AS "to", status, attempts, last_error, sent_at FROM email.outbox
    WHERE tenant_id = $1 AND kind = 'account' ORDER BY recipient_email`, [owner.tenant])).rows;

before(async () => {
  await start();
  ({ drainOnce } = await import('../../api/v1/email/drain.mjs'));
  ({ sendNotice } = await import('../../api/v1/platform/account-state.mjs'));
  owner = await login('owner', 'demo-buyer');
  await H.db.query(`INSERT INTO iam.user_profile (tenant_id, email, display_name, roles) VALUES ($1, $2, 'Demo owner', ARRAY['account:owner'])`,
    [owner.tenant, RESERVED]);
});
after(stop);

test('the reserved address is set aside, the other owner is sent the notice', async () => {
  assert.equal(await sendNotice(owner.tenant, 'trial_ending', 'reserved-check', { ends_on: '2027-01-04' }), true);
  assert.deepEqual((await rows()).map((r) => [r.to, r.status]), [['owner@demo-buyer.demo', 'queued'], [RESERVED, 'queued']]);

  const warn = console.warn; const warned = []; console.warn = (...a) => warned.push(a.join(' '));
  let n;
  try { n = await drainOnce(); } finally { console.warn = warn; }
  assert.deepEqual(n, { claimed: 2, sent: 1, failed: 0, dead_letter: 1, errors: 0 });

  const [sent, skipped] = await rows();
  assert.deepEqual([sent.to, sent.status], ['owner@demo-buyer.demo', 'sent']);
  assert.deepEqual([skipped.to, skipped.status, skipped.attempts, skipped.last_error, skipped.sent_at],
    [RESERVED, 'dead_letter', 1, 'undeliverable_recipient', null]);
  assert.ok(warned.some((w) => w.includes(`skipped ${RESERVED}`)), warned.join('\n'));

  // Never tried again.
  assert.equal((await drainOnce()).claimed, 0);
  assert.equal((await rows())[1].attempts, 1);

  // And written down.
  let audited = 0;
  for (let i = 0; i < 20 && !audited; i++) {
    audited = (await H.db.query(`SELECT count(*)::int AS n FROM iam.audit_event WHERE tenant_id = $1 AND action = 'email.skipped' AND payload->>'to' = $2`,
      [owner.tenant, RESERVED])).rows[0].n;
    if (!audited) await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(audited, 1);
});
