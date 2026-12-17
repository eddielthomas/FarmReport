// =============================================================================
// /api/v1/farm/reports/schedule — automated report runs (the automation layer).
// -----------------------------------------------------------------------------
//   POST   /farm/reports/schedule   {farm_id?, report_type, cadence, recipients[]}
//   GET    /farm/reports/schedules
//   DELETE /farm/reports/schedule/:id
//
// startReportScheduler() runs an in-process worker (mirrors startAlphaGeoIngest):
// each interval it finds due active schedules and GENERATES the report through
// the SAME path as the on-demand endpoint (reports.mjs buildAndStoreReport), then
// advances next_run_at by cadence. This is Report.Farm's "watch the farm, ship
// scheduled reports on its own" thesis — the render mechanism can later delegate
// to Meridian Studio without changing the schedule/trigger surface.
//
// Delivery: the generated report lands in farm.report (visible via GET
// /farm/reports). Wiring the recipients to the email outbox is the last mile
// (marked below) — generation-on-schedule is the automation core.
// =============================================================================

import { pool, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { buildPaidReport, REPORT_CAPABILITY } from './reports.mjs';
import { access, requireCapability } from '../platform/catalogue.mjs';

const CADENCES = new Set(['daily', 'weekly', 'monthly']);
const KINDS = new Set(['field', 'executive-monthly']);
const SCHED_SELECT =
  'id, farm_id, report_type, cadence, recipients, active, next_run_at, last_run_at, last_skip_reason, created_at';

// POST /farm/reports/schedule
export async function create(req, res) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const body = (await readBody(req)) || {};
  const kind = body.report_type ?? 'field';
  const cadence = body.cadence;
  const farmId = body.farm_id ?? null;
  if (!KINDS.has(kind)) return badReq(res, 'invalid_report_type');
  if (!CADENCES.has(cadence)) return badReq(res, 'invalid_cadence');
  if (farmId && !UUID_RE.test(String(farmId))) return badReq(res, 'invalid_farm_id');
  if (!(await requireCapability(req, res, REPORT_CAPABILITY[kind], { farmId }))) return;
  const recipients = Array.isArray(body.recipients)
    ? body.recipients.filter((x) => typeof x === 'string' && x.includes('@')).slice(0, 50) : [];
  const createdBy = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;

  const row = await withTenantConn(req, async (c) => {
    if (farmId) {
      const f = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
      if (f.rows.length === 0) return null;
    }
    const r = await c.query(
      `INSERT INTO farm.report_schedule
         (tenant_id, farm_id, report_type, cadence, recipients, created_by, next_run_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       RETURNING ${SCHED_SELECT}`,
      [req.tenant.id, farmId, kind, cadence, recipients, createdBy]);
    return r.rows[0];
  });
  if (!row) return notFound(res);
  recordAudit({ req, action: 'farm.report.schedule.create', resource: 'farm.report_schedule', resourceId: row.id, payload: { kind, cadence } });
  created(res, row);
}

// GET /farm/reports/schedules
export async function list(req, res) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  const rows = await withTenantConn(req, async (c) => {
    const r = await c.query(
      `SELECT ${SCHED_SELECT} FROM farm.report_schedule
        WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 200`, [req.tenant.id]);
    return r.rows;
  });
  ok(res, rows);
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
    const req = { tenant };
    try {
      const due = await withTenantConn(req, async (c) => (await c.query(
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
        let failed = false; let skipped = null;
        if (s.farm_id) {
          try {
            // The report may have been paused, or left the plan, since it was scheduled.
            const allowed = await access(req, REPORT_CAPABILITY[s.report_type], { farmId: s.farm_id });
            if (allowed === 'check_failed') throw new Error('access check failed');
            if (allowed !== 'ok') skipped = allowed;
            else if ((await buildPaidReport(req, { farmId: s.farm_id, kind: s.report_type, period: null, trigger: 'scheduled' })).refused) skipped = 'not_enough_credits';
          } catch (e) {
            failed = true;
            console.warn('[report-scheduler] generate failed', s.id, e?.message ?? e);
          }
        }
        // TODO(delivery): enqueue `s.recipients` to the email outbox (131_email_outbox).
        await withTenantConn(req, (c) => c.query(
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

let timer = null;
export function startReportScheduler() {
  if (process.env.REPORT_SCHEDULER_ENABLED === '0') { console.log('[report-scheduler] disabled (REPORT_SCHEDULER_ENABLED=0)'); return; }
  const everyMs = Math.max(15000, Number(process.env.REPORT_SCHEDULER_INTERVAL_MS || 60000));
  const tick = async () => {
    try { const n = await runDueSchedules(); if (n) console.log(`[report-scheduler] ran ${n} due schedule(s)`); }
    catch (e) { console.warn('[report-scheduler] tick failed', e?.message ?? e); }
  };
  timer = setInterval(tick, everyMs);
  if (timer.unref) timer.unref(); // never hold the process open
  console.log(`[report-scheduler] started (every ${Math.round(everyMs / 1000)}s)`);
}
