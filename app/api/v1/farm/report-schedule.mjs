// =============================================================================
// /api/v1/farm/reports/schedule: reports that make and email themselves.
// -----------------------------------------------------------------------------
//   POST   /farm/reports/schedule   {farm_id, report_type, cadence, recipients[]}
//   GET    /farm/reports/schedules
//   DELETE /farm/reports/schedule/:id
//
// One schedule per farm and report; saving again changes it. Reports go only to people
// in the account, who sign in to read them, so this cannot be used to mail strangers.
// Someone outside is shown a report with a link (report-share.mjs).
// =============================================================================

import { pool, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { buildPaidReport, reportKind } from './reports.mjs';
import { access, requireCapability } from '../platform/catalogue.mjs';
import { personSees, reportPlacement, scopeOf } from './supplier-scope.mjs';
import { repeat } from '../ops/lifecycle.mjs';
import { referenceSql } from '../platform/demo-portfolio.mjs';

const CADENCES = new Set(['daily', 'weekly', 'monthly']);
const SCHED_SELECT =
  'id, farm_id, report_type, cadence, recipients, active, next_run_at, last_run_at, last_skip_reason, created_at, supplier_id';

// POST /farm/reports/schedule
export async function create(req, res) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const body = (await readBody(req)) || {};
  const kind = body.report_type ?? 'field';
  const cadence = body.cadence;
  const farmId = body.farm_id ?? null;
  const def = await reportKind(kind);
  if (!def) return badReq(res, 'invalid_report_type');
  if (!CADENCES.has(cadence)) return badReq(res, 'invalid_cadence');
  // A report about one farm needs the farm; one about the whole account has none.
  if ((def.scope === 'farm') !== !!farmId) return badReq(res, def.scope === 'farm' ? 'farm_id_required' : 'no_farm_for_this_report');
  if (farmId && !UUID_RE.test(String(farmId))) return badReq(res, 'invalid_farm_id');
  // A limited person's account report covers their supplier; the executive summary is refused.
  const placed = reportPlacement({ scope: scopeOf(req), reportScope: def.scope, kind });
  if (placed.refused) return send(res, 403, { success: false, error: placed.refused });
  if (!(await requireCapability(req, res, def.capability, { farmId }))) return;
  const createdBy = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;
  const asked = body.recipients ?? (req.user?.email ? [req.user.email] : []);
  if (!Array.isArray(asked) || asked.length > 50 || asked.some((x) => typeof x !== 'string')) return badReq(res, 'invalid_recipients');
  const recipients = [...new Set(asked.map((x) => x.trim().toLowerCase()))];

  const row = await withTenantConn(req, async (c) => {
    const f = farmId ? await c.query('SELECT supplier_id FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]) : { rows: [{ supplier_id: placed.supplierId }] };
    if (f.rows.length === 0) return null;
    const known = await c.query(`SELECT lower(email) AS email, supplier_id FROM iam.user_profile WHERE tenant_id = $1 AND status = 'active' AND lower(email) = ANY($2)`, [req.tenant.id, recipients]);
    const strangers = recipients.filter((x) => !known.rows.some((k) => k.email === x));
    // Staff setting one up for a customer are not in the account themselves.
    if (strangers.length && body.recipients) return { strangers };
    // Nobody is sent a report they could not open themselves.
    const report = { wholeAccount: placed.wholeAccount, supplierId: f.rows[0].supplier_id };
    const unseen = known.rows.filter((k) => !personSees(k.supplier_id, report)).map((k) => k.email);
    if (unseen.length) return { unseen };
    const to = recipients.filter((x) => !strangers.includes(x));
    const r = await c.query(
      `INSERT INTO farm.report_schedule AS s (tenant_id, farm_id, report_type, cadence, recipients, created_by, next_run_at, whole_account, supplier_id)
       VALUES ($1, $2, $3, $4, $5, $6, now(), $7, $8)
       ON CONFLICT (tenant_id, COALESCE(farm_id, '00000000-0000-0000-0000-000000000000'::uuid), report_type, COALESCE(supplier_id, '00000000-0000-0000-0000-000000000000'::uuid)) WHERE active
       DO UPDATE SET cadence = EXCLUDED.cadence, recipients = EXCLUDED.recipients,
         next_run_at = CASE WHEN s.cadence = EXCLUDED.cadence OR s.last_run_at IS NULL THEN s.next_run_at
           ELSE s.last_run_at + CASE EXCLUDED.cadence WHEN 'weekly' THEN interval '7 days' WHEN 'monthly' THEN interval '1 month' ELSE interval '1 day' END END
       RETURNING ${SCHED_SELECT}`, [req.tenant.id, farmId, kind, cadence, to, createdBy, placed.wholeAccount, placed.supplierId]);
    return r.rows[0];
  });
  if (row?.strangers) return send(res, 400, { success: false, error: 'not_on_the_team', emails: row.strangers });
  if (row?.unseen) return send(res, 400, { success: false, error: 'cannot_see_this_report', emails: row.unseen });
  if (!row) return notFound(res);
  recordAudit({ req, action: 'farm.report.schedule.create', resource: 'farm.report_schedule', resourceId: row.id, payload: { kind, cadence } });
  created(res, row);
}

// GET /farm/reports/schedules
// Every running schedule the person can see, whatever the state of its report kind, so one
// for a paused kind can still be found and stopped. With the farm's name, who set it up,
// and run_state: what the scheduler would decide for it now ('ok', or why it would skip).
//   made_by           the display name of whoever set it up, if they are still in the account
//                     and have one. Never an email (nor a name that looks like one): viewers
//                     and supplier-limited people may not read the team list.
//   made_by_recorded  false when nobody was recorded (staff, or set up before this was kept)
export async function list(req, res) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  const rows = await withTenantConn(req, async (c) => {
    const r = await c.query(
      `SELECT ${SCHED_SELECT.split(', ').map((x) => `r.${x}`).join(', ')},
              (SELECT s.name FROM farm.supplier s WHERE s.id = r.supplier_id AND s.tenant_id = r.tenant_id) AS supplier_name,
              (SELECT f.name FROM farm.farm_profile f WHERE f.id = r.farm_id AND f.tenant_id = r.tenant_id) AS farm_name,
              (SELECT CASE WHEN strpos(u.display_name, '@') > 0 THEN NULL ELSE NULLIF(btrim(u.display_name), '') END FROM iam.user_profile u
                WHERE u.id = r.created_by AND u.tenant_id = r.tenant_id AND u.status = 'active') AS made_by,
              (r.created_by IS NOT NULL) AS made_by_recorded
         FROM farm.report_schedule r WHERE r.tenant_id = $1 AND r.active ORDER BY r.created_at DESC, r.id DESC LIMIT 1000`, [req.tenant.id]);
    return r.rows;
  });
  const states = await runStates(req.tenant.id, rows);
  ok(res, rows.map((r, i) => ({ ...r, run_state: states[i] })));
}

// What runDueSchedules would decide for each schedule if it were due now: the same
// platform.access() question, asked as the customer (never as staff), in one query.
// → 'ok' | 'paused' | 'retired' | 'not_released' | 'not_in_plan' | 'not_available' | 'check_failed'
export async function runStates(tenantId, schedules) {
  if (!schedules.length) return [];
  const defs = new Map();
  for (const s of schedules) if (!defs.has(s.report_type)) defs.set(s.report_type, await reportKind(s.report_type));
  const caps = schedules.map((s) => {
    const def = defs.get(s.report_type);
    return !def || (def.scope === 'farm') !== !!s.farm_id ? null : def.capability;
  });
  const out = caps.map((cap) => (cap ? 'check_failed' : 'not_available'));
  try {
    const { rows } = await pool.query(
      `SELECT x.i::int AS i, platform.access(x.cap, $1::uuid, x.farm, false, false) AS r
         FROM unnest($2::text[], $3::uuid[]) WITH ORDINALITY AS x(cap, farm, i) WHERE x.cap IS NOT NULL`,
      [tenantId, caps, schedules.map((s) => s.farm_id ?? null)]);
    for (const { i, r } of rows) out[i - 1] = r ?? 'check_failed';
  } catch (err) {
    console.warn('[report-schedule] run state check failed:', err?.message ?? err);
  }
  return out;
}

// DELETE /farm/reports/schedule/:id
export async function remove(req, res, id) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_id');
  const n = await withTenantConn(req, async (c) => {
    const r = await c.query('DELETE FROM farm.report_schedule WHERE id = $1 AND tenant_id = $2', [id, req.tenant.id]);
    return r.rowCount;
  });
  if (!n) return notFound(res);
  recordAudit({ req, action: 'farm.report.schedule.delete', resource: 'farm.report_schedule', resourceId: id });
  ok(res, { deleted: true });
}

// Called in the transaction that stores the report. People who left since get nothing, nor
// does anyone who could not open it (limited to another supplier: personSees in supplier-scope.mjs).
// A report about a public reference farm carries the banner into its email too
// (vars.public_reference; docs/core/demo-portfolio.md).
export const queueReportEmails = (c, tenantId, report, recipients) => c.query(
  `INSERT INTO email.outbox (tenant_id, kind, recipient_email, recipient_user_id, payload)
   SELECT $1, 'farm_report', u.email, u.id,
          jsonb_set($2::jsonb, '{vars,public_reference}', COALESCE(${referenceSql('$5::uuid', '$1::uuid')}, 'null'::jsonb))
     FROM iam.user_profile u WHERE u.tenant_id = $1 AND u.status = 'active' AND lower(u.email) = ANY($3)
     AND (u.supplier_id IS NULL OR (NOT $4::boolean AND u.supplier_id =
          COALESCE((SELECT f.supplier_id FROM farm.farm_profile f WHERE f.id = $5::uuid AND f.tenant_id = $1), $6::uuid)))`,
  [tenantId, JSON.stringify({ template_key: 'farmReport', vars: { title: report.title, report_id: report.id, farm_id: report.farm_id, start: report.period_start, end: report.period_end,
    points: report.sections?.highlights ?? [report.summary] } }), recipients.map((x) => x.toLowerCase()),
  !!report.whole_account, report.farm_id ?? null, report.supplier_id ?? null]);

const COVERS = { daily: 7, weekly: 7, monthly: 30 };   // days; a daily report looks back a week, or most would be empty

// ---- WORKER ----------------------------------------------------------------
// Walks the customers one at a time. Each runs through withTenantConn with its
// own tenant id, so the reads and the stored report belong to that customer.
//
// A due schedule is claimed (its next run moved forward) before the report is
// built, so a second API process ticking at the same moment skips it. If building
// fails, the schedule comes back after RETRY instead of waiting a whole cadence.
const RETRY = '15 minutes';

export async function runDueSchedules() {
  let tenants;
  try {
    ({ rows: tenants } = await pool.query(
      `SELECT DISTINCT s.tenant_id AS id FROM farm.report_schedule s
         JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial')
        WHERE s.active AND s.next_run_at <= now()`));
  } catch {
    return 0; // not migrated yet: nothing to do
  }
  let processed = 0;
  for (const tenant of tenants) {
    const all = { tenant };
    try {
      const due = await withTenantConn(all, async (c) => (await c.query(
        `UPDATE farm.report_schedule s
            SET next_run_at = now() + CASE s.cadence
                  WHEN 'weekly' THEN interval '7 days'
                  WHEN 'monthly' THEN interval '1 month'
                  ELSE interval '1 day' END
          WHERE s.tenant_id = $1 AND s.id IN (
                SELECT id FROM farm.report_schedule
                 WHERE tenant_id = $1 AND active AND next_run_at <= now()
                 ORDER BY next_run_at LIMIT 25 FOR UPDATE SKIP LOCKED)
         RETURNING ${SCHED_SELECT}`, [tenant.id])).rows);
      for (const s of due) {
        // An account report scheduled by someone limited to one supplier covers only that supplier.
        const req = s.supplier_id ? { tenant: { ...tenant, supplier_id: s.supplier_id } } : all;
        let failed = false; let skipped = null;
        try {
          const def = await reportKind(s.report_type);
          // The report may have been paused, or left the plan, since it was scheduled.
          const allowed = !def || (def.scope === 'farm') !== !!s.farm_id ? 'not_available' : await access(req, def.capability, { farmId: s.farm_id });
          if (allowed === 'check_failed') throw new Error('access check failed');
          if (allowed !== 'ok') skipped = allowed;
          else {
            const end = new Date(); const start = new Date(end - COVERS[s.cadence] * 86_400_000);
            const made = await buildPaidReport(req, { farmId: s.farm_id, kind: s.report_type, period: { start: start.toISOString(), end: end.toISOString() }, trigger: 'scheduled', recipients: s.recipients });
            if (made.refused) skipped = 'not_enough_credits'; else if (made.empty) skipped = 'nothing_to_report'; else if (!made.row) skipped = 'not_available';
          }
        } catch (e) {
          failed = true;
          console.warn('[report-scheduler] generate failed', s.id, e?.message ?? e);
        }
        await withTenantConn(all, (c) => c.query(
          failed
            ? `UPDATE farm.report_schedule SET next_run_at = now() + interval '${RETRY}' WHERE id = $1 AND tenant_id = $2`
            : `UPDATE farm.report_schedule SET last_skip_reason = $3::text,
                      last_run_at = CASE WHEN $3::text IS NULL THEN now() ELSE last_run_at END WHERE id = $1 AND tenant_id = $2`,
          failed ? [s.id, tenant.id] : [s.id, tenant.id, skipped]));
        if (!failed && !skipped) processed++;
      }
    } catch (e) {
      console.warn('[report-scheduler] tenant', tenant.id, e?.message ?? e);
    }
  }
  return processed;
}

export function startReportScheduler() {
  if (process.env.REPORT_SCHEDULER_ENABLED === '0') { console.log('[report-scheduler] disabled (REPORT_SCHEDULER_ENABLED=0)'); return; }
  const everyMs = Math.max(15000, Number(process.env.REPORT_SCHEDULER_INTERVAL_MS || 60000));
  const tick = async () => {
    try { const n = await runDueSchedules(); if (n) console.log(`[report-scheduler] ran ${n} due schedule(s)`); }
    catch (e) { console.warn('[report-scheduler] tick failed', e?.message ?? e); }
  };
  repeat('report-scheduler', tick, everyMs, { firstInMs: null });   // never holds the process open
  console.log(`[report-scheduler] started (every ${Math.round(everyMs / 1000)}s)`);
}
