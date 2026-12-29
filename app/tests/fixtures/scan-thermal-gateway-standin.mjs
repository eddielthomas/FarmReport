// A stand-in for the AlphaGeo gateway's DRAFT satellite answers. TESTS ONLY: it refuses to
// load in production. It goes through the real adapter (scans/gateway-adapters.mjs) and the
// real checks (features/_sat/contract.mjs toRows); only the transport is made up.
//
// SCAN_ADAPTERS takes one adapter per file, so each scan has a small file of its own
// (scan-thermal-standin.mjs, scan-hyperspectral-standin.mjs). A test imports this module
// by the same path and sets what the "gateway" answers:
//   setAnswer('scan.thermal', (job) => ({ schema: 'farm.signal.v1', … }))
import { gatewayAdapter } from '../../api/v1/farm/scans/gateway-adapters.mjs';

if (process.env.NODE_ENV === 'production') throw new Error('the satellite stand-in is for tests only');

const answers = new Map();
export const calls = [];
let available = true;
export const setAnswer = (scanId, fn) => answers.set(scanId, fn);
// false: behave as the real adapter does today, with the gateway not connected.
export const setAvailable = (yes) => { available = !!yes; };
export const reset = () => { answers.clear(); calls.length = 0; available = true; };

export const standIn = (scanId) => gatewayAdapter(scanId, {
  status: () => (available ? { available: true, reason: null } : { available: false, reason: 'gateway_unconfigured' }),
  transport: async (job) => {
    calls.push({ scanId, job });
    const fn = answers.get(scanId);
    if (!fn) throw new Error('stand-in: no answer set');
    return fn(job);
  },
});
