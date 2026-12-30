// Stands in for crop_reader.py in tests: same input and output formats, no network.
// The file named by FAKE_READER_MODE_FILE picks the behaviour.
import { readFileSync, appendFileSync } from 'node:fs';

let text = '';
for await (const chunk of process.stdin) text += chunk;
const job = JSON.parse(text);
let mode = 'ok';
try { mode = readFileSync(process.env.FAKE_READER_MODE_FILE, 'utf8').trim(); } catch { /* default */ }

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const day = (n) => new Date(Date.now() - n * 86_400_000).toISOString();

// FAKE_READER_LOG, if set, gets one line per job: what was asked for.
if (process.env.FAKE_READER_LOG) appendFileSync(process.env.FAKE_READER_LOG, JSON.stringify({ start: job.start, end: job.end, zones: job.zones.map((z) => z.id) }) + '\n');
if (mode === 'crash') { console.error('boom'); process.exit(3); }
// 'history': a clear pass on the 15th of June and July of each year asked for, inside the dates asked.
if (mode === 'history') {
  for (const z of job.zones) {
    for (let y = Number(job.start.slice(0, 4)); y <= Number(job.end.slice(0, 4)); y++) {
      for (const d of [`${y}-06-15`, `${y}-07-15`]) {
        if (d < job.start || d > job.end) continue;
        out({ type: 'reading', zone_id: z.id, date: d, acquired_at: `${d}T16:50:00Z`, scene_id: `H${d}`,
          ndvi_mean: 0.6, ndvi_median: 0.6, ndvi_p10: 0.5, ndvi_p90: 0.7, pixels: 900, clear_fraction: 0.95 });
      }
    }
  }
}
// 'history-search-error': every zone's search fails (crop_reader.py says so with an error
// row without a date, then still says done). 'history-day-error': history, plus one pass
// that could not be read. 'history-outside': readings dated outside the dates asked.
if (mode === 'history-search-error') for (const z of job.zones) out({ type: 'error', zone_id: z.id, message: 'search failed: ReadTimeout' });
if (mode === 'history-day-error') {
  for (const z of job.zones) {
    out({ type: 'reading', zone_id: z.id, date: job.start, acquired_at: `${job.start}T16:50:00Z`, scene_id: `H${job.start}`,
      ndvi_mean: 0.6, ndvi_median: 0.6, ndvi_p10: 0.5, ndvi_p90: 0.7, pixels: 900, clear_fraction: 0.95 });
    out({ type: 'error', zone_id: z.id, date: job.end, message: 'RasterioIOError: bad file' });
  }
}
if (mode === 'history-outside') {
  for (const z of job.zones) {
    for (const d of [`${Number(job.start.slice(0, 4)) - 1}-06-15`, `${Number(job.end.slice(0, 4)) + 1}-06-15`]) {
      out({ type: 'reading', zone_id: z.id, date: d, acquired_at: `${d}T16:50:00Z`, scene_id: `O${d}`,
        ndvi_mean: 0.6, ndvi_median: 0.6, ndvi_p10: 0.5, ndvi_p90: 0.7, pixels: 900, clear_fraction: 0.95 });
    }
  }
}
if (mode === 'slow') await new Promise((r) => setTimeout(r, 2500));
for (const z of mode.startsWith('history') ? [] : job.zones) {
  for (const [n, v] of mode === 'drop' ? [[20, 0.74], [12, 0.75], [6, 0.5], [1, 0.51]] : [[31, 0.5], [10, 0.7], [6, 0.72], [1, 0.4]]) {
    out({ type: 'reading', zone_id: z.id, date: day(n).slice(0, 10), acquired_at: day(n), scene_id: `T${n}`,
      ndvi_mean: v, ndvi_median: v, ndvi_p10: v - 0.1, ndvi_p90: v + 0.1, pixels: 900, clear_fraction: 0.95 });
  }
  out({ type: 'withheld', zone_id: z.id, date: day(3).slice(0, 10), scene_id: 'T3', clear_fraction: 0.2, reason: 'not_clear' });
}
if (mode !== 'cut-short') out({ type: 'done', zones: job.zones.length });
