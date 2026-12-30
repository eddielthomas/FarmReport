// =============================================================================
// water-map/feature.mjs: where water is likely to collect, from free US public maps.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/water-map   for every zone (or the farm while it has no zones):
//                                       FEMA flood zones, wet soils from the USDA soil survey,
//                                       and the streams, drainageways and ponds USGS maps
//   report kind 'drainage' (report.drainage), about one farm: the same per zone, with slope
//                                       from the land profile and the coming rain
//
// Looked up once per outline and kept: the first look starts it and the page asks again
// until it is done. Looked up again when the outline changes and every 90 days. Each of
// the three parts stands alone with its own next time: one that fails keeps what it had,
// never hides the others, and is retried after 1 hour, then 6, then 24, then weekly
// (rules.settlePart). Nothing is fetched while the capability is off or paused, and
// nothing for a farm outside the United States (rules.inUS).
//
// It cannot say where water is now or how long it stays: that needs radar, not built.
// =============================================================================

import { withTenantConn, ok, notFound, access, farmOf, landOf, forecastOf, farmsWith } from '../../kit.mjs';
import { measuredSection } from '../drainage-watch/feature.mjs';
import * as sources from './sources.mjs';
import * as rules from './rules.mjs';

const CAP = 'water-map';
const MAX_FIELDS = 200;
const BUSY_MS = 10 * 60_000;
const REPORT_WAIT_MS = 45_000;   // as long as the field report waits for the land maps

// Every outline that should have a water map, with what we have for it. Simplified to about a
// metre, as the land profile does: the maps are far coarser.
const FIELDS = `
  WITH outline AS (
    SELECT z.id, z.name, z.geom::geometry AS g, z.created_at FROM farm.zone z WHERE z.farm_id = $1 AND z.tenant_id = $2
    UNION ALL
    SELECT f.id, f.name, f.boundaries::geometry, f.created_at FROM farm.farm_profile f
     WHERE f.id = $1 AND f.tenant_id = $2 AND f.boundaries IS NOT NULL AND NOT EXISTS (SELECT 1 FROM farm.zone z WHERE z.farm_id = f.id AND z.tenant_id = f.tenant_id)
  ), tidy AS (
    SELECT id, name, created_at, ST_Area(g::geography) / 4046.8564 AS acres, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(g, 0.00001)), 3)) AS g FROM outline
  )
  SELECT t.id, t.name, t.acres::float8 AS acres, ST_AsText(t.g, 6) AS wkt, ST_AsGeoJSON(t.g, 6) AS geojson, md5(ST_AsBinary(t.g)) AS shape,
         ST_XMin(t.g)::float8 AS west, ST_YMin(t.g)::float8 AS south, ST_XMax(t.g)::float8 AS east, ST_YMax(t.g)::float8 AS north,
         w.shape AS had_shape, w.flood, w.soil, w.water, w.next_try_at, w.working_since
    FROM tidy t LEFT JOIN farm.water_map w ON w.outline_id = t.id AND w.tenant_id = $2
   WHERE NOT ST_IsEmpty(t.g)
   ORDER BY t.created_at, t.id LIMIT ${MAX_FIELDS + 1}`;
// → the outlines, at most MAX_FIELDS; .more says there are others not taken.
const outlines = async (c, farmId, tenantId) => {
  const { rows } = await c.query(FIELDS, [farmId, tenantId]);
  return Object.assign(rows.slice(0, MAX_FIELDS), { more: rows.length > MAX_FIELDS });
};
const isDue = (f, now = new Date()) => f.had_shape !== f.shape || !f.next_try_at || f.next_try_at <= now;
const busy = (f, now = Date.now()) => !!f.working_since && now - f.working_since < BUSY_MS;
// Never one outline's facts under another.
const stored = (f, part) => (f.had_shape === f.shape ? f[part] : null);

// --- measuring what the maps sent against the outline (PostGIS reads no table here) -------
const FLOOD_SQL = `
  WITH o AS (SELECT g, ST_Area(g::geography) AS m2 FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g) x),
  f AS (SELECT x->>'zone' AS zone, x->>'subtype' AS subtype, (x->>'sfha')::boolean AS sfha,
               ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(x->>'geometry'), 4326)), 3) AS g
          FROM jsonb_array_elements($2::jsonb) x)
  SELECT f.zone, f.subtype, f.sfha, (SUM(ST_Area(ST_Intersection(o.g, f.g)::geography)) / NULLIF(MAX(o.m2), 0))::float8 AS share
    FROM o JOIN f ON ST_Intersects(o.g, f.g) GROUP BY 1, 2, 3`;
const LINES_SQL = `
  WITH o AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g),
  f AS (SELECT x->>'label' AS label, x->>'name' AS name, ST_SetSRID(ST_GeomFromGeoJSON(x->>'geometry'), 4326) AS g FROM jsonb_array_elements($2::jsonb) x)
  SELECT f.label, f.name, (ST_Length(ST_Intersection(o.g, f.g)::geography) * 3.28084)::float8 AS inside_ft
    FROM o JOIN f ON ST_DWithin(o.g::geography, f.g::geography, $3)`;
const BODIES_SQL = `
  WITH o AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g),
  f AS (SELECT x->>'label' AS label, x->>'name' AS name,
               ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(x->>'geometry'), 4326)), 3) AS g FROM jsonb_array_elements($2::jsonb) x)
  SELECT f.label, f.name, (ST_Area(ST_Intersection(o.g, f.g)::geography) / 4046.8564)::float8 AS inside_acres
    FROM o JOIN f ON ST_DWithin(o.g::geography, f.g::geography, $3)`;
const asJson = (list) => JSON.stringify(list.map(({ geometry, ...rest }) => ({ ...rest, geometry: JSON.stringify(geometry) })));

// One part, asked and measured. → { data } | { none }
async function ask(part, f, me) {
  try { return await askOnce(part, f, me); } catch (e) {
    if (e?.tooMuch) return { none: 'too_much_mapped' };
    throw e;
  }
}
async function askOnce(part, f, me) {
  const box = rules.boxAround(f);
  if (f.acres > rules.MAX_ACRES || rules.tooWide(box)) return { none: 'outline_too_large' };
  const measure = (sql, params) => withTenantConn(me, async (c) => (await c.query(sql, params)).rows);
  if (part === 'flood') {
    const { zones, panels } = await sources.flood(box);
    const rows = zones.length ? await measure(FLOOD_SQL, [f.geojson, asJson(zones)]) : [];
    return rules.summarizeFlood(rows, panels);
  }
  if (part === 'soil') {
    const { units, version } = await sources.soil(f.wkt);
    return rules.summarizeSoil(units, version);
  }
  const { lines, bodies } = await sources.water(box);
  const [l, b] = await Promise.all([
    lines.length ? measure(LINES_SQL, [f.geojson, asJson(lines), rules.EDGE_M]) : [],
    bodies.length ? measure(BODIES_SQL, [f.geojson, asJson(bodies), rules.EDGE_M]) : [],
  ]);
  return rules.summarizeWater(l, b, [...lines, ...bodies].map((x) => x.date));
}

// → how many outlines were looked up, or why not ('outside_us', 'not_found', an access reason)
export async function refreshFarm(tenantId, farmId) {
  const me = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(me, CAP, { farmId });
  if (allowed !== 'ok') return allowed;
  const farm = await withTenantConn(me, (c) => farmOf(c, farmId, tenantId));
  if (!farm) return 'not_found';
  if (!rules.inUS(farm.lat, farm.lon)) return 'outside_us';
  const list = await withTenantConn(me, (c) => outlines(c, farmId, tenantId));
  // A zone that was deleted (or the farm's own outline once it has zones) takes its facts with it.
  await withTenantConn(me, (c) => c.query(
    'DELETE FROM farm.water_map WHERE farm_id = $1 AND tenant_id = $2 AND NOT (outline_id = ANY($3::uuid[]))', [farmId, tenantId, list.map((f) => f.id)]));
  let done = 0;
  for (const f of list) {
    if (!isDue(f)) continue;
    // Claim it, so two visitors or two servers do not both ask. A changed outline loses the old facts.
    const same = 'CASE WHEN w.shape = EXCLUDED.shape THEN';
    const { rows: [claim] } = await withTenantConn(me, (c) => c.query(
      `INSERT INTO farm.water_map AS w (outline_id, tenant_id, farm_id, shape, working_since) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (outline_id) DO UPDATE SET working_since = now(), shape = EXCLUDED.shape,
         flood = ${same} w.flood END, soil = ${same} w.soil END, water = ${same} w.water END
       WHERE w.tenant_id = EXCLUDED.tenant_id AND (w.working_since IS NULL OR w.working_since < now() - interval '10 minutes')
         AND (w.shape <> EXCLUDED.shape OR w.next_try_at <= now())
       RETURNING flood, soil, water`, [f.id, tenantId, farmId, f.shape]));
    if (!claim) continue;
    // Only the parts that are due are asked; the others keep what they have (and their own time).
    const got = {}; const now = Date.now();
    await Promise.all(rules.PARTS.map(async (part) => {
      const had = claim[part];
      if (!rules.partDue(had, now)) { got[part] = had; return; }
      let answer = null;
      try { answer = await ask(part, f, me); }
      catch (e) { console.warn('[water-map]', part, f.id, e?.message ?? e); }
      got[part] = rules.settlePart(had, answer, Date.now());
    }));
    await withTenantConn(me, (c) => c.query(
      `UPDATE farm.water_map SET flood = $3::jsonb, soil = $4::jsonb, water = $5::jsonb, working_since = NULL,
              next_try_at = $6::timestamptz, updated_at = now()
        WHERE outline_id = $1 AND tenant_id = $2 AND shape = $7`,
      [f.id, tenantId, ...rules.PARTS.map((p) => JSON.stringify(got[p])), rules.nextTryOf(rules.PARTS.map((p) => got[p])), f.shape]));
    done++;
  }
  return done;
}

// Looks up what is missing and waits for it, also when someone else is already looking.
export async function ready(tenantId, farmId, within) {
  const until = Date.now() + within;
  let timer;
  await Promise.race([refreshFarm(tenantId, farmId).catch((e) => console.warn('[water-map] farm', farmId, e?.message ?? e)),
    new Promise((r) => { timer = setTimeout(r, within); })]);
  clearTimeout(timer);
  while (Date.now() < until) {
    const rows = await withTenantConn({ tenant: { id: tenantId } }, (c) => outlines(c, farmId, tenantId));
    if (!rows.some((f) => busy(f))) return;
    await new Promise((r) => { setTimeout(r, 1000); });
  }
}

// --- the page -----------------------------------------------------------------------
async function show(req, res, { farmId }) {
  const got = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, req.tenant.id);
    return farm && { farm, fields: await outlines(c, farmId, req.tenant.id) };
  });
  if (!got) return notFound(res);
  // Paused: what we have stays readable, and nothing new is asked. live tells the page which.
  const live = (await access(req, CAP, { farmId })) === 'ok';
  // No outline yet, so no middle to place it by: the page asks for a boundary or a zone.
  if (got.farm.lat === null || got.farm.lon === null) return ok(res, { supported: true, live, working: false, more: false, fields: [] });
  if (!rules.inUS(got.farm.lat, got.farm.lon)) return ok(res, { supported: false, live, working: false, more: false, fields: [] });
  const due = live && got.fields.some((f) => isDue(f) && !busy(f));
  if (due) refreshFarm(req.tenant.id, farmId).catch((e) => console.error('[water-map] farm', farmId, e?.message ?? e));
  ok(res, {
    supported: true,
    live,
    more: got.fields.more,
    working: due || got.fields.some((f) => busy(f)),
    fields: got.fields.map((f) => {
      const parts = Object.fromEntries(rules.PARTS.map((p) => [p, rules.partView(stored(f, p))]));
      return { id: f.id, name: f.name, acres: Number(f.acres.toFixed(1)), ...parts, findings: rules.findings(parts) };
    }),
  });
}

// --- the drainage report ----------------------------------------------------------------
async function buildDrainage(req, { farmId }) {
  const tenantId = req.tenant.id;
  const farm = await withTenantConn(req, (c) => farmOf(c, farmId, tenantId));
  if (!farm) return null;
  if (!rules.inUS(farm.lat, farm.lon)) return { empty: true };
  // As the customer: staff making it for someone must not put in what they did not buy.
  const me = { tenant: req.tenant };
  const has = { land: (await access(me, 'land-profile', { farmId, reading: true })) === 'ok', weather: (await access(me, 'weather-alerts', { farmId, reading: true })) === 'ok' };
  await ready(tenantId, farmId, REPORT_WAIT_MS);
  const { fields, terrain, forecast } = await withTenantConn(req, async (c) => ({
    fields: await outlines(c, farmId, tenantId),
    terrain: has.land ? await landOf(c, farmId, tenantId) : [],
    forecast: has.weather ? await forecastOf(c, farmId, tenantId) : null,
  }));
  const body = rules.composeReport({
    farm: { name: farm.name, acres: farm.acres },
    fields: fields.map((f) => ({ name: f.name, acres: f.acres, flood: stored(f, 'flood'), soil: stored(f, 'soil'), water: stored(f, 'water'),
      terrain: terrain.find((t) => t.id === f.id)?.terrain ?? null })),
    rain: rules.rainAhead(forecast), has, more: fields.more,
    // Drainage watch's probe evidence, when this customer can use it: its own section, never
    // merged with the map findings (docs/features/drainage-watch.md).
    measured: await measuredSection(req, farmId).catch((e) => { console.error('[water-map] measured section', farmId, e?.message ?? e); return null; }),
  });
  return body ? { title: `Water and drainage: ${farm.name}`, summary: body.highlights.join(' '), body } : { empty: true };
}

// --- the worker -----------------------------------------------------------------------
// Every farm that may use this; refreshFarm skips what is not due. One failure stops nothing.
export async function runDue() {
  let n = 0;
  for (const { farmId, tenantId } of await farmsWith(CAP)) {
    const r = await refreshFarm(tenantId, farmId).catch((e) => { console.error('[water-map] farm', farmId, e?.message ?? e); return 0; });
    if (r > 0) n += r;
  }
  return n;
}

export default {
  name: 'water-map',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/water-map', capability: CAP, reading: true, needs: 'view', handler: show },
  ],
  reports: { drainage: { capability: 'report.drainage', scope: 'farm', build: buildDrainage } },
  workers: [{ name: 'refresh', everyMs: 30 * 60_000, run: runDue }],
};
