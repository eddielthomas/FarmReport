// The rules of the FEMA USA Structures loader (scripts/data/load-fema-structures.mjs), with
// no database, no network and no files, so they are unit tested on their own
// (tests/unit/fema-structures-loader.test.mjs). Notes: docs/features/structures.md.
import { farmDbConfig } from '../lib/safety.mjs';

export const BUCKET = 'https://fema-femadata.s3.amazonaws.com';
export const PREFIX = 'Partners/ORNL/USA_Structures/';

// USPS code → the folder name FEMA uses in its bucket (listed 2026-12-28: 50 states, DC and
// five territories).
export const STATES = Object.freeze({
  AL: 'Alabama', AK: 'Alaska', AZ: 'Arizona', AR: 'Arkansas', CA: 'California', CO: 'Colorado', CT: 'Connecticut',
  DE: 'Delaware', DC: 'District of Columbia', FL: 'Florida', GA: 'Georgia', HI: 'Hawaii', ID: 'Idaho', IL: 'Illinois',
  IN: 'Indiana', IA: 'Iowa', KS: 'Kansas', KY: 'Kentucky', LA: 'Louisiana', ME: 'Maine', MD: 'Maryland',
  MA: 'Massachusetts', MI: 'Michigan', MN: 'Minnesota', MS: 'Mississippi', MO: 'Missouri', MT: 'Montana',
  NE: 'Nebraska', NV: 'Nevada', NH: 'New Hampshire', NJ: 'New Jersey', NM: 'New Mexico', NY: 'New York',
  NC: 'North Carolina', ND: 'North Dakota', OH: 'Ohio', OK: 'Oklahoma', OR: 'Oregon', PA: 'Pennsylvania',
  RI: 'Rhode Island', SC: 'South Carolina', SD: 'South Dakota', TN: 'Tennessee', TX: 'Texas', UT: 'Utah',
  VT: 'Vermont', VA: 'Virginia', WA: 'Washington', WV: 'West Virginia', WI: 'Wisconsin', WY: 'Wyoming',
  AS: 'American Samoa', GU: 'Guam', MP: 'Northern Mariana Islands', PR: 'Puerto Rico', VI: 'Virgin Islands',
});

// The fields kept, as FEMA names them. Everything else in the file (addresses, heights, ids,
// image names) is left out.
export const FIELDS = ['OCC_CLS', 'PRIM_OCC', 'SQFEET', 'IMAGE_DATE', 'LATITUDE', 'LONGITUDE'];
export const DIRECT = /\.(geojson|json|geojsonl|geojsons|geojsonseq|ndjson|jsonl)$/i;   // read without GDAL
export const NEEDS_GDAL = /\.(zip|gdb|gpkg|fgb|shp)$/i;

export const USAGE = `usage:
  node scripts/data/load-fema-structures.mjs --state IA --file <path> [--state NE --file <path> ...]
  node scripts/data/load-fema-structures.mjs --state IA [--state NE ...] --download [--yes] [--dir <folder>]
options:
  --file <path>     FEMA's zip or .gdb (needs ogr2ogr), or a GeoJSON / GeoJSONSeq file converted from it.
                    One --file per --state, in the same order.
  --download        list FEMA's bucket and pick each state's newest file; prints name and size.
                    Downloads only with --yes. Files go to --dir (default: the system temp folder).
  --edition <date>  the file's edition (YYYY-MM-DD), when its name does not say (one state only)
  --layer <name>    the layer in the geodatabase, when it has more than one
  --source-name <n> the FEMA zip the file came from, when --file is a conversion of it (one state only),
                    e.g. Deliverable20250606VA.zip; also gives the edition and FEMA's address
  --source-url <u>  FEMA's address of that zip (one state only); worked out from the name when not given
  --allow-older     load an edition older than the one already loaded
  --allow-dev-db    allow the development database "farm" on this computer
  --dry-run         read and check the file(s), write nothing (no database needed)
The database comes from PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE (scripts/lib/safety.mjs).`;

const refuse = (m) => { throw new Error(`refusing: ${m}`); };
// A calendar day that exists, from `from` to 2100 → 'YYYY-MM-DD', or null.
const realDay = (y, m, d, from = 2015) => {
  const x = new Date(Date.UTC(y, m - 1, d));
  return x.getUTCFullYear() === y && x.getUTCMonth() === m - 1 && x.getUTCDate() === d && y >= from && y <= 2100
    ? x.toISOString().slice(0, 10) : null;
};

// The command line → what to do. Throws `refusing: …` for anything unclear.
export function loaderArgs(argv) {
  const out = { states: [], files: [], download: false, yes: false, dir: null, edition: null, layer: null, sourceName: null, sourceUrl: null, allowOlder: false, allowDevDb: false, dryRun: false, help: false };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) refuse(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--state': { const v = value(i, a).trim().toUpperCase(); if (!Object.hasOwn(STATES, v)) refuse(`"${v}" is not a state or territory FEMA publishes (use the two-letter code, e.g. IA)`); if (out.states.includes(v)) refuse(`${v} is named twice`); out.states.push(v); i++; break; }
      case '--file': out.files.push(value(i, a)); i++; break;
      case '--dir': out.dir = value(i, a); i++; break;
      case '--edition': { const v = value(i, a); const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v); out.edition = m && realDay(+m[1], +m[2], +m[3]); if (!out.edition) refuse(`--edition "${v}" is not a date like 2026-09-13`); i++; break; }
      case '--layer': out.layer = value(i, a); i++; break;
      case '--source-name': { const v = value(i, a).trim(); if (/[\\/]/.test(v) || !/\.zip$/i.test(v)) refuse(`--source-name "${v}" should be the zip's name only, e.g. IA_Structures_20260913.zip`); out.sourceName = v; i++; break; }
      case '--source-url': { const v = value(i, a).trim(); let u = null; try { u = new URL(v); } catch { /* refused below */ } if (u?.protocol !== 'https:') refuse(`--source-url "${v}" is not an https address`); out.sourceUrl = u.href; i++; break; }
      case '--download': out.download = true; break;
      case '--yes': out.yes = true; break;
      case '--allow-older': out.allowOlder = true; break;
      case '--allow-dev-db': out.allowDevDb = true; break;
      case '--dry-run': out.dryRun = true; break;
      case '--help': case '-h': out.help = true; break;
      default: refuse(`unknown argument "${a}"`);
    }
  }
  if (out.help) return out;
  if (!out.states.length) refuse('name at least one --state');
  if (out.download && out.files.length) refuse('use --file or --download, not both');
  if (!out.download && out.files.length !== out.states.length) refuse(`give one --file for each --state (${out.states.length} state(s), ${out.files.length} file(s))`);
  if (out.yes && !out.download) refuse('--yes only goes with --download');
  if (out.edition && out.states.length !== 1) refuse('--edition goes with one state only');
  if (out.layer && out.states.length !== 1) refuse('--layer goes with one state only');
  if ((out.sourceName || out.sourceUrl) && out.download) refuse('--source-name and --source-url go with --file; --download knows its source');
  if ((out.sourceName || out.sourceUrl) && out.states.length !== 1) refuse('--source-name and --source-url go with one state only');
  return out;
}

// Where the loader may write. The same rules as every script (a Report.Farm database, never
// port 5434, this computer unless FARM_SCRIPT_ALLOW_REMOTE_DB=1), and the development database
// "farm" on this computer only with --allow-dev-db. On the production server the database is
// also called "farm", but it is not on this computer, so FARM_SCRIPT_ALLOW_REMOTE_DB=1 is what
// lets the loader reach it there.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
export function loaderTarget(env, { allowDevDb = false } = {}) {
  const cfg = farmDbConfig(env);
  if (cfg.database === 'farm' && LOOPBACK.has(String(cfg.host).toLowerCase()) && !allowDevDb) {
    refuse('"farm" here is the development database. Load into farm_demo_test (PGDATABASE=farm_demo_test), or pass --allow-dev-db to load into "farm" on purpose.');
  }
  return cfg;
}

// A FEMA file name → its edition date, or null when the name does not say.
//   IA_Structures_20260913.zip → 2026-09-13; Deliverable20250606IA.zip → 2025-06-06.
//   Deliverable202496AL.zip (six digits) is not read: 2024-09-06 or 2024-04-96 cannot be told.
export function editionFromName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const m = /(?:^|_)Structures_(\d{4})(\d{2})(\d{2})(?:\D|$)/i.exec(base) ?? /^Deliverable(\d{4})(\d{2})(\d{2})[A-Z]{2}/i.exec(base);
  return m ? realDay(+m[1], +m[2], +m[3]) : null;
}
// The state a FEMA file name is for, or null: IA_Structures_… → IA; Deliverable20250606IA… → IA.
export function stateFromName(name) {
  const base = String(name ?? '').split(/[\\/]/).pop();
  const m = /^([A-Z]{2})_Structures_/i.exec(base) ?? /^Deliverable\d+([A-Z]{2})(?:v\d+)?(?:_OCC)?\./i.exec(base);
  const st = m?.[1]?.toUpperCase();
  return st && Object.hasOwn(STATES, st) ? st : null;
}

// S3's ListObjectsV2 XML → [{ key, size, modified }], and whether more pages follow.
export function parseListing(xml) {
  const items = [];
  for (const [, c] of String(xml).matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(c)?.[1];
    const size = Number(/<Size>(\d+)<\/Size>/.exec(c)?.[1]);
    const modified = /<LastModified>([^<]+)<\/LastModified>/.exec(c)?.[1] ?? null;
    if (key && Number.isFinite(size)) items.push({ key: key.replace(/&amp;/g, '&'), size, modified });
  }
  const truncated = /<IsTruncated>true<\/IsTruncated>/.test(String(xml));
  const next = /<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(String(xml))?.[1] ?? null;
  return { items, truncated, next };
}

// A state's newest zip in the listing → { key, name, size, edition, url }, or null. Newest by
// the edition in its name; a name that does not say loses to one that does.
export function newestFor(items, state) {
  const folder = `${PREFIX}${STATES[state]}/`;
  const files = items
    .filter((it) => it.key.startsWith(folder) && /\.zip$/i.test(it.key) && !it.key.slice(folder.length).includes('/'))
    .map((it) => ({ ...it, name: it.key.slice(folder.length), edition: editionFromName(it.key) }))
    .filter((it) => stateFromName(it.name) === state);
  if (!files.length) return null;
  files.sort((a, b) => String(b.edition ?? '').localeCompare(String(a.edition ?? '')) || String(b.modified ?? '').localeCompare(String(a.modified ?? '')));
  const f = files[0];
  return { key: f.key, name: f.name, size: f.size, edition: f.edition, url: bucketUrl(f.key) };
}

// A key in FEMA's bucket → its address, each part escaped ("New York" → New%20York).
export const bucketUrl = (key) => `${BUCKET}/${String(key).split('/').map(encodeURIComponent).join('/')}`;
// Where FEMA keeps a state's zip of this name: …/USA_Structures/<State>/<name>.
export const sourceUrlFor = (state, name) => bucketUrl(`${PREFIX}${STATES[state]}/${name}`);
const lastPart = (s) => String(s ?? '').split(/[\\/]/).pop();

// What the edition row records about where a state's buildings came from → { name, url }.
// The name is --source-name, else the last part of --source-url, else the file's own name.
// The address is --source-url, else worked out when the name is one of FEMA's zips for this
// state, else null (a file of our own making has no FEMA address). Throws `refusing: …` when
// the name and the address disagree, or the name is another state's.
export function sourceOf({ state, file, sourceName = null, sourceUrl = null }) {
  let fromUrl = null;
  if (sourceUrl) {
    try { fromUrl = decodeURIComponent(lastPart(new URL(sourceUrl).pathname)); } catch { refuse(`--source-url "${sourceUrl}" is not an address`); }
  }
  if (sourceName && fromUrl && sourceName !== fromUrl) refuse(`--source-name ${sourceName} and --source-url (${fromUrl}) name different files`);
  const given = sourceName ?? fromUrl;
  const name = given ?? lastPart(file);
  if (given) {
    const st = stateFromName(given);
    if (st && st !== state) refuse(`${given} is ${st}'s file, not ${state}'s`);
  }
  const fema = /\.zip$/i.test(name) && stateFromName(name) === state;
  return { name, url: sourceUrl ?? (fema ? sourceUrlFor(state, name) : null) };
}

export const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

// The loader's size line. A partitioned table has no storage of its own
// (pg_total_relation_size of platform.fema_structure is 0), so sizes are the state's
// partition and the sum of all partitions. `before` is null when the state was not loaded.
const bytes = (n) => (n < 1e6 ? `${Math.round(n / 1e3)} kB` : mb(n));
export function sizeLine(state, { before, after, total }) {
  const growth = before === null || before === undefined ? `new, ${bytes(after)}` : `${bytes(after)}, was ${bytes(before)} (${after >= before ? '+' : '-'}${bytes(Math.abs(after - before))})`;
  return `${state}: size ${growth}; all states ${bytes(total)}`;
}

// --- one feature → one row ------------------------------------------------------------
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const num = (v) => (isNum(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
// FEMA's IMAGE_DATE as GDAL writes it ("2025-07-14T00:00:00", "2025/07/14", or milliseconds,
// as the map service sent it) → 'YYYY-MM-DD' from 1990 on (as rules.mjs believes), or null.
export function imageDay(v) {
  if (isNum(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : realDay(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 1990);
  }
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})[-/](\d{2})[-/](\d{2})(?:[T ]|$)/.exec(v.trim());
  return m ? realDay(+m[1], +m[2], +m[3], 1990) : null;
}

const position = (p) => Array.isArray(p) && p.length >= 2 && isNum(p[0]) && isNum(p[1]) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
const ring = (r) => Array.isArray(r) && r.length >= 4 && r.every(position);
const polygon = (rs) => Array.isArray(rs) && rs.length > 0 && rs.every(ring);
export function footprint(g) {
  if (!g || typeof g !== 'object') return null;
  if (g.type === 'Polygon' && polygon(g.coordinates)) return g;
  if (g.type === 'MultiPolygon' && Array.isArray(g.coordinates) && g.coordinates.length && g.coordinates.every(polygon)) return g;
  return null;
}

// A property by FEMA's name, whatever case GDAL or a conversion gave it.
function pick(props, name) {
  if (Object.hasOwn(props, name)) return { has: true, v: props[name] };
  const k = Object.keys(props).find((x) => x.toUpperCase() === name);
  return k === undefined ? { has: false, v: null } : { has: true, v: props[k] };
}

// A GeoJSON feature → the row kept, or null when it has no footprint we can store.
// `middle` is false when the file has no LATITUDE/LONGITUDE at all: the loader then takes the
// footprint's own middle in PostGIS. A building whose fields are there but empty keeps no
// middle, and the page counts it as unplaced, as before.
export function featureRow(f) {
  if (!f || typeof f !== 'object' || f.type !== 'Feature') return null;
  const geometry = footprint(f.geometry);
  if (!geometry) return null;
  const p = f.properties && typeof f.properties === 'object' ? f.properties : {};
  const lat = pick(p, 'LATITUDE'); const lon = pick(p, 'LONGITUDE');
  const latitude = num(lat.v); const longitude = num(lon.v);
  const placed = latitude !== null && longitude !== null && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
  const sq = num(pick(p, 'SQFEET').v);
  return {
    occ_cls: text(pick(p, 'OCC_CLS').v, 40),
    prim_occ: text(pick(p, 'PRIM_OCC').v, 60),
    sqfeet: sq !== null && sq > 0 ? sq : null,
    image_date: imageDay(pick(p, 'IMAGE_DATE').v),
    latitude: placed ? latitude : null,
    longitude: placed ? longitude : null,
    middle: lat.has && lon.has,
    geometry,
  };
}

// What a file must look like before anything is loaded: its first feature carries FEMA's
// fields. → null when fine, or what is missing.
export function missingFields(f) {
  const p = f?.properties && typeof f.properties === 'object' ? f.properties : {};
  const upper = new Set(Object.keys(p).map((k) => k.toUpperCase()));
  const missing = ['OCC_CLS', 'PRIM_OCC', 'SQFEET'].filter((k) => !upper.has(k));
  return missing.length ? missing : null;
}

// One line of a GeoJSON or GeoJSONSeq file → a feature, null for a line that is only part of
// a FeatureCollection's frame (as ogr2ogr writes it, one feature a line), or throws.
export function lineFeature(line, n) {
  let s = line.replace(/^\u001e/, '').trim();
  if (!s || s === '{' || s === '}' || s === ']' || s === '[' || s === '},' || /^"features"\s*:\s*\[$/.test(s)) return null;
  if (s.startsWith('"')) {   // a member of the collection: "type", "name", "crs", ...
    if (/^"crs"\s*:/.test(s) && !/CRS84|EPSG::?4326/i.test(s)) refuse(`line ${n}: the file is not in longitude/latitude (WGS 84). Convert it with ogr2ogr -t_srs EPSG:4326.`);
    return null;
  }
  if (s.endsWith(',')) s = s.slice(0, -1);
  let f;
  try { f = JSON.parse(s); } catch { refuse(`line ${n} is not a GeoJSON feature`); }
  if (f?.type === 'FeatureCollection') refuse(`line ${n} holds a whole collection: give one feature a line (ogr2ogr -f GeoJSONSeq), or a smaller file`);
  if (f?.type !== 'Feature') refuse(`line ${n} is not a GeoJSON feature`);
  return f;
}

// The ogr2ogr command that turns FEMA's file into GeoJSONSeq on standard output.
export function ogrArgs(file, layer = null) {
  const src = /\.zip$/i.test(file) ? `/vsizip/${file.replace(/\\/g, '/')}` : file;
  return ['-f', 'GeoJSONSeq', '/vsistdout/', src, ...(layer ? [layer] : []), '-t_srs', 'EPSG:4326', '-dim', 'XY', '-select', FIELDS.join(','), '-lco', 'RS=NO'];
}

// The table names for one state's partition and its load table.
export const partitionOf = (state) => {
  if (!Object.hasOwn(STATES, state)) refuse(`"${state}" is not a state`);
  return { part: `fema_structure_${state.toLowerCase()}`, load: `fema_structure_${state.toLowerCase()}_load` };
};

// --- the yearly refresh (scripts/data/fema-refresh.mjs) ----------------------------------
export const REFRESH_USAGE = `usage:
  node scripts/data/fema-refresh.mjs [--state IA ...]            plan: each state's loaded edition against FEMA's newest file
  node scripts/data/fema-refresh.mjs --state IA --download       also print the commands that would refresh it
  node scripts/data/fema-refresh.mjs --state IA --download --yes --dir <folder>
                                                                 run them: download, convert, load, delete the .geojsonl
options:
  --state <XX>      a state to check (repeat). Default: every state in platform.fema_structure_edition.
  --download        print the download, convert and load commands for states with a newer or no edition
  --yes             with --download, run them for the named states (needs --state and --dir)
  --dir <folder>    where the zips and the converted files go (the zips are kept, the .geojsonl deleted)
  --python <exe>    the Python that has pyogrio (default: "python")
  --no-db           plan without reading the loaded editions (needs --state)
  --allow-dev-db    read (and with --yes load) the development database "farm" on this computer
Without --download --yes it reads the bucket listing and sends HEAD requests only; it never downloads a zip.`;

export function refreshArgs(argv) {
  const out = { states: [], download: false, yes: false, dir: null, python: null, noDb: false, allowDevDb: false, help: false };
  const value = (i, name) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) refuse(`${name} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--state': { const v = value(i, a).trim().toUpperCase(); if (!Object.hasOwn(STATES, v)) refuse(`"${v}" is not a state or territory FEMA publishes`); if (!out.states.includes(v)) out.states.push(v); i++; break; }
      case '--dir': out.dir = value(i, a); i++; break;
      case '--python': out.python = value(i, a); i++; break;
      case '--download': out.download = true; break;
      case '--yes': out.yes = true; break;
      case '--no-db': out.noDb = true; break;
      case '--allow-dev-db': out.allowDevDb = true; break;
      case '--help': case '-h': out.help = true; break;
      default: refuse(`unknown argument "${a}"`);
    }
  }
  if (out.help) return out;
  if (out.yes && !out.download) refuse('--yes only goes with --download');
  if (out.yes && !out.states.length) refuse('--download --yes runs only for states named with --state');
  if (out.yes && !out.dir) refuse('--download --yes needs --dir for the zips and converted files');
  if (out.yes && out.noDb) refuse('--download --yes loads into the database, so not with --no-db');
  if (out.noDb && !out.states.length) refuse('--no-db needs --state: without the database there is no list of loaded states');
  return out;
}

// Each state → what a refresh would do.
//   loaded: { XX: { edition, file_name, source_url } } from platform.fema_structure_edition
//   items:  the bucket listing (parseListing); heads: { url: { ok, status, size, modified } }
// → [{ state, current, currentFile, newest, edition, size, url, action, note }]; action is
// 'newer', 'not loaded', 'up to date', 'not in bucket' or 'unreachable'.
export function refreshPlan({ states, loaded = {}, items = [], heads = {} }) {
  return states.map((state) => {
    const had = loaded[state] ?? null;
    const f = newestFor(items, state);
    const head = f ? heads[f.url] : null;
    const row = {
      state, current: had?.edition ?? null, currentFile: had ? lastPart(had.source_url ? decodeURIComponent(had.source_url) : had.file_name) : null,
      newest: f?.name ?? null, edition: f?.edition ?? null, size: head?.size ?? f?.size ?? null, url: f?.url ?? null, action: null, note: null,
    };
    if (!f) row.action = 'not in bucket';
    else if (head && !head.ok) { row.action = 'unreachable'; row.note = `HEAD answered ${head.status}`; }
    else if (!had) row.action = 'not loaded';
    else if (!f.edition) { row.action = 'up to date'; row.note = 'the newest name does not say its edition: check by hand'; }
    else row.action = f.edition > had.edition ? 'newer' : 'up to date';
    if (head?.ok && Number.isFinite(head.size) && head.size !== f.size) row.note = `HEAD says ${head.size} bytes, the listing ${f.size}`;
    return row;
  });
}

// The plan as a table for the terminal.
export function planTable(rows) {
  const cols = [['STATE', (r) => r.state], ['LOADED', (r) => r.current ?? '-'], ['LOADED FROM', (r) => r.currentFile ?? '-'],
    ['NEWEST AT FEMA', (r) => r.newest ?? '-'], ['EDITION', (r) => r.edition ?? '?'], ['SIZE', (r) => (r.size === null ? '-' : mb(r.size))],
    ['WHAT', (r) => r.action + (r.note ? ` (${r.note})` : '')]];
  const cells = [cols.map(([h]) => h), ...rows.map((r) => cols.map(([, f]) => String(f(r))))];
  const w = cols.map((_, i) => Math.max(...cells.map((c) => c[i].length)));
  return cells.map((c) => c.map((x, i) => (i === c.length - 1 ? x : x.padEnd(w[i]))).join('  ')).join('\n');
}

// Whether a planned state needs a refresh.
export const wantsRefresh = (row) => row.action === 'newer' || row.action === 'not loaded';

// The commands that refresh one state, as argument lists, run from app/:
// download → convert → load → delete the converted file. The zip is kept.
export function refreshSteps(row, { dir, python = 'python' }) {
  if (!row.url || !row.newest) refuse(`${row.state}: no FEMA file to refresh from`);
  const join = (a, b) => `${String(a).replace(/[\\/]+$/, '')}/${b}`;
  const zip = join(dir, row.newest);
  const out = join(dir, row.newest.replace(/\.zip$/i, '.geojsonl'));
  const load = ['node', 'scripts/data/load-fema-structures.mjs', '--state', row.state, '--file', out, '--source-name', row.newest, '--source-url', row.url];
  if (!editionFromName(row.newest)) load.push('--edition', 'YYYY-MM-DD');
  return [
    { what: 'download', cmd: ['curl', '-sS', '-f', '-A', 'ReportFarm', '-o', zip, row.url], zip, size: row.size },
    { what: 'convert', cmd: [python, '-E', '-P', 'scripts/data/fema-convert.py', zip, out] },
    { what: 'load', cmd: load },
    { what: 'delete', cmd: ['rm', '-f', out], file: out },
  ];
}
const shq = (s) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);
export const shellLine = (cmd) => cmd.map(shq).join(' ');
