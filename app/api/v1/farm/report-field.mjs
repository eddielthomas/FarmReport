// =============================================================================
// farm/report-field.mjs: what goes into a field report.
// -----------------------------------------------------------------------------
// gather() reads, compose() arranges (pure). The result is stored as it is and never
// recalculated, so a report says the same thing next year.
//
// Reports are shown to outsiders: no ids, no names or notes of people, and nothing from
// a feature this customer does not have. What is missing is said, not left out quietly.
// =============================================================================

import { withTenantConn } from '../db/pool.mjs';
import { access } from '../platform/catalogue.mjs';
import { cropHealthByZone } from './crop-readings.mjs';
import { withNotice } from './copernicus-notice.mjs';
import * as land from './land/land.mjs';
import * as weather from './weather/weather.mjs';
import { daily } from './weather/rules.mjs';

const DAY = 86_400_000;
const CHART_DAYS = 120;
const WEATHER = ['frost', 'heat', 'wind', 'rain'];
const round = (v, n = 2) => (v === null || v === undefined ? null : Number(v.toFixed(n)));
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

export async function gather(req, { farmId, start, end }) {
  const tenantId = req.tenant.id;
  const has = {};
  // As the customer: staff making a report for someone must not put in what they did not buy.
  for (const f of ['crop-health', 'change-alerts', 'weather-alerts', 'land-profile']) has[f] = (await access({ tenant: req.tenant }, f, { farmId, reading: true })) === 'ok';

  // Someone may ask for a report before ever opening the page that looks these up.
  await Promise.all([
    has['land-profile'] && land.ready(tenantId, farmId, 45_000).catch((e) => console.warn('[report] land', e?.message ?? e)),
    has['weather-alerts'] && weather.refreshFarm(tenantId, farmId).catch((e) => console.warn('[report] weather', e?.message ?? e)),
  ]);

  return withTenantConn(req, async (c) => {
    const { rows: [farm] } = await c.query(
      `SELECT f.name, f.crops, t.display_name AS account, f.total_area_ha::float8 AS ha, ST_Area(f.boundaries) / 4046.8564 AS acres,
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(f.boundaries::geometry, 0.0001), 5)::json AS shape
         FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id WHERE f.id = $1 AND f.tenant_id = $2`, [farmId, tenantId]);
    if (!farm) return null;
    const { rows: zones } = await c.query(
      `SELECT id, name, ST_Area(geom) / 4046.8564 AS acres, ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom::geometry, 0.00005), 5)::json AS shape
         FROM farm.zone WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at, id LIMIT 200`, [farmId, tenantId]);
    const crop = has['crop-health'] ? await cropHealthByZone(c, { tenantId, farmId, from: new Date(Math.min(Date.parse(start), Date.parse(end) - CHART_DAYS * DAY)), to: end }) : [];
    const kinds = [...(has['change-alerts'] ? ['greenness-drop', 'below-minimum'] : []), ...(has['weather-alerts'] ? WEATHER : [])];
    const { rows: alerts } = await c.query(
      `SELECT zone_id, category, title, summary, status, close_reason, created_at, closed_at FROM farm.alert
        WHERE farm_id = $1 AND tenant_id = $2 AND category = ANY($3::text[]) AND created_at <= $5 AND (created_at >= $4 OR closed_at IS NULL OR closed_at >= $4)
        ORDER BY created_at DESC LIMIT 100`, [farmId, tenantId, kinds, start, end]);
    const landBy = has['land-profile'] ? await land.profiles(c, farmId, tenantId) : [];
    const { rows: [w] } = has['weather-alerts'] ? await c.query(
      `SELECT tz, issued_at, hours FROM farm.weather_forecast WHERE farm_id = $1 AND tenant_id = $2 AND supported AND fetched_at > now() - interval '12 hours'`, [farmId, tenantId]) : { rows: [] };
    return { farmId, farm, zones, crop, alerts, landBy, w, has, start, end, now: Date.now() };
  });
}

const CLOSED = { harvest: 'Harvest, mowing or planned work', dealt_with: 'Dealt with', false_alarm: 'Nothing was wrong', other: 'Closed',
  recovered: 'Greenness came back', passed: 'Over', forecast_changed: 'Withdrawn: the forecast changed' };
const alertOut = (a) => ({ title: a.title, summary: a.summary, raised: a.created_at.toISOString(), closed: a.closed_at?.toISOString() ?? null,
  outcome: a.closed_at ? (CLOSED[a.close_reason] ?? 'Closed') : null });

// → the stored report body, or null when there would be nothing in it
export function compose(g) {
  const missing = [];
  const outlines = g.zones.length ? g.zones : g.farm.shape ? [{ id: g.farmId, name: g.farm.name, acres: g.farm.acres }] : [];

  const fields = outlines.map((z) => {
    const c = g.crop.find((x) => x.zone_id === z.id);
    const inPeriod = (c?.readings ?? []).filter((r) => r.status === 'ok' && r.date >= g.start && r.date <= g.end).length;
    const crop = c?.readings.length ? {
      latest: c.latest ? round(c.latest.value) : null, date: c.latest?.date ?? null, change: round(c.change), since: c.since, unconfirmed: c.unconfirmed, passes: inPeriod,
      series: c.readings.map((r) => ({ date: r.date, value: round(r.value, 3), low: null, high: null, cloud_pct: null, status: r.status })),
    } : null;
    if (g.has['crop-health'] && g.zones.length && !inPeriod) missing.push(`${z.name}: no clear satellite pass in this period.`);
    const p = g.landBy.find((x) => x.id === z.id);
    for (const [part, label] of [['soil', 'soil'], ['crops', 'crop history'], ['terrain', 'slope']]) {
      if (p && !p[part]?.data) missing.push(`${z.name}: no ${label}. ${p[part]?.none === 'no_map' ? 'The public map does not cover it.' : p[part]?.none ? 'The outline does not suit this map.' : 'The map could not be reached.'}`);
    }
    return { name: z.name, acres: round(z.acres, 1), crop, soil: p?.soil?.data ?? null, crops: p?.crops?.data ?? null, terrain: p?.terrain?.data ?? null,
      alerts: g.alerts.filter((a) => a.zone_id === z.id).map(alertOut) };
  });
  if (g.has['crop-health'] && !g.zones.length) missing.push('Crop health is measured per zone, and this farm has no zones yet.');

  const warnings = g.alerts.filter((a) => WEATHER.includes(a.category)).map(alertOut);
  const days = g.w ? daily(g.w.hours, { now: g.now, tz: g.w.tz }) : [];
  if (g.has['weather-alerts'] && !days.length) missing.push('Weather: no current forecast for this farm.');

  if (!days.length && !warnings.length && !fields.some((f) => f.crop || f.soil || f.crops || f.terrain || f.alerts.length)) return null;

  const highlights = [];
  const moved = fields.filter((f) => f.crop && f.crop.change !== null && Math.abs(f.crop.change) >= 0.05).sort((a, b) => a.crop.change - b.crop.change);
  for (const f of moved.slice(0, 5)) highlights.push(`${f.name}: greenness ${f.crop.change < 0 ? 'down' : 'up'} ${Math.abs(f.crop.change).toFixed(2)} since ${day(f.crop.since)}, to ${f.crop.latest.toFixed(2)} on ${day(f.crop.date)}.`);
  const steady = fields.filter((f) => f.crop && f.crop.change !== null && Math.abs(f.crop.change) < 0.05).length;
  if (steady) highlights.push(`Greenness held steady in ${steady} ${steady === 1 ? 'field' : 'fields'}.`);
  const raised = fields.flatMap((f) => f.alerts); const open = raised.filter((a) => !a.closed).length;
  if (raised.length) highlights.push(`${raised.length} crop ${raised.length === 1 ? 'alert' : 'alerts'}, ${open ? `${open} still open` : 'all closed'}.`);
  else if (g.has['change-alerts'] && fields.some((f) => f.crop)) highlights.push('No crop alerts in this period.');
  if (warnings.length) highlights.push(`${warnings.length} weather ${warnings.length === 1 ? 'warning' : 'warnings'}.`);

  const sources = [
    fields.some((f) => f.crop) && withNotice('Crop health: Copernicus Sentinel-2 satellite images. Greenness is the NDVI index, averaged over each field; higher means more green cover. It shows change, not its cause, and has not been checked against measurements on this farm.',
      fields.flatMap((f) => (f.crop?.series ?? []).map((r) => r.date))),
    (days.length || warnings.length) && 'Weather: National Weather Service forecasts. A forecast, not a record of what happened.',
    fields.some((f) => f.soil) && 'Soil: USDA Natural Resources Conservation Service, SSURGO soil survey. It describes mapped areas and does not replace a soil test.',
    fields.some((f) => f.crops) && 'Crop history: USDA National Agricultural Statistics Service, Cropland Data Layer. Read from satellites: about 9 in 10 right for corn and soybeans, less for other crops.',
    fields.some((f) => f.terrain) && 'Slope: U.S. Geological Survey, National Geospatial Program, 1/3 arc-second elevation.',
  ].filter(Boolean);

  return { version: 2, kind: 'field', account: g.farm.account,
    farm: { name: g.farm.name, crops: g.farm.crops ?? [], acres: round(g.farm.ha != null ? g.farm.ha * 2.4710538 : g.farm.acres, 0) },
    shapes: { farm: g.farm.shape, fields: g.zones.map((z) => ({ name: z.name, shape: z.shape })) },
    highlights, fields, weather: days.length || warnings.length ? { issued_at: g.w?.issued_at?.toISOString() ?? null, tz: g.w?.tz ?? null, days, warnings } : null, missing, sources };
}
