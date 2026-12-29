// =============================================================================
// _sat/read.mjs: reading what the gateway-fed scans stored, for their screens and reports.
// Every query runs in the caller's tenant connection with tenant_id in it.
// =============================================================================

import { q } from '../../kit.mjs';
import { visibleOrigins } from '../_rf2/shared.mjs';
import { newestByZone } from './contract.mjs';

// platform.demo_account is not readable by the tenant role (as in thermal-iq): that one
// question goes through the pool, with the tenant id from the signed-in request only.
export const originsFor = (tenantId) => visibleOrigins({ query: (sql, p) => q(sql, p) }, tenantId);

// The newest reading of every zone and measurement of one gateway-fed scan, among the
// origins this caller may see, at or before `until`, only as far back as the plan shows.
// → Map zone_id → Map measurement → { zone_id, measurement, value, acquired_at, props }
export async function newestReadings(c, { tenantId, farmId, scan, origins, until = null }) {
  const { rows } = await c.query(
    `SELECT DISTINCT ON (zone_id, measurement) zone_id, measurement, value::float8 AS value, acquired_at, props
       FROM farm.observation
      WHERE tenant_id = $1 AND farm_id = $2 AND props->>'scan' = $3 AND zone_id IS NOT NULL AND acquired_at IS NOT NULL
        AND props->>'origin' = ANY($4::text[])
        AND ($5::timestamptz IS NULL OR acquired_at <= $5)
        AND acquired_at >= (SELECT platform.history_from($1))   -- the plan's years of history (370)
      ORDER BY zone_id, measurement, acquired_at DESC, id`, [tenantId, farmId, scan, origins, until]);
  return newestByZone(rows, origins);
}
