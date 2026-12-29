// =============================================================================
// scans/gateway-radar.mjs: the radar scans' adapters (scans/adapters.mjs plug).
// -----------------------------------------------------------------------------
//   scan.radar  "Flood and crop-loss scan": standing water and sudden change, through cloud
//   scan.lband  "Soil moisture under crops": from long-wave (L-band) radar
//
// Both read radar signals the AlphaGeo gateway has already measured, through the relay
// (gateway.mjs farmSignals: its deadline, size cap, redirect refusal and signed customer
// claim). Report.Farm processes no radar image itself (decision D1). The data shape is a
// DRAFT (features/scan-radar/contract.mjs, docs/features/scan-radar.md): to be confirmed
// with the gateway owner.
//
// While the gateway is not set up, available() says why and the engine starts nothing:
// no run, no credits, no call ("not available yet", as the relay's 503).
// read() needs the customer (ctx.tenantId) to sign the claim; it is the engine's, never
// a browser's.
//
// The stand-in used by tests is tests/fixtures/scan-radar-standin.mjs. It is loaded only
// through SCAN_ADAPTERS in a test and is never imported here.
// =============================================================================

import { CONTRACTS, measurementsFor, toRow, better } from '../features/scan-radar/contract.mjs';

const MAX_FEATURES = 5000;   // per zone and run; more is taken as a faulty answer

// The relay is imported when first needed: it pulls in the platform's request code,
// which the scan engine does not otherwise need.
const relay = () => import('../gateway.mjs');

// [west, south, east, north] of a GeoJSON Polygon or MultiPolygon, or null.
export function bboxOf(geometry) {
  let w = Infinity; let s = Infinity; let e = -Infinity; let n = -Infinity;
  const walk = (c) => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number' && typeof c[1] === 'number') {
      w = Math.min(w, c[0]); e = Math.max(e, c[0]); s = Math.min(s, c[1]); n = Math.max(n, c[1]);
      return;
    }
    for (const x of c) walk(x);
  };
  walk(geometry?.coordinates);
  if (![w, s, e, n].every(Number.isFinite) || w < -180 || e > 180 || s < -90 || n > 90) return null;
  const down = (v) => Math.floor(v * 1e6) / 1e6; const up = (v) => Math.ceil(v * 1e6) / 1e6;
  return [down(w), down(s), up(e), up(n)];
}

// Wraps onRow for one run: one reading per zone, day and measurement (contract.better).
function keepBest(onRow) {
  const kept = new Map();
  return (row) => {
    if (row.type !== 'reading') return onRow(row);
    const key = `${row.zone_id}|${row.date}|${row.values[0].measurement}`;
    const before = kept.get(key);
    if (before && !better(row, before)) return undefined;
    kept.set(key, row);
    return onRow(row);
  };
}

function gatewayAdapter({ id, firstRunDays, overlapDays }) {
  const types = measurementsFor(id).join(',');
  return {
    id, firstRunDays, overlapDays,
    contract: CONTRACTS[id],
    // true, or why nothing can be read yet.
    async available() { return (await relay()).gatewayReady(); },
    async read(job, onRow, ctx = {}) {
      const { gatewayReady, farmSignals } = await relay();
      const ready = gatewayReady();
      if (ready !== true) throw new Error(ready);
      if (!ctx.tenantId) throw new Error('no_customer');
      const pass = keepBest(onRow);
      for (const zone of job.zones) {
        const bbox = bboxOf(zone.geometry);
        if (!bbox) { await onRow({ type: 'error', zone_id: zone.id, message: 'zone_outline_unreadable' }); continue; }
        const r = await farmSignals(ctx.tenantId, {
          bbox: bbox.join(','), type: types, from: job.start, to: job.end, contract: CONTRACTS[id],
        });
        // One zone failing does not stop the rest; a run where every zone failed fails.
        if (!r.ok) { await onRow({ type: 'error', zone_id: zone.id, message: `gateway_${r.reason}` }); continue; }
        const fc = r.json;
        if (!fc || typeof fc !== 'object' || fc.schema !== 'farm.signal.v1' || !Array.isArray(fc.features) || fc.features.length > MAX_FEATURES) {
          await onRow({ type: 'error', zone_id: zone.id, message: 'gateway_answer_not_farm_signal_v1' });
          continue;
        }
        for (const f of fc.features) {
          const row = toRow(f, { scanId: id, zoneId: zone.id });
          if (row) await pass(row);
        }
      }
    },
  };
}

// Sentinel-1 repeats every 12 days per satellite; L-band missions are slower. A new zone
// gets four months of history, like the crop-health scan; late answers are looked for
// again over a fortnight. Starting points, not measured.
export const radar = gatewayAdapter({ id: 'scan.radar', firstRunDays: 120, overlapDays: 14 });
export const lband = gatewayAdapter({ id: 'scan.lband', firstRunDays: 120, overlapDays: 14 });

// For the feature's screens: can radar readings arrive at all yet? → true or a reason.
export const radarAvailability = async () => (await relay()).gatewayReady();
