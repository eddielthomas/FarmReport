// =============================================================================
// /api/v1/reports — Sprint ③: Reporting engine.
// -----------------------------------------------------------------------------
// Generates point-in-time reports by aggregating across the CRM / ops / field /
// analytics schemas. Four types:
//
//   exec          — leadership KPI snapshot
//   investigation — ops.case rollups by type/status + evidence/timeline volume
//   field         — field.job dispatch rollups by status + technician
//   sales         — pipeline funnel (leads -> opps -> proposals -> contracts)
//
// Routes:
//   GET  /reports                 list generated reports (?type= filter)
//   POST /reports/:type           generate a report of :type (body: {from,to,title})
//   GET  /reports/:id             fetch a generated report (incl. full payload)
//
// TENANT ISOLATION: every access runs inside withTenantConn(), but that ONLY
// binds the app.tenant_id/rwr.tenant_id GUCs — the API's Postgres role holds
// BYPASSRLS, so no RLS policy on reports.report or on any source table is ever
// evaluated. The `WHERE tenant_id = $1` predicates below ARE the isolation
// control; without them these aggregates summed every tenant on the platform
// and presented the total as the caller's own KPIs. generate() emits recordAudit().
//
// Each source aggregate is wrapped in safe() so a schema variance in one source
// (e.g. an unmigrated field.* table) yields an empty section rather than failing
// the whole report.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, parseQuery } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { allowInherited, INHERITED_ACCESS, isId } from '../iam/teams.mjs';

// Only the roles that use this engine (analytics, sales, operations) and platform
// administrators; never Report.Farm's viewers, nor anyone limited to one supplier.
// Rule and notes: iam/teams.mjs, docs/core/inherited-routes.md.
const allowed = (req, res) => allowInherited(req, res, INHERITED_ACCESS.reports);

const REPORT_TYPES = new Set(['exec', 'investigation', 'field', 'sales']);

const TITLES = {
  exec:          'Executive KPI Snapshot',
  investigation: 'Investigation Operations Report',
  field:         'Field Service Report',
  sales:         'Sales Pipeline Report',
};

// Run a query, returning rows — or [] if the source table/column isn't present
// in this deployment. Wrapped in a SAVEPOINT: withTenantConn() runs everything
// in one transaction, so a failing query would otherwise poison the whole
// transaction ("current transaction is aborted") and break the later INSERT.
// Rolling back to the savepoint keeps the transaction alive for the next query.
async function safe(client, sql, params = []) {
  await client.query('SAVEPOINT rpt');
  try {
    const r = await client.query(sql, params);
    await client.query('RELEASE SAVEPOINT rpt');
    return r.rows;
  } catch (_e) {
    try { await client.query('ROLLBACK TO SAVEPOINT rpt'); } catch (_e2) { /* noop */ }
    return [];
  }
}

const num = (v) => (v == null ? 0 : Number(v));
const firstCount = (rows) => num(rows[0]?.n);

// Resolve {from, to} ISO timestamps from the request body, default last 90 days.
// → null when a date is not a date, or the range runs backwards.
export function resolveRange(body) {
  const when = (v) => (typeof v === 'string' && v.length <= 40 ? new Date(v) : new Date(NaN));
  const to = body?.to != null ? when(body.to) : new Date();
  const from = body?.from != null ? when(body.from) : new Date(to.getTime() - 90 * 24 * 60 * 60 * 1000);
  if (Number.isNaN(to.getTime()) || Number.isNaN(from.getTime()) || from > to) return null;
  return { from: from.toISOString(), to: to.toISOString() };
}

// ---- builders ---------------------------------------------------------------

async function buildExec(client, range, tenantId) {
  const leadsByStatus = await safe(client,
    `SELECT status, count(*)::int AS n FROM sales.lead
      WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const newLeads = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM sales.lead
      WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));
  const leadRevenue = num((await safe(client,
    `SELECT coalesce(sum(total_revenue),0) AS v FROM sales.lead
      WHERE tenant_id = $1`, [tenantId]))[0]?.v);
  const oppsByStage = await safe(client,
    `SELECT stage, count(*)::int AS n, coalesce(sum(amount),0) AS amount
       FROM sales.opportunity WHERE tenant_id = $1 GROUP BY stage`, [tenantId]);
  const contracts = await safe(client,
    `SELECT status, count(*)::int AS n, coalesce(sum(value),0) AS value
       FROM sales.contract WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const openCases = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM ops.case
      WHERE tenant_id = $1 AND status NOT IN ('closed','cancelled')`, [tenantId]));

  const clients = num(leadsByStatus.find((r) => r.status === 'Client')?.n);
  const pipelineValue = oppsByStage
    .filter((r) => !['won', 'lost'].includes(r.stage))
    .reduce((s, r) => s + num(r.amount), 0);
  const activeContractValue = contracts
    .filter((r) => ['active', 'signed'].includes(r.status))
    .reduce((s, r) => s + num(r.value), 0);

  return {
    summary: {
      total_leads: leadsByStatus.reduce((s, r) => s + num(r.n), 0),
      new_leads_in_range: newLeads,
      clients,
      lead_revenue: leadRevenue,
      pipeline_value: pipelineValue,
      active_contract_value: activeContractValue,
      open_cases: openCases,
    },
    payload: { leads_by_status: leadsByStatus, opportunities_by_stage: oppsByStage, contracts_by_status: contracts },
  };
}

async function buildSales(client, range, tenantId) {
  const leadsByStatus = await safe(client,
    `SELECT status, count(*)::int AS n FROM sales.lead
      WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const oppsByStage = await safe(client,
    `SELECT stage, count(*)::int AS n, coalesce(sum(amount),0) AS amount
       FROM sales.opportunity WHERE tenant_id = $1 GROUP BY stage`, [tenantId]);
  const proposalsByStatus = await safe(client,
    `SELECT status, count(*)::int AS n, coalesce(sum(amount),0) AS amount
       FROM sales.proposal WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const contractsByStatus = await safe(client,
    `SELECT status, count(*)::int AS n, coalesce(sum(value),0) AS value
       FROM sales.contract WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const newInRange = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM sales.lead
      WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));

  const proposalsSent = proposalsByStatus
    .filter((r) => ['sent', 'accepted', 'rejected', 'expired'].includes(r.status))
    .reduce((s, r) => s + num(r.n), 0);
  const proposalsAccepted = num(proposalsByStatus.find((r) => r.status === 'accepted')?.n);
  const wonValue = contractsByStatus
    .filter((r) => ['active', 'signed'].includes(r.status))
    .reduce((s, r) => s + num(r.value), 0);

  return {
    summary: {
      leads: leadsByStatus.reduce((s, r) => s + num(r.n), 0),
      new_leads_in_range: newInRange,
      opportunities: oppsByStage.reduce((s, r) => s + num(r.n), 0),
      proposals: proposalsByStatus.reduce((s, r) => s + num(r.n), 0),
      proposal_win_rate_pct: proposalsSent ? Math.round((proposalsAccepted / proposalsSent) * 100) : 0,
      contracts: contractsByStatus.reduce((s, r) => s + num(r.n), 0),
      won_value: wonValue,
    },
    payload: {
      funnel: {
        leads_by_status: leadsByStatus,
        opportunities_by_stage: oppsByStage,
        proposals_by_status: proposalsByStatus,
        contracts_by_status: contractsByStatus,
      },
    },
  };
}

async function buildInvestigation(client, range, tenantId) {
  const byType = await safe(client,
    `SELECT coalesce(investigation_type,'unspecified') AS investigation_type, count(*)::int AS n
       FROM ops.case WHERE tenant_id = $1 GROUP BY investigation_type`, [tenantId]);
  const byStatus = await safe(client,
    `SELECT status, count(*)::int AS n FROM ops.case
      WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const evidenceByKind = await safe(client,
    `SELECT kind, count(*)::int AS n FROM ops.case_evidence
      WHERE tenant_id = $1 GROUP BY kind`, [tenantId]);
  const timelineEvents = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM ops.case_timeline
      WHERE tenant_id = $1 AND occurred_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));
  const newCases = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM ops.case
      WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));

  const total = byStatus.reduce((s, r) => s + num(r.n), 0);
  const open = byStatus.filter((r) => !['closed', 'cancelled'].includes(r.status))
    .reduce((s, r) => s + num(r.n), 0);

  return {
    summary: {
      total_cases: total,
      open_cases: open,
      new_cases_in_range: newCases,
      evidence_items: evidenceByKind.reduce((s, r) => s + num(r.n), 0),
      timeline_events_in_range: timelineEvents,
      distinct_types: byType.length,
    },
    payload: { by_type: byType, by_status: byStatus, evidence_by_kind: evidenceByKind },
  };
}

async function buildField(client, range, tenantId) {
  const byStatus = await safe(client,
    `SELECT status, count(*)::int AS n FROM field.job
      WHERE tenant_id = $1 GROUP BY status`, [tenantId]);
  const byTech = await safe(client,
    `SELECT assigned_to, count(*)::int AS n FROM field.job
      WHERE tenant_id = $1 AND assigned_to IS NOT NULL
      GROUP BY assigned_to ORDER BY n DESC LIMIT 20`, [tenantId]);
  const notes = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM field.job_note
      WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));
  const newJobs = firstCount(await safe(client,
    `SELECT count(*)::int AS n FROM field.job
      WHERE tenant_id = $1 AND created_at BETWEEN $2 AND $3`,
    [tenantId, range.from, range.to]));

  const total = byStatus.reduce((s, r) => s + num(r.n), 0);
  const pick = (...names) => byStatus.filter((r) => names.includes(r.status))
    .reduce((s, r) => s + num(r.n), 0);

  return {
    summary: {
      total_jobs: total,
      new_jobs_in_range: newJobs,
      completed: pick('completed', 'verified'),
      in_progress: pick('in_progress', 'on_site', 'en_route', 'paused'),
      open: pick('commissioned', 'assigned'),
      active_technicians: byTech.length,
      notes_in_range: notes,
    },
    payload: { by_status: byStatus, by_technician: byTech },
  };
}

const BUILDERS = {
  exec: buildExec,
  sales: buildSales,
  investigation: buildInvestigation,
  field: buildField,
};

// ---- handlers ---------------------------------------------------------------

const LIST_COLS = `id, tenant_id, report_type, title, summary, generated_by, created_at`;

export async function list(req, res) {
  if (!allowed(req, res)) return;
  const qs = parseQuery(req.url);
  const rows = await withTenantConn(req, async (client) => {
    // TENANT-ISO — RLS is inert for the app's DB role (it holds BYPASSRLS), so
    // withTenantConn's GUC is NOT a control. Bind tenant_id explicitly or this
    // list serves every tenant's reports.
    const params = [req.tenant.id];
    let where = 'tenant_id = $1';
    if (qs.type && REPORT_TYPES.has(qs.type)) { params.push(qs.type); where += ` AND report_type = $${params.length}`; }
    const r = await client.query(
      `SELECT ${LIST_COLS} FROM reports.report WHERE ${where} ORDER BY created_at DESC LIMIT 200`,
      params,
    );
    return r.rows;
  });
  ok(res, rows);
}

export async function get(req, res, id) {
  if (!allowed(req, res)) return;
  if (!isId(id)) return notFound(res);
  const row = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT id, tenant_id, report_type, title, params, summary, payload, generated_by, created_at
         FROM reports.report WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id]);
    return r.rows[0] ?? null;
  });
  if (!row) return notFound(res);
  ok(res, row);
}

export async function generate(req, res, type) {
  if (!allowed(req, res)) return;
  if (!REPORT_TYPES.has(type)) return badReq(res, 'unknown_report_type');
  let body;
  try { body = (await readBody(req)) ?? {}; } catch { return badReq(res, 'invalid_body'); }
  if (typeof body !== 'object' || Array.isArray(body)) return badReq(res, 'invalid_body');
  const range = resolveRange(body);
  if (!range) return badReq(res, 'invalid_range');
  if (body.title != null && typeof body.title !== 'string') return badReq(res, 'invalid_title');
  const title = String(body.title ?? '').trim().slice(0, 200) || TITLES[type];

  const row = await withTenantConn(req, async (client) => {
    const built = await BUILDERS[type](client, range, req.tenant.id);
    const params = { from: range.from, to: range.to };
    const r = await client.query(
      `INSERT INTO reports.report
         (tenant_id, report_type, title, params, summary, payload, generated_by)
       VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7)
       RETURNING id, tenant_id, report_type, title, params, summary, payload, generated_by, created_at`,
      [
        req.tenant.id,
        type,
        title,
        JSON.stringify(params),
        JSON.stringify(built.summary),
        JSON.stringify(built.payload),
        req.user?.sub ?? null,
      ],
    );
    recordAudit({
      req, action: 'generate', resource: 'reports.report',
      resourceId: r.rows[0].id, payload: { type, range, summary: built.summary },
    });
    return r.rows[0];
  });
  created(res, row);
}
