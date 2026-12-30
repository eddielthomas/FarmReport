// =============================================================================
// report-land/feature.mjs: the soil and land profile of land a customer does not run.
// -----------------------------------------------------------------------------
//   report kind 'land', about the account, capability report.land:
//     POST /farm/reports/generate { type: 'land', input: { name, outline } }
//   POST /farm/report-land/check { outline }   → { acres, points, joined }, or 400 with the reason
//
// The person gives a name and an outline (GeoJSON Polygon or MultiPolygon). The outline
// is checked hard (rules.mjs for its form, PostGIS for its shape and size), then soil,
// ten years of crop history and slope are asked of the same three public maps the land
// profile uses (land/sources.mjs). What comes back is stored whole in the report.
//
// A report's build cannot answer "bad outline": the platform turns an empty report into
// "nothing to report" and charges nothing. So the screen asks /check first, which gives
// the reason, and a bad outline sent straight to generate makes no report and costs nothing.
//
// Only the outline leaves us, to USDA, with nothing about the customer. Not the name.
// =============================================================================

import { withTenantConn, readBody, ok, badReq } from '../../kit.mjs';
// The task allowed this one import from outside the kit. The kit has no way to ask the maps
// about an outline that is not a farm's; docs/features/report-land.md asks the platform for one.
import * as sources from '../../land/sources.mjs';
import { PARTS, checkName, checkOutline, checkSize, compose, gather, due } from './rules.mjs';

const WAIT_MS = 45_000;   // as long as the field report waits for the same maps

// Is it a real shape, and how big? PostGIS decides, as it does for a farm's own outlines.
// The query reads no table: it works only on the outline it is given. No row: not valid.
// A MultiPolygon whose pieces are each valid but touch or overlap (neighbouring fields that
// share a fence line, pasted from a boundary file) is joined into one outline first, and
// measured after joining, so no acre is counted twice. A piece that crosses itself is refused.
// `wkt` and `geojson` are tidied the way the land profile tidies an outline before it asks
// (to about a metre; the maps are far coarser). `shape` is lighter, for drawing.
const MEASURE = `
  WITH o AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g),
  v AS (
    SELECT CASE WHEN ST_IsValid(g) THEN g
                WHEN NOT EXISTS (SELECT 1 FROM ST_Dump(g) d WHERE NOT ST_IsValid(d.geom)) THEN (SELECT ST_Union(d.geom) FROM ST_Dump(g) d)
           END AS drawn, NOT ST_IsValid(g) AS joined
      FROM o
  ),
  t AS (
    SELECT drawn, joined, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(drawn, 0.00001)), 3)) AS tidy
      FROM v WHERE drawn IS NOT NULL AND NOT ST_IsEmpty(drawn)
  )
  SELECT (ST_Area(drawn::geography) / 4046.8564)::float8 AS acres, joined,
         ST_AsText(tidy, 6) AS wkt, ST_AsGeoJSON(tidy, 6)::json AS geojson, md5(ST_AsBinary(tidy)) AS fingerprint,
         ST_AsGeoJSON(ST_SimplifyPreserveTopology(drawn, 0.00005), 5)::json AS shape,
         round(ST_Y(ST_Centroid(drawn))::numeric, 2)::float8 AS lat, round(ST_X(ST_Centroid(drawn))::numeric, 2)::float8 AS lon
    FROM t`;
const NOT_A_SHAPE = new Set(['XX000', '22023']);   // what PostGIS raises when it cannot read a geometry

// Every check, in order. → { acres, points, joined, wkt, geojson, fingerprint, shape, lat, lon } or { error }
async function accept(req, outline) {
  const asked = checkOutline(outline);
  if (asked.error) return asked;
  let row;
  try {
    ({ rows: [row] } = await withTenantConn(req, (c) => c.query(MEASURE, [JSON.stringify(asked.geometry)])));
  } catch (e) {
    if (NOT_A_SHAPE.has(e?.code)) return { error: 'outline_not_valid' };
    throw e;
  }
  if (!row) return { error: 'outline_not_valid' };
  const size = checkSize(row.acres);
  return size ? { error: size } : { ...row, points: asked.points };
}

const KEPT = 'SELECT soil, crops, terrain FROM farm.report_land_lookup WHERE tenant_id = $1 AND shape = $2';
// Only one report at a time asks the maps about an outline. A claim older than five minutes
// is from a report that died: each map gives up on a question after a minute.
const CLAIM = `
  INSERT INTO farm.report_land_lookup AS k (tenant_id, shape, working_since) VALUES ($1, $2, clock_timestamp())
  ON CONFLICT (tenant_id, shape) DO UPDATE SET working_since = clock_timestamp()
  WHERE k.tenant_id = $1 AND (k.working_since IS NULL OR k.working_since < now() - interval '5 minutes')
  RETURNING soil, crops, terrain, working_since::text AS mine`;
const FREE = 'UPDATE farm.report_land_lookup SET working_since = NULL WHERE tenant_id = $1 AND shape = $2 AND working_since = $3::timestamptz';
const POLL_MS = 250;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const KEEP = `
  INSERT INTO farm.report_land_lookup AS k (tenant_id, shape, soil, crops, terrain) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb)
  ON CONFLICT (tenant_id, shape) DO UPDATE SET soil = COALESCE(EXCLUDED.soil, k.soil), crops = COALESCE(EXCLUDED.crops, k.crops),
    terrain = COALESCE(EXCLUDED.terrain, k.terrain), updated_at = now()
  WHERE k.tenant_id = $1`;

// What the three maps say about one outline (rules.mjs gather() decides what to ask and
// what to keep). An answer is kept for this customer only, so the same outline is not asked
// for twice within 180 days, and a map that is down later still has its last answer.
// When another report is already asking about the same outline (a double press, two tabs),
// this one waits for its answers instead of asking again, for as long as it would have
// waited for the maps. If they still have not come, those parts are left out as not reached.
// → { soil, crops, terrain }, each { data, at, old? } | { none, at } | { failed: true }
export async function lookUp(tenantId, o, { waitMs = WAIT_MS } = {}) {
  const me = { tenant: { id: tenantId } };
  const until = Date.now() + waitMs;
  const read = async () => (await withTenantConn(me, (c) => c.query(KEPT, [tenantId, o.fingerprint]))).rows[0];
  let kept = await read(); let mine = null;
  while (due(kept).length) {
    const { rows: [claim] } = await withTenantConn(me, (c) => c.query(CLAIM, [tenantId, o.fingerprint]));
    if (claim) { ({ mine } = claim); kept = claim; break; }
    if (Date.now() >= until) break;
    await sleep(Math.min(POLL_MS, until - Date.now()));
    kept = await read();
  }
  const busy = () => Promise.reject(new Error('another report is asking the maps about this outline'));
  return gather({
    kept, waitMs: Math.max(until - Date.now(), Math.min(waitMs, 5000)),
    ask: mine
      ? { soil: () => sources.soil(o.wkt), crops: () => sources.crops(o.geojson), terrain: () => sources.terrain(o.geojson) }
      : { soil: busy, crops: busy, terrain: busy },
    finished: () => mine && withTenantConn(me, (c) => c.query(FREE, [tenantId, o.fingerprint, mine]))
      .catch((e) => console.warn('[report-land] could not let go of an outline', e?.message ?? e)),
    // Losing an answer we could not store would cost the customer a part of the report.
    keep: (part, got) => withTenantConn(me, (c) => c.query(KEEP, [tenantId, o.fingerprint, ...PARTS.map((p) => (p === part ? JSON.stringify(got) : null))]))
      .catch((e) => console.warn('[report-land] could not keep', part, e?.message ?? e)),
    note: (part, e) => console.warn('[report-land]', part, e?.message ?? e),
  });
}

async function build(req, { input }) {
  const named = checkName(input?.name);
  if (named.error) return { empty: true };
  const o = await accept(req, input?.outline);
  if (o.error) return { empty: true };
  const parts = await lookUp(req.tenant.id, o);
  const body = compose({ name: named.name, acres: o.acres, near: { lat: o.lat, lon: o.lon }, shape: o.shape, parts });
  // A part that could not be reached: the report is made and says so, and costs nothing.
  return body ? { title: `${named.name}: soil and land profile`, summary: body.highlights.join(' '), body, free: !body.charged } : { empty: true };
}

async function check(req, res) {
  const body = await readBody(req);
  const o = await accept(req, body?.outline);
  if (o.error) return badReq(res, o.error);
  ok(res, { acres: Number(o.acres.toFixed(1)), points: o.points, joined: o.joined });
}

export default {
  name: 'report-land',
  routes: [
    { method: 'POST', path: '/farm/report-land/check', capability: 'report.land', needs: 'reports', handler: check },
  ],
  reports: { land: { capability: 'report.land', scope: 'account', build } },
};
