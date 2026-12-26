// =============================================================================
// assistant: "Ask in plain words". Questions about one farm, answered from its own data.
// -----------------------------------------------------------------------------
//   GET  /farm/farms/:farmId/assistant   whether it is set up, what is left today, and
//                                        the questions and answers so far
//   POST /farm/farms/:farmId/assistant   { question } → the logged question with its answer
//
// The answer is written by Claude (claude.mjs) from what five read-only lookups return
// (tools.mjs). The rules it is given, and the limits, are in rules.mjs.
// Notes for people: docs/features/assistant.md.
// =============================================================================

import { withTenantConn, acrossAccount, readBody, ok, created, badReq, notFound, send, farmOf, recordAudit, actor, isOperator } from '../../kit.mjs';
import { calendar, checkQuestion, entryOut, settings } from './rules.mjs';
import { converse } from './claude.mjs';
import * as tools from './tools.mjs';

const LOG_SIZE = 30;
const COLS = 'id, asked_by, question, status, reason, answer, used, created_at';
// A day is the last 24 hours. Every question counts once it may have reached the model:
// one that timed out, or whose answer was lost, may still have been read and charged.
// Only a question the service turned away (busy, or refused the request) with nothing
// read does not count.
const ASKED_TODAY = `SELECT count(*)::int AS n FROM farm.assistant_question
  WHERE tenant_id = $1 AND created_at > now() - interval '24 hours'
    AND NOT (status = 'failed' AND reason IN ('busy', 'unavailable') AND input_tokens = 0)`;
// Questions of one account still waiting for an answer at the same time.
const MAX_AT_ONCE = 2;
const WAITING = `SELECT count(*)::int AS n FROM farm.assistant_question
  WHERE tenant_id = $1 AND status = 'asking' AND created_at > now() - make_interval(secs => $2::float8 / 1000)`;
// Both are the whole account's, also for someone who sees one supplier's farms: the row
// security on assistant_question would otherwise count only that supplier's questions.
const countAll = (c, sql, params) => acrossAccount(c, async () => (await c.query(sql, params)).rows[0].n);

async function show(req, res, { farmId }) {
  const cfg = settings();
  const found = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    const { rows } = await c.query(
      `SELECT ${COLS} FROM farm.assistant_question WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at DESC, id LIMIT $3`, [farmId, req.tenant.id, LOG_SIZE]);
    const n = await countAll(c, ASKED_TODAY, [req.tenant.id]);
    return { rows, n };
  });
  if (!found) return notFound(res);
  const view = { me: actor(req), now: Date.now(), timeoutMs: cfg.timeoutMs };
  ok(res, {
    ready: !!cfg.key, per_day: cfg.perDay, left_today: Math.max(0, cfg.perDay - found.n),
    questions: found.rows.map((r) => entryOut(r, view)),
  });
}

async function ask(req, res, { farmId }) {
  const cfg = settings();
  const body = await readBody(req, { limit: 16 * 1024 }).catch(() => undefined);
  const { rows: [farm] } = await withTenantConn(req, (c) => c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]));
  if (!farm) return notFound(res);   // not this customer's farm
  // Staff may read the log but not ask: asking sends the customer's farm data out and uses
  // the customer's allowance, and only the customer should decide that.
  if (isOperator(req)) return send(res, 403, { success: false, error: 'staff_cannot_ask' });
  if (!cfg.key) return send(res, 503, { success: false, error: 'assistant_not_set_up' });
  const { question, error } = checkQuestion(body);
  if (error) return badReq(res, error);

  // Count and write down the question in one step, so two at once cannot both take the last place.
  const row = await withTenantConn(req, async (c) => {
    await c.query(`SELECT pg_advisory_xact_lock(hashtextextended('assistant:' || $1, 0))`, [req.tenant.id]);
    const n = await countAll(c, ASKED_TODAY, [req.tenant.id]);
    if (n >= cfg.perDay) return { refused: 'daily_limit_reached' };
    const waiting = await countAll(c, WAITING, [req.tenant.id, cfg.timeoutMs + 60_000]);
    if (waiting >= MAX_AT_ONCE) return { refused: 'still_answering' };
    const { rows: [r] } = await c.query(
      `INSERT INTO farm.assistant_question (tenant_id, farm_id, asked_by, question) VALUES ($1, $2, $3, $4) RETURNING id`, [req.tenant.id, farmId, actor(req), question]);
    return r;
  });
  if (row.refused) return send(res, 429, { success: false, error: row.refused, per_day: cfg.perDay });

  // The lookups run as the customer, for this farm only.
  const who = { tenant: req.tenant };
  const cal = calendar(farm.timezone);   // dates as the farm's own calendar has them
  const a = await converse({ cfg, question, today: cal.day(Date.now()), zone: cal.zone, runTool: (name) => tools.run(who, farmId, name, cal) });

  const { rows: [saved] } = await withTenantConn(req, (c) => c.query(
    `UPDATE farm.assistant_question SET status = $3, reason = $4, answer = $5, used = $6, model = $7, tool_rounds = $8, input_tokens = $9, output_tokens = $10, answered_at = now()
      WHERE id = $1 AND tenant_id = $2 RETURNING ${COLS}`,
    [row.id, req.tenant.id, a.status, a.status === 'failed' ? a.reason : null, a.answer, a.used, a.model, a.rounds, a.tokens.input, a.tokens.output]));
  if (!saved) return notFound(res);   // the farm was removed while the answer was being written
  recordAudit({ req, action: 'farm.assistant.ask', resource: 'farm.assistant_question', resourceId: row.id, payload: { farm_id: farmId, status: a.status, reason: a.reason, looked_at: a.used } });
  created(res, entryOut(saved, { me: actor(req), now: Date.now(), timeoutMs: cfg.timeoutMs }));
}

export default {
  name: 'assistant',
  routes: [
    // Everyone in the account may read the log, also while asking is paused.
    { method: 'GET', path: '/farm/farms/:farmId/assistant', capability: 'assistant', reading: true, needs: 'view', handler: show },
    // Asking sends data to an outside service and costs money: managers and owners. To let
    // everyone ask, change `needs` to 'view' here and canAsk in the panel.
    { method: 'POST', path: '/farm/farms/:farmId/assistant', capability: 'assistant', needs: 'reports', handler: ask },
  ],
};
