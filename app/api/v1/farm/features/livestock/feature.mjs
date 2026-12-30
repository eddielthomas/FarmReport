// =============================================================================
// Pasture and livestock tools: heat stress for animals, and pasture greenness.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/livestock/heat       the forecast days, in the levels for the farm's animals,
//                                                and whether the forecast is being kept up to date
//   PUT /farm/farms/:farmId/livestock/species    { species: 'beef' | 'dairy' | 'sheep' | 'goats' | null }
//   GET /farm/farms/:farmId/livestock/pasture    the zones, which are pasture, and their greenness trend
//   PUT /farm/farms/:farmId/livestock/pastures   { zone_ids: [...] }   the zones that are pasture
//
// Nothing is asked of an outside service. Heat comes from the hourly forecast the
// weather feature stores; the pasture trend from the checked greenness readings. What
// is decided, and the published levels, are in rules.mjs.
//
// Warnings: the worker looks at every farm with animals chosen. One live alert per
// farm. People are told once per hot spell, and again only if a worse stretch appears.
// The alert closes when the spell is over or the forecast has clearly changed; hours
// the forecast says nothing about never close it.
//
// Left out: forage amounts and grazing days. They need measurements on the pasture.
// =============================================================================

import {
  ok, badReq, notFound, readBody, withTenantConn, recordAudit, access, actor, UUID_RE,
  farmOf, zonesOf, forecastOf, cropHealthByZone, farmsWith, raiseAlerts, closeAlert,
} from '../../kit.mjs';
import { SPECIES, isSpecies, forecastSlots, findSpell, isClear, follow, describe, heatView, pastureTrend } from './rules.mjs';

const CAP = 'livestock';
const KIND = 'livestock-heat';
const WEATHER = 'weather-alerts';   // whose worker fetches the forecast (weather/weather.mjs runDue)
const NOTE = "From this farm's weather forecast. Forecasts change, so look again before you act, and watch the animals themselves.";
const YEAR = 365 * 86_400_000;
const body = async (req) => { const b = await readBody(req).catch(() => null); return b && typeof b === 'object' && !Buffer.isBuffer(b) && !Array.isArray(b) ? b : {}; };

// --- heat ---------------------------------------------------------------------
async function heat(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const found = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
    const { rows: [row] } = await c.query('SELECT species FROM farm.livestock_farm WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
    const species = isSpecies(row?.species) ? row.species : null;
    return { species, forecast: species ? await forecastOf(c, farmId, tenantId) : null };
  });
  if (!found) return notFound(res);
  // The forecast is fetched by the weather feature, and only for customers who have
  // weather alerts. Without them there is no forecast to read, whatever the location.
  const forecastKept = (await access(req, WEATHER, { farmId })) === 'ok';
  ok(res, { ...heatView(found.species, found.forecast, Date.now()), forecast_kept: forecastKept });
}

async function setSpecies(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const { species } = await body(req);
  if (species !== null && !isSpecies(species)) return badReq(res, 'invalid_species');
  const saved = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const { rows: [before] } = await c.query('SELECT species FROM farm.livestock_farm WHERE farm_id = $1 AND tenant_id = $2 FOR UPDATE', [farmId, tenantId]);
    if ((before?.species ?? null) === species) return { changed: false };
    await c.query(
      `INSERT INTO farm.livestock_farm (farm_id, tenant_id, species, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (farm_id) DO UPDATE SET species = EXCLUDED.species, spell = NULL, updated_by = EXCLUDED.updated_by, updated_at = now()
       WHERE livestock_farm.tenant_id = EXCLUDED.tenant_id`, [farmId, tenantId, species, actor(req)]);
    // A warning made for other animals no longer says the right thing.
    await closeLive(c, tenantId, farmId, 'setting_changed');
    return { changed: true };
  });
  if (!saved) return notFound(res);
  if (saved.changed) recordAudit({ req, action: 'farm.livestock.species.set', resource: 'farm.livestock_farm', resourceId: farmId, payload: { species } });
  ok(res, { species });
}

// --- warnings -------------------------------------------------------------------
async function closeLive(c, tenantId, farmId, reason) {
  const { rows } = await c.query(
    `SELECT id FROM farm.alert WHERE farm_id = $1 AND tenant_id = $2 AND category = $3 AND status IN ('open', 'ack')`, [farmId, tenantId, KIND]);
  for (const a of rows) await closeAlert(c, { tenantId, alertId: a.id, reason });
}
const sameSpell = (a, b) => a === b || (!!a && !!b && ['rank', 'start', 'until', 'top_until'].every((k) => a[k] === b[k]));

// Looks at one farm's forecast and raises, keeps or closes its heat alert.
// → 'raised' | 'closed' | 'ok' | 'no_animals' | an access reason. Doing it twice changes nothing.
export async function checkFarm(tenantId, farmId, now = Date.now()) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, CAP, { farmId });
  if (allowed !== 'ok') return allowed;        // off or paused: nothing new
  return withTenantConn(req, async (c) => {
    // The lock makes two checks of one farm take turns.
    const { rows: [row] } = await c.query(
      'SELECT species, alerts_raised, spell FROM farm.livestock_farm WHERE farm_id = $1 AND tenant_id = $2 FOR UPDATE', [farmId, tenantId]);
    if (!row || !isSpecies(row.species)) return 'no_animals';
    const forecast = await forecastOf(c, farmId, tenantId);    // null when there is none or it is too old to trust
    const slots = forecast?.tz ? forecastSlots(forecast.hours, row.species, now) : [];
    const told = row.spell ?? null;
    const step = follow(told, findSpell(slots, now), { now, clear: !!told && isClear(slots, row.species, told.until) });

    if (step.close || step.raise) await closeLive(c, tenantId, farmId, step.close ?? 'forecast_changed');
    let raised = row.alerts_raised;
    if (step.raise) {
      raised += 1;
      const e = step.raise; const words = describe(e, row.species, forecast.tz);
      const iso = (t) => new Date(t).toISOString();
      await raiseAlerts(c, { tenantId, farmId, note: NOTE }, [{
        category: KIND, severity: words.severity, title: words.title, summary: words.summary, dedupKey: `${KIND}:${raised}`,
        evidence: { species: row.species, level: SPECIES[row.species].levels[e.rank - 1].key, peak: e.peak, peak_at: iso(e.peak_at),
          start: iso(e.start), end: iso(e.end), forecast_issued_at: forecast.issued_at ?? null },
      }]);
    }
    if (!sameSpell(step.told, told) || raised !== row.alerts_raised) {
      await c.query('UPDATE farm.livestock_farm SET spell = $3::jsonb, alerts_raised = $4 WHERE farm_id = $1 AND tenant_id = $2',
        [farmId, tenantId, step.told ? JSON.stringify(step.told) : null, raised]);
    }
    return step.raise ? 'raised' : step.close ? 'closed' : 'ok';
  });
}

// Every farm whose customer may use this. One slow or failing farm does not stop the rest.
export async function checkAll(now = Date.now()) {
  const done = {};
  for (const f of await farmsWith(CAP)) {
    const r = await checkFarm(f.tenantId, f.farmId, now).catch((e) => { console.warn('[livestock] farm', f.farmId, e?.message ?? e); return 'failed'; });
    done[r] = (done[r] ?? 0) + 1;
  }
  return done;
}

// --- pasture --------------------------------------------------------------------
async function pasture(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const now = Date.now();
  // Greenness readings belong to crop health, so only for customers who have it.
  const mayGreen = (await access(req, 'crop-health', { farmId, reading: true })) === 'ok';
  const found = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const zones = await zonesOf(c, farmId, tenantId);
    const { rows } = await c.query('SELECT zone_id FROM farm.livestock_pasture WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
    const marked = new Set(rows.map((r) => r.zone_id));
    const health = mayGreen && marked.size ? await cropHealthByZone(c, { tenantId, farmId, from: new Date(now - YEAR) }) : [];
    return { zones, marked, health };
  });
  if (!found) return notFound(res);
  const health = new Map(found.health.map((z) => [z.zone_id, z]));
  ok(res, {
    greenness: mayGreen ? 'ok' : 'unavailable',
    zones: found.zones.map((z) => {
      const shown = mayGreen && found.marked.has(z.id);
      return {
        zone_id: z.id, name: z.name, acres: Number.isFinite(z.acres) ? Number(z.acres.toFixed(1)) : null, pasture: found.marked.has(z.id),
        trend: shown ? pastureTrend(health.get(z.id), now) : null,
        readings: shown ? health.get(z.id)?.readings ?? [] : [],
      };
    }),
  });
}

async function setPastures(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const ids = (await body(req)).zone_ids;
  if (!Array.isArray(ids) || ids.length > 500 || !ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) return badReq(res, 'invalid_zone_ids');
  const want = [...new Set(ids.map((x) => x.toLowerCase()))];
  const saved = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, tenantId))) return null;
    const mine = new Set((await zonesOf(c, farmId, tenantId)).map((z) => z.id));
    if (!want.every((id) => mine.has(id))) return null;     // a zone of another farm or another customer
    const gone = await c.query(
      'DELETE FROM farm.livestock_pasture WHERE farm_id = $1 AND tenant_id = $2 AND NOT (zone_id = ANY($3::uuid[]))', [farmId, tenantId, want]);
    const added = await c.query(
      `INSERT INTO farm.livestock_pasture (zone_id, tenant_id, farm_id, marked_by)
       SELECT z.id, z.tenant_id, z.farm_id, $4::uuid FROM farm.zone z WHERE z.farm_id = $1 AND z.tenant_id = $2 AND z.id = ANY($3::uuid[])
       ON CONFLICT (zone_id) DO NOTHING`, [farmId, tenantId, want, actor(req)]);
    return { added: added.rowCount, removed: gone.rowCount };
  });
  if (!saved) return notFound(res);
  if (saved.added || saved.removed) recordAudit({ req, action: 'farm.livestock.pastures.set', resource: 'farm.livestock_pasture', resourceId: farmId, payload: saved });
  ok(res, { zone_ids: want });
}

export default {
  name: 'livestock',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/livestock/heat', capability: CAP, reading: true, needs: 'view', handler: heat },
    { method: 'PUT', path: '/farm/farms/:farmId/livestock/species', capability: CAP, needs: 'alerts', handler: setSpecies },
    { method: 'GET', path: '/farm/farms/:farmId/livestock/pasture', capability: CAP, reading: true, needs: 'view', handler: pasture },
    { method: 'PUT', path: '/farm/farms/:farmId/livestock/pastures', capability: CAP, needs: 'setup', handler: setPastures },
  ],
  alertKinds: { [CAP]: [KIND] },
  // The forecast is renewed about hourly; a quarter of an hour keeps warnings close behind it.
  workers: [{ name: 'heat', everyMs: 15 * 60_000, run: async () => { const n = await checkAll(); if (n.failed) console.warn(`[livestock] ${n.failed} farm(s) could not be checked`); } }],
};
