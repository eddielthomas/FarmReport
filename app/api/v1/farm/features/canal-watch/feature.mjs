// =============================================================================
// canal-watch: Canal and grade watch. Which canal and ditch sections to survey first.
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/canal-watch                           the suggested survey order (everyone)
//   GET    /farm/farms/:farmId/canal-watch/sections/:sectionId       one section's records (everyone)
//   GET    /farm/farms/:farmId/canal-watch/studio-lines              lines drawn in the Studio to copy (managers)
//   POST   /farm/farms/:farmId/canal-watch/sections                  { name, kind, lining?, note?, path? | from_twin? }
//   PUT    /farm/farms/:farmId/canal-watch/sections/:sectionId       any of those; path null takes the line away
//   DELETE /farm/farms/:farmId/canal-watch/sections/:sectionId       with its elevations, balances and plan
//   POST   /farm/farms/:farmId/canal-watch/structures                { name, kind, section_id?, station_ft?, note? }
//   DELETE /farm/farms/:farmId/canal-watch/structures/:structureId
//   POST   /farm/farms/:farmId/canal-watch/sections/:sectionId/surveys    one recorded elevation
//   DELETE /farm/farms/:farmId/canal-watch/surveys/:surveyId
//   POST   /farm/farms/:farmId/canal-watch/sections/:sectionId/balances   one period's water balance
//   DELETE /farm/farms/:farmId/canal-watch/balances/:balanceId
//   PUT    /farm/farms/:farmId/canal-watch/sections/:sectionId/survey-plan   { due_day? }
//   DELETE /farm/farms/:farmId/canal-watch/sections/:sectionId/survey-plan
//
// The order is labelled "Needs checking before use" everywhere: it has not been checked
// against real surveys. It suggests where to survey first and never says a grade changed
// or where water went. Rules and words: rules.mjs. Notes: docs/features/canal-watch.md.
// Ground movement is the AGEO experimenter's (science estimates, kind los_mm), shown only
// to customers whose plan has ground-iq; this app processes no radar image (decision D1).
// Elevations and balances are the farm's own records: recording them and using them needs
// the farm's data agreement (farm.farm_consent). The inventory itself does not.
// A customer sees only observed rows; a demo account also sees labelled other origins.
// Off unless FARM_RF2=1, like every RF2 view.
// =============================================================================

import { withTenantConn, ok, created, badReq, notFound, send, readBody, recordAudit, access, actor, farmOf } from '../../kit.mjs';
import { rf2On, consentOf, visibleOrigins, unavailable } from '../_rf2/shared.mjs';
import { LIMITS, cleanSection, cleanStructure, cleanSurvey, cleanBalance, cleanPlan, pathFromTwin, pathLengthM, FT_PER_M } from './rules.mjs';
import { pageView, recordsView, sectionOut, structureOut } from './view.mjs';
import {
  sectionsOf, sectionOf, structuresOf, plansOf, crossingsOf, groundOf, surveysOf, balancesOf, studioLinesOf, studioLineOf, countOf,
} from './store.mjs';

const CAP = 'canal-watch';
const GROUND = 'ground-iq';        // whose figures are used, only when the customer's plan has it
const STUDIO = 'twin-objects';     // whose lines may be copied, only when the customer's plan has it

// Asked as the customer, never as staff who may be looking: what the plan gives, nothing more.
const asCustomer = (req, capability, farmId) => access({ tenant: req.tenant }, capability, { farmId, reading: true, looking: true });

const fail = (res, status, error, extra = {}) => send(res, status, { success: false, error, ...extra });
const noConsent = (res) => fail(res, 409, 'no_consent', { data: unavailable('no_consent') });

// A JSON object, or why not. Lines can be long, so sections take more.
async function bodyOf(req, limit = 16 * 1024) {
  try {
    const b = await readBody(req, { limit });
    if (b === null || typeof b !== 'object' || Array.isArray(b) || Buffer.isBuffer(b)) return { status: 400, error: 'invalid_body' };
    return { body: b };
  } catch (e) {
    return e?.status === 413 ? { status: 413, error: 'body_too_large' } : { status: 400, error: 'invalid_body' };
  }
}

// What a handler inside the transaction answers: { data } or { status, error }.
const answer = (res, out, status = 200) => {
  if (!out) return notFound(res);
  if (out.error === 'no_consent') return noConsent(res);
  if (out.error) return fail(res, out.status ?? 400, out.error, out.extra ?? {});
  return status === 201 && out.changed !== false ? created(res, out.data) : ok(res, out.data);
};

// --- reading --------------------------------------------------------------------------
async function show(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const groundAccess = (await asCustomer(req, GROUND, farmId)) === 'ok' ? 'ok' : 'not_in_plan';
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
    const [sections, structures, plans, crossings] = [
      await sectionsOf(c, tenantId, farmId), await structuresOf(c, tenantId, farmId), await plansOf(c, tenantId, farmId), await crossingsOf(c, tenantId, farmId)];
    // The farm's own records are used only with its agreement. Nothing is read without it.
    if (!(await consentOf(c, farmId, tenantId))) return pageView({ sections, structures, plans, crossings, consent: false, groundAccess });
    const origins = await visibleOrigins(c, tenantId);
    return pageView({
      sections, structures, plans, crossings, consent: true, demo: origins.length > 1, groundAccess,
      ground: groundAccess === 'ok' ? await groundOf(c, tenantId, farmId, origins) : new Map(),
      surveys: await surveysOf(c, tenantId, farmId, origins), balances: await balancesOf(c, tenantId, farmId, origins),
    });
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function records(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const section = await sectionOf(c, tenantId, farmId, sectionId);
    if (!section) return null;
    const structures = await structuresOf(c, tenantId, farmId);
    const crossings = (await crossingsOf(c, tenantId, farmId, sectionId)).get(sectionId) ?? [];
    if (!(await consentOf(c, farmId, tenantId))) return recordsView({ section, structures, crossings, consent: false });
    const origins = await visibleOrigins(c, tenantId);
    return recordsView({
      section, structures, crossings, consent: true,
      surveys: (await surveysOf(c, tenantId, farmId, origins, sectionId)).get(sectionId) ?? [],
      balances: (await balancesOf(c, tenantId, farmId, origins, sectionId)).get(sectionId) ?? [],
    });
  });
  if (!out) return notFound(res);
  ok(res, out);
}

async function studioLines(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const mayCopy = (await asCustomer(req, STUDIO, farmId)) === 'ok';
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!mayCopy) return { available: false, lines: [] };
    const lines = (await studioLinesOf(c, tenantId, farmId)).map((t) => {
      const p = pathFromTwin(t.geometry);
      return p.error ? null : { id: t.id, name: t.name, length_ft: Math.round(pathLengthM(p.value.coordinates) * FT_PER_M) };
    }).filter(Boolean);
    return { available: true, lines };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// --- sections ---------------------------------------------------------------------------
// The line a request asks for: pasted GeoJSON, or copied from a Studio line on this farm.
async function linePlan(c, req, farmId, v) {
  if (v.from_twin) {
    if ((await asCustomer(req, STUDIO, farmId)) !== 'ok') return { error: 'twin_not_found', status: 404 };
    const twin = await studioLineOf(c, req.tenant.id, farmId, v.from_twin);
    if (!twin) return { error: 'twin_not_found', status: 404 };
    const p = pathFromTwin(twin.geometry);
    if (p.error) return { error: p.error, status: 400 };
    return { path: p.value, from: 'studio', twinId: twin.id, twinName: twin.name.slice(0, 200) };
  }
  if (v.path === undefined) return null;   // nothing asked about the line
  if (v.path === null) return { path: null, from: null, twinId: null, twinName: null };
  return { path: v.path, from: 'pasted', twinId: null, twinName: null };
}

async function createSection(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req, 512 * 1024);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanSection(b.body);
  if (v.error) return badReq(res, v.error);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const line = await linePlan(c, req, farmId, v.value);
    if (line?.error) return line;
    const want = { ...v.value, path: line?.path ?? null, path_from: line?.from ?? null, from_twin_id: line?.twinId ?? null, from_twin_name: line?.twinName ?? null };
    const geo = want.path ? JSON.stringify(want.path) : null;
    // The same section again (a retry, a double click) is the same section.
    const { rows: [same] } = await c.query(
      `SELECT s.id, s.name = $4 AND s.kind = $5 AND s.lining = $6 AND s.note IS NOT DISTINCT FROM $7
              AND ST_AsBinary(s.path) IS NOT DISTINCT FROM ST_AsBinary(ST_GeomFromGeoJSON($8::text)::geography) AS same
         FROM farm.canal_section s WHERE s.tenant_id = $1 AND s.farm_id = $2 AND lower(s.name) = lower($3)`,
      [tenantId, farmId, want.name, want.name, want.kind, want.lining, want.note, geo]);
    if (same) return same.same ? { data: { section: sectionOut(await sectionOf(c, tenantId, farmId, same.id)) }, changed: false } : { status: 409, error: 'name_taken' };
    if ((await countOf(c, 'canal_section', tenantId, farmId)) >= LIMITS.sections) return { status: 422, error: `at_most_${LIMITS.sections}_sections` };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.canal_section (tenant_id, farm_id, name, kind, lining, note, path, path_from, from_twin_id, from_twin_name, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, ST_GeomFromGeoJSON($7::text)::geography, $8, $9, $10, $11, $11)
       ON CONFLICT (tenant_id, farm_id, name) DO NOTHING RETURNING id`,
      [tenantId, farmId, want.name, want.kind, want.lining, want.note, geo, want.path_from, want.from_twin_id, want.from_twin_name, actor(req)]);
    if (!row) return { status: 409, error: 'name_taken' };
    return { data: { section: sectionOut(await sectionOf(c, tenantId, farmId, row.id)) }, id: row.id, from: want.path_from };
  });
  if (out?.data && out.changed !== false) recordAudit({ req, action: 'farm.canal.section.created', resource: 'farm.canal_section', resourceId: out.id, payload: { farm: farmId, line: out.from } });
  answer(res, out, 201);
}

async function updateSection(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req, 512 * 1024);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanSection(b.body, { partial: true });
  if (v.error) return badReq(res, v.error);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [cur] } = await c.query(
      `SELECT id, name, kind, lining, note FROM farm.canal_section WHERE tenant_id = $1 AND farm_id = $2 AND id = $3 FOR UPDATE`,
      [tenantId, farmId, sectionId]);
    if (!cur) return null;
    const line = await linePlan(c, req, farmId, v.value);
    if (line?.error) return line;
    const next = {
      name: v.value.name ?? cur.name, kind: v.value.kind ?? cur.kind, lining: v.value.lining ?? cur.lining,
      note: v.value.note !== undefined ? v.value.note : cur.note,
    };
    if (next.name.toLowerCase() !== cur.name.toLowerCase()) {
      const { rows: [taken] } = await c.query('SELECT 1 FROM farm.canal_section WHERE tenant_id = $1 AND farm_id = $2 AND lower(name) = lower($3) AND id <> $4', [tenantId, farmId, next.name, sectionId]);
      if (taken) return { status: 409, error: 'name_taken' };
    }
    // The line is touched only when the request names one, so an unchanged line is never rewritten.
    const geo = line?.path ? JSON.stringify(line.path) : null;
    const { rows: [diff] } = await c.query(
      `SELECT NOT ($2 = name AND $3 = kind AND $4 = lining AND note IS NOT DISTINCT FROM $5
                   AND (NOT $6::boolean OR (ST_AsBinary(path) IS NOT DISTINCT FROM ST_AsBinary(ST_GeomFromGeoJSON($7::text)::geography)
                        AND path_from IS NOT DISTINCT FROM $8 AND from_twin_id IS NOT DISTINCT FROM $9))) AS changed
         FROM farm.canal_section WHERE id = $1`,
      [sectionId, next.name, next.kind, next.lining, next.note, !!line, geo, line?.from ?? null, line?.twinId ?? null]);
    if (diff.changed) {
      await c.query(
        `UPDATE farm.canal_section SET name = $4, kind = $5, lining = $6, note = $7,
                path = CASE WHEN $8::boolean THEN ST_GeomFromGeoJSON($9::text)::geography ELSE path END,
                path_from = CASE WHEN $8::boolean THEN $10 ELSE path_from END,
                from_twin_id = CASE WHEN $8::boolean THEN $11 ELSE from_twin_id END,
                from_twin_name = CASE WHEN $8::boolean THEN $12 ELSE from_twin_name END,
                updated_by = $13, updated_at = now()
          WHERE tenant_id = $1 AND farm_id = $2 AND id = $3`,
        [tenantId, farmId, sectionId, next.name, next.kind, next.lining, next.note, !!line, geo, line?.from ?? null, line?.twinId ?? null, line?.twinName ?? null, actor(req)]);
    }
    return { data: { section: sectionOut(await sectionOf(c, tenantId, farmId, sectionId)), changed: diff.changed }, changed: diff.changed, lineChanged: !!line };
  });
  if (out?.data && out.changed) recordAudit({ req, action: 'farm.canal.section.updated', resource: 'farm.canal_section', resourceId: sectionId, payload: { farm: farmId, line: out.lineChanged } });
  answer(res, out);
}

async function deleteSection(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [n] } = await c.query(
      `SELECT (SELECT count(*)::int FROM farm.canal_survey_point WHERE tenant_id = $1 AND section_id = $2) AS surveys,
              (SELECT count(*)::int FROM farm.canal_balance WHERE tenant_id = $1 AND section_id = $2) AS balances`, [tenantId, sectionId]);
    const { rowCount } = await c.query('DELETE FROM farm.canal_section WHERE tenant_id = $1 AND farm_id = $2 AND id = $3', [tenantId, farmId, sectionId]);
    return rowCount ? { data: { removed: true, surveys: n.surveys, balances: n.balances } } : null;
  });
  if (out?.data) recordAudit({ req, action: 'farm.canal.section.deleted', resource: 'farm.canal_section', resourceId: sectionId, payload: { farm: farmId, surveys: out.data.surveys, balances: out.data.balances } });
  answer(res, out);
}

// --- structures ---------------------------------------------------------------------------
async function createStructure(req, res, { farmId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanStructure(b.body);
  if (v.error) return badReq(res, v.error);
  const s = v.value;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (s.section_id && !(await sectionOf(c, tenantId, farmId, s.section_id))) return { status: 404, error: 'section_not_found' };
    const { rows: [same] } = await c.query(
      `SELECT id, section_id IS NOT DISTINCT FROM $4::uuid AND name = $3 AND kind = $5 AND station_ft IS NOT DISTINCT FROM $6::float8 AND note IS NOT DISTINCT FROM $7 AS same
         FROM farm.canal_structure WHERE tenant_id = $1 AND farm_id = $2 AND lower(name) = lower($3)`,
      [tenantId, farmId, s.name, s.section_id, s.kind, s.station_ft, s.note]);
    if (same) return same.same ? { data: { structure: structureOut({ id: same.id, ...s }) }, changed: false } : { status: 409, error: 'name_taken' };
    if ((await countOf(c, 'canal_structure', tenantId, farmId)) >= LIMITS.structures) return { status: 422, error: `at_most_${LIMITS.structures}_structures` };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.canal_structure (tenant_id, farm_id, section_id, name, kind, station_ft, note, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (tenant_id, farm_id, name) DO NOTHING RETURNING id`,
      [tenantId, farmId, s.section_id, s.name, s.kind, s.station_ft, s.note, actor(req)]);
    if (!row) return { status: 409, error: 'name_taken' };
    return { data: { structure: structureOut({ id: row.id, ...s }) }, id: row.id };
  });
  if (out?.data && out.changed !== false) recordAudit({ req, action: 'farm.canal.structure.created', resource: 'farm.canal_structure', resourceId: out.id, payload: { farm: farmId, kind: s.kind } });
  answer(res, out, 201);
}

async function deleteStructure(req, res, { farmId, structureId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rowCount } = await c.query('DELETE FROM farm.canal_structure WHERE tenant_id = $1 AND farm_id = $2 AND id = $3', [tenantId, farmId, structureId]);
    return rowCount ? { data: { removed: true } } : null;
  });
  if (out?.data) recordAudit({ req, action: 'farm.canal.structure.deleted', resource: 'farm.canal_structure', resourceId: structureId, payload: { farm: farmId } });
  answer(res, out);
}

// --- records: elevations and balances ------------------------------------------------------
// The section must be this farm's, and the farm must have agreed to its records being used.
async function recordable(c, req, farmId, sectionId) {
  if (!(await farmOf(c, farmId, req.tenant.id))) return null;
  if (!(await sectionOf(c, req.tenant.id, farmId, sectionId))) return null;
  if (!(await consentOf(c, farmId, req.tenant.id))) return { error: 'no_consent' };
  return { ok: true };
}

const SAME_SURVEY = ['station_ft', 'elevation_ft', 'accuracy_ft', 'method'];
async function recordSurvey(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanSurvey(b.body);
  if (v.error) return badReq(res, v.error);
  const p = v.value;
  const out = await withTenantConn(req, async (c) => {
    const ready = await recordable(c, req, farmId, sectionId);
    if (!ready || ready.error) return ready;
    const key = [tenantId, sectionId, p.point_label, p.measured, p.source, p.datum, p.surveyed_on];
    const { rows: [had] } = await c.query(
      `SELECT id, station_ft, elevation_ft, accuracy_ft, method FROM farm.canal_survey_point
        WHERE tenant_id = $1 AND section_id = $2 AND point_label = $3 AND measured = $4 AND source = $5 AND datum = $6 AND surveyed_on = $7`, key);
    if (had) return SAME_SURVEY.every((k) => (had[k] ?? null) === (p[k] ?? null)) ? { data: { id: had.id, changed: false }, changed: false } : { status: 409, error: 'already_recorded' };
    if ((await countOf(c, 'canal_survey_point', tenantId, farmId)) >= LIMITS.surveys) return { status: 422, error: `at_most_${LIMITS.surveys}_elevations` };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.canal_survey_point (tenant_id, farm_id, section_id, point_label, station_ft, measured, source, elevation_ft, accuracy_ft, datum, surveyed_on, method, origin, entered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'observed', $13)
       ON CONFLICT (tenant_id, section_id, point_label, measured, source, datum, surveyed_on) DO NOTHING RETURNING id`,
      [tenantId, farmId, sectionId, p.point_label, p.station_ft, p.measured, p.source, p.elevation_ft, p.accuracy_ft, p.datum, p.surveyed_on, p.method, actor(req)]);
    if (!row) return { status: 409, error: 'already_recorded' };
    return { data: { id: row.id, changed: true } };
  });
  if (out?.data?.changed) recordAudit({ req, action: 'farm.canal.survey.recorded', resource: 'farm.canal_survey_point', resourceId: out.data.id, payload: { farm: farmId, section: sectionId, source: p.source } });
  answer(res, out, 201);
}

const SAME_BALANCE = ['inflow_af', 'outflow_af', 'taken_out_af', 'in_accuracy_pct', 'out_accuracy_pct', 'taken_out_accuracy_pct', 'in_structure_id', 'out_structure_id', 'note'];
async function recordBalance(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanBalance(b.body);
  if (v.error) return badReq(res, v.error);
  const x = v.value;
  const out = await withTenantConn(req, async (c) => {
    const ready = await recordable(c, req, farmId, sectionId);
    if (!ready || ready.error) return ready;
    for (const id of [x.in_structure_id, x.out_structure_id].filter(Boolean)) {
      const { rows: [s] } = await c.query('SELECT 1 FROM farm.canal_structure WHERE tenant_id = $1 AND farm_id = $2 AND id = $3', [tenantId, farmId, id]);
      if (!s) return { status: 404, error: 'structure_not_found' };
    }
    const { rows: [had] } = await c.query(
      `SELECT id, ${SAME_BALANCE.join(', ')} FROM farm.canal_balance WHERE tenant_id = $1 AND section_id = $2 AND from_day = $3 AND to_day = $4`,
      [tenantId, sectionId, x.from_day, x.to_day]);
    if (had) return SAME_BALANCE.every((k) => (had[k] ?? null) === (x[k] ?? null)) ? { data: { id: had.id, changed: false }, changed: false } : { status: 409, error: 'already_recorded' };
    if ((await countOf(c, 'canal_balance', tenantId, farmId)) >= LIMITS.balances) return { status: 422, error: `at_most_${LIMITS.balances}_balances` };
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.canal_balance (tenant_id, farm_id, section_id, from_day, to_day, inflow_af, outflow_af, taken_out_af,
              in_accuracy_pct, out_accuracy_pct, taken_out_accuracy_pct, in_structure_id, out_structure_id, note, origin, entered_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'observed', $15)
       ON CONFLICT (tenant_id, section_id, from_day, to_day) DO NOTHING RETURNING id`,
      [tenantId, farmId, sectionId, x.from_day, x.to_day, x.inflow_af, x.outflow_af, x.taken_out_af, x.in_accuracy_pct, x.out_accuracy_pct,
        x.taken_out_accuracy_pct, x.in_structure_id, x.out_structure_id, x.note, actor(req)]);
    if (!row) return { status: 409, error: 'already_recorded' };
    return { data: { id: row.id, changed: true } };
  });
  if (out?.data?.changed) recordAudit({ req, action: 'farm.canal.balance.recorded', resource: 'farm.canal_balance', resourceId: out.data.id, payload: { farm: farmId, section: sectionId } });
  answer(res, out, 201);
}

// Taking a record out needs no agreement: a farm can always remove what it typed in.
const remover = (table, action) => async (req, res, params) => {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const id = params.surveyId ?? params.balanceId;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, params.farmId, tenantId))) return null;
    const origins = await visibleOrigins(c, tenantId);
    const { rowCount } = await c.query(`DELETE FROM farm.${table} WHERE tenant_id = $1 AND farm_id = $2 AND id = $3 AND origin = ANY($4::text[])`, [tenantId, params.farmId, id, origins]);
    return rowCount ? { data: { removed: true } } : null;
  });
  if (out?.data) recordAudit({ req, action, resource: `farm.${table}`, resourceId: id, payload: { farm: params.farmId } });
  answer(res, out);
};

// --- survey plan ------------------------------------------------------------------------------
async function setPlan(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const b = await bodyOf(req);
  if (b.error) return fail(res, b.status, b.error);
  const v = cleanPlan(b.body);
  if (v.error) return badReq(res, v.error);
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!(await sectionOf(c, tenantId, farmId, sectionId))) return null;
    const { rows: [had] } = await c.query('SELECT due_day::text AS due_day FROM farm.canal_survey_plan WHERE tenant_id = $1 AND section_id = $2 FOR UPDATE', [tenantId, sectionId]);
    if (had && (had.due_day ?? null) === v.value.due_day) return { data: { due_day: had.due_day, changed: false }, changed: false };
    await c.query(
      `INSERT INTO farm.canal_survey_plan (section_id, tenant_id, farm_id, due_day, planned_by) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (section_id) DO UPDATE SET due_day = EXCLUDED.due_day WHERE canal_survey_plan.tenant_id = EXCLUDED.tenant_id`,
      [sectionId, tenantId, farmId, v.value.due_day, actor(req)]);
    return { data: { due_day: v.value.due_day, changed: true }, changed: true };
  });
  if (out?.changed) recordAudit({ req, action: 'farm.canal.plan.set', resource: 'farm.canal_survey_plan', resourceId: sectionId, payload: { farm: farmId, due_day: v.value.due_day } });
  answer(res, out);
}

async function clearPlan(req, res, { farmId, sectionId }) {
  if (!rf2On()) return notFound(res);
  const tenantId = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!(await sectionOf(c, tenantId, farmId, sectionId))) return null;
    const { rowCount } = await c.query('DELETE FROM farm.canal_survey_plan WHERE tenant_id = $1 AND farm_id = $2 AND section_id = $3', [tenantId, farmId, sectionId]);
    return { data: { removed: rowCount > 0 }, changed: rowCount > 0 };
  });
  if (out?.changed) recordAudit({ req, action: 'farm.canal.plan.cleared', resource: 'farm.canal_survey_plan', resourceId: sectionId, payload: { farm: farmId } });
  answer(res, out);
}

const base = '/farm/farms/:farmId/canal-watch';
const ROUTES = [
  { method: 'GET', path: base, capability: CAP, reading: true, needs: 'view', handler: show },
  { method: 'GET', path: `${base}/sections/:sectionId`, capability: CAP, reading: true, needs: 'view', handler: records },
  { method: 'GET', path: `${base}/studio-lines`, capability: CAP, needs: 'setup', handler: studioLines },
  { method: 'POST', path: `${base}/sections`, capability: CAP, needs: 'setup', handler: createSection },
  { method: 'PUT', path: `${base}/sections/:sectionId`, capability: CAP, needs: 'setup', handler: updateSection },
  { method: 'DELETE', path: `${base}/sections/:sectionId`, capability: CAP, needs: 'setup', handler: deleteSection },
  { method: 'POST', path: `${base}/structures`, capability: CAP, needs: 'setup', handler: createStructure },
  { method: 'DELETE', path: `${base}/structures/:structureId`, capability: CAP, needs: 'setup', handler: deleteStructure },
  { method: 'POST', path: `${base}/sections/:sectionId/surveys`, capability: CAP, needs: 'setup', handler: recordSurvey },
  { method: 'DELETE', path: `${base}/surveys/:surveyId`, capability: CAP, needs: 'setup', handler: remover('canal_survey_point', 'farm.canal.survey.deleted') },
  { method: 'POST', path: `${base}/sections/:sectionId/balances`, capability: CAP, needs: 'setup', handler: recordBalance },
  { method: 'DELETE', path: `${base}/balances/:balanceId`, capability: CAP, needs: 'setup', handler: remover('canal_balance', 'farm.canal.balance.deleted') },
  { method: 'PUT', path: `${base}/sections/:sectionId/survey-plan`, capability: CAP, needs: 'setup', handler: setPlan },
  { method: 'DELETE', path: `${base}/sections/:sectionId/survey-plan`, capability: CAP, needs: 'setup', handler: clearPlan },
];

export default {
  name: CAP,
  // With FARM_RF2 off the routes are not there at all. Each handler checks again.
  routes: rf2On() ? ROUTES : [],
};
