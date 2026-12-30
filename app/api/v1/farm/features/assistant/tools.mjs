// =============================================================================
// assistant/tools.mjs: the five lookups the model may ask for. They only read.
// -----------------------------------------------------------------------------
// Each one is fixed to a customer and a farm by the server: the model chooses which
// lookup, never whose data. Each reads only what that customer's own features provide,
// as the customer (never as the staff member who may be asking for them), and only what
// is already stored: no lookup fetches anything from an outside service.
//
// Nothing here reads people: no names, emails, ids, or the notes people write. The farm's
// own name is never sent: report titles are not read, and it is taken out of alert text.
// =============================================================================

import { withTenantConn, access, farmOf, zonesOf, cropHealthByZone, forecastOf, landOf } from '../../kit.mjs';
import { MAX_ALERTS, MAX_REPORTS, alertsOut, forecastOut, greennessOut, landOut, notHere, reportsOut } from './rules.mjs';

const DAY = 86_400_000;
const GREENNESS_DAYS = 180;
// The alert kinds each feature makes, as in farm/alerts.mjs. Alerts raised by other
// features are left out until the kit can say which feature an alert kind belongs to.
const ALERT_KINDS = { 'change-alerts': ['greenness-drop', 'below-minimum'], 'weather-alerts': ['frost', 'heat', 'wind', 'rain'] };

// `reading` follows the farm page: history stays readable while a feature is paused, but
// a forecast or a land lookup that is paused is not shown there either.
const may = async (who, capability, farmId, reading) => (await access(who, capability, { farmId, reading })) === 'ok';

const LOOKUPS = {
  async get_greenness(who, farmId, cal) {
    if (!(await may(who, 'crop-health', farmId, true))) return notHere('Greenness readings are');
    return withTenantConn(who, async (c) => {
      const zones = await zonesOf(c, farmId, who.tenant.id);
      const crop = await cropHealthByZone(c, { tenantId: who.tenant.id, farmId, from: new Date(Date.now() - GREENNESS_DAYS * DAY) });
      return greennessOut(crop, zones, cal);
    });
  },

  async get_alerts(who, farmId, cal) {
    const kinds = [];
    for (const [capability, list] of Object.entries(ALERT_KINDS)) if (await may(who, capability, farmId, true)) kinds.push(...list);
    if (!kinds.length) return notHere('Alerts are');
    return withTenantConn(who, async (c) => {
      // The farm's name is read only to take it out of alert text before anything is sent.
      const farm = await farmOf(c, farmId, who.tenant.id);
      const { rows } = await c.query(
      `SELECT a.category, a.severity, a.title, a.summary, a.status, a.close_reason, a.created_at, a.closed_at, z.name AS zone_name
         FROM farm.alert a LEFT JOIN farm.zone z ON z.id = a.zone_id AND z.tenant_id = a.tenant_id
        WHERE a.farm_id = $1 AND a.tenant_id = $2 AND a.category = ANY($3::text[])
          AND (a.status IN ('open', 'ack') OR COALESCE(a.closed_at, a.updated_at) > now() - interval '90 days')
        ORDER BY a.status IN ('open', 'ack') DESC, a.created_at DESC LIMIT $4`, [farmId, who.tenant.id, kinds, MAX_ALERTS + 1]);
      return alertsOut(rows, cal, farm?.name);
    });
  },

  async get_forecast(who, farmId) {
    if (!(await may(who, 'weather-alerts', farmId, false))) return notHere('The weather forecast is');
    return forecastOut(await withTenantConn(who, (c) => forecastOf(c, farmId, who.tenant.id)), Date.now());
  },

  async get_soil_and_land(who, farmId) {
    if (!(await may(who, 'land-profile', farmId, false))) return notHere('Soil and land facts are');
    return withTenantConn(who, async (c) => {
      const farm = await farmOf(c, farmId, who.tenant.id);
      const names = new Map((await zonesOf(c, farmId, who.tenant.id)).map((z) => [z.id, { name: z.name, acres: z.acres }]));
      if (farm) names.set(farmId, { name: 'The whole farm', acres: farm.acres });   // the farm's own outline, while it has no zones
      return landOut(await landOf(c, farmId, who.tenant.id), names);
    });
  },

  // Titles are not read: the platform writes the farm's name into them.
  async get_reports(who, farmId, cal) {
    if (!(await may(who, 'reports', farmId, true))) return notHere('Reports are');
    const { rows } = await withTenantConn(who, (c) => c.query(
      `SELECT sections->>'kind' AS kind, period_start, period_end, created_at FROM farm.report
        WHERE farm_id = $1 AND tenant_id = $2 ORDER BY created_at DESC LIMIT $3`, [farmId, who.tenant.id, MAX_REPORTS + 1]));
    return reportsOut(rows, cal);
  },
};

// → what the lookup found, or null when there is no such lookup.
// who: { tenant: { id } }, the customer. The farm must already be known to be theirs.
// cal: calendar() of the farm's time zone, for the dates.
export const run = (who, farmId, name, cal) => (Object.hasOwn(LOOKUPS, name) ? LOOKUPS[name](who, farmId, cal) : null);
