// =============================================================================
// farm/report-executive.mjs: reads what an executive report needs. The rules that
// arrange it are in report-executive-rules.mjs (pure).
// -----------------------------------------------------------------------------
// Every query is bound to the customer (withTenantConn) and names its tenant, so the
// other farms it is compared with are only ever this customer's own.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { access } from '../platform/catalogue.mjs';
import * as weather from './weather/weather.mjs';
import { compose, changeOfZones, cropKey, WEATHER } from './report-executive-rules.mjs';

const DAY = 86_400_000;
// Readings this long before the period are read too, so a drop on the first pass of the
// period can be judged against the pass before it.
const LEAD_DAYS = 30;
const MAX_PEERS = 2000;
// Other farms count as having an open alert only for these: crop alerts, as on this farm.
// A regional frost forecast would otherwise mark every farm nearby.
const CROP_ALERTS = ['greenness-drop', 'below-minimum'];

// → { farm, zones, alerts, peers, peersCut, forecast, has, start, end } for compose(), or null: not this customer's farm.
export async function gather(req, { farmId, start, end }) {
  const tenantId = req.tenant.id;
  const has = {};
  // As the customer: staff making a report for someone must not put in what they did not buy.
  for (const f of ['crop-health', 'change-alerts', 'weather-alerts', 'buyer-portfolio']) has[f] = (await access({ tenant: req.tenant }, f, { farmId, reading: true })) === 'ok';
  if (has['weather-alerts']) await weather.refreshFarm(tenantId, farmId).catch((e) => console.warn('[report] weather', e?.message ?? e));
  const from = new Date(Date.parse(start) - LEAD_DAYS * DAY).toISOString();
  const kinds = [...(has['change-alerts'] ? ['greenness-drop', 'below-minimum'] : []), ...(has['weather-alerts'] ? WEATHER : [])];

  return withTenantConn(req, async (c) => {
    const { rows: [farm] } = await c.query(
      `SELECT f.name, f.crops, t.display_name AS account, s.name AS supplier,
              COALESCE(f.total_area_ha::float8 * 2.4710538, ST_Area(f.boundaries) / 4046.8564) AS acres
         FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id
         LEFT JOIN farm.supplier s ON s.id = f.supplier_id AND s.tenant_id = f.tenant_id
        WHERE f.id = $1 AND f.tenant_id = $2`, [farmId, tenantId]);
    if (!farm) return null;
    const zones = await zoneReadings(c, tenantId, [farmId], from, end);
    // Open crop alerts whenever raised; weather warnings raised in the period or still open.
    const { rows: alerts } = await c.query(
      `SELECT z.name AS zone, a.category, a.title, a.summary, a.status, a.close_reason, a.created_at, a.closed_at
         FROM farm.alert a LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
        WHERE a.farm_id = $1 AND a.tenant_id = $2 AND a.category = ANY($3::text[]) AND a.created_at <= $5
          AND (a.status IN ('open', 'ack') OR (a.category = ANY($6::text[]) AND (a.created_at >= $4 OR a.closed_at IS NULL OR a.closed_at >= $4)))
        ORDER BY a.created_at DESC LIMIT 100`, [farmId, tenantId, kinds, start, end, WEATHER]);

    // As the field report: a forecast fetched in the last 12 hours, or warnings may be missing.
    const forecast = has['weather-alerts'] && (await c.query(
      `SELECT 1 FROM farm.weather_forecast WHERE farm_id = $1 AND tenant_id = $2 AND supported AND fetched_at > now() - interval '12 hours'`, [farmId, tenantId])).rows.length > 0;

    let peers = null; let peersCut = false;
    if (has['buyer-portfolio']) {
      const keys = (farm.crops ?? []).map(cropKey).filter(Boolean);
      const { rows } = await c.query(
        `SELECT f.id, f.crops, count(*) OVER () AS total,
                EXISTS (SELECT 1 FROM farm.alert a WHERE a.farm_id = f.id AND a.tenant_id = f.tenant_id AND a.status IN ('open', 'ack') AND a.category = ANY($4::text[])) AS open
           FROM farm.farm_profile f
          WHERE f.tenant_id = $1 AND f.id <> $2 AND f.status = 'active'
            AND EXISTS (SELECT 1 FROM unnest(f.crops) x WHERE lower(trim(x)) = ANY($3::text[]))
          ORDER BY f.id LIMIT ${MAX_PEERS}`, [tenantId, farmId, keys, CROP_ALERTS]);
      peersCut = rows.length > 0 && Number(rows[0].total) > rows.length;
      const byFarm = has['crop-health'] && rows.length ? await zoneReadings(c, tenantId, rows.map((r) => r.id), from, end) : [];
      // Not in the plan: unknown, never counted as none.
      peers = rows.map((r) => ({ crops: r.crops, open: has['change-alerts'] ? r.open : null, change: changeOfZones(byFarm.filter((z) => z.farm_id === r.id), start, end) }));
    }
    return { farm, zones, alerts, peers, peersCut, forecast, has, start, end };
  });
}

// The NDVI readings of every zone of these farms, oldest first, one entry per zone.
async function zoneReadings(c, tenantId, farmIds, from, to) {
  const { rows } = await c.query(
    `SELECT z.farm_id, z.id, z.name, ST_Area(z.geom) / 4046.8564 AS acres, o.value::float8 AS value, o.acquired_at
       FROM farm.zone z
       LEFT JOIN farm.observation o ON o.zone_id = z.id AND o.tenant_id = z.tenant_id AND o.measurement = 'ndvi'
        AND o.acquired_at >= $3 AND o.acquired_at <= $4
        AND o.acquired_at >= (SELECT platform.history_from($1))   -- the plan's years of history (370)
      WHERE z.tenant_id = $1 AND z.farm_id = ANY($2::uuid[])
      ORDER BY z.farm_id, z.created_at, z.id, o.acquired_at`, [tenantId, farmIds, from, to]);
  const zones = new Map();
  for (const r of rows) {
    if (!zones.has(r.id)) zones.set(r.id, { farm_id: r.farm_id, name: r.name, acres: r.acres, readings: [] });
    if (r.acquired_at) zones.get(r.id).readings.push({ date: r.acquired_at.toISOString(), value: r.value });
  }
  return [...zones.values()];
}
