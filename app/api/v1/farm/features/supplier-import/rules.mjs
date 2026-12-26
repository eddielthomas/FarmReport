// =============================================================================
// supplier-import/rules.mjs: reading the file and deciding, row by row.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, nothing imported. feature.mjs adds what only the
// database can tell (is the outline a valid shape, how big is it, does it fit the plan).
//
//   readFile(text)         the file → rows, or why the whole file cannot be read
//   plan(rows, existing)   what each row is against the account and the other rows
//   toCreate(planned)      the suppliers, regions and farms the good rows need
//   report(file, planned)  what the caller is told
//
// Everything from the file is text to be stored and shown. Nothing here builds SQL,
// and names are only ever compared, never used as keys of an object.
// =============================================================================

export const LIMITS = {
  bytes: 2 * 1024 * 1024,   // the file
  rows: 500,
  name: 200,                // a farm, supplier or region name; the single-farm form allows the same
  crop: 120, crops: 20,
  acres: 10_000_000,        // a sanity limit: larger than any farm, so a typing slip or a box drawn round half the globe is caught
  corners: 5_000,           // in one outline; a field drawn by hand or traced from a map has hundreds
  fileCorners: 100_000,     // in the whole file; 2 MB of coordinates holds about this many anyway
  ignoredShown: 20,
};

// What a column may be called, in a CSV header or as a GeoJSON property. Compared
// without capitals, and with _ and - read as spaces.
const FIELDS = {
  supplier: ['supplier', 'supplier name'],
  farm: ['farm name', 'farm', 'name'],
  crops: ['crops', 'crop'],
  acres: ['acres'],
  region: ['sourcing region', 'region'],
};
// A generic column that gives way to a specific one: GIS files often carry a "Name"
// beside "farm name". Alone, it is the farm's name.
const WEAK = new Set(['name']);
const LABEL = { supplier: 'supplier', farm: 'farm name', crops: 'crops', acres: 'acres', region: 'region' };
const ALIASES = new Map(Object.entries(FIELDS).flatMap(([field, names]) => names.map((n) => [n, field])));

// --- text ------------------------------------------------------------------------
// Control characters become spaces; marks nobody can see (zero-width, text direction)
// are dropped, so two names that look the same are the same.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const clean = (v) => String(v).replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().normalize('NFC');
const text = (v) => (typeof v === 'string' ? clean(v) : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const headKey = (v) => clean(v).toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
// A spreadsheet runs a cell that begins with = + - or @ (or their full-width forms) as a
// formula. Such a name would be carried into every export, so it is refused at the door.
// The same marks as data-export/rules.mjs.
const FORMULA = /^[\s\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/;
// readRow tests the names as they will be stored (after clean()). Anything invisible
// that clean() keeps in front (other format marks such as the direction isolates
// U+2066-2069, separators) is skipped, and letter forms are folded (NFKC, so a small
// or superscript = counts), as supplier-admin/rules.mjs does for a typed name.
const LEADING_INVISIBLE = /^[\p{C}\p{Z}\s]+/u;
export const looksLikeFormula = (v) => {
  if (typeof v !== 'string') return false;
  const s = v.replace(LEADING_INVISIBLE, '');
  return FORMULA.test(s) || FORMULA.test(s.normalize('NFKC'));
};

/** Two names are the same when they differ only in capitals, spacing or letter forms. */
export const nameKey = (v) => clean(v).normalize('NFKC').toLowerCase();

// → { acres: number | null } or { bad: true }. Empty means "not said", which is allowed.
export function readAcres(v) {
  if (v === null || v === undefined) return { acres: null };
  let n;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string') {
    const s = clean(v);
    if (!s) return { acres: null };
    // 120, 120.5 or 1,250.5. "1,5" is refused: it could mean one and a half.
    if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(s)) return { bad: true };
    n = Number(s.replace(/,/g, ''));
  } else return { bad: true };
  return Number.isFinite(n) && n > 0 && n <= LIMITS.acres ? { acres: n } : { bad: true };
}

// → { crops: [] } or { bad: true }. One cell with ; , or | between crops, or a list.
// A comma always splits: a crop name cannot hold one. The page says so.
export function readCrops(v) {
  if (v === null || v === undefined) return { crops: [] };
  let parts;
  if (typeof v === 'string') parts = v.split(/[;,|]/);
  else if (Array.isArray(v) && v.every((x) => typeof x === 'string')) parts = v;
  else return { bad: true };
  const crops = []; const seen = new Set();
  for (const p of parts) {
    const crop = clean(p);
    if (!crop || seen.has(nameKey(crop))) continue;
    if (crop.length > LIMITS.crop) return { bad: true };
    seen.add(nameKey(crop)); crops.push(crop);
  }
  return crops.length > LIMITS.crops ? { bad: true } : { crops };
}

// --- outlines ----------------------------------------------------------------------
// The shape of the data only: an area, closed rings, positions in degrees. Whether the
// shape crosses itself is asked of the database. → { outline } or { problem }
const position = (p) => (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) ? [p[0], p[1]] : null);   // a height, if any, is dropped
function readPolygon(rings, count) {
  if (!Array.isArray(rings) || !rings.length) return { problem: 'outline_invalid' };
  const out = [];
  for (const ring of rings) {
    if (!Array.isArray(ring)) return { problem: 'outline_invalid' };
    count.n += ring.length;
    if (count.n > LIMITS.corners) return { problem: 'outline_too_detailed' };
    const pts = ring.map(position);
    if (pts.includes(null)) return { problem: 'outline_invalid' };
    if (pts.some(([x, y]) => x < -180 || x > 180 || y < -90 || y > 90)) return { problem: 'outline_not_lonlat' };
    if (pts.length < 4 || pts[0][0] !== pts.at(-1)[0] || pts[0][1] !== pts.at(-1)[1]) return { problem: 'outline_invalid' };
    out.push(pts);
  }
  return { rings: out };
}
// → { outline, corners } or { problem }. Counting stops at the limit, so a huge outline
// costs no more to refuse than a small one.
const LONLAT = (crs) => typeof crs === 'string' && /(?:CRS84|EPSG:{1,2}4326)$/i.test(crs);
export function readOutline(g) {
  if (g === null || g === undefined) return { problem: 'outline_missing' };
  if (typeof g !== 'object' || Array.isArray(g)) return { problem: 'outline_not_polygon' };
  // Older files may name a coordinate system on the shape itself, not only on the file.
  if (g.crs !== undefined && g.crs !== null && !LONLAT(g.crs?.properties?.name)) return { problem: 'outline_not_lonlat' };
  const count = { n: 0 };
  if (g.type === 'Polygon') {
    const p = readPolygon(g.coordinates, count);
    return p.problem ? p : { outline: { type: 'Polygon', coordinates: p.rings }, corners: count.n };
  }
  if (g.type === 'MultiPolygon') {
    if (!Array.isArray(g.coordinates) || !g.coordinates.length) return { problem: 'outline_invalid' };
    const all = [];
    for (const rings of g.coordinates) { const p = readPolygon(rings, count); if (p.problem) return p; all.push(p.rings); }
    return { outline: { type: 'MultiPolygon', coordinates: all }, corners: count.n };
  }
  return { problem: 'outline_not_polygon' };
}

// --- columns -------------------------------------------------------------------------
// heads: the names as headKey() gives them. → { at: Map(field → position), ignored: [positions] }
// or { error, detail }.
function mapColumns(heads) {
  const found = new Map(); const ignored = []; const twice = new Set();
  heads.forEach((h, i) => {
    const field = ALIASES.get(h);
    if (!field) { ignored.push(i); return; }
    found.set(field, [...(found.get(field) ?? []), i]);
  });
  const at = new Map();
  for (const [field, list] of found) {
    // A specific name wins over a generic one, which is then named as not used.
    const strong = list.filter((i) => !WEAK.has(heads[i]));
    const use = strong.length ? strong : list;
    if (use.length > 1) twice.add(field);
    at.set(field, use[0]);
    for (const i of list) if (!use.includes(i)) ignored.push(i);
  }
  ignored.sort((a, b) => a - b);
  if (twice.size) return { error: 'ambiguous_columns', detail: [...twice].map((f) => LABEL[f]).join(', ') };
  const missing = ['supplier', 'farm'].filter((f) => !at.has(f));
  if (missing.length) return { error: 'missing_columns', detail: missing.map((f) => LABEL[f]).join(', ') };
  return { at, ignored };
}
const shownIgnored = (names) => [...new Set(names.map((n) => clean(n).slice(0, 60)).filter(Boolean))].slice(0, LIMITS.ignoredShown);

// One row of either kind. `raw` holds the values as found; `shape` is readOutline()'s answer.
function readRow(line, raw, shape = null) {
  const problems = [];
  const supplier = text(raw.supplier); const farm = text(raw.farm); const region = text(raw.region);
  if (!farm) problems.push({ code: 'farm_missing' }); else if (farm.length > LIMITS.name) problems.push({ code: 'farm_too_long' });
  if (!supplier) problems.push({ code: 'supplier_missing' }); else if (supplier.length > LIMITS.name) problems.push({ code: 'supplier_too_long' });
  if (region.length > LIMITS.name) problems.push({ code: 'region_too_long' });
  const c = readCrops(raw.crops); if (c.bad) problems.push({ code: 'crops_invalid' });
  if ([supplier, farm, region, ...(c.crops ?? [])].some(looksLikeFormula)) problems.push({ code: 'looks_like_formula' });
  const a = readAcres(raw.acres); if (a.bad) problems.push({ code: 'acres_invalid' });
  // A file saved in another encoding arrives with this mark where a letter was.
  if ([supplier, farm, region, ...(c.crops ?? [])].some((s) => s.includes('\ufffd'))) problems.push({ code: 'unreadable_text' });
  if (shape?.problem) problems.push({ code: shape.problem });
  return { line, supplier, farm, region: region || null, crops: c.crops ?? [], acres: a.acres ?? null, outline: shape?.outline ?? null, problems };
}

// --- CSV ---------------------------------------------------------------------------
// Commas between values; a value in "quotes" may hold commas, line breaks and "" for a
// quote. → { records: [{ line, cells }] } without the empty lines, or { error }.
// `line` counts records from 1, which is the row number a spreadsheet shows.
export function parseCsv(src, max = LIMITS.rows + 1) {
  const records = []; let cells = []; let cell = ''; let quoted = false; let filled = false; let line = 1;
  const endCell = () => { cells.push(cell); if (cell.trim()) filled = true; cell = ''; };
  const endRecord = () => { endCell(); if (filled) records.push({ line, cells }); cells = []; filled = false; line += 1; };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') { cell += '"'; i += 1; } else quoted = false;
    } else if (ch === '"' && !cell.trim()) { cell = ''; quoted = true; }
    else if (ch === ',') endCell();
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      endRecord();
      if (records.length > max) return { error: 'too_many_rows' };
    } else cell += ch;
  }
  if (quoted) return { error: 'invalid_csv' };
  if (cell || cells.length) endRecord();
  return records.length > max ? { error: 'too_many_rows' } : { records };
}

function readCsv(src) {
  const parsed = parseCsv(src);
  if (parsed.error) return parsed;
  const [head, ...data] = parsed.records;
  if (!head) return { error: 'file_empty' };
  const cols = mapColumns(head.cells.map(headKey));
  if (cols.error) return cols;
  if (!data.length) return { error: 'no_rows' };
  const cell = (r, field) => (cols.at.has(field) ? r.cells[cols.at.get(field)] : undefined);
  const rows = data.map((r) => {
    const row = readRow(r.line, { supplier: cell(r, 'supplier'), farm: cell(r, 'farm'), region: cell(r, 'region'), crops: cell(r, 'crops'), acres: cell(r, 'acres') });
    // Usually a name with a comma in it and no quotes around it, which shifts every value after.
    if (r.cells.slice(head.cells.length).some((c) => c.trim())) row.problems.push({ code: 'too_many_cells' });
    return row;
  });
  return { format: 'csv', rows, ignored: shownIgnored(cols.ignored.map((i) => head.cells[i])) };
}

// --- GeoJSON -------------------------------------------------------------------------
function readGeoJson(src) {
  let doc;
  try { doc = JSON.parse(src); } catch { return { error: 'invalid_geojson' }; }
  if (!doc || typeof doc !== 'object' || doc.type !== 'FeatureCollection' || !Array.isArray(doc.features)) return { error: 'not_a_feature_collection' };
  // Older files may name another coordinate system. Only longitude and latitude are read.
  const crs = doc.crs?.properties?.name;
  if (crs !== undefined && !LONLAT(crs)) return { error: 'not_lonlat' };
  if (!doc.features.length) return { error: 'no_rows' };
  if (doc.features.length > LIMITS.rows) return { error: 'too_many_rows' };

  const heads = []; const names = []; const known = new Set();
  const features = [];
  for (const f of doc.features) {
    const props = f && typeof f === 'object' && f.properties && typeof f.properties === 'object' && !Array.isArray(f.properties) ? f.properties : {};
    const own = new Map();
    for (const k of Object.keys(props)) {
      const h = headKey(k);
      if (own.has(h) && ALIASES.has(h)) return { error: 'ambiguous_columns', detail: LABEL[ALIASES.get(h)] };
      own.set(h, props[k]);
      if (!known.has(h)) { known.add(h); heads.push(h); names.push(k); }
    }
    features.push({ own, geometry: f && typeof f === 'object' ? f.geometry : null });
  }
  const cols = mapColumns(heads);
  if (cols.error) return cols;
  const value = (f, field) => (cols.at.has(field) ? f.own.get(heads[cols.at.get(field)]) : undefined);
  const shapes = features.map((f) => readOutline(f.geometry));
  if (shapes.reduce((n, s) => n + (s.corners ?? 0), 0) > LIMITS.fileCorners) return { error: 'too_many_corners' };
  const rows = features.map((f, i) => readRow(i + 1,
    { supplier: value(f, 'supplier'), farm: value(f, 'farm'), region: value(f, 'region'), crops: value(f, 'crops'), acres: value(f, 'acres') },
    shapes[i]));
  return { format: 'geojson', rows, ignored: shownIgnored(cols.ignored.map((i) => names[i])) };
}

/** The file → { format, rows, ignored } or { error, detail? } when none of it can be used. */
export function readFile(fileText) {
  if (typeof fileText !== 'string') return { error: 'file_required' };
  if (fileText.length > LIMITS.bytes || Buffer.byteLength(fileText, 'utf8') > LIMITS.bytes) return { error: 'file_too_large' };
  const src = fileText.replace(/^\ufeff/, '');
  if (!src.trim()) return { error: 'file_empty' };
  return /^\s*[{[]/.test(src) ? readGeoJson(src) : readCsv(src);
}

// --- against the account and the other rows -----------------------------------------
// existing: { suppliers: [{ id, name, region_id }], regions: [{ id, name }], farms: [{ name, supplier_id, supplier }] }
// (every farm in the account, with or without a supplier).
// → { rows, suppliers, regions, … }: each row gains `supplierKey`, `supplierId` (one already
// in the account), more problems, and `warnings`, which are told but do not stop the import.
// A farm already in the account with the same name:
//   under the same supplier    duplicate_farm, a problem
//   with no supplier           same_name_as_farm, a problem: most likely the same farm, added by hand
//   under another supplier     same_name_other_supplier, a warning: two suppliers may each have a farm of that name `suppliers` are the new ones by key; `regions` are the
// ones they name, by key, with the id of one already in the account.
// Nothing already in the account is ever changed, so a region that disagrees is a problem.
export function plan(rows, existing) {
  const group = (list) => { const m = new Map(); for (const x of list) { const k = nameKey(x.name); m.set(k, [...(m.get(k) ?? []), x]); } return m; };
  const haveSuppliers = group(existing.suppliers); const haveRegions = group(existing.regions);
  const regionName = new Map(existing.regions.map((r) => [r.id, r.name]));
  const haveFarms = new Set(existing.farms.filter((f) => f.supplier_id).map((f) => `${f.supplier_id}\n${nameKey(f.name)}`));
  const farmsNamed = group(existing.farms);
  const suppliers = new Map();   // key → { name, regionKey, regionLine }
  const regions = new Map();     // key → { name, id } (id: one already in the account)
  const seen = new Map();        // supplier and farm → the first row that has them

  const out = rows.map((row) => {
    const r = { ...row, problems: [...row.problems], warnings: [], supplierKey: null, supplierId: null };
    const named = (code) => r.problems.some((p) => p.code === code);
    if (!r.supplier || named('supplier_too_long')) return r;
    const sKey = nameKey(r.supplier); r.supplierKey = sKey;
    const rKey = r.region && !named('region_too_long') ? nameKey(r.region) : null;
    const found = haveSuppliers.get(sKey) ?? [];

    if (found.length > 1) r.problems.push({ code: 'supplier_ambiguous' });
    else if (found.length === 1) {
      r.supplierId = found[0].id;
      const has = found[0].region_id ? regionName.get(found[0].region_id) ?? null : null;
      if (rKey && rKey !== (has === null ? null : nameKey(has))) r.problems.push({ code: 'region_differs', region: r.region, existing: has });
      if (r.farm && haveFarms.has(`${found[0].id}\n${nameKey(r.farm)}`)) r.problems.push({ code: 'duplicate_farm' });
    } else {
      if (!suppliers.has(sKey)) suppliers.set(sKey, { name: r.supplier, regionKey: null, regionLine: null });
      const s = suppliers.get(sKey);
      if (rKey) {
        const same = haveRegions.get(rKey) ?? [];
        if (same.length > 1) r.problems.push({ code: 'region_ambiguous' });
        else if (s.regionKey && s.regionKey !== rKey) r.problems.push({ code: 'region_conflict', line: s.regionLine, region: regions.get(s.regionKey).name });
        else if (!s.regionKey) {
          if (!regions.has(rKey)) regions.set(rKey, { name: same[0]?.name ?? r.region, id: same[0]?.id ?? null });
          s.regionKey = rKey; s.regionLine = r.line;
        }
      }
    }
    if (r.farm && !named('farm_too_long') && !named('duplicate_farm') && !named('supplier_ambiguous')) {
      const same = farmsNamed.get(nameKey(r.farm)) ?? [];
      const loose = same.find((f) => !f.supplier_id);
      const other = same.find((f) => f.supplier_id && f.supplier_id !== r.supplierId);
      if (loose) r.problems.push({ code: 'same_name_as_farm', farm: loose.name });
      else if (other) r.warnings.push({ code: 'same_name_other_supplier', farm: other.name, supplier: other.supplier ?? null });
    }
    if (r.farm && !named('farm_too_long')) {
      const k = `${sKey}\n${nameKey(r.farm)}`;
      if (seen.has(k)) r.problems.push({ code: 'duplicate_row', line: seen.get(k) }); else seen.set(k, r.line);
    }
    return r;
  });
  return { rows: out, suppliers, regions, regionName, supplierById: new Map(existing.suppliers.map((s) => [s.id, s])) };
}

/** What the rows without a problem need: → { farms: [row], suppliers: [{ key, name, regionKey }], regions: [{ key, name }] } */
export function toCreate(planned) {
  const farms = planned.rows.filter((r) => !r.problems.length);
  const sKeys = new Set(farms.filter((r) => !r.supplierId).map((r) => r.supplierKey));
  const suppliers = [...planned.suppliers].filter(([k]) => sKeys.has(k)).map(([key, s]) => ({ key, name: s.name, regionKey: s.regionKey }));
  const rKeys = new Set(suppliers.map((s) => s.regionKey).filter(Boolean));
  const regions = [...planned.regions].filter(([k, r]) => rKeys.has(k) && !r.id).map(([key, r]) => ({ key, name: r.name }));
  return { farms, suppliers, regions };
}

// What the caller is told. `acres` are measured from a valid outline (`measured`, set by
// handlers.mjs), else null: a number typed in the file is never a farm's size, as a farm
// added by hand with no outline has none. That number is told apart, as `file_acres`.
export function report(file, planned) {
  const make = toCreate(planned);
  const rows = planned.rows.map((r) => {
    // "New" means not in the account yet. The region is the one the supplier is, or will be, in.
    const fresh = r.supplierKey && !r.supplierId ? planned.suppliers.get(r.supplierKey) ?? null : null;
    const old = r.supplierId ? planned.supplierById.get(r.supplierId) : null;
    const named = fresh?.regionKey ? planned.regions.get(fresh.regionKey) : null;
    const region = named ? named.name : old?.region_id ? planned.regionName.get(old.region_id) ?? null : null;
    const measured = typeof r.measured === 'number' ? r.measured : null;
    return {
      line: r.line, supplier: r.supplier, new_supplier: !!fresh, farm: r.farm, crops: r.crops,
      region, new_region: !!named && !named.id,
      acres: measured, acres_from: measured !== null ? 'outline' : null, file_acres: r.acres,
      problems: r.problems, warnings: r.warnings ?? [],
    };
  });
  const bad = rows.filter((r) => r.problems.length).length;
  return {
    format: file.format, total: rows.length, problems: bad, warnings: rows.filter((r) => r.warnings.length).length, ready: bad === 0 && rows.length > 0,
    create: { farms: make.farms.length, suppliers: make.suppliers.map((s) => s.name), regions: make.regions.map((r) => r.name) },
    ignored: file.ignored, rows,
  };
}
