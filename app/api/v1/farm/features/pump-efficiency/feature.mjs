// =============================================================================
// pump-efficiency: electricity per unit of water for each pump, what it cost at the tariff
// the customer entered, and whether it is rising (RF2 board, combination 6).
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/pump-efficiency?from=YYYY-MM-DD&to=YYYY-MM-DD   every pump and its figures
//   POST   /farm/farms/:farmId/pump-efficiency/pumps                         {name, energy_meter, water_meters}
//   PUT    /farm/farms/:farmId/pump-efficiency/pumps/:pumpId                 any of those three
//   DELETE /farm/farms/:farmId/pump-efficiency/pumps/:pumpId
//   POST   /farm/farms/:farmId/pump-efficiency/pumps/:pumpId/tariffs         {effective_from, price_per_kwh, bands, source}
//   DELETE /farm/farms/:farmId/pump-efficiency/pumps/:pumpId/tariffs/:tariffId
//   POST   /farm/farms/:farmId/pump-efficiency/pumps/:pumpId/settings        {from, valve, head_ft | head_m}
//   DELETE /farm/farms/:farmId/pump-efficiency/pumps/:pumpId/settings/:settingId
//
// Reads the electricity and water meter readings farm-instruments stores (657, 680), so it
// needs the farm's data agreement, like WaterIQ. Everyone in the account reads; managers and
// owners set pumps up. It never sends anything and never changes a pump or valve: it shows.
// The whole RF2 family answers 404 unless FARM_RF2=1. The rules: rules.mjs, tariff.mjs.
// =============================================================================

import { q, withTenantConn, readBody, ok, created, badReq, notFound, send, recordAudit, actor, farmOf } from '../../kit.mjs';
import { rf2On, consentOf, unavailable, visibleOrigins } from '../_rf2/shared.mjs';
import { analyse, SETTINGS, FT_PER_M } from './rules.mjs';
import { readTariff, compile, bandLabel, LIMITS } from './tariff.mjs';
import { validZone, addDays, todayIn, wallText } from './time.mjs';
import { period, readPump, readSetting, MAX_PUMPS, MAX_WATER_METERS, MAX_SETTINGS } from './inputs.mjs';

const CAP = 'pump-efficiency';
const MARGIN_DAYS = 31;            // readings before what is needed, so the first matched period has its start
const MAX_READINGS = 400_000;      // per pump in one answer

const guarded = (handler) => (req, res, params) => (rf2On() ? handler(req, res, params) : notFound(res));
// The tenant role may not read platform.demo_account: that one question goes through the pool.
const originsFor = (tenantId, c = null) => visibleOrigins(c ?? { query: (sql, p) => q(sql, p) }, tenantId);
const noConsent = (res) => send(res, 409, { success: false, error: 'no_consent', data: unavailable('no_consent') });
const conflict = (res, error) => send(res, 409, { success: false, error });
const lock = (c, farmId) => c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`pump-efficiency:${farmId}`]);
const bodyOf = (req) => readBody(req).catch(() => undefined);

async function farmZone(c, farmId, tenantId) {
  const { rows: [f] } = await c.query('SELECT timezone FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, tenantId]);
  return f?.timezone ?? null;
}

// ---- reading what is stored -------------------------------------------------

const shapeSetting = (s, tz) => ({
  id: s.id, from_at: s.from_at, from_local: validZone(tz) ? wallText(tz, new Date(s.from_at).getTime()) : null,
  valve: s.valve, head_m: s.head_m, head_ft: s.head_m === null ? null : Math.round(s.head_m * FT_PER_M * 10) / 10,
});
const shapeTariff = (t) => ({
  id: t.id, effective_from: t.effective_from, price_per_kwh: t.price_per_kwh, currency: t.currency, source: t.source,
  bands: (t.bands ?? []).map((b) => ({ ...b, label: bandLabel(b) })), entered_at: t.entered_at, as_entered: true,
});

async function pumpsOf(c, tenantId, farmId, tz) {
  const { rows: pumps } = await c.query(
    `SELECT id, name, energy_meter, created_at, updated_at FROM farm.pump WHERE tenant_id = $1 AND farm_id = $2
      ORDER BY lower(name), id LIMIT ${MAX_PUMPS}`, [tenantId, farmId]);
  if (!pumps.length) return [];
  const ids = pumps.map((p) => p.id);
  const [{ rows: waters }, { rows: settings }, { rows: tariffs }] = await Promise.all([
    c.query('SELECT pump_id, meter FROM farm.pump_water_meter WHERE tenant_id = $1 AND pump_id = ANY($2::uuid[]) ORDER BY meter', [tenantId, ids]),
    c.query(`SELECT id, pump_id, from_at, valve, head_m FROM farm.pump_setting WHERE tenant_id = $1 AND pump_id = ANY($2::uuid[])
              ORDER BY from_at`, [tenantId, ids]),
    c.query(`SELECT id, pump_id, effective_from::text AS effective_from, price_per_kwh::text AS price_per_kwh, bands, currency, source, entered_at
               FROM farm.pump_tariff WHERE tenant_id = $1 AND pump_id = ANY($2::uuid[]) ORDER BY effective_from`, [tenantId, ids]),
  ]);
  return pumps.map((p) => ({
    id: p.id, name: p.name, energy_meter: p.energy_meter,
    water_meters: waters.filter((w) => w.pump_id === p.id).map((w) => w.meter),
    settings: settings.filter((s) => s.pump_id === p.id).map((s) => shapeSetting(s, tz)),
    tariffs: tariffs.filter((t) => t.pump_id === p.id).map(shapeTariff),
  }));
}

async function metersOf(c, tenantId, farmId, origins) {
  const { rows } = await c.query(
    `SELECT i.id, i.label, i.kind, i.meter_mode AS mode, i.origin, z.name AS zone_name
       FROM farm.instrument i LEFT JOIN farm.zone z ON z.id = i.zone_id AND z.tenant_id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.farm_id = $2 AND i.origin = ANY($3) AND i.kind IN ('energy_kwh', 'meter_litres')
      ORDER BY i.label LIMIT 500`, [tenantId, farmId, origins]);
  return new Map(rows.map((r) => [r.label, r]));
}

async function readingsOf(c, tenantId, farmId, ids, origins, from, to) {
  const { rows } = await c.query(
    `SELECT instrument_id AS id, (extract(epoch FROM observed_at) * 1000)::float8 AS t, value AS v, quality_ok AS ok, local_day::text AS day
       FROM farm.instrument_reading
      WHERE tenant_id = $1 AND farm_id = $2 AND instrument_id = ANY($3::uuid[]) AND origin = ANY($4)
        AND local_day BETWEEN $5::date AND $6::date
      ORDER BY instrument_id, observed_at LIMIT ${MAX_READINGS + 1}`, [tenantId, farmId, ids, origins, from, to]);
  if (rows.length > MAX_READINGS) return null;
  const by = new Map(ids.map((id) => [id, []]));
  for (const r of rows) by.get(r.id)?.push({ t: r.t, v: r.v, ok: r.ok, day: r.day });
  return by;
}

// One pump with its figures, or why there are none.
async function figuresOf(c, tenantId, farmId, pump, meters, origins, p, tz) {
  const energy = meters.get(pump.energy_meter);
  const waters = pump.water_meters.map((l) => meters.get(l));
  const links = {
    energy_meter: { label: pump.energy_meter, found: energy?.kind === 'energy_kwh' },
    water_meters: pump.water_meters.map((l, i) => ({ label: l, found: waters[i]?.kind === 'meter_litres', zone_name: waters[i]?.zone_name ?? null })),
  };
  const base = { ...pump, links, origins: [...new Set([energy, ...waters].filter(Boolean).map((m) => m.origin))] };
  if (!links.energy_meter.found) return { ...base, ...unavailable('no_instrument', { detail: 'energy_meter_missing' }) };
  if (!links.water_meters.length || links.water_meters.some((w) => !w.found)) return { ...base, ...unavailable('no_instrument', { detail: 'water_meter_missing' }) };
  if (!validZone(tz)) return { ...base, ...unavailable('no_data', { detail: 'farm_timezone_invalid' }) };
  // Back far enough for the rise check's earlier days as well as the period itself.
  const trendFrom = addDays(p.to, -(SETTINGS.recentDays + SETTINGS.baselineDays - 1));
  const loadFrom = addDays(p.from < trendFrom ? p.from : trendFrom, -MARGIN_DAYS);
  const by = await readingsOf(c, tenantId, farmId, [energy.id, ...waters.map((w) => w.id)], origins, loadFrom, p.to);
  if (!by) return { ...base, state: 'unavailable', reason: 'too_many_readings', note: 'This period holds too many readings to work through at once. Choose a shorter period.' };
  if (!by.get(energy.id).length && waters.every((w) => !by.get(w.id).length)) return { ...base, ...unavailable('no_data') };
  const settings = pump.settings.map((s) => ({ fromMs: new Date(s.from_at).getTime(), valve: s.valve, head_m: s.head_m }));
  const result = analyse({
    energy: { mode: energy.mode, readings: by.get(energy.id) },
    waters: waters.map((w) => ({ mode: w.mode, readings: by.get(w.id) })),
    settings,
  }, p, compile(pump.tariffs), tz);
  return { ...base, state: 'shown', ...result };
}

async function show(req, res, { farmId }) {
  const query = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  for (const k of Object.keys(query)) if (!['from', 'to'].includes(k)) return badReq(res, 'unknown_parameter');
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const tz = await farmZone(c, farmId, tenantId);
    const today = todayIn(validZone(tz) ? tz : 'UTC');
    // Consent first: without it nothing from the farm's own records is read, not even a date.
    const consent = await consentOf(c, farmId, tenantId);
    const origins = consent ? await originsFor(tenantId, c) : [];
    const { rows: [{ newest }] } = !consent ? { rows: [{ newest: null }] } : await c.query(
      `SELECT max(local_day)::text AS newest FROM farm.instrument_reading WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'energy_kwh' AND origin = ANY($3)`,
      [tenantId, farmId, origins]);
    const p = period(query, newest && newest < today ? newest : today);
    if (p.error) return { error: p.error };
    const pumps = await pumpsOf(c, tenantId, farmId, tz);
    const base = { period: p, timezone: tz, settings: SETTINGS, limits: { pumps: MAX_PUMPS, water_meters: MAX_WATER_METERS, tariffs: LIMITS.maxPerPump, bands: LIMITS.maxBands, settings: MAX_SETTINGS } };
    if (!consent) {
      const none = unavailable('no_consent');
      // Names the person gave; no meter, reading, tariff or setting from the farm's records.
      return { ...base, consent: false, ...none, meters: { energy: [], water: [] }, pumps: pumps.map((x) => ({ id: x.id, name: x.name, ...none })) };
    }
    const meters = await metersOf(c, tenantId, farmId, origins);
    const usedBy = new Map();
    for (const x of pumps) { usedBy.set(x.energy_meter, x.name); for (const w of x.water_meters) usedBy.set(w, x.name); }
    const listOf = (kind) => [...meters.values()].filter((m) => m.kind === kind)
      .map((m) => ({ label: m.label, mode: m.mode, zone_name: m.zone_name, origin: m.origin, pump: usedBy.get(m.label) ?? null }));
    const shown = [];
    for (const x of pumps) shown.push(await figuresOf(c, tenantId, farmId, x, meters, origins, p, tz));
    return { ...base, consent: true, state: 'shown', meters: { energy: listOf('energy_kwh'), water: listOf('meter_litres') }, pumps: shown };
  });
  if (!out) return notFound(res);
  if (out.error) return badReq(res, out.error);
  ok(res, out);
}

// ---- setting pumps up ----------------------------------------------------------

// The meters named must be this farm's, of the right kind, and not another pump's.
async function checkMeters(c, tenantId, farmId, f, pumpId) {
  if (f.energy_meter === undefined && f.water_meters === undefined) return null;
  const meters = await metersOf(c, tenantId, farmId, await originsFor(tenantId, c));
  if (f.energy_meter !== undefined) {
    const m = meters.get(f.energy_meter);
    if (!m) return { status: 400, error: 'unknown_meter' };
    if (m.kind !== 'energy_kwh') return { status: 400, error: 'not_an_electricity_meter' };
    const { rows } = await c.query('SELECT 1 FROM farm.pump WHERE tenant_id = $1 AND farm_id = $2 AND energy_meter = $3 AND id IS DISTINCT FROM $4',
      [tenantId, farmId, f.energy_meter, pumpId]);
    if (rows.length) return { status: 409, error: 'meter_in_another_pump' };
  }
  if (f.water_meters !== undefined) {
    for (const l of f.water_meters) {
      const m = meters.get(l);
      if (!m) return { status: 400, error: 'unknown_meter' };
      if (m.kind !== 'meter_litres') return { status: 400, error: 'not_a_water_meter' };
    }
    const { rows } = await c.query(
      'SELECT 1 FROM farm.pump_water_meter WHERE tenant_id = $1 AND farm_id = $2 AND meter = ANY($3) AND pump_id IS DISTINCT FROM $4',
      [tenantId, farmId, f.water_meters, pumpId]);
    if (rows.length) return { status: 409, error: 'meter_in_another_pump' };
  }
  return null;
}

const pumpRow = async (c, tenantId, farmId, pumpId) => (await c.query(
  'SELECT id, name, energy_meter FROM farm.pump WHERE id = $1 AND farm_id = $2 AND tenant_id = $3', [pumpId, farmId, tenantId])).rows[0] ?? null;
const watersOf = async (c, tenantId, pumpId) => (await c.query(
  'SELECT meter FROM farm.pump_water_meter WHERE pump_id = $1 AND tenant_id = $2 ORDER BY meter', [pumpId, tenantId])).rows.map((r) => r.meter);
const setWaters = async (c, tenantId, farmId, pumpId, list) => {
  await c.query('DELETE FROM farm.pump_water_meter WHERE pump_id = $1 AND tenant_id = $2', [pumpId, tenantId]);
  await c.query(`INSERT INTO farm.pump_water_meter (pump_id, tenant_id, farm_id, meter) SELECT $1, $2, $3, unnest($4::text[])`, [pumpId, tenantId, farmId, list]);
};
// Order-free: the database sorts labels by its own collation, which is not JavaScript's.
const sameList = (a, b) => { const x = [...a].sort(); const y = [...b].sort(); return x.length === y.length && x.every((v, i) => v === y[i]); };

function finish(res, out) {
  if (!out) return notFound(res);
  if (out.status === 409 && out.error === 'no_consent') return noConsent(res);
  if (out.status === 409) return conflict(res, out.error);
  if (out.status === 400) return badReq(res, out.error);
  return out.status === 201 ? created(res, out.data) : ok(res, out.data);
}

async function createPump(req, res, { farmId }) {
  const r = readPump(await bodyOf(req));
  if (r.error) return badReq(res, r.error);
  const f = r.fields;
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!(await consentOf(c, farmId, tenantId))) return { status: 409, error: 'no_consent' };
    await lock(c, farmId);
    const { rows: [same] } = await c.query('SELECT id, name, energy_meter FROM farm.pump WHERE tenant_id = $1 AND farm_id = $2 AND lower(name) = lower($3)', [tenantId, farmId, f.name]);
    if (same) {
      // The same pump again (a second click) changes nothing; a different one by that name is refused.
      if (same.energy_meter === f.energy_meter && sameList(await watersOf(c, tenantId, same.id), f.water_meters)) {
        return { status: 200, data: { id: same.id, name: same.name, energy_meter: same.energy_meter, water_meters: f.water_meters, again: true } };
      }
      return { status: 409, error: 'name_taken' };
    }
    const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.pump WHERE tenant_id = $1 AND farm_id = $2', [tenantId, farmId]);
    if (n >= MAX_PUMPS) return { status: 400, error: 'too_many_pumps' };
    const bad = await checkMeters(c, tenantId, farmId, f, null);
    if (bad) return bad;
    const { rows: [p] } = await c.query(
      `INSERT INTO farm.pump (tenant_id, farm_id, name, energy_meter, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, energy_meter`,
      [tenantId, farmId, f.name, f.energy_meter, actor(req)]);
    await setWaters(c, tenantId, farmId, p.id, f.water_meters);
    return { status: 201, data: { ...p, water_meters: f.water_meters } };
  });
  if (out?.status === 201) recordAudit({ req, action: 'farm.pump.create', resource: 'farm.pump', resourceId: out.data.id, payload: { farm_id: farmId, energy_meter: f.energy_meter, water_meters: f.water_meters } });
  return finish(res, out);
}

async function changePump(req, res, { farmId, pumpId }) {
  const r = readPump(await bodyOf(req), { partial: true });
  if (r.error) return badReq(res, r.error);
  const f = r.fields;
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    await lock(c, farmId);
    const p = await pumpRow(c, tenantId, farmId, pumpId);
    if (!p) return null;
    const before = { name: p.name, energy_meter: p.energy_meter, water_meters: await watersOf(c, tenantId, p.id) };
    const changed = Object.keys(f).filter((k) => (k === 'water_meters' ? !sameList(before[k], f[k]) : before[k] !== f[k]));
    if (!changed.length) return { status: 200, data: { id: p.id, ...before, changed: [] } };
    // Linking meters reads the farm's own records: that needs the agreement. A new name does not.
    if ((changed.includes('energy_meter') || changed.includes('water_meters')) && !(await consentOf(c, farmId, tenantId))) return { status: 409, error: 'no_consent' };
    if (changed.includes('name')) {
      const { rows } = await c.query('SELECT 1 FROM farm.pump WHERE tenant_id = $1 AND farm_id = $2 AND lower(name) = lower($3) AND id <> $4', [tenantId, farmId, f.name, p.id]);
      if (rows.length) return { status: 409, error: 'name_taken' };
    }
    const bad = await checkMeters(c, tenantId, farmId, {
      energy_meter: changed.includes('energy_meter') ? f.energy_meter : undefined,
      water_meters: changed.includes('water_meters') ? f.water_meters : undefined,
    }, p.id);
    if (bad) return bad;
    const after = { ...before, ...Object.fromEntries(changed.map((k) => [k, f[k]])) };
    await c.query('UPDATE farm.pump SET name = $3, energy_meter = $4, updated_at = now() WHERE id = $1 AND tenant_id = $2', [p.id, tenantId, after.name, after.energy_meter]);
    if (changed.includes('water_meters')) await setWaters(c, tenantId, farmId, p.id, after.water_meters);
    return { status: 200, data: { id: p.id, ...after, changed }, before };
  });
  if (out?.status === 200 && out.data.changed.length) {
    recordAudit({ req, action: 'farm.pump.update', resource: 'farm.pump', resourceId: pumpId,
      payload: { farm_id: farmId, changed: out.data.changed, before: out.before, after: { name: out.data.name, energy_meter: out.data.energy_meter, water_meters: out.data.water_meters } } });
  }
  return finish(res, out);
}

async function removePump(req, res, { farmId, pumpId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    await lock(c, farmId);
    const { rows: [p] } = await c.query('DELETE FROM farm.pump WHERE id = $1 AND farm_id = $2 AND tenant_id = $3 RETURNING id, name', [pumpId, farmId, tenantId]);
    return p ? { status: 200, data: { id: p.id, removed: true }, name: p.name } : null;
  });
  if (out) recordAudit({ req, action: 'farm.pump.delete', resource: 'farm.pump', resourceId: pumpId, payload: { farm_id: farmId, name: out.name } });
  return finish(res, out);
}

// ---- tariffs -----------------------------------------------------------------------

// JSONB stores an object's keys in its own order, so bands are compared field by field.
const bandKey = (bands) => JSON.stringify((bands ?? []).map((b) => [b.name ?? null, b.days, b.from, b.to, Number(b.price_per_kwh)]));
const sameTariff = (a, b) => Number(a.price_per_kwh) === Number(b.price_per_kwh) && a.source === b.source && bandKey(a.bands) === bandKey(b.bands);

async function addTariff(req, res, { farmId, pumpId }) {
  const body = await bodyOf(req);
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const tz = await farmZone(c, farmId, tenantId);
    const r = readTariff(body, todayIn(validZone(tz) ? tz : 'UTC'));
    if (r.error) return { status: 400, error: r.error };
    const t = r.tariff;
    await lock(c, farmId);
    if (!(await pumpRow(c, tenantId, farmId, pumpId))) return null;
    const cols = 'id, effective_from::text AS effective_from, price_per_kwh::text AS price_per_kwh, bands, currency, source, entered_at';
    const { rows: [old] } = await c.query(`SELECT ${cols} FROM farm.pump_tariff WHERE pump_id = $1 AND tenant_id = $2 AND effective_from = $3`, [pumpId, tenantId, t.effective_from]);
    if (old && sameTariff(old, t)) return { status: 200, data: { ...shapeTariff(old), again: true } };
    if (!old) {
      const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.pump_tariff WHERE pump_id = $1 AND tenant_id = $2', [pumpId, tenantId]);
      if (n >= LIMITS.maxPerPump) return { status: 400, error: 'too_many_tariffs' };
    }
    // A tariff for the same first day replaces the one there (a correction); the old one goes to the audit log.
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.pump_tariff AS x (tenant_id, farm_id, pump_id, effective_from, price_per_kwh, bands, source, entered_by)
       VALUES ($1, $2, $3, $4, $5::numeric, $6::jsonb, $7, $8)
       ON CONFLICT (pump_id, effective_from) DO UPDATE SET price_per_kwh = EXCLUDED.price_per_kwh, bands = EXCLUDED.bands,
              source = EXCLUDED.source, entered_by = EXCLUDED.entered_by, entered_at = now()
        WHERE x.tenant_id = EXCLUDED.tenant_id
       RETURNING ${cols}`,
      [tenantId, farmId, pumpId, t.effective_from, t.price_per_kwh, JSON.stringify(t.bands), t.source, actor(req)]);
    return { status: old ? 200 : 201, data: { ...shapeTariff(row), replaced: !!old }, before: old ? shapeTariff(old) : null };
  });
  if (out && (out.status === 201 || (out.status === 200 && !out.data.again))) {
    recordAudit({ req, action: 'farm.pump.tariff', resource: 'farm.pump_tariff', resourceId: out.data.id,
      payload: { farm_id: farmId, pump_id: pumpId, effective_from: out.data.effective_from, price_per_kwh: out.data.price_per_kwh, bands: out.data.bands.length, before: out.before } });
  }
  return finish(res, out);
}

async function removeTariff(req, res, { farmId, pumpId, tariffId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!(await pumpRow(c, tenantId, farmId, pumpId))) return null;
    const { rows: [t] } = await c.query(
      `DELETE FROM farm.pump_tariff WHERE id = $1 AND pump_id = $2 AND tenant_id = $3
       RETURNING id, effective_from::text AS effective_from, price_per_kwh::text AS price_per_kwh, bands, source`, [tariffId, pumpId, tenantId]);
    return t ? { status: 200, data: { id: t.id, removed: true }, was: t } : null;
  });
  if (out) recordAudit({ req, action: 'farm.pump.tariff_remove', resource: 'farm.pump_tariff', resourceId: tariffId, payload: { farm_id: farmId, pump_id: pumpId, was: out.was } });
  return finish(res, out);
}

// ---- valve settings ----------------------------------------------------------------

async function addSetting(req, res, { farmId, pumpId }) {
  const body = await bodyOf(req);
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const tz = await farmZone(c, farmId, tenantId);
    if (!validZone(tz)) return { status: 400, error: 'farm_timezone_invalid' };
    const r = readSetting(body, tz);
    if (r.error) return { status: 400, error: r.error };
    const s = r.setting;
    await lock(c, farmId);
    if (!(await pumpRow(c, tenantId, farmId, pumpId))) return null;
    const { rows: [old] } = await c.query('SELECT id, from_at, valve, head_m FROM farm.pump_setting WHERE pump_id = $1 AND tenant_id = $2 AND from_at = to_timestamp($3 / 1000.0)', [pumpId, tenantId, s.fromMs]);
    if (old && old.valve === s.valve && old.head_m === s.head_m) return { status: 200, data: { ...shapeSetting(old, tz), again: true } };
    if (!old) {
      const { rows: [{ n }] } = await c.query('SELECT count(*)::int AS n FROM farm.pump_setting WHERE pump_id = $1 AND tenant_id = $2', [pumpId, tenantId]);
      if (n >= MAX_SETTINGS) return { status: 400, error: 'too_many_settings' };
    }
    const { rows: [row] } = await c.query(
      `INSERT INTO farm.pump_setting AS x (tenant_id, farm_id, pump_id, from_at, valve, head_m, created_by)
       VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), $5, $6, $7)
       ON CONFLICT (pump_id, from_at) DO UPDATE SET valve = EXCLUDED.valve, head_m = EXCLUDED.head_m, created_by = EXCLUDED.created_by, created_at = now()
        WHERE x.tenant_id = EXCLUDED.tenant_id
       RETURNING id, from_at, valve, head_m`, [tenantId, farmId, pumpId, s.fromMs, s.valve, s.head_m, actor(req)]);
    return { status: old ? 200 : 201, data: { ...shapeSetting(row, tz), replaced: !!old }, before: old ? shapeSetting(old, tz) : null };
  });
  if (out && (out.status === 201 || (out.status === 200 && !out.data.again))) {
    recordAudit({ req, action: 'farm.pump.setting', resource: 'farm.pump_setting', resourceId: out.data.id,
      payload: { farm_id: farmId, pump_id: pumpId, from_at: out.data.from_at, valve: out.data.valve, head_m: out.data.head_m, before: out.before } });
  }
  return finish(res, out);
}

async function removeSetting(req, res, { farmId, pumpId, settingId }) {
  const out = await withTenantConn(req, async (c) => {
    const tenantId = req.tenant.id;
    if (!(await farmOf(c, farmId, tenantId))) return null;
    if (!(await pumpRow(c, tenantId, farmId, pumpId))) return null;
    const { rows: [s] } = await c.query('DELETE FROM farm.pump_setting WHERE id = $1 AND pump_id = $2 AND tenant_id = $3 RETURNING id, from_at, valve, head_m', [settingId, pumpId, tenantId]);
    return s ? { status: 200, data: { id: s.id, removed: true }, was: s } : null;
  });
  if (out) recordAudit({ req, action: 'farm.pump.setting_remove', resource: 'farm.pump_setting', resourceId: settingId, payload: { farm_id: farmId, pump_id: pumpId, was: out.was } });
  return finish(res, out);
}

const P = '/farm/farms/:farmId/pump-efficiency';
// Exported for tests: the routes as they are when the family is on.
export const ROUTES = Object.freeze([
  { method: 'GET', path: P, capability: CAP, reading: true, needs: 'view', handler: guarded(show) },
  { method: 'POST', path: `${P}/pumps`, capability: CAP, needs: 'setup', handler: guarded(createPump) },
  { method: 'PUT', path: `${P}/pumps/:pumpId`, capability: CAP, needs: 'setup', handler: guarded(changePump) },
  { method: 'DELETE', path: `${P}/pumps/:pumpId`, capability: CAP, needs: 'setup', handler: guarded(removePump) },
  { method: 'POST', path: `${P}/pumps/:pumpId/tariffs`, capability: CAP, needs: 'setup', handler: guarded(addTariff) },
  { method: 'DELETE', path: `${P}/pumps/:pumpId/tariffs/:tariffId`, capability: CAP, needs: 'setup', handler: guarded(removeTariff) },
  { method: 'POST', path: `${P}/pumps/:pumpId/settings`, capability: CAP, needs: 'setup', handler: guarded(addSetting) },
  { method: 'DELETE', path: `${P}/pumps/:pumpId/settings/:settingId`, capability: CAP, needs: 'setup', handler: guarded(removeSetting) },
]);

export default { name: CAP, routes: rf2On() ? [...ROUTES] : [] };
