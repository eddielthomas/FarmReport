// =============================================================================
// features/scan-radar: the radar scans' screens and reports.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/scan-radar   standing water and change per zone (scan.radar)
//   GET /farm/farms/:farmId/scan-lband   soil moisture per large zone (scan.lband)
//   report 'flood'       which zones were under water, by date, with uncertainty (report.flood)
//   report 'allweather'  what radar saw change while cloud hid the crop (report.allweather)
//
// The readings are stored by the radar scans (scans/gateway-radar.mjs) from the AlphaGeo
// gateway, against a DRAFT data shape (contract.mjs). This file only reads them back;
// rules.mjs decides what may be shown. Nothing is fetched here, nothing is written.
// Notes: docs/features/scan-radar.md, docs/features/scan-lband.md.
// =============================================================================

import { withTenantConn, ok, notFound, access, farmOf, zonesOf, cropHealthByZone } from '../../kit.mjs';
import { radarAvailability } from '../../scans/gateway-radar.mjs';
import { CONTRACTS } from './contract.mjs';
import { present, zoneSeries, moistureNone, moistureMinAcres, composeFlood, composeAllWeather } from './rules.mjs';

const RADAR = ['radar_water_fraction', 'radar_change_fraction', 'radar_backscatter_change'];
const LBAND = ['lband_soil_moisture'];
const MAX_ROWS = 20_000;

// Stored readings of one scan for a farm, oldest the plan shows first. → Map(zone → rows)
async function readingsOf(c, { tenantId, farmId, scan, measurements, from = null, to = null }) {
  const { rows } = await c.query(
    `SELECT o.zone_id, o.measurement, o.value::float8 AS value, o.unit, o.acquired_at, o.props
       FROM farm.observation o
      WHERE o.tenant_id = $1 AND o.farm_id = $2 AND o.measurement = ANY($3::text[]) AND o.props->>'scan' = $4
        AND ($5::timestamptz IS NULL OR o.acquired_at >= $5) AND ($6::timestamptz IS NULL OR o.acquired_at <= $6)
        AND o.acquired_at >= (SELECT platform.history_from($1))
      ORDER BY o.acquired_at DESC LIMIT ${MAX_ROWS}`, [tenantId, farmId, measurements, scan, from, to]);
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.zone_id)) by.set(r.zone_id, []);
    by.get(r.zone_id).push(r);
  }
  return by;
}

const notYet = (ready) => (ready === true ? null : 'not_connected');
const ready = () => radarAvailability().catch(() => 'not_connected');

const RADAR_CAVEAT = 'Radar sees through cloud. Each reading is a share of the zone, with its stated uncertainty, not a map of exactly where. Radar can mistake smooth wet soil, flattened crops or wind on water for change, and it shows change, never its cause. The data shape is a draft still to be confirmed.';
const LBAND_CAVEAT = 'Soil moisture from long-wave radar, for the zone as a whole, with its stated uncertainty. It is shown only for zones of at least one 100 m by 100 m square (about 2.5 acres): finer than that, radar moisture from one date is not supported. It is not a soil probe, and it does not tell whether a field was irrigated. The data shape is a draft still to be confirmed.';

async function radarView(req, res, { farmId }) {
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const zones = await zonesOf(c, farmId, t);
    const by = await readingsOf(c, { tenantId: t, farmId, scan: 'scan.radar', measurements: RADAR });
    return zones.map((z) => {
      const shown = (by.get(z.id) ?? []).map((r) => present(r)).filter(Boolean);
      const { latest, history } = zoneSeries(shown);
      return {
        zone_id: z.id, zone_name: z.name, acres: z.acres,
        water: latest.radar_water_fraction ?? null, change: latest.radar_change_fraction ?? null,
        backscatter: latest.radar_backscatter_change ?? null, history,
      };
    });
  });
  if (!out) return notFound(res);
  const r = await ready();
  ok(res, { connected: r === true, not_available: notYet(r), contract: CONTRACTS['scan.radar'], draft: true, caveat: RADAR_CAVEAT, zones: out });
}

async function lbandView(req, res, { farmId }) {
  const t = req.tenant.id;
  const out = await withTenantConn(req, async (c) => {
    if (!(await farmOf(c, farmId, t))) return null;
    const zones = await zonesOf(c, farmId, t);
    const by = await readingsOf(c, { tenantId: t, farmId, scan: 'scan.lband', measurements: LBAND });
    return zones.map((z) => {
      const shown = (by.get(z.id) ?? []).map((r) => present(r, { zoneAcres: z.acres })).filter(Boolean);
      const { latest, history } = zoneSeries(shown);
      const moisture = latest.lband_soil_moisture ?? null;
      return {
        zone_id: z.id, zone_name: z.name, acres: z.acres, moisture, history,
        none: moisture ? null : moistureNone(z.acres),
      };
    });
  });
  if (!out) return notFound(res);
  const r = await ready();
  ok(res, {
    connected: r === true, not_available: notYet(r), contract: CONTRACTS['scan.lband'], draft: true,
    min_acres: Number(moistureMinAcres(null).toFixed(2)), caveat: LBAND_CAVEAT, zones: out,
  });
}

// --- reports ------------------------------------------------------------------------

const DAY = 86_400_000;
const sourcesOf = (shown, contract) => {
  const missions = [...new Set(shown.map((r) => r.mission).filter(Boolean))].sort();
  return [
    `Radar readings measured by the AlphaGeo radar service${missions.length ? ` from ${missions.join(', ')}` : ''} and stored by Report.Farm as they arrived. Report.Farm processes no radar images itself.`,
    `Data shape: ${contract}, a draft still to be confirmed with the radar service.`,
  ];
};
const farmFacts = (farm) => ({ name: farm.name, crops: farm.crops ?? [], acres: farm.acres === null ? null : Math.round(farm.acres) });

// → { title, summary, body } | { empty: true } | null (not this customer's farm)
async function buildFlood(req, { farmId, periodStart, periodEnd }) {
  const t = req.tenant.id;
  // As the customer: staff making it for them must not put in what they did not buy.
  const has = (await access({ tenant: req.tenant }, 'scan.radar', { farmId, reading: true })) === 'ok';
  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, t);
    if (!farm) return null;
    const zones = await zonesOf(c, farmId, t);
    const by = has ? await readingsOf(c, { tenantId: t, farmId, scan: 'scan.radar', measurements: ['radar_water_fraction'], from: periodStart, to: periodEnd }) : new Map();
    return { farm, zones: zones.map((z) => ({ name: z.name, acres: z.acres, water: (by.get(z.id) ?? []).map((r) => present(r)).filter(Boolean) })) };
  });
  if (!g) return null;
  const all = g.zones.flatMap((z) => z.water);
  const body = composeFlood({ farm: farmFacts(g.farm), zones: g.zones, sources: sourcesOf(all, CONTRACTS['scan.radar']), contract: CONTRACTS['scan.radar'] }, { start: periodStart, end: periodEnd });
  if (!body) return { empty: true };
  return { title: `Flood and standing water: ${g.farm.name}`, summary: body.highlights.join(' '), body };
}

async function buildAllWeather(req, { farmId, periodStart, periodEnd }) {
  const t = req.tenant.id;
  const has = (await access({ tenant: req.tenant }, 'scan.radar', { farmId, reading: true })) === 'ok';
  const optical = (await access({ tenant: req.tenant }, 'crop-health', { farmId, reading: true })) === 'ok';
  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, t);
    if (!farm) return null;
    const zones = await zonesOf(c, farmId, t);
    const by = has ? await readingsOf(c, { tenantId: t, farmId, scan: 'scan.radar', measurements: ['radar_change_fraction', 'radar_backscatter_change'], from: periodStart, to: periodEnd }) : new Map();
    // A clear pass the day before the period still closes a gap that runs into it.
    const crop = optical ? await cropHealthByZone(c, { tenantId: t, farmId, from: new Date(Date.parse(periodStart) - 60 * DAY).toISOString(), to: periodEnd }) : [];
    const clear = new Map(crop.map((z) => [z.zone_id, z.readings.filter((r) => r.status !== 'rejected').map((r) => r.date.slice(0, 10))]));
    return {
      farm,
      zones: zones.map((z) => ({ name: z.name, acres: z.acres, clearDays: clear.get(z.id) ?? [], changes: (by.get(z.id) ?? []).map((r) => present(r)).filter(Boolean) })),
    };
  });
  if (!g) return null;
  const all = g.zones.flatMap((z) => z.changes);
  const sources = sourcesOf(all, CONTRACTS['scan.radar']);
  if (optical) sources.push('Clear crop-health passes: Copernicus Sentinel-2, as read for your crop-health scan.');
  const body = composeAllWeather({ farm: farmFacts(g.farm), zones: g.zones, optical, sources, contract: CONTRACTS['scan.radar'] }, { start: periodStart, end: periodEnd });
  if (!body) return { empty: true };
  return { title: `All-weather change watch: ${g.farm.name}`, summary: body.highlights.join(' '), body };
}

export default {
  name: 'scan-radar',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/scan-radar', capability: 'scan.radar', reading: true, needs: 'view', handler: radarView },
    { method: 'GET', path: '/farm/farms/:farmId/scan-lband', capability: 'scan.lband', reading: true, needs: 'view', handler: lbandView },
  ],
  reports: {
    flood: { capability: 'report.flood', scope: 'farm', build: buildFlood },
    allweather: { capability: 'report.allweather', scope: 'farm', build: buildAllWeather },
  },
};
