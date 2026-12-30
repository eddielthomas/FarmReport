// =============================================================================
// /api/v1/farm/reports: making, listing and reading reports.
// -----------------------------------------------------------------------------
//   POST /farm/reports/generate {farm_id, type, period{start,end}}
//   GET  /farm/reports?farm_id&kind&before&limit   newest first, without their contents
//   GET  /farm/reports/:id
//
// 'field' is put together in report-field.mjs, 'executive-monthly' in report-executive.mjs.
// Neither invents a number: what is missing is said to be missing. Executive reports made
// before 19 December 2026 keep their first form (no `version`) and are shown as they were.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { q, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { requireCapability } from '../platform/catalogue.mjs';
import { hold, settle } from '../billing/credits.mjs';
import * as fieldReport from './report-field.mjs';
import * as executiveReport from './report-executive.mjs';
import { compose } from './report-executive-rules.mjs';
import { reportKinds } from './features.mjs';
import { queueReportEmails } from './report-schedule.mjs';
import { labelPart, reportPlacement, scopeOf } from './supplier-scope.mjs';
import { publicReference, referenceSql } from '../platform/demo-portfolio.mjs';

const REPORT_SELECT = `
  id, tenant_id, farm_id, type, title, period_start, period_end,
  status, summary, sections, artifact_url, artifact_urls, channels,
  generated_by, created_at, updated_at, whole_account, supplier_id`;

// A report kind: its place in the catalogue (who may make it, and its price), whether it
// is about one farm or the whole account, and what builds it. Features add their own
// (features.mjs). build(req, { farmId, periodStart, periodEnd, trigger, input }) →
// { title, summary, body, free? } | { empty: true } | null (no such farm). `free: true`: the
// report is stored but its credits are given back (a land report with a part not reached).
export async function reportKind(kind) {
  const own = { field: { capability: 'report.field', scope: 'farm', build: buildField, own: true },
    'executive-monthly': { capability: 'report.executive', scope: 'farm', build: buildExecutive, own: true } };
  if (typeof kind !== 'string') return null;
  if (Object.hasOwn(own, kind)) return own[kind];
  const more = await reportKinds();
  return Object.hasOwn(more, kind) ? more[kind] : null;
}

function parseTs(v, fallback) {
  if (v == null || v === '') return fallback;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

// --- LIST -------------------------------------------------------------------
// The report library (docs/core/report-library.md). Filters: one farm, one kind. Paging:
// `before` is the id of the last report already shown; the next page starts after it.
// Ask for one more than you show to learn whether there is another page. Rows hidden from
// the person (another customer, another supplier) are never counted or used as a cursor.
export const LIST_MAX = 200;
const KIND_RE = /^[a-z0-9][a-z0-9.-]{0,59}$/;
const KNOWN = new Set(['farm_id', 'kind', 'before', 'limit']);
// searchParams → { farmId, kind, before, limit } | { error }. Pure, tested on its own.
// Anything else is refused, so a misspelt filter (farmId, farm_id[]) never comes back
// as an unfiltered list that looks filtered.
export function libraryQuery(qs) {
  for (const k of qs.keys()) if (!KNOWN.has(k)) return { error: 'unknown_parameter' };
  const one = (k) => { const v = qs.getAll(k); return v.length > 1 ? undefined : (v[0] ?? ''); };
  const farmId = one('farm_id'); const kind = one('kind'); const before = one('before'); const limit = one('limit');
  if (farmId === undefined || (farmId && !UUID_RE.test(farmId))) return { error: 'invalid_farm_id' };
  if (kind === undefined || (kind && !KIND_RE.test(kind))) return { error: 'invalid_kind' };
  if (before === undefined || (before && !UUID_RE.test(before))) return { error: 'invalid_before' };
  if (limit === undefined || (limit && !/^[0-9]{1,3}$/.test(limit)) || (limit && (Number(limit) < 1 || Number(limit) > LIST_MAX))) return { error: 'invalid_limit' };
  return { farmId: farmId || null, kind: kind || null, before: before ? before.toLowerCase() : null, limit: limit ? Number(limit) : LIST_MAX };
}

export async function list(req, res) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  const asked = libraryQuery(new URL(req.url, 'http://x').searchParams);
  if (asked.error) return badReq(res, asked.error);
  const { farmId, kind, before, limit } = asked;

  const { rows } = await withTenantConn(req, (client) => client.query(
    `SELECT r.id, r.farm_id, f.name AS farm_name, r.type, r.title, r.period_start, r.period_end, r.status, r.summary, r.sections->>'kind' AS kind, r.created_at,
            r.whole_account, r.supplier_id, s.name AS supplier_name,
            -- A report kept from an archived farm (693): the farm is hidden, so it has no name here.
            (r.farm_id IS NOT NULL AND f.id IS NULL) AS farm_archived
       FROM farm.report r LEFT JOIN farm.farm_profile f ON f.id = r.farm_id AND f.tenant_id = r.tenant_id
       LEFT JOIN farm.supplier s ON s.id = r.supplier_id AND s.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND ($2::uuid IS NULL OR r.farm_id = $2) AND ($3::text IS NULL OR r.sections->>'kind' = $3)
        AND ($4::uuid IS NULL OR (r.created_at, r.id) < (SELECT b.created_at, b.id FROM farm.report b WHERE b.id = $4 AND b.tenant_id = $1))
      ORDER BY r.created_at DESC, r.id DESC LIMIT $5`, [req.tenant.id, farmId, kind, before, limit]));
  ok(res, rows);
}

// --- GET ONE ----------------------------------------------------------------
export async function get(req, res, id) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_report_id');
  const row = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${REPORT_SELECT} FROM farm.report WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id]);
    const found = r.rows[0] ?? null;
    // A report about a public reference farm, or about a whole account that holds one,
    // carries its banner (referenceSql; docs/core/demo-portfolio.md).
    if (found) {
      const { rows: [pr] } = await client.query(
        `SELECT ${referenceSql('$1::uuid', '$2::uuid')} AS ref`, [found.farm_id ?? null, req.tenant.id]);
      found.public_reference = publicReference(pr?.ref ?? null);
    }
    return found;
  });
  if (!row) return notFound(res);
  ok(res, row);
}

async function buildExecutive(req, { farmId, periodStart, periodEnd }) {
  const g = await executiveReport.gather(req, { farmId, start: periodStart, end: periodEnd });
  if (!g) return null;
  const body = compose(g);
  return body ? { title: `Executive summary: ${g.farm.name}`, summary: body.highlights.join(' '), body } : { empty: true };
}

async function buildField(req, { farmId, periodStart, periodEnd }) {
  const g = await fieldReport.gather(req, { farmId, start: periodStart, end: periodEnd });
  if (!g) return null;
  const body = fieldReport.compose(g);
  return body ? { title: `Field report: ${g.farm.name}`, summary: body.highlights.join(' '), body } : { empty: true };
}

// --- MAKE AND STORE -------------------------------------------------------------
// Used by the page and by the scheduler; `req` needs only `tenant.id`. No database
// connection is held while waiting for maps or forecasts. Emails to `recipients` are
// queued together with the report. → the row, null (no such farm) or { empty: true }.
// A row the build called free carries `free: true` (not stored, not sent).
export async function buildAndStoreReport(req, { farmId = null, kind, period, generatedBy = null, trigger = 'on-demand', recipients = [], input = null }) {
  const def = await reportKind(kind);
  if (!def) return null;
  // Whose it is: the whole account's, or one supplier's part (380_supplier_scope.sql).
  const placed = reportPlacement({ scope: scopeOf(req), reportScope: def.scope, kind });
  if (placed.refused) return null;
  const p = (period && typeof period === 'object') ? period : {};
  const periodEnd = parseTs(p.end, new Date().toISOString());
  const periodStart = parseTs(p.start, new Date(Date.parse(periodEnd) - 30 * 86_400_000).toISOString());
  let made = await def.build(req, { farmId, kind, periodStart, periodEnd, trigger, input });
  if (!made || made.empty) return made;
  // One supplier's part says so, so nobody reads it as the whole account's (docs/core/suppliers.md).
  if (placed.supplierId) {
    const { rows: [s] } = await withTenantConn(req, (c) => c.query('SELECT name FROM farm.supplier WHERE id = $1 AND tenant_id = $2', [placed.supplierId, req.tenant.id]));
    made = labelPart(made, kind, s?.name ?? null);
  }
  // A feature's report is always in the form the report page and shared links can show.
  const body = def.own ? made.body : { ...made.body, version: 2, kind };
  return withTenantConn(req, async (c) => {
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.report (tenant_id, farm_id, type, title, period_start, period_end, status, summary, sections, generated_by, whole_account, supplier_id)
       VALUES ($1, $2, $9, $3, $4, $5, 'final', $6, $7::jsonb, $8, $10, $11) RETURNING ${REPORT_SELECT}`,
      [req.tenant.id, farmId, String(made.title).slice(0, 200), periodStart, periodEnd, made.summary ?? null, JSON.stringify(body), generatedBy, trigger,
        placed.wholeAccount, placed.supplierId]);
    if (recipients.length) await queueReportEmails(c, req.tenant.id, row, recipients);
    if (made.free === true) Object.defineProperty(row, 'free', { value: true, enumerable: false });
    return row;
  });
}

// The same, paid for: credits are set aside first, kept if the report is made and
// returned if it is not, or if its build called it free (the hold is let go, not taken).
// → { row } (null: no such farm), { empty } or { refused, needed, available }
export async function buildPaidReport(req, opts) {
  const capability = (await reportKind(opts.kind))?.capability;
  if (!capability) return { row: null };
  const { rows } = await q('SELECT platform.credits_for($1, $2) AS credits', [capability, req.tenant.id]);
  const price = rows[0]?.credits ?? 0;
  const held = await hold(req, { capability, farmId: opts.farmId, ref: `report:${randomUUID()}`, min: price, max: price });
  if (held.refused) return { refused: true, needed: price, available: held.available };
  let row = null;
  try {
    row = await buildAndStoreReport(req, opts);
  } finally {
    await settle(req, held.id, row && !row.empty && row.free !== true ? price : 0);
  }
  return row?.empty ? { empty: true } : { row };
}

// --- GENERATE (HTTP) --------------------------------------------------------
export async function generate(req, res) {
  if (!farmGate(req, res, 'farm.report.generate', 'report:generate')) return;
  const body = (await readBody(req)) || {};
  const kind = body.type;
  const def = await reportKind(kind);
  if (!def) return badReq(res, 'invalid_type');
  const farmId = def.scope === 'farm' ? body.farm_id : null;
  if (def.scope === 'farm' && !UUID_RE.test(String(farmId ?? ''))) return badReq(res, 'farm_id_required');
  // The executive summary holds every supplier's figures: not for someone who sees one.
  if (reportPlacement({ scope: scopeOf(req), reportScope: def.scope, kind }).refused) return send(res, 403, { success: false, error: 'whole_account_only' });
  if (!(await requireCapability(req, res, def.capability, { farmId }))) return;
  // A farm this person cannot see is not found, before anything is charged or looked up.
  if (farmId && !(await withTenantConn(req, (c) => c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]))).rows.length) return notFound(res);
  const generatedBy = UUID_RE.test(String(req.user?.sub ?? '')) ? req.user.sub : null;

  const from = Date.parse(body.period?.start ?? ''); const to = Date.parse(body.period?.end ?? '') || Date.now();
  if (from && (from >= to || to - from > 400 * 86_400_000)) return badReq(res, 'invalid_period');
  const { row, empty, refused, needed, available } = await buildPaidReport(req, { farmId, kind, period: body.period, generatedBy, trigger: 'on-demand', input: body.input ?? null });
  if (refused) return send(res, 402, { success: false, error: 'not_enough_credits', needed, available });
  if (empty) return send(res, 422, { success: false, error: 'nothing_to_report' });   // and nothing charged
  if (!row) return notFound(res);

  recordAudit({ req, action: 'farm.report.generate', resource: 'farm.report', resourceId: row.id, payload: { farm_id: farmId, kind } });
  created(res, row);
}
