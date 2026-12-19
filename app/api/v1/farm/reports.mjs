// =============================================================================
// /api/v1/farm/reports: making, listing and reading reports.
// -----------------------------------------------------------------------------
//   POST /farm/reports/generate {farm_id, type, period{start,end}}
//   GET  /farm/reports?farm_id      newest first, without their contents
//   GET  /farm/reports/:id
//
// 'field' is put together in report-field.mjs. 'executive-monthly' still has its first,
// plainer form below. Neither invents a number: what is missing is said to be missing.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { q, withTenantConn } from '../db/pool.mjs';
import { readBody, ok, created, badReq, notFound, send } from '../http.mjs';
import { recordAudit } from '../audit.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { access, requireCapability } from '../platform/catalogue.mjs';
import { hold, settle } from '../billing/credits.mjs';
import { cropHealthByZone } from './crop-readings.mjs';
import { renderMeridianReport, aoiFromFarmBbox } from './meridian.mjs';
import * as fieldReport from './report-field.mjs';
import { reportKinds } from './features.mjs';
import { queueReportEmails } from './report-schedule.mjs';
import { labelPart, reportPlacement, scopeOf } from './supplier-scope.mjs';

const REPORT_SELECT = `
  id, tenant_id, farm_id, type, title, period_start, period_end,
  status, summary, sections, artifact_url, artifact_urls, channels,
  generated_by, created_at, updated_at, whole_account, supplier_id`;

// A report kind: its place in the catalogue (who may make it, and its price), whether it
// is about one farm or the whole account, and what builds it. Features add their own
// (features.mjs). build(req, { farmId, periodStart, periodEnd, trigger, input }) →
// { title, summary, body } | { empty: true } | null (no such farm).
export async function reportKind(kind) {
  const own = { field: { capability: 'report.field', scope: 'farm', build: buildField, own: true },
    'executive-monthly': { capability: 'report.executive', scope: 'farm', build: buildExecutive, own: true } };
  if (typeof kind !== 'string') return null;
  if (Object.hasOwn(own, kind)) return own[kind];
  const more = await reportKinds();
  return Object.hasOwn(more, kind) ? more[kind] : null;
}

const NO_OBS_NOTE =
  'No satellite readings for this period yet.';

function parseTs(v, fallback) {
  if (v == null || v === '') return fallback;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

// --- LIST -------------------------------------------------------------------
export async function list(req, res) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  const qs = new URL(req.url, 'http://x').searchParams;
  const farmId = qs.get('farm_id');
  if (farmId && !UUID_RE.test(farmId)) return badReq(res, 'invalid_farm_id');

  const { rows } = await withTenantConn(req, (client) => client.query(
    `SELECT r.id, r.farm_id, f.name AS farm_name, r.type, r.title, r.period_start, r.period_end, r.status, r.summary, r.sections->>'kind' AS kind, r.created_at,
            r.whole_account, r.supplier_id, s.name AS supplier_name
       FROM farm.report r LEFT JOIN farm.farm_profile f ON f.id = r.farm_id AND f.tenant_id = r.tenant_id
       LEFT JOIN farm.supplier s ON s.id = r.supplier_id AND s.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND ($2::uuid IS NULL OR r.farm_id = $2) ORDER BY r.created_at DESC LIMIT 200`, [req.tenant.id, farmId ?? null]));
  ok(res, rows);
}

// --- GET ONE ----------------------------------------------------------------
export async function get(req, res, id) {
  if (!farmGate(req, res, 'farm.report.read', 'farm:view')) return;
  if (!UUID_RE.test(id)) return badReq(res, 'invalid_report_id');
  const row = await withTenantConn(req, async (client) => {
    const r = await client.query(
      `SELECT ${REPORT_SELECT} FROM farm.report WHERE id = $1 AND tenant_id = $2`, [id, req.tenant.id]);
    return r.rows[0] ?? null;
  });
  if (!row) return notFound(res);
  ok(res, row);
}

// Everything a report reads from the database, in one short transaction.
async function gatherReportData(client, { tenantId, farmId, kind, periodStart, periodEnd }) {
  const farmR = await client.query(
    `SELECT id, name, farm_types, crops, total_area_ha, timezone, currency,
            signal_source, aoi_west, aoi_south, aoi_east, aoi_north, status, supplier_id
       FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2`, [farmId, tenantId]);
  if (farmR.rows.length === 0) return null;
  const farm = farmR.rows[0];

  const zonesR = await client.query(
    `SELECT id, name, type, intent FROM farm.zone WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at`, [farmId, tenantId]);
  const parcelR = await client.query(
    `SELECT count(*)::int AS n, COALESCE(sum(area_ha), 0) AS area_ha FROM farm.parcel WHERE farm_id = $1 AND tenant_id = $2`, [farmId, tenantId]);
  const obsR = await client.query(
    `SELECT measurement, count(*)::int AS n FROM farm.observation
      WHERE farm_id = $1 AND tenant_id = $4 AND (acquired_at IS NULL OR acquired_at BETWEEN $2 AND $3)
      GROUP BY measurement`, [farmId, periodStart, periodEnd, tenantId]);
  const alertR = await client.query(
    `SELECT status, count(*)::int AS n FROM farm.alert WHERE farm_id = $1 AND tenant_id = $2 GROUP BY status`, [farmId, tenantId]);

  let portfolio = null; let suppliers = [];
  if (kind === 'executive-monthly') {
    const pr = await client.query(
      `SELECT supplier_count, region_count, farm_count, avg_risk_score, max_risk_score, revenue_at_risk_usd
         FROM farm.v_buyer_rollup WHERE tenant_id = $1`, [tenantId]);
    portfolio = pr.rows[0] ?? null;
    const sr = await client.query(
      `SELECT supplier_name, farm_count, avg_risk_score, max_risk_score, revenue_at_risk_usd
         FROM farm.v_supplier_rollup WHERE tenant_id = $1
        ORDER BY max_risk_score DESC NULLS LAST, supplier_name`, [tenantId]);
    suppliers = sr.rows;
  }

  const alertCounts = { open: 0, ack: 0, resolved: 0, suppressed: 0, total: 0 };
  for (const a of alertR.rows) { alertCounts[a.status] = a.n; alertCounts.total += a.n; }
  const cropHealth = await cropHealthByZone(client, { tenantId, farmId, from: periodStart, to: periodEnd });
  return { farm, cropHealth, zones: zonesR.rows, parcels: parcelR.rows[0], obsByMeasurement: obsR.rows, alertCounts, portfolio, suppliers };
}

// --- EXECUTIVE (first form) ---------------------------------------------------
async function buildExecutive(req, { farmId, kind, periodStart, periodEnd, trigger }) {
  const tenantId = req.tenant.id;
  const gathered = await withTenantConn(req, (client) =>
    gatherReportData(client, { tenantId, farmId, kind, periodStart, periodEnd }));
  if (!gathered) return null;
  const { farm, cropHealth, zones, parcels, obsByMeasurement, alertCounts, portfolio, suppliers } = gathered;
  const obsTotal = obsByMeasurement.reduce((a, r) => a + r.n, 0);

  const dataQuality = [];
  if (obsTotal === 0) dataQuality.push(NO_OBS_NOTE);

  const sections = [];
  sections.push({ key: 'overview', title: 'Farm Overview', data: {
    name: farm.name, status: farm.status, farm_types: farm.farm_types, crops: farm.crops,
    total_area_ha: farm.total_area_ha, parcels: parcels.n, parcel_area_ha: parcels.area_ha,
    timezone: farm.timezone, currency: farm.currency, signal_source: farm.signal_source,
    aoi: { west: farm.aoi_west, south: farm.aoi_south, east: farm.aoi_east, north: farm.aoi_north } } });
  sections.push({ key: 'zones', title: 'Zones & Operator Intent',
    data: { zone_count: zones.length, zones: zones.map((z) => ({ id: z.id, name: z.name, type: z.type, intent: z.intent })) },
    notes: zones.length === 0 ? ['No zones defined yet — add zones with intent to drive alerting.'] : [] });
  sections.push({ key: 'observations', title: 'Satellite Observations',
    data: { period: { start: periodStart, end: periodEnd }, total: obsTotal, by_measurement: Object.fromEntries(obsByMeasurement.map((o) => [o.measurement, o.n])) },
    data_quality: obsTotal === 0 ? [NO_OBS_NOTE] : [] });
  if (cropHealth.some((z) => z.readings.length)) {
    sections.push({ key: 'crop_health', title: 'Crop Health',
      data: { zones: cropHealth.map((z) => ({
        zone: z.name,
        latest_ndvi: z.latest ? Number(z.latest.value.toFixed(2)) : null,
        reading_date: z.latest ? z.latest.date.slice(0, 10) : null,
        change: z.change === null ? null : Number(z.change.toFixed(2)),
        compared_with: z.since ? z.since.slice(0, 10) : null,
        readings_used: z.readings.filter((r) => r.status === 'ok').length,
      })) },
      notes: [
        'NDVI is a greenness index from free Sentinel-2 satellite images, averaged over each zone. Higher means more green cover. It has not been checked against field measurements on this farm.',
        ...cropHealth.filter((z) => z.unconfirmed).map((z) => `${z.name}: the newest pass shows a sharp drop that no second clear pass has confirmed yet, so it is not used here.`),
      ] });
  }
  sections.push({ key: 'alerts', title: 'Alerts', data: alertCounts,
    notes: alertCounts.total === 0 ? ['No alerts on record.'] : [] });
  if (kind === 'executive-monthly') {
    sections.push({ key: 'portfolio', title: 'Supply-Chain Portfolio',
      data: portfolio ?? { supplier_count: 0, region_count: 0, farm_count: 0, avg_risk_score: null, max_risk_score: null, revenue_at_risk_usd: 0 },
      suppliers: suppliers.map((s) => ({ supplier_name: s.supplier_name, farm_count: s.farm_count, avg_risk_score: s.avg_risk_score, max_risk_score: s.max_risk_score, revenue_at_risk_usd: s.revenue_at_risk_usd })),
      data_quality: (portfolio && Number(portfolio.avg_risk_score) > 0) ? [] : ['Risk scores are 0/absent until the rollup worker computes from real observations (P3.5).'] });
  }

  // --- Meridian intelligence (gateway meridian_render, graceful) -------------
  // Wrap the AlphaGeo Meridian render engine: trigger a render for the farm AOI +
  // period, then attach its findings/rasters + honest tier. Degrades to a "pending"
  // note when the farm has no boundary or the gateway is unconfigured/unreachable
  // (renderMeridianReport returns null) — the report still ships from local data.
  const meridianAoi = (await access({ tenant: req.tenant }, 'gateway-scan', { farmId })) === 'ok' ? aoiFromFarmBbox(farm) : null;
  let meridian = null;
  if (meridianAoi) {
    meridian = await renderMeridianReport({
      aoi: meridianAoi,
      period: { start: periodStart, end: periodEnd },
      title: `${farm.name} — ${kind === 'executive-monthly' ? 'Executive' : 'Field'}`,
      trigger,
    });
  }
  if (meridian?.findings.length) {
    if (meridian.tier) dataQuality.push(`Meridian tier: ${meridian.tier}${meridian.tier === 'DRAFT-PENDING' ? ' (render pending real evidence)' : ''}.`);
    sections.push({ key: 'meridian', title: 'Meridian Intelligence',
      data: { report_id: meridian.report_id, tier: meridian.tier, status: meridian.status,
        finding_count: meridian.findings.length, raster_count: meridian.raster_links.length,
        summary: meridian.summary },
      findings: meridian.findings, raster_links: meridian.raster_links,
      notes: meridian.findings.length === 0 ? ['Meridian returned no findings yet — tier carried verbatim; not fabricated.'] : [] });
  }

  return { title: `Executive Monthly Report — ${farm.name}`,
    summary: `Executive supply-chain summary for ${farm.name}. ${obsTotal} observation(s) in period; ${alertCounts.total} alert(s).`,
    body: { kind, trigger, data_quality: dataQuality, sections } };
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
// queued together with the report. → the row, null (no such farm) or { empty: true }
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
    return row;
  });
}

// The same, paid for: credits are set aside first, kept if the report is made and
// returned if it is not. → { row } (null: no such farm), { empty } or { refused, needed, available }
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
    await settle(req, held.id, row && !row.empty ? price : 0);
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
