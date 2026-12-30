// =============================================================================
// farm/land/land.mjs: what each field is made of.
// -----------------------------------------------------------------------------
//   GET /farm/farms/:id/land     soil, crop history and slope for every zone, or for the
//                                whole farm while it has no zones
//
// Looked up once per outline, then kept: the first look starts it and the page asks
// again until it is done. Looked up again if the outline changes, and twice a year for
// new map editions. Each of the three parts stands alone: one that fails is retried in
// an hour and never hides the others.
// =============================================================================

import { q, withTenantConn } from '../../db/pool.mjs';
import { ok, notFound } from '../../http.mjs';
import { access } from '../../platform/catalogue.mjs';
import { farmGate } from '../gate.mjs';
import * as sources from './sources.mjs';
import { repeat } from '../../ops/lifecycle.mjs';

const PARTS = ['soil', 'crops', 'terrain'];
const MAX_FIELDS = 200;
const MAX_ACRES = 60_000;

// Every outline that should have a profile, with what we have for it. Simplified to about
// a metre: the maps are far coarser, and a hand-traced outline can have thousands of points.
const FIELDS = `
  WITH outline AS (
    SELECT z.id, z.name, z.geom::geometry AS g, z.created_at FROM farm.zone z WHERE z.farm_id = $1 AND z.tenant_id = $2
    UNION ALL
    SELECT f.id, f.name, f.boundaries::geometry, f.created_at FROM farm.farm_profile f
     WHERE f.id = $1 AND f.tenant_id = $2 AND f.boundaries IS NOT NULL AND NOT EXISTS (SELECT 1 FROM farm.zone z WHERE z.farm_id = f.id)
  ), tidy AS (
    SELECT id, name, created_at, ST_Area(g::geography) / 4046.8564 AS acres, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SimplifyPreserveTopology(g, 0.00001)), 3)) AS g FROM outline
  )
  SELECT t.id, t.name, t.acres::float8 AS acres, ST_AsText(t.g, 6) AS wkt, ST_AsGeoJSON(t.g, 6)::json AS geojson, md5(ST_AsBinary(t.g)) AS shape,
         p.shape AS had_shape, p.soil, p.crops, p.terrain, p.next_try_at, p.working_since
    FROM tidy t LEFT JOIN farm.land_profile p ON p.outline_id = t.id AND p.tenant_id = $2
   ORDER BY t.created_at, t.id LIMIT ${MAX_FIELDS}`;

const outlines = async (c, farmId, tenantId) => (await c.query(FIELDS, [farmId, tenantId])).rows;
const isDue = (f, now = new Date()) => f.had_shape !== f.shape || f.next_try_at <= now;
const busy = (f, now = Date.now()) => f.working_since && now - f.working_since < 10 * 60_000;

// → how many outlines were looked up, or an access reason
export async function refreshFarm(tenantId, farmId) {
  const req = { tenant: { id: tenantId } };   // as the customer, never as whoever asked
  const allowed = await access(req, 'land-profile', { farmId });
  if (allowed !== 'ok') return allowed;
  let done = 0;
  for (const f of await withTenantConn(req, (c) => outlines(c, farmId, tenantId))) {
    if (!isDue(f)) continue;
    // Claim it, so two visitors or two servers do not both look it up.
    const { rows: [claim] } = await withTenantConn(req, (c) => c.query(
      `INSERT INTO farm.land_profile AS p (outline_id, tenant_id, farm_id, shape, working_since) VALUES ($1, $2, $3, $4, now())
       ON CONFLICT (outline_id) DO UPDATE SET working_since = now(), shape = EXCLUDED.shape,
         soil = CASE WHEN p.shape = EXCLUDED.shape THEN p.soil END, crops = CASE WHEN p.shape = EXCLUDED.shape THEN p.crops END,
         terrain = CASE WHEN p.shape = EXCLUDED.shape THEN p.terrain END
       WHERE p.tenant_id = EXCLUDED.tenant_id AND (p.working_since IS NULL OR p.working_since < now() - interval '10 minutes')
         AND (p.shape <> EXCLUDED.shape OR p.next_try_at <= now())
       RETURNING soil, crops, terrain, next_try_at`, [f.id, tenantId, farmId, f.shape]));
    if (!claim) continue;

    const ask = { soil: () => sources.soil(f.wkt), crops: () => sources.crops(f.geojson), terrain: () => sources.terrain(f.geojson) };
    const got = {}; let failed = false;
    await Promise.all(PARTS.map(async (part) => {
      if (f.acres > MAX_ACRES) { got[part] = { none: 'outline_too_large' }; return; }
      try { got[part] = { ...(await ask[part]()), at: new Date().toISOString() }; }
      catch (e) {
        failed = true;
        console.warn('[land]', part, f.id, e?.message ?? e);
        // What we had before is still true.
        got[part] = claim[part]?.data || claim[part]?.none ? claim[part] : { failed: true };
      }
    }));
    await withTenantConn(req, (c) => c.query(
      `UPDATE farm.land_profile SET soil = $3::jsonb, crops = $4::jsonb, terrain = $5::jsonb, working_since = NULL,
              next_try_at = now() + CASE WHEN $6 THEN interval '1 hour' ELSE interval '180 days' END
        WHERE outline_id = $1 AND tenant_id = $2 AND shape = $7`,
      [f.id, tenantId, ...PARTS.map((p) => JSON.stringify(got[p])), failed, f.shape]));
    done++;
  }
  return done;
}

// For reports: what we know now, per outline.
export async function profiles(c, farmId, tenantId) {
  return (await outlines(c, farmId, tenantId)).map((f) => ({ id: f.id, ...Object.fromEntries(PARTS.map((p) => [p, f.had_shape === f.shape ? f[p] : null])) }));
}

// Looks up what is missing and waits for it, also when someone else is already looking.
export async function ready(tenantId, farmId, within) {
  const until = Date.now() + within;
  const first = refreshFarm(tenantId, farmId);
  await Promise.race([first, new Promise((r) => { setTimeout(r, within).unref(); })]);
  while (Date.now() < until) {
    const rows = await withTenantConn({ tenant: { id: tenantId } }, (c) => outlines(c, farmId, tenantId));
    if (!rows.some((f) => busy(f))) return;
    await new Promise((r) => { setTimeout(r, 1000); });
  }
}

export async function get(req, res, farmId) {
  if (!farmGate(req, res, 'farm.observation.read', 'farm:view')) return;
  const fields = await withTenantConn(req, async (c) => {
    const farm = await c.query('SELECT 1 FROM farm.farm_profile WHERE id = $1 AND tenant_id = $2', [farmId, req.tenant.id]);
    return farm.rows.length ? outlines(c, farmId, req.tenant.id) : null;
  });
  if (!fields) return notFound(res);
  const due = fields.some((f) => isDue(f) && !busy(f));
  if (due) refreshFarm(req.tenant.id, farmId).catch((e) => console.error('[land] farm', farmId, e?.message ?? e));
  ok(res, {
    working: due || fields.some((f) => busy(f)),
    fields: fields.map((f) => {
      const same = f.had_shape === f.shape;   // never show one outline's soil under another
      return { id: f.id, name: f.name, acres: Number(f.acres.toFixed(1)), ...Object.fromEntries(PARTS.map((p) => [p, same ? f[p] : null])) };
    }),
  });
}

// --- the worker -------------------------------------------------------------------
export async function runDue(limit = 20) {
  const { rows } = await q(
    `SELECT f.id, f.tenant_id FROM farm.farm_profile f JOIN iam.tenant t ON t.id = f.tenant_id AND t.status IN ('active', 'trial')
      WHERE f.status = 'active' AND platform.access('land-profile', f.tenant_id, f.id, false, false) = 'ok'
        AND (EXISTS (SELECT 1 FROM farm.zone z LEFT JOIN farm.land_profile p ON p.outline_id = z.id WHERE z.farm_id = f.id AND (p.outline_id IS NULL OR p.next_try_at <= now()))
          OR (f.boundaries IS NOT NULL AND NOT EXISTS (SELECT 1 FROM farm.zone z WHERE z.farm_id = f.id)
              AND NOT EXISTS (SELECT 1 FROM farm.land_profile p WHERE p.outline_id = f.id AND p.next_try_at > now())))
      ORDER BY f.created_at LIMIT $1`, [limit]);
  let n = 0;
  for (const f of rows) { const r = await refreshFarm(f.tenant_id, f.id).catch((e) => { console.error('[land] farm', f.id, e?.message ?? e); return 0; }); if (r > 0) n += r; }
  return n;
}

export function startLandWorker() {
  if (process.env.SCAN_WORKER !== '1') return;   // the same switch as the satellite scans
  let running = false;
  const go = async () => {
    if (running) return;
    running = true;
    try { await runDue(); } catch (e) { console.warn('[land] tick failed', e?.message ?? e); } finally { running = false; }
  };
  repeat('land', go, 10 * 60_000);
  console.log('[land] worker on');
}
