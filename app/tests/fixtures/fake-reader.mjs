// Stands in for crop_reader.py in tests: same input and output formats, no network.
// The file named by FAKE_READER_MODE_FILE picks the behaviour.
import { readFileSync } from 'node:fs';

let text = '';
for await (const chunk of process.stdin) text += chunk;
const job = JSON.parse(text);
let mode = 'ok';
try { mode = readFileSync(process.env.FAKE_READER_MODE_FILE, 'utf8').trim(); } catch { /* default */ }

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

if (mode === 'crash') { console.error('boom'); process.exit(3); }
if (mode === 'slow') await new Promise((r) => setTimeout(r, 2500));
for (const z of job.zones) {
  for (const [n, v] of mode === 'drop' ? [[20, 0.74], [12, 0.75], [6, 0.5], [1, 0.51]] : [[31, 0.5], [10, 0.7], [6, 0.72], [1, 0.4]]) {
    out({ type: 'reading', zone_id: z.id, date: day(n).slice(0, 10), acquired_at: day(n), scene_id: `T${n}`,
      ndvi_mean: v, ndvi_median: v, ndvi_p10: v - 0.1, ndvi_p90: v + 0.1, pixels: 900, clear_fraction: 0.95 });
  }
  out({ type: 'withheld', zone_id: z.id, date: day(3).slice(0, 10), scene_id: 'T3', clear_fraction: 0.2, reason: 'not_clear' });
}
if (mode !== 'cut-short') out({ type: 'done', zones: job.zones.length });
