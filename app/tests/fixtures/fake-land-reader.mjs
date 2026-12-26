// Stands in for land_reader.py: same input and output, no network.
import { readFileSync } from 'node:fs';

let text = '';
for await (const c of process.stdin) text += c;
let mode = 'ok';
try { mode = readFileSync(process.env.FAKE_LAND_MODE_FILE, 'utf8').trim(); } catch { /* default */ }
for (const z of JSON.parse(text).zones) {
  console.log(JSON.stringify(mode === 'fail' ? { type: 'error', zone_id: z.id, message: 'boom' }
    : mode === 'nomap' ? { type: 'withheld', zone_id: z.id, reason: 'no_map' }
    : { type: 'terrain', zone_id: z.id, low_m: 300, high_m: 310, slope_mean_pct: 3.1, slope_shares: [0.4, 0.4, 0.2, 0, 0], pixels: 900 }));
}
console.log(JSON.stringify({ type: 'done' }));
