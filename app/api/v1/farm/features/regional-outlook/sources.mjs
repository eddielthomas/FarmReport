// =============================================================================
// regional-outlook/sources.mjs: the three questions asked of the outside world.
// -----------------------------------------------------------------------------
//   counties(box)             NOAA: the county outlines inside a rounded box
//   drought(fips, now)        U.S. Drought Monitor: weekly county numbers, last seven weeks
//   outlook(kind, lat, lon)   NOAA Climate Prediction Center: the month ahead at one point
//
// What leaves us: a box and a point rounded to two decimals (about a kilometre), and
// county codes. Never a name, an id or the outline itself. We identify as ReportFarm.
// Terms of both sources are quoted in docs/features/regional-outlook.md.
// Another source is another file like this one.
// =============================================================================

import { usDate } from './rules.mjs';

const AGENT = 'ReportFarm';
const DAY = 86_400_000;
const trim = (s) => s.replace(/\/+$/, '');
const usdm = () => trim(process.env.USDM_BASE_URL ?? 'https://usdmdataservices.unl.edu/api');
const noaa = () => trim(process.env.NOAA_MAPS_BASE_URL ?? 'https://mapservices.weather.noaa.gov');
const COUNTY_LAYER = '/static/rest/services/nws_reference_maps/nws_reference_map/MapServer/2/query';

async function getJson(url, what) {
  const r = await fetch(url, { headers: { 'user-agent': AGENT, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${what} answered ${r.status}`);
  const body = await r.json();
  if (body && !Array.isArray(body) && body.error) throw new Error(`${what} reported an error`);   // map services fail inside a 200
  return body;
}

// → the county features (GeoJSON) that touch the box. Outlines are thinned to about 500 m,
// which is plenty for sharing a region out between counties.
export async function counties([west, south, east, north]) {
  const out = [];
  for (let page = 0; page < 3; page++) {   // 2,000 a page; the whole country is under 3,500
    const q = new URLSearchParams({
      geometry: [west, south, east, north].map((v) => v.toFixed(2)).join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326',
      spatialRel: 'esriSpatialRelIntersects', outFields: 'fips,countyname,state', returnGeometry: 'true', outSR: '4326',
      maxAllowableOffset: '0.005', geometryPrecision: '3', orderByFields: 'objectid', resultOffset: String(out.length), f: 'geojson',
    });
    const body = await getJson(`${noaa()}${COUNTY_LAYER}?${q}`, 'the county map');
    if (!Array.isArray(body?.features)) throw new Error('the county map sent no list');
    out.push(...body.features);
    if (!(body.exceededTransferLimit || body.properties?.exceededTransferLimit) || !body.features.length) return out;
  }
  throw new Error('the county map sent more than it should');
}

// → every row the Drought Monitor has for these counties in the last seven weeks, in the
// "categorical" form (statisticsType=2): each class on its own, adding up to the county.
export async function drought(fips, now) {
  const rows = [];
  const from = usDate(now - 49 * DAY); const to = usDate(now + DAY);
  for (let i = 0; i < fips.length; i += 100) {
    const q = new URLSearchParams({ aoi: fips.slice(i, i + 100).join(','), startdate: from, enddate: to, statisticsType: '2' });
    const body = await getJson(`${usdm()}/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent?${q}`, 'the Drought Monitor');
    if (!Array.isArray(body)) throw new Error('the Drought Monitor sent no list');
    rows.push(...body);
  }
  return rows;
}

// → the outlook areas under one point: [{ attributes: { fcst_date, valid_seas, prob, cat } }]
// kind is 'temp' or 'rain'. A point the service cannot read makes it answer with every area
// in the country, so a bad point is stopped here.
export async function outlook(kind, lat, lon) {
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) throw new Error('no usable point for the outlook');
  const layer = kind === 'temp' ? 'cpc_mthly_temp_outlk' : 'cpc_mthly_precip_outlk';
  const q = new URLSearchParams({
    geometry: `${lon.toFixed(2)},${lat.toFixed(2)}`, geometryType: 'esriGeometryPoint', inSR: '4326', spatialRel: 'esriSpatialRelIntersects',
    outFields: 'fcst_date,valid_seas,prob,cat', returnGeometry: 'false', f: 'json',
  });
  const body = await getJson(`${noaa()}/vector/rest/services/outlooks/${layer}/MapServer/0/query?${q}`, 'the outlook map');
  if (!Array.isArray(body?.features)) throw new Error('the outlook map sent no list');
  return body.features;
}
