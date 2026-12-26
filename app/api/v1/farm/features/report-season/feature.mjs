// =============================================================================
// features/report-season: "Season review: how the season went, zone by zone."
// -----------------------------------------------------------------------------
//   report kind 'season', about one farm, capability report.season:
//     POST /farm/reports/generate { type: 'season', farm_id, period: { start, end },
//                                   input: { start: 'YYYY-MM-DD', end: 'YYYY-MM-DD' } }
//     The period is the season: its first and last day. `input` says the same days again.
//     The platform fills a missing period with the last 30 days; a season review must
//     not be made, and charged, for dates nobody chose, so without matching days it makes
//     nothing. Schedules make nothing either: a season has no "every week".
//   GET /farm/farms/:farmId/report-season/season?year=2026
//     → { year, start, end, basis, years, today, first_year }: the usual season for the farm's crops
//     in that year (the latest that has ended when no year is given), and the years we
//     hold greenness readings for. It is a default; the person may change the dates.
//
// For every zone, from the checked greenness readings only: the peak and its date, when
// greenness rose and fell, confirmed sharp drops and how long they lasted, how many clear
// passes there were and the longest gap without one. Then the alerts raised on the farm in
// the season and how each was closed, and the season's rain and growing degree days where
// the season-weather feature has stored them (read only; that table may not exist).
//
// rules.mjs decides and arranges (pure). This file only reads. Nothing is fetched and
// nothing else is written. A season with no pass that counts makes no report and costs
// nothing. It reviews greenness; it is not a yield estimate.
// =============================================================================

import { withTenantConn, access, farmOf, zonesOf, cropHealthByZone, ok, badReq, notFound } from '../../kit.mjs';
import {
  checkSeason, compose, defaultSeason, defaultYear, distinct, firstYear, gddCrop, seasonWeather,
  CONTEXT_DAYS, AFTER_DAYS, CROP_ALERTS, WEATHER_ALERTS, FIRST_YEAR, MAX_ALERTS,
} from './rules.mjs';

const DAY = 86_400_000;
const WEATHER_SOURCE = 'NASA POWER';   // the attribution in rules.mjs is written for this source
const today = () => new Date().toISOString().slice(0, 10);
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString();

// The season's weather as the season-weather feature stored it, or why there is none.
async function weatherOf(c, { farm, tenantId, start, end }) {
  const { rows: [t] } = await c.query(
    `SELECT to_regclass('farm.season_weather') IS NOT NULL AS days, to_regclass('farm.season_weather_setting') IS NOT NULL AS setting`);
  if (!t.days) return { none: 'no_data' };
  const { rows: [w] } = await c.query(
    'SELECT source, lat, lon, days FROM farm.season_weather WHERE farm_id = $1 AND tenant_id = $2', [farm.id, tenantId]);
  // Only days for this farm's place, from the source the report names.
  if (!w?.days || w.source !== WEATHER_SOURCE || w.lat !== farm.lat || w.lon !== farm.lon) return { none: 'no_data' };
  const { rows: [s] } = t.setting
    ? await c.query('SELECT crop FROM farm.season_weather_setting WHERE farm_id = $1 AND tenant_id = $2', [farm.id, tenantId])
    : { rows: [] };
  return seasonWeather(w.days, { start, end, crop: gddCrop(s?.crop, farm.crops) });
}

// → { title, summary, body }, { empty: true } (nothing to say, or a season that cannot be
// reviewed: nothing is charged), or null when the farm is not this customer's.
async function build(req, { farmId, periodStart, periodEnd, trigger, input }) {
  const tenantId = req.tenant.id;
  const start = String(periodStart).slice(0, 10); const end = String(periodEnd).slice(0, 10); const now = today();
  const chosen = trigger === 'on-demand' && input?.start === start && input?.end === end;
  // As the customer: staff making this for someone must not put in what they did not buy.
  const has = {};
  for (const f of ['crop-health', 'change-alerts', 'weather-alerts']) has[f] = (await access({ tenant: req.tenant }, f, { farmId, reading: true })) === 'ok';
  const kinds = [...(has['change-alerts'] ? CROP_ALERTS : []), ...(has['weather-alerts'] ? WEATHER_ALERTS : [])];
  const upTo = now < end ? now : end;

  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    if (!chosen || !has['crop-health'] || checkSeason({ start, end }, now)) return { empty: true };
    const acres = new Map((await zonesOf(c, farmId, tenantId)).map((z) => [z.id, z.acres]));
    const crop = await cropHealthByZone(c, { tenantId, farmId, from: plus(start, -CONTEXT_DAYS), to: plus(upTo, AFTER_DAYS + 1) });
    const names = distinct(crop.map((z) => z.name));
    const nameOf = new Map(crop.map((z, i) => [z.zone_id, names[i]]));
    let alerts = null; let alertCount = null;
    if (kinds.length) {
      const where = `farm_id = $1 AND tenant_id = $2 AND category = ANY($3::text[]) AND created_at >= $4::date AND created_at < $5::date + 1`;
      ({ rows: alerts } = await c.query(
        `SELECT zone_id, category, title, status, close_reason, created_at, closed_at FROM farm.alert
          WHERE ${where} ORDER BY created_at, id LIMIT $6`, [farmId, tenantId, kinds, start, end, MAX_ALERTS]));
      alerts = alerts.map((a) => ({ ...a, zone_name: nameOf.get(a.zone_id) ?? null }));
      // Counted over every alert of the season, not only the ones listed (rules.mjs isClosed).
      const { rows: [n] } = await c.query(
        `SELECT count(*)::int AS total,
                count(*) FILTER (WHERE NOT (coalesce(status IN ('resolved', 'suppressed'), false) OR closed_at IS NOT NULL))::int AS open,
                count(*) FILTER (WHERE category = ANY($6::text[]))::int AS crop
           FROM farm.alert WHERE ${where}`, [farmId, tenantId, kinds, start, end, CROP_ALERTS]);
      alertCount = n;
    }
    const weather = has['weather-alerts'] ? await weatherOf(c, { farm, tenantId, start, end: upTo }) : { none: 'not_in_plan' };
    return {
      farm, alerts, alertCount, weather, alertKinds: [...(has['change-alerts'] ? ['crop'] : []), ...(has['weather-alerts'] ? ['weather'] : [])],
      zones: crop.map((z) => ({ name: z.name, acres: acres.get(z.zone_id) ?? null, readings: z.readings })),
    };
  });
  if (!g || g.empty) return g;
  const year = Number(end.slice(0, 4));
  return compose(g, { start, end, today: now, usual: defaultSeason(g.farm.crops, year, g.farm.lat) });
}

// The usual season for the farm's crops, and the years we hold readings for.
async function season(req, res, { farmId }) {
  const raw = new URL(req.url, 'http://x').searchParams.get('year');
  const now = today(); const last = Number(now.slice(0, 4)) + 1;
  if (raw !== null && !(/^\d{4}$/.test(raw) && Number(raw) >= FIRST_YEAR && Number(raw) <= last)) return badReq(res, 'invalid_year');
  const got = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, req.tenant.id);
    if (!farm) return null;
    const { rows } = await c.query(
      `SELECT DISTINCT extract(year FROM acquired_at)::int AS y FROM farm.observation
        WHERE farm_id = $1 AND tenant_id = $2 AND measurement = 'ndvi'
          AND acquired_at >= (SELECT platform.history_from($2))   -- the plan's years of history (370)
        ORDER BY y DESC LIMIT 20`, [farmId, req.tenant.id]);
    return { farm, years: rows.map((r) => r.y) };
  });
  if (!got) return notFound(res);
  const first = firstYear(got.farm.crops, got.farm.lat);
  if (raw !== null && Number(raw) < first) return badReq(res, 'invalid_year');
  const year = raw !== null ? Number(raw) : Math.max(first, defaultYear(got.farm.crops, now, got.farm.lat));
  ok(res, { ...defaultSeason(got.farm.crops, year, got.farm.lat), years: got.years, today: now, first_year: first });
}

export default {
  name: 'report-season',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/report-season/season', capability: 'report.season', reading: true, needs: 'reports', handler: season },
  ],
  reports: { season: { capability: 'report.season', scope: 'farm', build } },
};
