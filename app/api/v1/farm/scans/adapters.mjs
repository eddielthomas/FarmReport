// =============================================================================
// scans/adapters.mjs: the plug every scan fits.
// -----------------------------------------------------------------------------
// An adapter knows how to get numbers for field outlines from ONE source. It knows
// nothing about customers, plans, credits or the database; engine.mjs does all that.
// Swapping a source means swapping its adapter. The catalogue, schedule, credits and
// screens stay the same.
//
//   {
//     id:           the catalogue id it serves, e.g. 'scan.optical'
//     firstRunDays: how much history to fetch for a new zone
//     overlapDays:  how far back to look again, for images published late
//     read(job, onRow): Promise<void>
//   }
//
// job: { start, end, zones: [{ id, geometry }] }   dates are YYYY-MM-DD, geometry is
//      GeoJSON in lon/lat
// onRow receives one of:
//   { type: 'reading', zone_id, date, acquired_at, scene_id, clear_fraction, provider, collection,
//     values: [{ measurement, value, unit, detail }] }
//   { type: 'withheld', zone_id, date, reason }      nothing reliable to report
//   { type: 'error', zone_id, date?, message }       one image failed; the rest go on
//
// read() must reject if it could not finish. A run that ends early is never reported
// as complete.
// =============================================================================

import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RUN_LIMIT_MS = 45 * 60_000;
const EXIT_GRACE_MS = 5_000;   // a reader that has said it is done has no reason to stay

// Reader programs running now. stopReaders() ends them when the API stops (scans/engine.mjs).
const children = new Set();
export function stopReaders() {
  for (const child of children) child.kill();
  return children.size;
}

// What a reader is given of the server's environment: only what Python, the map
// libraries and the readers themselves read, never the server's secrets (database
// password, signing keys, payment, email and assistant keys). Notes: docs/core/join-data.md.
const READER_NAMES = new Set([
  // finding and running Python and its packages
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'LD_LIBRARY_PATH',
  'PYTHONPATH', 'PYTHONHOME', 'VIRTUAL_ENV', 'PYTHONDONTWRITEBYTECODE', 'PYTHONIOENCODING', 'PYTHONUTF8',
  // reaching the public image and elevation stores (certificates, a proxy)
  'CURL_CA_BUNDLE', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'REQUESTS_CA_BUNDLE', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
  // the readers' own settings
  'CROP_READER_THREADS', 'ELEVATION_TILES',
]);
const READER_PREFIXES = ['GDAL_', 'CPL_'];   // the map library's own settings
// The test stand-ins' settings (tests/fixtures/*reader*.mjs). File paths, never secrets;
// still not passed where NODE_ENV is production (the image sets it).
const TEST_READER = /^(FAKE_READER_|FAKE_LAND_|LIFECYCLE_READER_)/;
export function readerEnv(env = process.env) {
  const testing = env.NODE_ENV !== 'production';
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    const name = k.toUpperCase();   // Windows spells some of these Path, SystemRoot
    if (READER_NAMES.has(name) || READER_PREFIXES.some((p) => name.startsWith(p))
      || (testing && TEST_READER.test(k))) out[k] = v;
  }
  return out;
}

// Runs a reader script that takes the job on stdin and prints one JSON row per line,
// ending with {"type":"done"}.
export function runReader(command, args, job, onRow) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: readerEnv() });
    children.add(child);
    let errText = ''; let finished = false; let lingering = null; let letGo = false; let work = Promise.resolve(); let failure = null;
    const timer = setTimeout(() => { failure = new Error('reader_timed_out'); child.kill(); }, RUN_LIMIT_MS);
    child.on('error', (e) => { failure ??= e; });
    child.stdin.on('error', () => { /* the exit code reports it */ });
    child.stderr.on('data', (d) => { errText = (errText + d).slice(-2000); });
    const lines = createInterface({ input: child.stdout });
    const drained = new Promise((r) => { lines.on('close', r); });
    lines.on('line', (line) => {
      let row; try { row = JSON.parse(line); } catch { return; }
      if (row.type === 'done') { finished = true; lingering = setTimeout(() => { letGo = true; child.kill(); }, EXIT_GRACE_MS); return; }
      work = work.then(() => (failure ? null : onRow(row))).catch((e) => { failure ??= e; child.kill(); });
    });
    child.on('close', async (code) => {
      children.delete(child);
      clearTimeout(timer); clearTimeout(lingering);
      await drained;
      await work;
      if (failure) return reject(failure);
      // Exit 0 without "done" means the output was cut short: not a complete run.
      if (!finished || (code !== 0 && !letGo)) return reject(new Error(`reader_failed (${code}): ${errText.trim().split('\n').at(-1) ?? ''}`));
      resolve();
    });
    child.stdin.end(JSON.stringify(job));
  });
}

const optical = {
  id: 'scan.optical',
  firstRunDays: 120,
  overlapDays: 10,
  read(job, onRow) {
    const script = process.env.CROP_READER_SCRIPT
      ?? fileURLToPath(new URL('../../../../services/crop-reader/crop_reader.py', import.meta.url));
    return runReader(process.env.PYTHON_BIN ?? 'python', [script], job, (r) => onRow(r.type !== 'reading' ? r : {
      type: 'reading', zone_id: r.zone_id, date: r.date, acquired_at: r.acquired_at, scene_id: r.scene_id,
      clear_fraction: r.clear_fraction, provider: 'Copernicus', collection: 'sentinel-2-l2a',
      values: [{ measurement: 'ndvi', value: r.ndvi_mean, unit: 'index',
        detail: { median: r.ndvi_median, p10: r.ndvi_p10, p90: r.ndvi_p90, pixels: r.pixels } }],
    }));
  },
};

const adapters = new Map([[optical.id, optical]]);

// Extra adapters from outside this repo (or from a test): a comma-separated list of
// module files, each with an adapter as its default export.
for (const file of (process.env.SCAN_ADAPTERS ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const { default: a } = await import(pathToFileURL(file).href);
  if (!a?.id || typeof a.read !== 'function') throw new Error(`not a scan adapter: ${file}`);
  adapters.set(a.id, a);
}

export const adapterFor = (id) => adapters.get(id) ?? null;
export const adapterIds = () => [...adapters.keys()];
