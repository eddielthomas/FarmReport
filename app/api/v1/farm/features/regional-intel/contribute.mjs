// =============================================================================
// regional-intel/contribute.mjs: one farm's own numbers for this month, made inside that
// farm's own account.
// -----------------------------------------------------------------------------
// The worker lists the farms that said yes (ids only), then for each one opens a
// transaction as THAT account (withTenantConn({ tenant: { id } })), so row security limits
// every read here to that account's own rows. Nothing read here ever leaves the account:
// the numbers are written back into the account's own farm.regional_contribution.
//
// Reads what other features already store (their tables may be missing on a database where
// they are not installed: then that measure is simply not made):
//   greenness       farm.observation through the kit's cropHealthByZone (crop health)
//   crop, stage     farm.irrigation_zone (irrigation planning)
//   waterings       farm.irrigation_window, farm.irrigation_window_probe (farm-instruments)
//   meters          farm.instrument, farm.instrument_reading (farm-instruments)
//   wetted area     farm.water_wetted_area (water-iq)
//   data agreement  farm.farm_consent through consentOf (farm-consent)
// Only rows whose origin is 'observed' are read: never a public reference or a simulation.
// =============================================================================

import { q, withTenantConn, cropHealthByZone } from '../../kit.mjs';
import { consentOf } from '../_rf2/shared.mjs';
import { SHARE_VERSION } from './agreement.mjs';
import { contributions, judgeWatering, deliveredLitres, dayIn, monthOf, nextMonth, RECORD_METRICS, STAGE_IDS, CROP_RE } from './rules.mjs';

const MARGIN_DAYS = 31;   // readings before the month, so a register meter's first interval has its start (as water-iq)
const MAX_READINGS = 200_000;
const BATCH = 1000;

// The same lock the yes and the stop take, so a run and a stop cannot interleave.
export const lockFarm = (c, farmId) => c.query(`SELECT pg_advisory_xact_lock(hashtextextended('regional-intel:' || $1, 0))`, [farmId]);

const present = async (c, table) => (await c.query('SELECT to_regclass($1) IS NOT NULL AS p', [table])).rows[0].p;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// Farms whose live yes is to the current words and whose customer may use regional trends now.
// Ids only: what they hold is read inside each account. Demonstration accounts, public
// reference farms, and closed or suspended accounts never take part.
export async function farmsToRefresh(limit = BATCH, offset = 0) {
  const { rows } = await q(
    `SELECT s.farm_id AS "farmId", s.tenant_id AS "tenantId"
       FROM farm.regional_share s
       JOIN farm.farm_profile f ON f.id = s.farm_id AND f.tenant_id = s.tenant_id AND f.status = 'active'
       JOIN iam.tenant t ON t.id = s.tenant_id AND t.status IN ('active', 'trial') AND t.deleted_at IS NULL
      WHERE s.revoked_at IS NULL AND s.version = $1
        AND NOT EXISTS (SELECT 1 FROM platform.demo_account d WHERE d.tenant_id = s.tenant_id)
        AND NOT EXISTS (SELECT 1 FROM farm.public_reference r WHERE r.farm_id = s.farm_id)
        AND platform.access('regional-intel', s.tenant_id, s.farm_id, false, false) = 'ok'
      ORDER BY s.given_at, s.farm_id LIMIT $2 OFFSET $3`, [SHARE_VERSION, limit, offset]);
  return rows;
}

// Numbers made under a yes that is withdrawn or to older words are removed, whoever's they are.
// Only ever deletes. → how many rows went
export async function sweep() {
  const { rowCount } = await q(
    `DELETE FROM farm.regional_contribution k
      WHERE NOT EXISTS (SELECT 1 FROM farm.regional_share s WHERE s.id = k.share_id AND s.revoked_at IS NULL AND s.version = $1)`, [SHARE_VERSION]);
  return rowCount;
}

// What the farm's zones hold this month, inside the farm's own account. → { month, zones, records }
async function gather(c, { tenantId, farmId, givenAt, tz, now }) {
  const month = monthOf(dayIn(tz, now));
  const end = nextMonth(month);
  const lastDay = addDays(end, -1);
  const givenDay = dayIn(tz, givenAt);
  const fromDay = givenDay > month ? givenDay : month;
  if (!(await present(c, 'farm.irrigation_zone'))) return { month, zones: [], records: false };
  const { rows: zones } = await c.query(
    `SELECT z.id, iz.crop, iz.stage, (ST_Area(z.geom) / 4046.8564224)::float8 AS acres
       FROM farm.zone z JOIN farm.irrigation_zone iz ON iz.zone_id = z.id AND iz.tenant_id = z.tenant_id AND iz.farm_id = z.farm_id
      WHERE z.farm_id = $1 AND z.tenant_id = $2 ORDER BY z.created_at, z.id LIMIT 500`, [farmId, tenantId]);
  const used = zones.filter((z) => STAGE_IDS.includes(z.stage) && CROP_RE.test(z.crop) && z.acres > 0);
  if (!used.length) return { month, zones: [], records: false };
  const ids = used.map((z) => z.id);

  // Greenness: the whole checked series, so a drop is judged against the readings before it,
  // then only the clear readings of this month taken since the farm said yes.
  const inMonth = (iso) => { const d = dayIn(tz, iso); return d >= month && d < end && Date.parse(iso) >= Date.parse(givenAt); };
  const health = new Map((await cropHealthByZone(c, { tenantId, farmId })).map((z) => [z.zone_id, z.readings.filter((r) => inMonth(r.date))]));

  const out = used.map((z) => ({ id: z.id, crop: z.crop, stage: z.stage, acres: z.acres, readings: health.get(z.id) ?? [], waterings: [], litres: null, wetted_m2: null }));
  const byId = new Map(out.map((z) => [z.id, z]));

  // The farm's own records: only with its data agreement to the current words.
  const records = !!(await consentOf(c, farmId, tenantId));
  if (records && await present(c, 'farm.irrigation_window') && await present(c, 'farm.irrigation_window_probe')) {
    const { rows: windows } = await c.query(
      `SELECT id, zone_id, rain_mm, overlapped FROM farm.irrigation_window
        WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'event' AND origin = 'observed' AND zone_id = ANY($3::uuid[])
          AND starts_at >= $4 AND local_day >= $5::date AND local_day < $6::date
        ORDER BY starts_at LIMIT 5000`, [tenantId, farmId, ids, givenAt, month, end]);
    const { rows: probes } = await c.query(
      `SELECT window_id, depth_cm, rise FROM farm.irrigation_window_probe WHERE tenant_id = $1 AND window_id = ANY($2::uuid[])`,
      [tenantId, windows.map((w) => w.id)]);
    const at = new Map();
    for (const p of probes) { if (!at.has(p.window_id)) at.set(p.window_id, []); at.get(p.window_id).push(p); }
    for (const w of windows) byId.get(w.zone_id)?.waterings.push(judgeWatering(w, at.get(w.id) ?? []));
  }
  if (records && await present(c, 'farm.instrument_reading') && await present(c, 'farm.water_wetted_area')) {
    const { rows: wetted } = await c.query(
      'SELECT zone_id, area_m2 FROM farm.water_wetted_area WHERE tenant_id = $1 AND farm_id = $2 AND zone_id = ANY($3::uuid[])', [tenantId, farmId, ids]);
    const checked = new Map(wetted.map((w) => [w.zone_id, Number(w.area_m2)]));
    const { rows: meters } = await c.query(
      `SELECT id, zone_id, meter_mode AS mode FROM farm.instrument
        WHERE tenant_id = $1 AND farm_id = $2 AND kind = 'meter_litres' AND origin = 'observed' AND zone_id = ANY($3::uuid[])`,
      [tenantId, farmId, [...checked.keys()]]);
    const { rows: readings } = !meters.length ? { rows: [] } : await c.query(
      `SELECT instrument_id AS id, (extract(epoch FROM observed_at) * 1000)::float8 AS t, value AS v, quality_ok AS ok, local_day::text AS day
         FROM farm.instrument_reading
        WHERE tenant_id = $1 AND farm_id = $2 AND origin = 'observed' AND instrument_id = ANY($3::uuid[])
          AND local_day BETWEEN $4::date - ${MARGIN_DAYS} AND $5::date
        ORDER BY instrument_id, observed_at LIMIT ${MAX_READINGS + 1}`, [tenantId, farmId, meters.map((m) => m.id), fromDay, lastDay]);
    // Too many to add up whole: the water measure is left out rather than made from part of them.
    if (readings.length <= MAX_READINGS) {
      const of = new Map(meters.map((m) => [m.id, { mode: m.mode, zone: m.zone_id, readings: [] }]));
      for (const r of readings) of.get(r.id)?.readings.push(r);
      for (const [zoneId, m2] of checked) {
        const z = byId.get(zoneId);
        if (!z) continue;
        z.wetted_m2 = m2;
        z.litres = deliveredLitres([...of.values()].filter((m) => m.zone === zoneId), fromDay, lastDay);
      }
    }
  }
  return { month, zones: out, records };
}

// Refreshes one farm's numbers for this month inside its own account. Safe to run twice:
// a number that did not change is not written again. → { month, rows } or null when the
// farm no longer takes part (its numbers are then removed).
export async function contribute({ farmId, tenantId }, { now = new Date() } = {}) {
  return withTenantConn({ tenant: { id: tenantId } }, async (c) => {
    await lockFarm(c, farmId);
    const { rows: [share] } = await c.query(
      `SELECT s.id, s.given_at, f.timezone FROM farm.regional_share s JOIN farm.farm_profile f ON f.id = s.farm_id AND f.tenant_id = s.tenant_id
        WHERE s.tenant_id = $1 AND s.farm_id = $2 AND s.revoked_at IS NULL AND s.version = $3`, [tenantId, farmId, SHARE_VERSION]);
    if (!share) {
      await c.query('DELETE FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2', [tenantId, farmId]);
      return null;
    }
    const got = await gather(c, { tenantId, farmId, givenAt: share.given_at.toISOString(), tz: share.timezone, now });
    // Without the data agreement, nothing made from the farm's own records stays, in any month.
    if (!got.records) {
      await c.query('DELETE FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2 AND metric = ANY($3)', [tenantId, farmId, RECORD_METRICS]);
    }
    const rows = contributions(got.zones, { records: got.records });
    const keys = rows.map((r) => `${r.crop}|${r.stage}|${r.metric}`);
    // A crop or stage that changed this month moves the farm to its new group: the old row goes.
    await c.query(
      `DELETE FROM farm.regional_contribution WHERE tenant_id = $1 AND farm_id = $2 AND period = $3::date
          AND NOT ((crop || '|' || stage || '|' || metric) = ANY($4::text[]))`, [tenantId, farmId, got.month, keys]);
    for (const r of rows) {
      await c.query(
        `INSERT INTO farm.regional_contribution AS k (tenant_id, farm_id, share_id, period, crop, stage, metric, value, acres, zones, support)
         VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (farm_id, period, crop, stage, metric) DO UPDATE
            SET share_id = EXCLUDED.share_id, value = EXCLUDED.value, acres = EXCLUDED.acres, zones = EXCLUDED.zones,
                support = EXCLUDED.support, computed_at = now()
          WHERE k.tenant_id = EXCLUDED.tenant_id
            AND (k.share_id, k.value, k.acres, k.zones, k.support) IS DISTINCT FROM (EXCLUDED.share_id, EXCLUDED.value, EXCLUDED.acres, EXCLUDED.zones, EXCLUDED.support)`,
        [tenantId, farmId, share.id, got.month, r.crop, r.stage, r.metric, r.value, r.acres, r.zones, r.support]);
    }
    return { month: got.month, rows: rows.length };
  });
}

// One pass of the worker: every farm that takes part, each on its own, so one failing farm
// does not stop the rest. → how many farms were refreshed
export async function refreshAll({ now = new Date() } = {}) {
  await sweep();
  let done = 0;
  // A thousand at a time, until a page comes back short.
  for (let offset = 0; ; offset += BATCH) {
    const page = await farmsToRefresh(BATCH, offset);
    for (const farm of page) {
      try { if (await contribute(farm, { now })) done += 1; }
      catch (e) { console.warn(`[regional-intel] farm ${farm.farmId} failed:`, e?.message ?? e); }
    }
    if (page.length < BATCH) break;
  }
  return done;
}
