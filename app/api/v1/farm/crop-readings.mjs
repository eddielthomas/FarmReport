// Checked greenness readings and a headline for every zone of one farm. Used by the
// farm page, reports and alerts. `client` is already bound to the customer.
// Readings older than the customer's plan shows (history_years, 370_history.sql) are
// left out here, so everything built on this follows the plan.
import { checkSeries, summarize } from './crop-series.mjs';

export async function cropHealthByZone(client, { tenantId, farmId, from = null, to = null }) {
  const { rows } = await client.query(
    `SELECT z.id AS zone_id, z.name, z.type, o.value::float8 AS value, o.acquired_at AS date,
            o.cloud_pct::float8 AS cloud_pct, o.props
       FROM farm.zone z
       LEFT JOIN farm.observation o
         ON o.zone_id = z.id AND o.tenant_id = z.tenant_id AND o.measurement = 'ndvi'
        AND ($3::timestamptz IS NULL OR o.acquired_at >= $3) AND ($4::timestamptz IS NULL OR o.acquired_at <= $4)
        AND o.acquired_at >= (SELECT platform.history_from($2))
      WHERE z.farm_id = $1 AND z.tenant_id = $2
      ORDER BY z.created_at, z.id, o.acquired_at`, [farmId, tenantId, from, to]);
  const zones = new Map();
  for (const r of rows) {
    if (!zones.has(r.zone_id)) zones.set(r.zone_id, { zone_id: r.zone_id, name: r.name, type: r.type, readings: [] });
    if (r.date) {
      zones.get(r.zone_id).readings.push({
        date: r.date.toISOString(), value: r.value,
        low: r.props?.p10 ?? null, high: r.props?.p90 ?? null, cloud_pct: r.cloud_pct,
      });
    }
  }
  return [...zones.values()].map((z) => {
    const readings = checkSeries(z.readings);
    return { ...z, readings, ...summarize(readings) };
  });
}
