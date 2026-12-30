// The two routes of irrigation-planning. They are written against the kit they are
// handed, so tests can run them with a stand-in kit and no database; feature.mjs hands
// them the real one.
import { CROPS, STAGES, SOURCE, isStage, kcFor, wettingCaution } from './crops.mjs';
import { RAIN, publicDay, soilWater, week, zoneWeek } from './rules.mjs';

export const NAME = 'irrigation-planning';
const knownCrop = (id) => typeof id === 'string' && Object.hasOwn(CROPS, id);

export function handlers(kit, { now = () => Date.now() } = {}) {
  const { ok, badReq, notFound, readBody, withTenantConn, recordAudit, access, actor, farmOf, zonesOf, forecastOf, landOf } = kit;

  // GET /farm/farms/:farmId/irrigation-planning
  async function show(req, res, { farmId }) {
    const tenantId = req.tenant.id;
    const got = await withTenantConn(req, async (c) => {
      if (!(await farmOf(c, farmId, tenantId))) return null;   // not this customer's farm
      const zones = await zonesOf(c, farmId, tenantId);
      const { rows } = await c.query(
        'SELECT zone_id, crop, stage, updated_at FROM farm.irrigation_zone WHERE farm_id = $1 AND tenant_id = $2', [farmId, tenantId]);
      return { zones, chosen: new Map(rows.map((r) => [r.zone_id, r])), forecast: await forecastOf(c, farmId, tenantId) };
    });
    if (!got) return notFound(res);

    // Soil is context only, and only for customers who have the land profile. If it
    // cannot be read the estimate still stands.
    const soil = new Map();
    if ((await access(req, 'land-profile', { farmId, reading: true })) === 'ok') {
      try {
        for (const f of await withTenantConn(req, (c) => landOf(c, farmId, tenantId))) soil.set(f.id, soilWater(f.soil));
      } catch (e) { console.warn(`[${NAME}] soil for`, farmId, e?.message ?? e); }
    }

    const days = week(got.forecast, now());   // null: no fresh forecast, so no numbers
    ok(res, {
      status: days ? 'ok' : 'no_forecast',
      tz: days ? got.forecast.tz : null,
      issued_at: days ? got.forecast.issued_at ?? null : null,
      days: (days ?? []).map(publicDay),
      zones: got.zones.map((z) => {
        const pick = got.chosen.get(z.id);
        const set = !!pick && knownCrop(pick.crop) && isStage(pick.stage);   // a crop we no longer list counts as not chosen
        const coefficient = set ? kcFor(pick.crop, pick.stage) : null;
        return {
          id: z.id, name: z.name, acres: Number.isFinite(z.acres) ? Number(z.acres.toFixed(1)) : null,
          crop: set ? pick.crop : null, stage: set ? pick.stage : null, chosen_at: set ? pick.updated_at : null,
          coefficient, caution: set ? wettingCaution(pick.crop, pick.stage) : null, soil_water: soil.get(z.id) ?? null,
          ...zoneWeek(days, coefficient?.value ?? null),
        };
      }),
      crops: Object.entries(CROPS).map(([id, c]) => ({ id, name: c.name })),
      stages: STAGES,
      rain_rule: { share: RAIN.share, min_chance: RAIN.minChance, min_share_of_reference: RAIN.minShareOfEto },
      coefficients_from: SOURCE,
    });
  }

  // PUT /farm/farms/:farmId/irrigation-planning/zones/:zoneId   { crop, stage }, or both null to clear
  async function choose(req, res, { farmId, zoneId }) {
    const body = await readBody(req).catch(() => undefined);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return badReq(res, 'invalid_body');
    if (Object.keys(body).some((k) => k !== 'crop' && k !== 'stage')) return badReq(res, 'unknown_field');
    if (!Object.hasOwn(body, 'crop') || !Object.hasOwn(body, 'stage')) return badReq(res, 'crop_and_stage_required');
    const { crop, stage } = body;
    const clear = crop === null && stage === null;
    if (!clear && !knownCrop(crop)) return badReq(res, 'invalid_crop');
    if (!clear && !(typeof stage === 'string' && isStage(stage))) return badReq(res, 'invalid_stage');

    const tenantId = req.tenant.id;
    const out = await withTenantConn(req, async (c) => {
      if (!(await farmOf(c, farmId, tenantId))) return null;
      if (!(await zonesOf(c, farmId, tenantId)).some((z) => z.id === zoneId)) return null;   // not a zone of this farm
      if (clear) {
        const { rowCount } = await c.query('DELETE FROM farm.irrigation_zone WHERE zone_id = $1 AND tenant_id = $2', [zoneId, tenantId]);
        return { changed: rowCount > 0, row: { zone_id: zoneId, crop: null, stage: null, chosen_at: null } };
      }
      // The same choice again changes nothing, so "chosen on" stays the day it really changed.
      const { rows: [row] } = await c.query(
        `INSERT INTO farm.irrigation_zone AS i (zone_id, tenant_id, farm_id, crop, stage, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (zone_id) DO UPDATE SET crop = EXCLUDED.crop, stage = EXCLUDED.stage, updated_by = EXCLUDED.updated_by, updated_at = now()
          WHERE i.tenant_id = EXCLUDED.tenant_id AND (i.crop, i.stage) IS DISTINCT FROM (EXCLUDED.crop, EXCLUDED.stage)
         RETURNING zone_id, crop, stage, updated_at AS chosen_at`, [zoneId, tenantId, farmId, crop, stage, actor(req)]);
      if (row) return { changed: true, row };
      const { rows: [same] } = await c.query(
        'SELECT zone_id, crop, stage, updated_at AS chosen_at FROM farm.irrigation_zone WHERE zone_id = $1 AND tenant_id = $2', [zoneId, tenantId]);
      return same ? { changed: false, row: same } : null;
    });
    if (!out) return notFound(res);
    if (out.changed) recordAudit({ req, action: 'farm.irrigation_zone.set', resource: 'farm.irrigation_zone', resourceId: zoneId, payload: { crop: out.row.crop, stage: out.row.stage } });
    ok(res, { ...out.row, coefficient: clear ? null : kcFor(crop, stage) });
  }

  return { show, choose };
}
