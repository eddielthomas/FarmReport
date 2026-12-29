// =============================================================================
// farm/features/structures/feature.mjs: buildings and ponds already on public maps.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:farmId/structures   the buildings FEMA maps and the ponds USGS maps
//                                        inside the farm's outline, with sizes and sources
//
// Buildings are read from our own copy of FEMA's state files (sources.buildings); ponds and
// the county check still ask USGS and NOAA.
//
// The outline is the farm's boundary, or its zones together while it has none. Looked up
// once per outline and kept: the first look starts it, and the page asks again until it is
// done. Looked up again when the outline changes and every 180 days (both maps are updated
// about once a year). Before either map is asked, NOAA's county map says how much of the outline
// is US land: a farm in Canada or Mexico is told it is outside the United States, never "none on
// the map". Buildings and ponds stand alone: one that fails is retried in an hour, keeps what it
// had, and never hides the other. Nothing is fetched while the capability is off or paused, and
// a changed outline is looked up again at most once every five minutes.
//
// A farm up to rules.MAX_ACRES has its buildings read; USGS is asked about ponds only up to
// rules.PONDS_MAX_ACRES. Buildings in a state whose FEMA file is not loaded are "not loaded"
// (never "failed", never a partial count): not retried on a clock, but looked up again as
// soon as every state of the farm has its file (LOADED_NOW).
//
// It does not find field edges, tunnels or anything else that is not already on these maps:
// the page says so. Notes: docs/features/structures.md
// =============================================================================

import { withTenantConn, ok, notFound, access, farmOf, farmsWith } from '../../kit.mjs';
import * as sources from './sources.mjs';
import * as rules from './rules.mjs';

const CAP = 'scan.structures';
const BUSY_MS = 10 * 60_000;
const FLOOR = '5 minutes';   // the least time between two lookups of one farm, however often its outline changes
const VIEW_WAIT_MS = 8_000;   // the page waits no longer than this; a slow map finishes behind it
const PARTS = ['buildings', 'ponds'];

// A row whose buildings wait for a state's FEMA file, and every state of the farm now has one.
const LOADED_NOW = (s) => `(${s}.buildings->>'none' = 'not_loaded' AND ${s}.states IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM unnest(${s}.states) st WHERE NOT EXISTS (SELECT 1 FROM platform.fema_structure_edition e WHERE e.state = st)))`;

// The farm's outline, simplified to about a metre (the maps are far coarser), with what we kept.
const OUTLINE = `
  WITH o AS (
    SELECT COALESCE(
      (SELECT f.boundaries::geometry FROM farm.farm_profile f WHERE f.id = $1 AND f.tenant_id = $2),
      (SELECT ST_Union(z.geom::geometry) FROM farm.zone z WHERE z.farm_id = $1 AND z.tenant_id = $2)) AS g
  ), t AS (
    SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(g, 0.00001)), 3)) AS g FROM o WHERE g IS NOT NULL
  )
  SELECT md5(ST_AsBinary(t.g)) AS shape, (ST_Area(t.g::geography) / 4046.8564)::float8 AS acres, ST_AsGeoJSON(t.g, 6) AS geojson,
         ST_XMin(t.g)::float8 AS west, ST_YMin(t.g)::float8 AS south, ST_XMax(t.g)::float8 AS east, ST_YMax(t.g)::float8 AS north,
         s.shape AS had_shape, s.buildings, s.ponds, s.us_share, s.states, s.error, s.next_try_at, s.working_since,
         COALESCE(${LOADED_NOW('s')}, false) AS now_loaded
    FROM t LEFT JOIN farm.farm_structures s ON s.farm_id = $1 AND s.tenant_id = $2
   WHERE NOT ST_IsEmpty(t.g)`;
const outlineOf = async (c, farmId, tenantId) => (await c.query(OUTLINE, [farmId, tenantId])).rows[0] ?? null;
// Due: a new outline, the time has come, (a row from before the county check) never checked,
// or the FEMA file its buildings waited for is now loaded.
const isDue = (o, now = new Date()) => o.had_shape !== o.shape || !o.next_try_at || o.next_try_at <= now || (o.us_share === null && !o.error) || o.now_loaded === true;
const busy = (o, now = Date.now()) => !!o.working_since && now - o.working_since < BUSY_MS;
const lookable = (farm, o) => rules.inUS(farm.lat, farm.lon) && o && o.acres <= rules.MAX_ACRES && rules.boxAround(o);

// --- measuring what the maps sent against the outline (PostGIS reads no table here) -------
const INSIDE_SQL = `
  SELECT (x.i - 1)::int AS i
    FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g) o,
         jsonb_array_elements($2::jsonb) WITH ORDINALITY x(p, i)
   WHERE ST_Covers(o.g, ST_SetSRID(ST_MakePoint((x.p->>0)::float8, (x.p->>1)::float8), 4326))`;
const PONDS_SQL = `
  WITH o AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g),
  p AS (SELECT (x.i - 1)::int AS i, ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(x.g::text), 4326)), 3) AS g
          FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY x(g, i))
  SELECT p.i, (ST_Area(p.g::geography) / 4046.8564)::float8 AS acres,
         (ST_Area(ST_Intersection(o.g, p.g)::geography) / 4046.8564)::float8 AS acres_inside
    FROM o JOIN p ON ST_Intersects(o.g, p.g)`;
// How much of the outline lies in US counties, 0 to 1 (no county at all is 0), and the states
// of the counties whose land it shares (a county it only touches along an edge does not count).
const SHARE_SQL = `
  WITH o AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1), 4326) AS g),
  x AS (SELECT ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(x.g::text), 4326)), 3) AS g, x.s
          FROM jsonb_to_recordset($2::jsonb) x(g jsonb, s text)),
  c AS (SELECT ST_Union(g) AS g FROM x)
  SELECT COALESCE(ST_Area(ST_Intersection(o.g, c.g)::geography) / NULLIF(ST_Area(o.g::geography), 0), 0)::float8 AS share,
         (SELECT COALESCE(array_agg(DISTINCT COALESCE(x.s, '?')), '{}') FROM x, o WHERE ST_Intersects(o.g, x.g) AND NOT ST_Touches(o.g, x.g)) AS states
    FROM o, c`;

// → { share, states } where states is null when a county touching the outline had no state.
async function lookPlace(c, outline, box) {
  const features = await sources.places(box);
  const counties = rules.cleanPlaces(features);
  if (!counties) throw new Error('the NOAA county map could not be read');
  if (!counties.length) return { share: 0, states: [] };
  const { rows: [r] } = await c.query(SHARE_SQL, [outline.geojson, JSON.stringify(counties.map((g, i) => ({ g, s: rules.placeState(features[i]) })))]);
  const share = rules.usShare(r?.share);
  if (share === null) throw new Error('the share of US land could not be measured');
  return { share, states: rules.outlineStates(r?.states) };
}

async function lookBuildings(c, outline, box, states) {
  const { rows, editions } = await sources.buildings(c, box, states);
  const got = rules.cleanBuildings(rows);
  if (!got) throw new Error('the FEMA buildings could not be read');
  const inside = got.placed.length
    ? (await c.query(INSIDE_SQL, [outline.geojson, JSON.stringify(got.placed.map((b) => [b.lon, b.lat]))])).rows.map((r) => got.placed[r.i])
    : [];
  return { ...rules.summarizeBuildings(inside, got.unplaced), editions };
}

async function lookPonds(c, outline, box) {
  const got = rules.cleanPonds(await sources.ponds(box));
  if (!got) throw new Error('the USGS water body map could not be read');
  const found = got.ponds;
  const measured = found.length
    ? (await c.query(PONDS_SQL, [outline.geojson, JSON.stringify(found.map((p) => p.geometry))])).rows
      .map((r) => ({ name: found[r.i].name, mapped: found[r.i].mapped, acres: r.acres, acres_inside: r.acres_inside }))
    : [];
  return rules.summarizePonds(measured, got.unreadable);
}

// → 'ok' | 'failed' | 'fresh' | 'outside_us' | 'no_outline' | 'too_large' | 'too_spread_out' | 'not_found' | an access reason
export async function refreshFarm(tenantId, farmId) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, CAP, { farmId });
  if (allowed !== 'ok') return allowed;

  const plan = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return 'not_found';
    const o = await outlineOf(c, farmId, tenantId);
    if (!o) return 'no_outline';
    if (!rules.inUS(farm.lat, farm.lon)) return 'outside_us';
    if (!(o.acres <= rules.MAX_ACRES)) return 'too_large';
    const box = rules.boxAround(o);
    if (!box) return 'too_spread_out';
    // Claim it, so two visitors or two servers do not both look it up, and nobody can make us
    // ask the maps more than once every few minutes by changing the outline. A changed outline
    // loses what was known about the old one.
    const same = 'CASE WHEN s.shape = EXCLUDED.shape THEN';
    const { rows: [claim] } = await c.query(
      `INSERT INTO farm.farm_structures AS s (farm_id, tenant_id, shape, working_since, started_at) VALUES ($1, $2, $3, now(), now())
       ON CONFLICT (farm_id) DO UPDATE SET working_since = now(), started_at = now(), shape = EXCLUDED.shape,
         buildings = ${same} s.buildings END, ponds = ${same} s.ponds END, us_share = ${same} s.us_share END,
         states = ${same} s.states END, error = ${same} s.error END
       WHERE s.tenant_id = EXCLUDED.tenant_id AND (s.working_since IS NULL OR s.working_since < now() - interval '10 minutes')
         AND (s.started_at IS NULL OR s.started_at <= now() - interval '${FLOOR}')
         AND (s.shape <> EXCLUDED.shape OR s.next_try_at <= now() OR (s.us_share IS NULL AND s.error IS NULL) OR ${LOADED_NOW('s')})
       RETURNING buildings, ponds, us_share, states`, [farmId, tenantId, o.shape]);
    return claim ? { o, box, claim } : 'fresh';
  });
  if (typeof plan === 'string') return plan;

  const { o, box, claim } = plan;
  // `AND shape`: an outline that changed while we were asking gets none of these answers.
  const save = (buildings, ponds, share, states, error) => withTenantConn(req, (c) => c.query(
    `UPDATE farm.farm_structures SET buildings = $4::jsonb, ponds = $5::jsonb, us_share = $6, states = $8::text[], error = $7, working_since = NULL,
            next_try_at = now() + CASE WHEN $7::text IS NULL THEN interval '180 days' ELSE interval '1 hour' END
      WHERE farm_id = $1 AND tenant_id = $2 AND shape = $3`,
    [farmId, tenantId, o.shape, buildings ? JSON.stringify(buildings) : null, ponds ? JSON.stringify(ponds) : null, share, error, states]));

  // 1. Is it US land, and in which states? Asked once per outline; neither part is looked up
  // until we know. A row kept before the states were (or a county without a state) asks again.
  let share = rules.usShare(claim.us_share);
  let states = claim.states ?? null;
  if (share === null || (share >= rules.US_SHARE_MIN && !states)) {
    try {
      ({ share, states } = await withTenantConn(req, (c) => lookPlace(c, o, box)));
    } catch (e) {
      const why = `place: ${String(e?.message ?? e).slice(0, 200)}`;
      await save(claim.buildings, claim.ponds, rules.usShare(claim.us_share), claim.states ?? null, why);
      console.warn('[structures] farm', farmId, why);
      return 'failed';
    }
    if (share < rules.US_SHARE_MIN) { await save(null, null, share, states, null); return 'outside_us'; }
  }

  // 2. The buildings (our copy of FEMA's files) and the ponds (USGS's map, not asked about a
  // farm over PONDS_MAX_ACRES).
  const look = { buildings: (c) => lookBuildings(c, o, box, states), ponds: (c) => lookPonds(c, o, box) };
  const got = {}; const failed = [];
  await Promise.all(PARTS.map(async (part) => {
    const at = new Date().toISOString();
    if (part === 'ponds' && !(o.acres <= rules.PONDS_MAX_ACRES)) { got.ponds = { none: 'too_large', at }; return; }
    try {
      const data = await withTenantConn(req, (c) => look[part](c));
      got[part] = { data, at: new Date().toISOString() };
    } catch (e) {
      if (e instanceof sources.TooMany) { got[part] = { none: 'too_many', at }; return; }
      // A state not loaded yet: said as such, and an older answer is dropped. It came from a
      // source we no longer read (Esri, before our copy) or from a file since taken away, so
      // it can no longer be looked at again, and a count kept from it would read as current.
      if (e instanceof sources.NotLoaded && e.missing?.length) {
        got[part] = { none: 'not_loaded', missing: e.missing, loaded: e.loaded, at }; return;
      }
      failed.push(`${part}: ${String(e?.message ?? e).slice(0, 200)}`);
      // What we had before is still true.
      got[part] = claim[part]?.data || claim[part]?.none ? claim[part] : { failed: true };
    }
  }));
  await save(got.buildings, got.ponds, share, states, failed.length ? failed.join('; ') : null);
  if (failed.length) console.warn('[structures] farm', farmId, failed.join('; '));
  return failed.length ? 'failed' : 'ok';
}

// --- the page ---------------------------------------------------------------------
async function show(req, res, { farmId }) {
  const read = () => withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, req.tenant.id);
    return farm && { farm, o: await outlineOf(c, farmId, req.tenant.id) };
  });
  let got = await read();
  if (!got) return notFound(res);
  // Paused or off for this farm: what was kept stays readable, and nothing is fetched.
  const canLook = (await access(req, CAP, { farmId })) === 'ok';
  if (canLook && lookable(got.farm, got.o) && isDue(got.o) && !busy(got.o)) {
    const work = refreshFarm(req.tenant.id, farmId).catch((e) => { console.error('[structures] farm', farmId, e?.message ?? e); });
    let timer;
    await Promise.race([work, new Promise((r) => { timer = setTimeout(r, VIEW_WAIT_MS); })]);
    clearTimeout(timer);
    got = (await read()) ?? got;
  }
  const { farm, o } = got;
  const v = rules.view({ lat: farm.lat, lon: farm.lon, acres: o?.acres ?? null, shape: o?.shape ?? null, fits: !!o && !!rules.boxAround(o) },
    o?.had_shape ? { shape: o.had_shape, buildings: o.buildings, ponds: o.ponds, us_share: o.us_share, error: o.error } : null);
  if (v.status === 'pending' && !canLook) v.status = 'paused';
  ok(res, { ...v, working: !!o && busy(o) });
}

// --- the worker -------------------------------------------------------------------
// Every farm whose customer may use this. Not-due farms are skipped by the claim.
export async function runDue() {
  const count = {};
  for (const f of await farmsWith(CAP)) {
    const out = await refreshFarm(f.tenantId, f.farmId).catch((e) => { console.error('[structures] farm', f.farmId, e?.message ?? e); return 'failed'; });
    count[out] = (count[out] ?? 0) + 1;
  }
  return count;
}

export default {
  name: 'structures',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/structures', capability: CAP, reading: true, needs: 'view', handler: show },
  ],
  workers: [{ name: 'refresh', everyMs: 60 * 60_000, run: runDue }],
};
