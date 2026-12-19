// =============================================================================
// report-command/gather.mjs: reads what the morning view needs, for one account.
// -----------------------------------------------------------------------------
// One short transaction, bound to the customer. Nothing is written. Every query
// carries tenant_id. Staff looking at an account see what its plan gives it: each
// farm is asked through platform.access() with "not staff".
// =============================================================================

import { withTenantConn } from '../../kit.mjs';
import { LIMITS, CROP_KINDS, WEATHER_KINDS, windowOf } from './rules.mjs';

export const FARM_LIMIT = 500;
export const ALERT_LIMIT = 5000;

// forecast: 'fresh' (from the last 12 hours) | 'old' | 'none' (never fetched) | 'unsupported'
// previous: as_of of the last scheduled report of this kind, read only for a scheduled run.
// → { account, capped, limit, farms: [{ id, name, tz, forecastTz, zones, newest, cropOn, alertsOn, weatherOn, forecast }],
//     alerts: [{ farmId, category, severity, status, title, opened, start, end }], alertsCapped, alertLimit,
//     scans: [{ farmId, scan, at }], previous }
export async function gather(req, now = Date.now(), { scheduled = false } = {}) {
  const tenantId = req.tenant.id;
  const asOf = new Date(now);
  return withTenantConn(req, async (c) => {
    const { rows: [account] } = await c.query('SELECT display_name FROM iam.tenant WHERE id = $1', [tenantId]);
    const { rows: found } = await c.query(
      `SELECT f.id, f.name, f.timezone AS tz, w.tz AS forecast_tz,
              CASE WHEN w.farm_id IS NULL THEN 'none' WHEN NOT w.supported THEN 'unsupported' WHEN w.fetched_at IS NULL THEN 'none'
                   WHEN w.fetched_at > $3::timestamptz - interval '12 hours' THEN 'fresh' ELSE 'old' END AS forecast,
              platform.access('crop-health',    f.tenant_id, f.id, false, true) = 'ok' AS crop_on,
              platform.access('change-alerts',  f.tenant_id, f.id, false, true) = 'ok' AS alerts_on,
              platform.access('weather-alerts', f.tenant_id, f.id, false, true) = 'ok' AS weather_on,
              (SELECT count(*)::int FROM farm.zone z WHERE z.farm_id = f.id AND z.tenant_id = f.tenant_id) AS zones,
              (SELECT max(o.acquired_at) FROM farm.observation o
                WHERE o.farm_id = f.id AND o.tenant_id = f.tenant_id AND o.measurement = 'ndvi'
                  AND o.value IS NOT NULL AND o.zone_id IS NOT NULL AND o.acquired_at <= $3) AS newest
         FROM farm.farm_profile f
         LEFT JOIN farm.weather_forecast w ON w.farm_id = f.id AND w.tenant_id = f.tenant_id
        WHERE f.tenant_id = $1 AND f.status = 'active'
        ORDER BY f.created_at, f.id LIMIT $2`, [tenantId, FARM_LIMIT + 1, asOf]);
    const rows = found.slice(0, FARM_LIMIT);
    const farms = rows.map((f) => ({
      id: f.id, name: f.name, tz: f.tz, forecastTz: f.forecast_tz, zones: f.zones,
      newest: f.newest ? f.newest.toISOString() : null,
      cropOn: f.crop_on, alertsOn: f.alerts_on, weatherOn: f.weather_on, forecast: f.forecast,
    }));
    const ids = farms.map((f) => f.id);
    // A scheduled run starts "new" where the last scheduled one ended, when that was earlier
    // than the previous morning (rules.mjs windowStart).
    const previous = scheduled ? (await c.query(
      `SELECT sections->>'as_of' AS as_of FROM farm.report
        WHERE tenant_id = $1 AND type = 'scheduled' AND sections->>'kind' = 'command' AND created_at <= $2
        ORDER BY created_at DESC LIMIT 1`, [tenantId, asOf])).rows[0]?.as_of ?? null : null;
    const { since } = windowOf(farms, previous, now);

    // Live alerts, and any opened since the previous morning whatever became of them.
    const { rows: alerts } = await c.query(
      `SELECT farm_id, category, severity, status, title, evidence->>'start' AS start, evidence->>'end' AS "end", created_at
         FROM farm.alert
        WHERE tenant_id = $1 AND farm_id = ANY($2::uuid[]) AND category = ANY($3::text[])
          AND (status IN ('open', 'ack') OR created_at >= $4) AND created_at <= $5
        ORDER BY created_at DESC, id LIMIT $6`,
      [tenantId, ids, [...CROP_KINDS, ...WEATHER_KINDS], since, asOf, ALERT_LIMIT + 1]);

    const { rows: scans } = await c.query(
      `SELECT s.farm_id, COALESCE(k.name, 'Scan') AS scan, COALESCE(s.completed_at, s.started_at) AS at
         FROM farm.scan s LEFT JOIN platform.capability k ON k.id = s.source
        WHERE s.tenant_id = $1 AND s.farm_id = ANY($2::uuid[]) AND s.status = 'failed'
          AND COALESCE(s.completed_at, s.started_at) > $3::timestamptz - make_interval(hours => $4)
          AND COALESCE(s.completed_at, s.started_at) <= $3
        ORDER BY 3 DESC LIMIT 1000`, [tenantId, ids, asOf, LIMITS.failedHours]);

    return {
      account: account?.display_name ?? null, capped: found.length > FARM_LIMIT, limit: FARM_LIMIT, farms,
      alertsCapped: alerts.length > ALERT_LIMIT, alertLimit: ALERT_LIMIT, previous,
      alerts: alerts.slice(0, ALERT_LIMIT).map((a) => ({ farmId: a.farm_id, category: a.category, severity: a.severity, status: a.status, title: a.title,
        opened: a.created_at.toISOString(), start: a.start ?? null, end: a.end ?? null })),
      scans: scans.map((s) => ({ farmId: s.farm_id, scan: s.scan, at: s.at.toISOString() })),
    };
  });
}
