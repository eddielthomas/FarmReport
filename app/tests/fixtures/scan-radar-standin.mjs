// A stand-in for the radar scans, for tests ONLY. Never registered by the app: it is
// loaded through SCAN_ADAPTERS by a test, and it refuses to load where NODE_ENV is
// production. It asks no gateway. Each zone gets the made-up farm.signal.v1 features in
// the JSON file named by FAKE_RADAR_FEATURES (default: one T1 water reading yesterday),
// and they go through the same door as the real gateway's (contract.toRow), so every
// honesty rule applies to them too.
import { readFileSync } from 'node:fs';
import { toRow, CONTRACTS } from '../../api/v1/farm/features/scan-radar/contract.mjs';

if (process.env.NODE_ENV === 'production') throw new Error('scan-radar stand-in: tests only, never in production');

const id = process.env.FAKE_RADAR_SCAN === 'scan.lband' ? 'scan.lband' : 'scan.radar';
const yesterday = () => new Date(Date.now() - 86_400_000).toISOString();
const fallback = () => [{
  type: 'Feature', geometry: null,
  properties: {
    measurement: 'radar.water_fraction', value: 0.2, acquiredAt: yesterday(), sceneId: 'STANDIN', tier: 'T1',
    radar: { contract: CONTRACTS['scan.radar'], origin: 'observed', unit: 'fraction', sigma: 0.03, mission: 'Stand-in', pass: 'ascending', coverage: 1 },
  },
}];

export default {
  id,
  standIn: true,
  firstRunDays: 5,
  overlapDays: 1,
  async available() { return true; },
  async read(job, onRow) {
    const file = process.env.FAKE_RADAR_FEATURES;
    const features = file ? JSON.parse(readFileSync(file, 'utf8')) : fallback();
    for (const z of job.zones) {
      for (const f of features) {
        const row = toRow(f, { scanId: id, zoneId: z.id });
        if (row) await onRow(row);
      }
    }
  },
};
