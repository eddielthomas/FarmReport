// =============================================================================
// farm-instruments: a farm's own water meter, soil probe and rain gauge records (RF2).
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/instruments                     instruments, imports, the file format
//   POST   /farm/farms/:farmId/instruments/imports             one CSV (text/csv body, or JSON {csv, name})
//   GET    /farm/farms/:farmId/instruments/imports/:importId   one import with its turned-away rows
//   DELETE /farm/farms/:farmId/instruments/imports/:importId   take an import out, with its readings
//
// Owners and managers bring files in; everyone in the account can read. Nothing here is
// used without the farm's data agreement (farm.farm_consent; one agreement covers all).
// After every import and removal the farm's irrigation windows are worked out again from
// what is stored (derive.mjs), so ResponseIQ and the irrigation receipt follow at once.
// The whole RF2 family answers 404 unless FARM_RF2=1.
// =============================================================================

import { createHash } from 'node:crypto';
import { q, withTenantConn, readBody, ok, created, badReq, notFound, send, recordAudit, actor, farmOf, zonesOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { readCsv, listed, formOf, FORMAT, MAX_BYTES, MAX_LISTED } from './csv.mjs';
import { deriveWindows } from './derive.mjs';
import { validZone, localDay } from './time.mjs';

const CAP = 'farm-instruments';
export const MAX_FARM_READINGS = 500_000;   // per farm, so working the windows out stays quick
const LIST = 50;

// Every RF2 route is as if absent unless the family is switched on.
const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The origins this account may see. The tenant role may not read platform.demo_account, so
// that one question goes through the pool, with the tenant id of the signed-in request only.
export const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);
const noConsent = (res) => send(res, 409, { success: false, error: 'no_consent', data: unavailable('no_consent') });

const IMPORT_COLUMNS = `i.id, i.name, i.checksum, i.bytes, i.timezone, i.row_count, i.accepted_count, i.failed_count,
  i.rejected_count, i.created_at, i.removed_at, i.created_by`;
const shapeImport = (i, req, { detail = false } = {}) => ({
  id: i.id, name: i.name, checksum: i.checksum, bytes: i.bytes, timezone: i.timezone,
  rows: i.row_count, accepted: i.accepted_count, failed: i.failed_count, rejected: i.rejected_count,
  created_at: i.created_at, removed: i.removed_at !== null, removed_at: i.removed_at,
  by_you: !!(i.created_by && i.created_by === actor(req)),
  ...(detail ? { rejected_rows: i.rejected ?? [], failed_rows: i.failed ?? [], listed_limit: MAX_LISTED } : {}),
});

async function farmZone(c, farmId, tenantId) {
  const { rows: [f] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return f?.timezone ?? null;
}

// Works the farm's windows out again from every stored reading, and stores the difference.
// Windows another loader imported are left alone. Running it twice changes nothing.
export async function deriveFarm(c, tenantId, farmId, tz) {
  const { rows: instruments } = await c.query(
    `SELECT id, label, kind, meter_mode AS mode, zone_id AS "zoneId", depth_cm AS "depthCm"
       FROM farm.instrument WHERE tenant_id = $1 AND farm_id = $2 AND origin = 'observed' ORDER BY label`, [tenantId, farmId]);
  const { rows } = await c.query(
    `SELECT instrument_id AS id, (extract(epoch FROM observed_at) * 1000)::float8 AS t, value AS v, quality_ok AS ok
       FROM farm.instrument_reading WHERE tenant_id = $1 AND farm_id = $2 AND origin = 'observed'
      ORDER BY instrument_id, observed_at LIMIT ${MAX_FARM_READINGS}`, [tenantId, farmId]);
  const readings = new Map();
  for (const r of rows) { if (!readings.has(r.id)) readings.set(r.id, []); readings.get(r.id).push({ t: r.t, v: r.v, ok: r.ok }); }
  const windows = deriveWindows({ instruments, readings, tz });

  const ids = [];
  if (windows.length) {
    const col = (f) => windows.map(f);
    const { rows: saved } = await c.query(
      `INSERT INTO farm.irrigation_window AS w (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id,
              derived_from, ends_at, start_uncertainty_h, overlapped)
       SELECT $1, $2, x.zone_id, x.kind, to_timestamp(x.starts / 1000.0), x.day::date, x.rain, x.litres, 'observed', x.source,
              'readings', CASE WHEN x.ends IS NULL THEN NULL ELSE to_timestamp(x.ends / 1000.0) END, x.unc, x.over
         FROM unnest($3::uuid[], $4::text[], $5::float8[], $6::text[], $7::float8[], $8::float8[], $9::text[], $10::float8[], $11::float8[], $12::bool[])
              AS x(zone_id, kind, starts, day, rain, litres, source, ends, unc, over)
       ON CONFLICT (tenant_id, farm_id, source_id) DO UPDATE SET
              zone_id = EXCLUDED.zone_id, rain_mm = EXCLUDED.rain_mm, litres = EXCLUDED.litres, ends_at = EXCLUDED.ends_at,
              start_uncertainty_h = EXCLUDED.start_uncertainty_h, overlapped = EXCLUDED.overlapped, local_day = EXCLUDED.local_day,
              updated_at = CASE WHEN (w.zone_id, w.rain_mm, w.litres, w.ends_at, w.start_uncertainty_h, w.overlapped, w.local_day)
                                 IS NOT DISTINCT FROM (EXCLUDED.zone_id, EXCLUDED.rain_mm, EXCLUDED.litres, EXCLUDED.ends_at,
                                 EXCLUDED.start_uncertainty_h, EXCLUDED.overlapped, EXCLUDED.local_day) THEN w.updated_at ELSE now() END
        WHERE w.derived_from = 'readings'
       RETURNING id, source_id`,
      [tenantId, farmId, col((w) => w.zoneId), col((w) => w.kind), col((w) => w.startsAt), col((w) => w.localDay), col((w) => w.rainMm),
        col((w) => w.litres), col((w) => w.sourceId), col((w) => w.endsAt), col((w) => w.startUncertaintyH), col((w) => w.overlapped)]);
    const idOf = new Map(saved.map((s) => [s.source_id, s.id]));
    const probes = [];
    for (const w of windows) {
      const id = idOf.get(w.sourceId);
      if (!id) continue;   // the source id belongs to an imported window: leave it
      ids.push(id);
      for (const p of w.probes) probes.push({ id, ...p });
    }
    await c.query('DELETE FROM farm.irrigation_window_probe WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])', [tenantId, ids]);
    if (probes.length) {
      const pc = (f) => probes.map(f);
      await c.query(
        `INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise, onset_h, instrument_id, post_minus_pre)
         SELECT x.w, $1, x.label, x.depth, x.rise, x.onset, x.inst, x.pmp
           FROM unnest($2::uuid[], $3::text[], $4::int[], $5::float8[], $6::float8[], $7::uuid[], $8::float8[]) AS x(w, label, depth, rise, onset, inst, pmp)`,
        [tenantId, pc((p) => p.id), pc((p) => p.probeLabel), pc((p) => p.depthCm), pc((p) => p.rise), pc((p) => p.onset_h), pc((p) => p.instrumentId), pc((p) => p.post_minus_pre)]);
    }
  }
  await c.query(
    `DELETE FROM farm.irrigation_window WHERE tenant_id = $1 AND farm_id = $2 AND derived_from = 'readings' AND NOT (id = ANY($3::uuid[]))`,
    [tenantId, farmId, ids]);
  return { windows: ids.length };
}

async function list(req, res, { farmId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const zones = (await zonesOf(c, farmId, tenantId)).map(({ id, name }) => ({ id, name }));
    const consent = await consentOf(c, farmId, tenantId);
    const base = { zones, format: FORMAT, consent: !!consent };
    if (!consent) return { ...base, ...unavailable('no_consent'), instruments: [], imports: [] };
    const origins = await originsFor(tenantId, c);
    const { rows: instruments } = await c.query(
      `SELECT i.id, i.label, i.kind, i.meter_mode, i.zone_id, i.depth_cm, i.origin,
              count(r.id)::int AS readings, count(r.id) FILTER (WHERE NOT r.quality_ok)::int AS failed,
              min(r.observed_at) AS first_at, max(r.observed_at) AS last_at
         FROM farm.instrument i LEFT JOIN farm.instrument_reading r ON r.instrument_id = i.id AND r.tenant_id = i.tenant_id
        WHERE i.tenant_id = $1 AND i.farm_id = $2 AND i.origin = ANY($3)
        GROUP BY i.id ORDER BY i.kind, i.label LIMIT 500`, [tenantId, farmId, origins]);
    const { rows: imports } = await c.query(
      `SELECT ${IMPORT_COLUMNS} FROM farm.instrument_import i WHERE i.tenant_id = $1 AND i.farm_id = $2
        ORDER BY i.created_at DESC, i.id LIMIT ${LIST}`, [tenantId, farmId]);
    const names = new Map(zones.map((z) => [z.id, z.name]));
    return {
      ...base, state: instruments.length ? 'shown' : 'unavailable',
      ...(instruments.length ? {} : unavailable('no_instrument')),
      instruments: instruments.map((i) => ({ ...i, zone_name: i.zone_id ? names.get(i.zone_id) ?? null : null })),
      imports: imports.map((i) => shapeImport(i, req)),
    };
  });
  if (!out) return notFound(res);
  ok(res, out);
}

// The CSV text and an optional name from the body. → { csv, name } | { error }
async function fileOf(req) {
  let body;
  try { body = await readBody(req, { limit: MAX_BYTES * 2 }); } catch (e) {
    return { error: e?.message === 'payload_too_large' ? 'file_too_large' : 'invalid_body', status: e?.message === 'payload_too_large' ? 413 : 400 };
  }
  if (typeof body === 'string') return { csv: body, name: null };
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  if (typeof body.csv !== 'string') return { error: 'invalid_csv' };
  let name = null;
  if (body.name !== undefined && body.name !== null) {
    if (typeof body.name !== 'string') return { error: 'invalid_name' };
    name = body.name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || null;
  }
  return { csv: body.csv, name };
}

async function bringIn(req, res, { farmId }) {
  const file = await fileOf(req);
  if (file.error) return send(res, file.status ?? 400, { success: false, error: file.error });
  if (Buffer.byteLength(file.csv, 'utf8') > MAX_BYTES) return send(res, 413, { success: false, error: 'file_too_large' });
  const checksum = createHash('sha256').update(file.csv, 'utf8').digest('hex');
  const tenantId = req.tenant.id;

  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return { status: 404 };
    if (!(await consentOf(c, farmId, tenantId))) return { status: 409 };
    // Serialise imports of one farm, so two at once cannot both pass the checks.
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`farm-instruments:${farmId}`]);
    const tz = await farmZone(c, farmId, tenantId);
    if (!validZone(tz)) return { status: 400, error: 'farm_timezone_invalid' };
    const { rows: [again] } = await c.query(
      `SELECT ${IMPORT_COLUMNS}, i.rejected, i.failed FROM farm.instrument_import i
        WHERE i.tenant_id = $1 AND i.farm_id = $2 AND i.checksum = $3 AND i.removed_at IS NULL`, [tenantId, farmId, checksum]);
    if (again) return { status: 200, data: { ...shapeImport(again, req, { detail: true }), again: true } };

    const zoneIds = new Set((await zonesOf(c, farmId, tenantId)).map((z) => z.id));
    const { rows: known } = await c.query(
      `SELECT id, label, kind, meter_mode AS mode, zone_id AS "zoneId", depth_cm AS "depthCm", origin
         FROM farm.instrument WHERE tenant_id = $1 AND farm_id = $2`, [tenantId, farmId]);
    const byLabel = new Map(known.map((k) => [k.label, k]));
    // An instrument keeps its kind, zone and depth; one from another source cannot be added to.
    const forms = new Map(known.map((k) => [k.label, k.origin === 'observed' ? formOf(k) : 'not-observed']));
    const read = readCsv(file.csv, { tz, zones: zoneIds, known: forms });
    if (read.error) return { status: 400, error: read.error, missing: read.missing };
    const rejected = [...read.rejected];
    let { records } = read;
    // Readings an earlier import already holds.
    const knownRecs = records.filter((r) => byLabel.has(r.label));
    if (knownRecs.length) {
      const { rows: dup } = await c.query(
        `SELECT x.i AS idx FROM unnest($2::uuid[], $3::float8[], $4::int[]) AS x(inst, ms, i)
           JOIN farm.instrument_reading r ON r.tenant_id = $1 AND r.instrument_id = x.inst AND r.observed_at = to_timestamp(x.ms / 1000.0)`,
        [tenantId, knownRecs.map((r) => byLabel.get(r.label).id), knownRecs.map((r) => r.ms), knownRecs.map((r, i) => i)]);
      const gone = new Set(dup.map((d) => knownRecs[d.idx]));
      for (const r of gone) rejected.push({ line: r.line, reason: 'already_imported' });
      records = records.filter((r) => !gone.has(r));
    }
    rejected.sort((a, b) => a.line - b.line);
    const keptLines = new Set(records.map((r) => r.line));
    const failed = read.failed.filter((f) => keptLines.has(f.line));
    const report = { rows: read.rowCount, accepted: records.length, failed: failed.length, rejected: rejected.length,
      rejected_rows: listed(rejected), failed_rows: listed(failed), ignored_columns: read.ignored, checksum };
    if (!records.length) return { status: 422, error: 'nothing_imported', report };
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.instrument_reading WHERE tenant_id = $1 AND farm_id = $2', [tenantId, farmId]);
    if (n + records.length > MAX_FARM_READINGS) return { status: 400, error: 'farm_reading_limit' };

    const { rows: [imp] } = await c.query(
      `INSERT INTO farm.instrument_import (tenant_id, farm_id, name, checksum, bytes, timezone, row_count, accepted_count, failed_count,
              rejected_count, rejected, failed, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13) RETURNING id`,
      [tenantId, farmId, file.name, checksum, Buffer.byteLength(file.csv, 'utf8'), tz, read.rowCount, records.length, failed.length,
        rejected.length, JSON.stringify(listed(rejected)), JSON.stringify(listed(failed)), actor(req)]);
    for (const r of records) {
      if (byLabel.has(r.label)) continue;
      const { rows: [inst] } = await c.query(
        `INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode, depth_cm)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, label, kind, meter_mode AS mode, zone_id AS "zoneId", depth_cm AS "depthCm", origin`,
        [tenantId, farmId, r.zoneId, r.label, r.kind, r.mode, r.depthCm]);
      byLabel.set(r.label, inst);
    }
    const rc = (f) => records.map(f);
    const { rowCount } = await c.query(
      `INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, depth_cm, value, observed_at, local_day,
              quality_ok, origin, source_id, import_id)
       SELECT $1, $2, x.zone, x.inst, x.kind, x.depth, x.v, to_timestamp(x.ms / 1000.0),
              x.day::date, x.ok, 'observed', $3 || ':' || x.line, $4
         FROM unnest($5::uuid[], $6::uuid[], $7::text[], $8::int[], $9::float8[], $10::float8[], $11::bool[], $12::int[], $13::text[])
              AS x(zone, inst, kind, depth, v, ms, ok, line, day)
       ON CONFLICT (instrument_id, observed_at) DO NOTHING`,
      [tenantId, farmId, `csv:${checksum.slice(0, 16)}`, imp.id, rc((r) => r.zoneId), rc((r) => byLabel.get(r.label).id), rc((r) => r.kind),
        rc((r) => r.depthCm), rc((r) => r.value), rc((r) => r.ms), rc((r) => r.qualityOk), rc((r) => r.line), rc((r) => localDay(tz, r.ms))]);
    if (rowCount !== records.length) throw new Error('farm-instruments: readings changed while importing');
    const derived = await deriveFarm(c, tenantId, farmId, tz);
    const { rows: [row] } = await c.query(`SELECT ${IMPORT_COLUMNS}, i.rejected, i.failed FROM farm.instrument_import i WHERE i.id = $1 AND i.tenant_id = $2`, [imp.id, tenantId]);
    return { status: 201, data: { ...shapeImport(row, req, { detail: true }), ignored_columns: read.ignored, windows: derived.windows } };
  });
  if (out.status === 404) return notFound(res);
  if (out.status === 409) return noConsent(res);
  if (out.status === 422) return send(res, 422, { success: false, error: out.error, data: out.report });
  if (out.status === 400) return send(res, 400, { success: false, error: out.error, ...(out.missing ? { data: { missing: out.missing } } : {}) });
  if (out.status === 200) return ok(res, out.data);
  recordAudit({ req, action: 'farm.instruments.import', resource: 'farm.instrument_import', resourceId: out.data.id,
    payload: { farm_id: farmId, checksum, accepted: out.data.accepted, rejected: out.data.rejected } });
  created(res, out.data);
}

async function showImport(req, res, { farmId, importId }) {
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, req.tenant.id))) return null;
    if (!(await consentOf(c, farmId, req.tenant.id))) return { consent: false };
    const { rows: [i] } = await c.query(
      `SELECT ${IMPORT_COLUMNS}, i.rejected, i.failed FROM farm.instrument_import i WHERE i.id = $1 AND i.farm_id = $2 AND i.tenant_id = $3`,
      [importId, farmId, req.tenant.id]);
    return i ? { data: shapeImport(i, req, { detail: true }) } : null;
  });
  if (!out) return notFound(res);
  if (out.consent === false) return noConsent(res);
  ok(res, out.data);
}

// Removing takes the import's readings out and works the windows out again. The import's
// record stays, marked removed, so who brought what in is not lost. Twice is harmless.
async function remove(req, res, { farmId, importId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`farm-instruments:${farmId}`]);
    const { rows: [i] } = await c.query(
      'SELECT removed_at FROM farm.instrument_import WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 FOR UPDATE', [importId, farmId, tenantId]);
    if (!i) return null;
    if (i.removed_at) return { fresh: false, readings: 0 };
    const { rowCount } = await c.query('DELETE FROM farm.instrument_reading WHERE import_id = $1 AND tenant_id = $2', [importId, tenantId]);
    await c.query('UPDATE farm.instrument_import SET removed_at = now(), removed_by = $3 WHERE id = $1 AND tenant_id = $2', [importId, tenantId, actor(req)]);
    // Instruments left with no readings go too, so they can be brought in again differently.
    await c.query(
      `DELETE FROM farm.instrument i WHERE i.tenant_id = $1 AND i.farm_id = $2 AND i.origin = 'observed'
          AND NOT EXISTS (SELECT 1 FROM farm.instrument_reading r WHERE r.instrument_id = i.id AND r.tenant_id = i.tenant_id)`, [tenantId, farmId]);
    const tz = await farmZone(c, farmId, tenantId);
    if (validZone(tz)) await deriveFarm(c, tenantId, farmId, tz);
    return { fresh: true, readings: rowCount };
  });
  if (!out) return notFound(res);
  if (out.fresh) recordAudit({ req, action: 'farm.instruments.remove', resource: 'farm.instrument_import', resourceId: importId, payload: { farm_id: farmId, readings: out.readings } });
  ok(res, { id: importId, removed: true, readings_removed: out.readings });
}

// Exported for tests: the routes as they are when the family is on.
export const ROUTES = Object.freeze([
  { method: 'GET', path: '/farm/farms/:farmId/instruments', capability: CAP, reading: true, needs: 'view', handler: guarded(list) },
  { method: 'POST', path: '/farm/farms/:farmId/instruments/imports', capability: CAP, needs: 'setup', handler: guarded(bringIn) },
  { method: 'GET', path: '/farm/farms/:farmId/instruments/imports/:importId', capability: CAP, reading: true, needs: 'view', handler: guarded(showImport) },
  { method: 'DELETE', path: '/farm/farms/:farmId/instruments/imports/:importId', capability: CAP, needs: 'setup', handler: guarded(remove) },
]);

export default {
  name: CAP,
  routes: rf2On() ? [...ROUTES] : [],
};
