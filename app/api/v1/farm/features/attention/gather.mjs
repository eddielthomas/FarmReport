// =============================================================================
// attention/gather.mjs: reads what the rule needs for one account, and applies it.
// -----------------------------------------------------------------------------
// One short transaction, bound to the customer. Nothing is written and nothing is
// kept: the levels are worked out each time from the alerts and readings as stored.
//
// Always as the customer. Staff looking at an account see what its plan gives it and
// no more: each farm is asked through platform.access() with "not staff".
// =============================================================================

import { withTenantConn, checkSeries } from '../../kit.mjs';
import { LIMITS, CROP_KINDS, WEATHER_KINDS, assess, byUrgency } from './rules.mjs';

export const FARM_LIMIT = 500;
const DAY = 86_400_000;

// asOf: the moment the levels are for. Both the page and the report ask for now: the
// farms, fields, statuses and plans read here are as they are today, so an earlier
// moment could not be told honestly. An alert counts when it was open at that moment.
// → { asOf, account, capped, limit, inactive, inactiveBy: [{ supplier_id, region_id, n }], farms: [{ id, name, supplierId, supplier, regionId, region,
//     cropOn, alertsOn, weatherOn, level, reasons, wide, warnings, drop, fields }] }, most pressing first
export async function gather(req, { asOf = new Date() } = {}) {
  const tenantId = req.tenant.id;
  const now = asOf.toISOString();
  return withTenantConn(req, async (c) => {
    const { rows: [account] } = await c.query('SELECT display_name FROM iam.tenant WHERE id = $1', [tenantId]);
    const { rows: found } = await c.query(
      `SELECT f.id, f.name, f.supplier_id, s.name AS supplier, s.sourcing_region_id AS region_id, r.name AS region,
              platform.access('crop-health',    f.tenant_id, f.id, false, true) = 'ok' AS crop_on,
              platform.access('change-alerts',  f.tenant_id, f.id, false, true) = 'ok' AS alerts_on,
              platform.access('weather-alerts', f.tenant_id, f.id, false, true) = 'ok' AS weather_on,
              w.tz
         FROM farm.farm_profile f
         LEFT JOIN farm.weather_forecast w ON w.farm_id = f.id AND w.tenant_id = f.tenant_id
         LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
         LEFT JOIN farm.sourcing_region r ON r.id = s.sourcing_region_id AND r.tenant_id = f.tenant_id
        WHERE f.tenant_id = $1 AND f.status = 'active'
        ORDER BY f.created_at, f.id LIMIT $2`, [tenantId, FARM_LIMIT + 1]);
    const rows = found.slice(0, FARM_LIMIT);
    const ids = rows.map((f) => f.id);
    // Farms that are not active are not looked at; they are counted, so the page can say so.
    const { rows: inactiveBy } = await c.query(
      `SELECT f.supplier_id, s.sourcing_region_id AS region_id, count(*)::int AS n FROM farm.farm_profile f
         LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
        WHERE f.tenant_id = $1 AND f.status <> 'active' GROUP BY 1, 2`, [tenantId]);

    const { rows: zones } = await c.query(
      `SELECT id, farm_id, name, (ST_Area(geom) / 4046.8564)::float8 AS acres FROM farm.zone
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) ORDER BY created_at, id`, [tenantId, ids]);
    const measured = rows.filter((f) => f.crop_on).map((f) => f.id);
    const { rows: readings } = await c.query(
      `SELECT zone_id, value::float8 AS value, acquired_at AS date FROM farm.observation
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) AND zone_id IS NOT NULL AND measurement = 'ndvi' AND value IS NOT NULL
          AND acquired_at > $3 AND acquired_at <= $4
        ORDER BY acquired_at`, [tenantId, measured, new Date(asOf - LIMITS.windowDays * DAY), asOf]);
    const { rows: alerts } = await c.query(
      `SELECT farm_id, zone_id, category, severity, title, evidence, created_at FROM farm.alert
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) AND category = ANY($3::text[])
          AND created_at <= $4 AND (status IN ('open', 'ack') OR closed_at > $4)
        ORDER BY created_at, id`, [tenantId, ids, [...CROP_KINDS, ...WEATHER_KINDS], asOf]);
    // What the customer told us about each field's alerts: switched off, quiet until a day,
    // and the newest crop alert closed on it. Only read where crop alerts are available.
    const alerting = rows.filter((f) => f.alerts_on).map((f) => f.id);
    const { rows: rules } = await c.query(
      `SELECT zone_id, level, quiet_until::text AS quiet_until FROM farm.zone_rule
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[])`, [tenantId, alerting]);
    const { rows: closed } = await c.query(
      `SELECT DISTINCT ON (zone_id) zone_id, closed_at FROM farm.alert
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) AND zone_id IS NOT NULL AND category = ANY($3::text[])
          AND closed_at IS NOT NULL AND closed_at <= $4
        ORDER BY zone_id, closed_at DESC`, [tenantId, alerting, CROP_KINDS, asOf]);

    const farms = new Map(rows.map((f) => [f.id, {
      id: f.id, name: f.name, supplierId: f.supplier_id, supplier: f.supplier, regionId: f.region_id, region: f.region,
      cropOn: f.crop_on, alertsOn: f.alerts_on, weatherOn: f.weather_on, tz: f.tz ?? null, fields: [], alerts: [] }]));
    const fields = new Map();
    for (const z of zones) {
      const field = { name: z.name, acres: z.acres === null ? null : Number(z.acres.toFixed(1)), rows: [], alerts: [], rule: null, closedAt: null };
      fields.set(z.id, field); farms.get(z.farm_id).fields.push(field);
    }
    for (const r of readings) fields.get(r.zone_id)?.rows.push({ date: r.date.toISOString(), value: r.value });
    for (const r of rules) { const x = fields.get(r.zone_id); if (x) x.rule = { off: r.level === 'off', quietUntil: r.quiet_until ?? null }; }
    for (const a of closed) { const x = fields.get(a.zone_id); if (x) x.closedAt = a.closed_at.toISOString(); }
    for (const a of alerts) {
      const farm = farms.get(a.farm_id);
      const crop = CROP_KINDS.includes(a.category);
      // Only what this customer's own features provide for this farm.
      if (crop ? !farm.alertsOn : !farm.weatherOn) continue;
      const alert = { category: a.category, severity: a.severity, title: a.title, raised: a.created_at.toISOString(),
        evidence: a.evidence, ends: typeof a.evidence?.end === 'string' ? a.evidence.end : null, tz: farm.tz };
      ((crop && fields.get(a.zone_id)) || farm).alerts.push(alert);
    }

    return {
      asOf: now, account: account?.display_name ?? null, capped: found.length > FARM_LIMIT, limit: FARM_LIMIT,
      inactive: inactiveBy.reduce((n, x) => n + x.n, 0), inactiveBy,
      farms: [...farms.values()].map(({ fields: own, alerts: wide, tz, ...farm }) => ({
        ...farm,
        ...assess({ cropOn: farm.cropOn, alertsOn: farm.alertsOn, alerts: wide,
          fields: own.map((f) => ({ name: f.name, acres: f.acres, readings: checkSeries(f.rows), alerts: f.alerts, rule: f.rule, closedAt: f.closedAt })) }, now),
      })).sort(byUrgency),
    };
  });
}

// The suppliers and sourcing regions of the account, for the rollups.
export async function groupsOf(req) {
  return withTenantConn(req, async (c) => {
    const { rows: suppliers } = await c.query(
      `SELECT s.id, s.name, s.sourcing_region_id AS region_id, r.name AS region FROM farm.supplier s
         LEFT JOIN farm.sourcing_region r ON r.id = s.sourcing_region_id AND r.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1 ORDER BY s.name, s.id LIMIT 2000`, [req.tenant.id]);
    const { rows: regions } = await c.query(
      'SELECT id, name FROM farm.sourcing_region WHERE tenant_id = $1 ORDER BY name, id LIMIT 2000', [req.tenant.id]);
    return { suppliers, regions };
  });
}
