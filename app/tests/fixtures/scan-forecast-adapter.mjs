// A stand-in forecast adapter, for tests ONLY. The API loads it when FARM_FORECAST_ADAPTER
// points here and NODE_ENV is not production (features/scan-forecast/feature.mjs).
//
// FAKE_FORECAST_FILE: a JSON file the test writes and may change between calls:
//   { "available": true, "doc": { ...a farm.forecast.v0 document... } }
// The document's zones are the labels z1, z2, … in the order the job lists the fields,
// exactly as the real adapter sends them, and it is checked by the real contract.check().
// Every call is counted in FAKE_FORECAST_FILE + '.calls', so a test can see that nothing
// was asked while a capability was off.
import { readFileSync, appendFileSync } from 'node:fs';
import { check } from '../../api/v1/farm/features/scan-forecast/contract.mjs';

const file = () => process.env.FAKE_FORECAST_FILE;
const read = () => { try { return JSON.parse(readFileSync(file(), 'utf8')); } catch { return { available: false }; } };

export default {
  id: 'scan.forecast',
  firstRunDays: 0,
  overlapDays: 0,
  available: () => read().available === true,
  async fetchIssue(job) {
    appendFileSync(`${file()}.calls`, `${job.zones.length}\n`);
    const s = read();
    if (!s.available) return { unavailable: 'not_available_yet' };
    const labels = new Map(job.zones.map((z, i) => [`z${i + 1}`, z.id]));
    const checked = check(s.doc, new Set(labels.keys()));
    if (!checked.ok) return { failed: checked.error, at: checked.at };
    return { ok: true, checked, zoneOf: (l) => labels.get(l) ?? null };
  },
  async read() { throw new Error('the stand-in is not run by the scan engine'); },
};
