// =============================================================================
// farm/features/regional-outlook/feature.mjs: conditions across each sourcing region.
// -----------------------------------------------------------------------------
//   GET /farm/regional-outlook    every sourcing region of the customer, with what is known
//
// refreshRegion() does the work for one region:
//   1. which counties it lies in, and how much of it in each. Asked once per outline and
//      again after 30 days. Only a rounded box leaves us; the sharing-out is done here.
//   2. the U.S. Drought Monitor's weekly numbers for those counties.
//   3. NOAA's one-month outlook at the region's centre.
// Drought and outlook stand alone: one that fails keeps what it had, with its date, and
// is tried again in an hour. A changed outline loses what was known about the old one.
//
// The worker does every region that is due. The page does up to three itself, so a first
// visit is not empty. Nothing is fetched while the capability is off or paused.
// =============================================================================

import { q, withTenantConn, ok, access } from '../../kit.mjs';
import { boxFor, cleanCounties, saysUS, summarize, readOutlook, joinOutlook, view } from './rules.mjs';
import * as sources from './sources.mjs';

const CAP = 'scan.regional';
const MAX_REGIONS = 100;   // a start-page panel, not an export
const ON_VIEW = 3;         // how many regions the page waits for; the worker does the rest
const VIEW_WAIT_MS = 8_000; // the page waits no longer than this; a slow source finishes behind it
// The outline and the centre: what the stored facts are about.
const SHAPE = `md5(ST_AsBinary(r.geom::geometry) || COALESCE(ST_AsBinary(r.centroid::geometry), ''::bytea))`;

// How much of the region lies in each county → { counties: [{ fips, name, state, share }], covered }
async function shareOut(c, regionId, tenantId, found) {
  if (!found.length) return { counties: [], covered: 0 };
  const { rows } = await c.query(
    `WITH r AS (SELECT x.g, ST_Area(x.g::geography) AS m2
                  FROM (SELECT ST_MakeValid(geom::geometry) AS g FROM farm.sourcing_region WHERE id = $1 AND tenant_id = $2) x),
          c AS (SELECT f->>'fips' AS fips, f->>'name' AS name, f->>'state' AS state,
                       ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(f->>'geometry'), 4326)) AS g
                  FROM jsonb_array_elements($3::jsonb) f)
     SELECT c.fips, min(c.name) AS name, min(c.state) AS state,
            (sum(CASE WHEN ST_IsEmpty(i.g) THEN 0 ELSE ST_Area(i.g::geography) END) / NULLIF(max(r.m2), 0))::float8 AS share
       FROM r JOIN c ON ST_Intersects(r.g, c.g)
      CROSS JOIN LATERAL (SELECT ST_CollectionExtract(ST_Intersection(r.g, c.g), 3) AS g) i
      GROUP BY c.fips`, [regionId, tenantId, JSON.stringify(found)]);
  const counties = rows.map((x) => ({ fips: x.fips, name: x.name, state: x.state, share: Math.round((x.share ?? 0) * 10000) / 10000 }))
    .filter((x) => x.share > 0).sort((a, b) => b.share - a.share || a.fips.localeCompare(b.fips));
  // Thinned county outlines overlap a little along their borders, so the sum can pass 1.
  return { counties, covered: Math.min(1, Math.round(counties.reduce((a, x) => a + x.share, 0) * 10000) / 10000) };
}

// → 'ok' | 'failed' | 'fresh' | 'unsupported' | 'no_outline' | 'not_found' | an access reason
export async function refreshRegion(tenantId, regionId, now = Date.now()) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, CAP);
  if (allowed !== 'ok') return allowed;

  const plan = await withTenantConn(req, async (c) => {
    const { rows: [r] } = await c.query(
      `SELECT ${SHAPE} AS shape, ST_XMin(a.g)::float8 AS west, ST_YMin(a.g)::float8 AS south, ST_XMax(a.g)::float8 AS east, ST_YMax(a.g)::float8 AS north,
              round(ST_Y(b.p)::numeric, 2)::float8 AS lat, round(ST_X(b.p)::numeric, 2)::float8 AS lon, r.country
         FROM farm.sourcing_region r
         LEFT JOIN LATERAL (SELECT r.geom::geometry AS g) a ON true
         LEFT JOIN LATERAL (SELECT COALESCE(r.centroid::geometry, ST_Centroid(a.g)) AS p) b ON true
        WHERE r.id = $1 AND r.tenant_id = $2`, [regionId, tenantId]);
    if (!r) return 'not_found';
    if (!r.shape) return 'no_outline';
    // Claim it: whoever moves next_try_at does the work. A changed outline is due at once.
    const same = 'CASE WHEN o.shape = EXCLUDED.shape THEN';
    const { rows: [o] } = await c.query(
      `INSERT INTO farm.region_outlook AS o (region_id, tenant_id, shape, next_try_at) VALUES ($1, $2, $3, now() + interval '10 minutes')
       ON CONFLICT (region_id) DO UPDATE SET next_try_at = now() + interval '10 minutes', shape = EXCLUDED.shape,
         counties = ${same} o.counties END, covered = ${same} o.covered END, located_at = ${same} o.located_at END,
         drought = ${same} o.drought END, outlook = ${same} o.outlook END, error = ${same} o.error END
       WHERE o.tenant_id = EXCLUDED.tenant_id AND (o.next_try_at <= now() OR o.shape <> EXCLUDED.shape)
       RETURNING counties, (located_at > now() - interval '30 days') AS located`, [regionId, tenantId, r.shape]);
    return o ? { ...r, ...o } : 'fresh';
  });
  if (typeof plan === 'string') return plan;

  // `AND shape`: an outline that changed while we were asking gets none of these answers.
  const save = (sql, params = []) => withTenantConn(req, (c) => c.query(
    `UPDATE farm.region_outlook SET ${sql} WHERE region_id = $1 AND tenant_id = $2 AND shape = $3`, [regionId, tenantId, plan.shape, ...params]));
  const why = (e) => String(e?.message ?? e).slice(0, 200);
  const failed = [];

  let { counties } = plan;
  if (!Array.isArray(counties) || !plan.located) {
    try {
      const box = boxFor(plan);
      if (!box) throw new Error('the outline has no usable bounds');
      const found = cleanCounties(await sources.counties(box));
      if (!found) throw new Error('the county map could not be read');
      // No county in a region the customer says is in the United States: the map failed.
      if (!found.length && saysUS(plan.country)) throw new Error('the county map found no county in a US region');
      const got = await withTenantConn(req, (c) => shareOut(c, regionId, tenantId, found));
      await save('counties = $4::jsonb, covered = $5, located_at = now()', [JSON.stringify(got.counties), got.covered]);
      counties = got.counties;
    } catch (e) {
      failed.push(`counties: ${why(e)}`);   // counties found earlier are still good
    }
  }
  if (!Array.isArray(counties)) {
    await save(`error = $4, next_try_at = now() + interval '1 hour'`, [failed.join('; ')]);
    return 'failed';
  }
  if (!counties.length) {   // not in the United States: nothing to ask, and no hurry to ask again
    await save(`drought = NULL, outlook = NULL, error = NULL, next_try_at = now() + interval '7 days'`);
    return 'unsupported';
  }

  const unreadable = (what) => { throw new Error(`${what} could not be read`); };
  const [d, o] = await Promise.allSettled([
    sources.drought(counties.map((x) => x.fips), now).then((rows) => summarize(counties, rows) ?? unreadable('the county numbers')),
    Promise.all([sources.outlook('temp', plan.lat, plan.lon), sources.outlook('rain', plan.lat, plan.lon)])
      .then(([t, r]) => joinOutlook(readOutlook(t), readOutlook(r)) ?? unreadable('the outlook')),
  ]);
  if (d.status === 'rejected') failed.push(`drought: ${why(d.reason)}`);
  if (o.status === 'rejected') failed.push(`outlook: ${why(o.reason)}`);
  // An answer older than the one we hold never replaces it.
  await save(
    `drought = CASE WHEN $4::jsonb IS NULL OR drought->>'map_date' > $4::jsonb->>'map_date' THEN drought ELSE $4::jsonb END,
     outlook = CASE WHEN $5::jsonb IS NULL OR outlook->>'month' > $5::jsonb->>'month' THEN outlook ELSE $5::jsonb END,
     error = $6, next_try_at = now() + CASE WHEN $6::text IS NULL THEN interval '24 hours' ELSE interval '1 hour' END`,
    [d.status === 'fulfilled' ? JSON.stringify(d.value) : null, o.status === 'fulfilled' ? JSON.stringify(o.value) : null, failed.length ? failed.join('; ') : null]);
  return failed.length ? 'failed' : 'ok';
}

// --- the page ---------------------------------------------------------------------
const read = (req) => withTenantConn(req, async (c) => (await c.query(
  `SELECT r.id, r.name, r.admin_area AS area, ${SHAPE} AS shape,
          o.shape AS had_shape, o.counties, o.covered, o.drought, o.outlook, o.error, o.next_try_at
     FROM farm.sourcing_region r
     LEFT JOIN farm.region_outlook o ON o.region_id = r.id AND o.tenant_id = r.tenant_id
    WHERE r.tenant_id = $1 ORDER BY r.name, r.id LIMIT ${MAX_REGIONS + 1}`, [req.tenant.id])).rows);

async function list(req, res) {
  let rows = await read(req);
  const capped = rows.length > MAX_REGIONS;
  rows = rows.slice(0, MAX_REGIONS);
  const now = new Date();
  const due = rows.filter((r) => r.shape && (r.had_shape !== r.shape || r.next_try_at <= now)).slice(0, ON_VIEW);
  if (due.length) {
    const work = Promise.all(due.map((r) => refreshRegion(req.tenant.id, r.id).catch((e) => { console.error('[regional-outlook] region', r.id, e?.message ?? e); })));
    // A source that hangs must not hold the start page. The refresh carries on and is
    // shown next time; meanwhile what was stored shows, or "we are looking this region up".
    let timer;
    await Promise.race([work, new Promise((r) => { timer = setTimeout(r, VIEW_WAIT_MS); })]);
    clearTimeout(timer);
    rows = (await read(req)).slice(0, MAX_REGIONS);
  }
  ok(res, {
    regions: rows.map((r) => view({ id: r.id, name: r.name, area: r.area, shape: r.shape },
      r.had_shape ? { shape: r.had_shape, counties: r.counties, covered: r.covered, drought: r.drought, outlook: r.outlook, error: r.error } : null, Date.now())),
    capped,
  });
}

// --- the worker -------------------------------------------------------------------
// Every due region of every customer who may use this. One that fails does not stop the rest.
export async function runDue(limit = 200) {
  const { rows } = await q(
    `SELECT r.id, r.tenant_id FROM farm.sourcing_region r
       JOIN iam.tenant t ON t.id = r.tenant_id AND t.status IN ('active', 'trial')
       LEFT JOIN farm.region_outlook o ON o.region_id = r.id
      WHERE r.geom IS NOT NULL AND (o.region_id IS NULL OR o.next_try_at <= now())
        AND platform.access($1, r.tenant_id, NULL, false, false) = 'ok'
      ORDER BY o.next_try_at NULLS FIRST LIMIT $2`, [CAP, limit]);
  const count = {};
  for (const r of rows) {
    const out = await refreshRegion(r.tenant_id, r.id).catch((e) => { console.error('[regional-outlook] region', r.id, e?.message ?? e); return 'failed'; });
    count[out] = (count[out] ?? 0) + 1;
  }
  return count;
}

export default {
  name: 'regional-outlook',
  routes: [
    { method: 'GET', path: '/farm/regional-outlook', capability: CAP, reading: true, needs: 'view', handler: list },
  ],
  workers: [{ name: 'refresh', everyMs: 30 * 60_000, run: runDue }],
};
