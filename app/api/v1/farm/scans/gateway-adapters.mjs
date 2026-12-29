// =============================================================================
// scans/gateway-adapters.mjs: the gateway-fed satellite scans, scan.thermal and
// scan.hyperspectral, in the shape every adapter has (adapters.mjs).
// -----------------------------------------------------------------------------
// The numbers come from AlphaGeo through the gateway (decision D1: this app processes no
// image). The gateway does not serve them yet, and the answer's shape is a DRAFT
// (features/_sat/contract.mjs, docs/features/scan-thermal.md). So:
//   - available() says "not available yet" until the gateway address, its token AND the
//     confirmed contract version (ALPHAGEO_SAT_CONTRACTS) are all set. The engine then
//     starts no run, makes no scan row and holds no credits.
//   - the default transport never calls anything: there is no confirmed endpoint to call.
//     When the gateway owner confirms one, the transport is the only thing to write.
//   - tests plug in a stand-in transport (tests/fixtures/sat-gateway-standin.mjs), which
//     goes through exactly the same checks (toRows) as a real answer would.
// =============================================================================

import { PRODUCTS, gatewayStatus, toRows } from '../features/_sat/contract.mjs';

// The transport asks the gateway for one job and resolves to its JSON answer.
// None is written yet: the endpoint is part of the draft and not confirmed.
async function noTransport() {
  throw new Error('not_available_yet: the gateway endpoint for this scan is not confirmed');
}

export function gatewayAdapter(id, { transport = noTransport, status = () => gatewayStatus(id) } = {}) {
  const spec = PRODUCTS[id];
  if (!spec) throw new Error(`no draft contract for ${id}`);
  return {
    id,
    // Thermal passes are every 8 to 16 days (Landsat); hyperspectral ones are rarer.
    firstRunDays: id === 'scan.thermal' ? 120 : 365,
    overlapDays: id === 'scan.thermal' ? 16 : 30,
    available: () => {
      const s = status();
      return s.available ? { ok: true } : { ok: false, reason: s.reason };
    },
    async read(job, onRow) {
      const s = status();
      if (!s.available) throw new Error(`not_available_yet: ${s.reason}`);
      const answer = await transport({ product: spec.product, contract: spec.contract, ...job });
      for (const row of toRows(answer, job, id)) await onRow(row);
    },
  };
}

export const thermalAdapter = gatewayAdapter('scan.thermal');
export const hyperspectralAdapter = gatewayAdapter('scan.hyperspectral');
