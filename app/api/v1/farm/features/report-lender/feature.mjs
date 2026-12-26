// =============================================================================
// features/report-lender: "Lender field report: evidence for a lender about one field."
// -----------------------------------------------------------------------------
//   report kind 'lender', about one farm, capability report.lender:
//     POST /farm/reports/generate { farm_id, type: 'lender', input: { zone_id } }
//   It is always as of the moment it is made (periodOk in rules.mjs).
//
// One zone (the field): where it is, its land profile, this season's greenness against
// the same field's earlier seasons, its crop alerts this season and how they were closed,
// and what the report is not. Sealed with a SHA-256 of its stored content (rules.mjs).
//
// Only what is already stored is read. Nothing is fetched and nothing else is written.
// A zone that is not on this customer's farm answers 404, like a farm that is not theirs.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { withTenantConn, access, farmOf, checkSeries, landOf, UUID_RE } from '../../kit.mjs';
import { compose, seasonOf, periodOk, ALERT_KINDS, EARLIER } from './rules.mjs';

const MAX_READINGS = 5000;   // eleven seasons of Sentinel-2 passes is a few hundred
const MAX_ALERTS = 100;
// → { title, summary, body }, { empty: true } when there is nothing to report or the period
// is not about now (nothing is charged), or null when the farm or the field is not this
// customer's.
async function build(req, { farmId, periodEnd, input }) {
  const zoneId = input?.zone_id;
  if (typeof zoneId !== 'string' || !UUID_RE.test(zoneId)) return null;
  const tenantId = req.tenant.id;
  // As the customer: staff making this for someone must not put in what they did not buy.
  const has = {};
  for (const f of ['crop-health', 'change-alerts', 'land-profile']) has[f] = (await access({ tenant: req.tenant }, f, { farmId, reading: true })) === 'ok';
  const madeAt = new Date().toISOString();
  const season = seasonOf(madeAt);
  const from = new Date(Date.UTC(season.year - EARLIER, 0, 1)).toISOString();

  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const { rows: [zone] } = await c.query(
      `SELECT id, name, (ST_Area(geom) / 4046.8564)::float8 AS acres,
              round(ST_Y(ST_Centroid(geom::geometry))::numeric, 2)::float8 AS lat, round(ST_X(ST_Centroid(geom::geometry))::numeric, 2)::float8 AS lon,
              ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom::geometry, 0.00005), 5)::json AS shape
         FROM farm.zone WHERE id = $1 AND farm_id = $2 AND tenant_id = $3`, [zoneId, farmId, tenantId]);
    if (!zone) return null;
    // Checked only now, so another customer's ids still get 404 whatever the period.
    if (!periodOk(periodEnd, Date.parse(madeAt))) return { refuse: true };
    let readings = null; let readingsCut = false;
    if (has['crop-health']) {
      // Newest first, so if there are ever too many it is the oldest seasons that are cut.
      const { rows } = await c.query(
        `SELECT value::float8 AS value, acquired_at FROM farm.observation
          WHERE zone_id = $1 AND tenant_id = $2 AND measurement = 'ndvi' AND value IS NOT NULL AND acquired_at >= $3 AND acquired_at <= $4
            AND acquired_at >= (SELECT platform.history_from($2))   -- the plan's years of history (370)
          ORDER BY acquired_at DESC LIMIT ${MAX_READINGS + 1}`, [zone.id, tenantId, from, season.end]);
      readingsCut = rows.length > MAX_READINGS;
      readings = checkSeries(rows.slice(0, MAX_READINGS).reverse().map((r) => ({ date: r.acquired_at.toISOString(), value: r.value })));
    }
    let alerts = null; let alertsHeld = 0;
    if (has['change-alerts']) {
      const { rows } = await c.query(
        `SELECT title, summary, status, created_at, closed_at, close_reason, count(*) OVER ()::int AS held FROM farm.alert
          WHERE zone_id = $1 AND farm_id = $2 AND tenant_id = $3 AND category = ANY($4::text[])
            AND created_at <= $6 AND (created_at >= $5 OR closed_at IS NULL OR closed_at >= $5)
          ORDER BY created_at DESC, id DESC LIMIT ${MAX_ALERTS}`, [zone.id, farmId, tenantId, ALERT_KINDS, season.start, season.end]);
      alertsHeld = rows[0]?.held ?? 0;
      alerts = rows.reverse().map(({ held: _h, ...a }) => a);
    }
    const land = has['land-profile'] ? ((await landOf(c, farmId, tenantId)).find((p) => p.id === zone.id) ?? { soil: null, crops: null, terrain: null }) : null;
    return { farm, zone, readings, readingsCut, alerts, alertsHeld, land };
  });
  if (!g) return null;
  if (g.refuse) return { empty: true };

  // A number for this document, not the database id (that is made only when it is stored).
  const reference = `LR-${randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase().replace(/(.{4})(?=.)/g, '$1-')}`;
  const body = compose({ ...g, reference, madeAt });
  if (!body) return { empty: true };
  return { title: `Lender field report: ${g.zone.name}`.slice(0, 200), summary: body.highlights.join(' ') || null, body };
}

export default {
  name: 'report-lender',
  reports: { lender: { capability: 'report.lender', scope: 'farm', build } },
};
