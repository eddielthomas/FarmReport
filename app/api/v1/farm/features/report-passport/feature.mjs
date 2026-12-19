// =============================================================================
// features/report-passport: "Field passport: a field's history in one document."
// -----------------------------------------------------------------------------
//   report kind 'passport', about one farm, capability report.passport:
//     POST /farm/reports/generate { farm_id, type: 'passport', input: { zone_id } }
//   GET /farm/farms/:farmId/report-passport/zones   → [{ id, name, acres }], to choose from
//
// For one zone, everything we hold, oldest first: outline and acres, soil, slope and crop
// history, a line per season of greenness, crop alerts and how they closed, actions
// recorded with fix-check (only if its table exists), and green-cover evidence from the
// stewardship feature's stored reports. Everything is read; nothing is fetched or written
// here. rules.mjs arranges it and seals it with a SHA-256 fingerprint.
//
// The report's period is not used at all: a passport is the whole history up to the
// moment the server makes it. A period sent by a caller (or a browser with a wrong clock)
// cannot date it in the future or the past.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { withTenantConn, access, farmOf, zonesOf, landOf, checkSeries, ok, notFound, UUID_RE } from '../../kit.mjs';
import { compose, ALERT_KINDS } from './rules.mjs';

const has = async (req, farmId, capability) => (await access({ tenant: req.tenant }, capability, { farmId, reading: true })) === 'ok';

// A number for the document. Not a database id: it points at nothing, it only names this copy.
const number = () => `FP-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-')}`;

// → { title, summary, body }, { empty: true } when we hold nothing beyond the outline
// (nobody is charged), or null when the farm or the zone is not this customer's.
async function build(req, { farmId, input }) {
  const tenantId = req.tenant.id;
  const zoneId = typeof input?.zone_id === 'string' ? input.zone_id.toLowerCase() : null;
  if (!zoneId || !UUID_RE.test(zoneId)) return null;
  const asOf = new Date().toISOString();
  // As the customer: staff making this for someone must not put in what they did not buy.
  const can = {
    greenness: await has(req, farmId, 'crop-health'), alerts: await has(req, farmId, 'change-alerts'), land: await has(req, farmId, 'land-profile'),
    actions: await has(req, farmId, 'fix-check'), cover: await has(req, farmId, 'report.verification'),
  };

  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const { rows: [zone] } = await c.query(
      `SELECT name, round((ST_Area(geom) / 4046.8564)::numeric, 1)::float8 AS acres, created_at AS since,
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom::geometry, 0.00005), 5)::json AS shape
         FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3`, [zoneId, farmId, tenantId]);
    if (!zone) return null;
    // Green-cover reports name fields, not ids: another field with this name makes them unmatchable.
    const { rows: [{ n: sameName }] } = await c.query(
      'SELECT count(*)::int AS n FROM farm.zone WHERE farm_id = $1 AND tenant_id = $2 AND name = $3', [farmId, tenantId, zone.name]);

    const readings = can.greenness ? (await c.query(
      `SELECT acquired_at AS date, value::float8 AS value FROM farm.observation
        WHERE tenant_id = $1 AND zone_id = $2 AND measurement = 'ndvi' AND acquired_at IS NOT NULL AND value IS NOT NULL AND acquired_at <= $3
          AND acquired_at >= (SELECT platform.history_from($1))   -- the plan's years of history (370)
        ORDER BY acquired_at LIMIT 5000`, [tenantId, zoneId, asOf])).rows.map((r) => ({ date: r.date.toISOString(), value: r.value })) : [];
    const alerts = can.alerts ? (await c.query(
      `SELECT title, summary, status, close_reason, created_at, closed_at FROM farm.alert
        WHERE tenant_id = $1 AND farm_id = $2 AND zone_id = $3 AND category = ANY($4::text[]) AND created_at <= $5
        ORDER BY created_at, id LIMIT 500`, [tenantId, farmId, zoneId, ALERT_KINDS, asOf])).rows : [];
    const land = can.land ? (await landOf(c, farmId, tenantId)).find((p) => p.id === zoneId) ?? null : null;
    // fix-check is another feature: its table may not be there. In the plan but no table:
    // none recorded.
    const table = can.actions && (await c.query(`SELECT to_regclass('farm.fix_check_action') IS NOT NULL AS there`)).rows[0].there;
    const actions = table ? (await c.query(
      `SELECT acted_on::text, alert_id IS NOT NULL AS from_alert FROM farm.fix_check_action
        WHERE tenant_id = $1 AND zone_id = $2 AND removed_at IS NULL AND acted_on <= $3::timestamptz::date
        ORDER BY acted_on, created_at LIMIT 500`, [tenantId, zoneId, asOf])).rows : [];
    // Green-cover evidence lives in the stewardship feature's stored reports.
    const cover = can.cover ? (await c.query(
      `SELECT created_at, sections FROM farm.report
        WHERE tenant_id = $1 AND farm_id = $2 AND sections->>'kind' = 'verification' AND created_at <= $3
        ORDER BY created_at DESC LIMIT 200`, [tenantId, farmId, asOf])).rows : [];
    return { farm, zone: { ...zone, twin: sameName > 1 }, readings, alerts, land, actionRows: actions, cover };
  });
  if (!g) return null;

  const body = compose({
    farm: { name: g.farm.name },
    zone: { name: g.zone.name, acres: g.zone.acres, since: g.zone.since.toISOString(), shape: g.zone.shape, twin: g.zone.twin },
    asOf, has: can,
    readings: checkSeries(g.readings), alerts: g.alerts, land: g.land, actions: g.actionRows, cover: g.cover,
    number: number(), madeAt: asOf,
  });
  if (!body) return { empty: true };
  return { title: `Field passport: ${g.zone.name}`, summary: body.highlights.join(' '), body };
}

// The zones of a farm, to choose one from.
async function zones(req, res, { farmId }) {
  const list = await withTenantConn(req, async (c) => ((await farmOf(c, farmId, req.tenant.id)) ? zonesOf(c, farmId, req.tenant.id) : null));
  if (!list) return notFound(res);
  ok(res, list.map((z) => ({ id: z.id, name: z.name, acres: z.acres === null ? null : Number(z.acres.toFixed(1)) })));
}

export default {
  name: 'report-passport',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/report-passport/zones', capability: 'report.passport', needs: 'reports', handler: zones },
  ],
  reports: { passport: { capability: 'report.passport', scope: 'farm', build } },
};
