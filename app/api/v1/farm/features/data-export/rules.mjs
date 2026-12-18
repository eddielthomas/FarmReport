// =============================================================================
// data-export/rules.mjs: what the files hold and how they are written.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, no request. files.mjs reads and feature.mjs answers;
// everything that decides what ends up in a customer's file is here, so it is tested
// without either (tests/unit/data-export.test.mjs).
// =============================================================================

// The most one file may hold: rows (or outlines), and bytes of text. Starting points we
// chose, not measurements. docs/features/data-export.md says where they came from.
// `atOnce`: how many downloads the whole server makes at the same time (one account only
// ever makes one). A download holds a database connection and builds its file in memory.
export const LIMITS = Object.freeze({ rows: 100_000, bytes: 16 * 1024 * 1024, atOnce: 2 });

// A file too large for one download comes in parts: part 1, part 2, … each up to the limit.
export const MOST_PARTS = 9999;

// The address may say which part (`?part=2`) and nothing else. '' or '?' is part 1.
// → the part asked for, or null when the address asks for something we do not understand.
export function askedPart(search) {
  if (search === '' || search === '?') return 1;
  const m = /^\?part=([1-9]\d{0,3})$/.exec(search);
  return m ? Number(m[1]) : null;
}

// A limit from a setting: a whole number in range, or the built-in value.
export function limitFrom(text, fallback, { least = 1, most }) {
  if (typeof text !== 'string' || !/^\d{1,12}$/.test(text.trim())) return fallback;
  const n = Number(text.trim());
  return n >= least && n <= most ? n : fallback;
}

// The files, in the order they are listed and zipped. `one`/`many` name a row in words.
// `first` says which rows are kept when the limit cuts a file off; it follows the
// ORDER BY of the file's query in files.mjs.
export const FILES = Object.freeze({
  'farms.geojson': { kind: 'geojson', one: 'farm', many: 'farms', first: 'the farms you added first' },
  'parcels.geojson': { kind: 'geojson', one: 'parcel', many: 'parcels', first: 'those on the farms you added first' },
  'zones.geojson': { kind: 'geojson', one: 'zone', many: 'zones', first: 'those on the farms you added first' },
  'greenness-readings.csv': { kind: 'csv', one: 'greenness reading', many: 'greenness readings', first: 'those on the farms you added first' },
  'alerts.csv': { kind: 'csv', one: 'alert', many: 'alerts', first: 'the newest' },
  'reports.csv': { kind: 'csv', one: 'report', many: 'reports', first: 'the newest' },
});
export const READINGS = 'greenness-readings.csv';
export const ZIP = 'everything.zip';
export const GUIDE = 'README.txt';
export const TYPES = Object.freeze({
  geojson: 'application/geo+json; charset=utf-8', csv: 'text/csv; charset=utf-8', zip: 'application/zip',
});

// --- values ---------------------------------------------------------------------
// A number we have, or null. Never zero for "unknown".
export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
// A moment as text in UTC, or null.
export const iso = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

// --- CSV --------------------------------------------------------------------------
// A spreadsheet runs a cell that begins with = + - or @ as a formula, also after it
// strips leading spaces, tabs or line ends, and also in their full-width forms. Such a
// cell gets a ' in front, which makes it text. Only text is touched: a number we wrote
// ourselves, such as -0.05, must stay a number.
// Invisible characters (zero-width space, joiners, word joiner, byte-order mark) in front
// count as space too: what a spreadsheet does with them was not tested, so we assume the worst.
const RUNS = /^[\s\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/;

export function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  let s = v instanceof Date ? (iso(v) ?? '') : typeof v === 'string' ? v : JSON.stringify(v);
  if (RUNS.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replaceAll('"', '""')}"` : s;
}

export const line = (cells) => cells.map(cell).join(',');

// The whole file. It starts with a byte-order mark, so a spreadsheet reads accented
// names as UTF-8, and its lines end the way RFC 4180 says.
export const csv = (head, rows) => `\uFEFF${[head, ...rows].map(line).join('\r\n')}\r\n`;

// --- GeoJSON -----------------------------------------------------------------------
// One outline. `geometry` is the database's own GeoJSON text, or null when nothing was
// drawn; it is put in as it is, not read and written again.
export const feature = (geometry, properties) =>
  `{"type":"Feature","geometry":${geometry ?? 'null'},"properties":${JSON.stringify(properties)}}`;

// The whole file. `report_farm` is ours (RFC 7946 allows extra members): it says whether
// the file holds everything, because a cut-off list of outlines looks like a whole one.
// `complete` is true only when this one file holds every outline; a part says which part
// it is, the number of its first outline, and whether more parts follow.
export const collection = (name, features, { part = 1, first = 1, included, total, cut }) =>
  `{"type":"FeatureCollection","name":${JSON.stringify(name)},"report_farm":${JSON.stringify({ complete: !cut && first === 1, part, first, included, total, more_parts: cut })},"features":[${
    features.length ? `\n${features.join(',\n')}\n` : ''}]}\n`;

// --- what goes in each file ---------------------------------------------------------
// A row here is what the file's query in files.mjs returns.
export const SHAPES = Object.freeze({
  'farms.geojson': (r) => ({
    farm_id: r.farm_id, name: r.name, status: r.status ?? null, crops: r.crops ?? [], farm_types: r.farm_types ?? [],
    acres: num(r.acres), timezone: r.timezone ?? null, supplier: r.supplier ?? null, sourcing_region: r.sourcing_region ?? null,
    added: iso(r.created_at),
  }),
  'parcels.geojson': (r) => ({
    parcel_id: r.parcel_id, name: r.name, farm: r.farm, farm_id: r.farm_id, acres: num(r.acres), tags: r.tags ?? [], added: iso(r.created_at),
  }),
  'zones.geojson': (r) => ({
    zone_id: r.zone_id, name: r.name, type: r.type ?? null, farm: r.farm, farm_id: r.farm_id, parcel_id: r.parcel_id ?? null,
    acres: num(r.acres), settings: r.settings ?? {}, tags: r.tags ?? [], added: iso(r.created_at),
  }),
});

// The words the farm page uses for the same marks (CropHealthPanel.tsx).
const CHECK = Object.freeze({ ok: 'ok', unconfirmed: 'sharp drop, waiting for a second pass', rejected: 'ignored, likely haze' });
// The alert list calls 'ack' seen.
const STATUS = Object.freeze({ open: 'open', ack: 'seen', resolved: 'closed', suppressed: 'hidden' });
const known = (words, key) => (typeof key === 'string' && Object.hasOwn(words, key) ? words[key] : (key ?? null));
const filled = (v) => (v && typeof v === 'object' && Object.keys(v).length ? v : null);

export const SHEETS = Object.freeze({
  [READINGS]: {
    head: ['farm', 'zone', 'date', 'greenness', 'greenness_low', 'greenness_high', 'cloud_percent', 'check', 'source', 'image', 'farm_id', 'zone_id'],
    row: (r) => [r.farm, r.zone, iso(r.acquired_at), num(r.value), num(r.low), num(r.high), num(r.cloud_pct),
      known(CHECK, r.check), r.collection, r.scene_id, r.farm_id, r.zone_id],
  },
  'alerts.csv': {
    head: ['farm', 'zone', 'raised', 'kind', 'severity', 'title', 'summary', 'status', 'closed', 'close_reason', 'close_note', 'evidence', 'farm_id', 'zone_id', 'alert_id'],
    row: (r) => [r.farm, r.zone, iso(r.created_at), r.category, r.severity, r.title, r.summary, known(STATUS, r.status), iso(r.closed_at),
      typeof r.close_reason === 'string' ? r.close_reason.replaceAll('_', ' ') : null, r.close_note, filled(r.evidence), r.farm_id, r.zone_id, r.alert_id],
  },
  'reports.csv': {
    head: ['title', 'kind', 'farm', 'period_start', 'period_end', 'made', 'made_how', 'status', 'summary', 'farm_id', 'report_id'],
    row: (r) => [r.title, r.kind, r.farm, iso(r.period_start), iso(r.period_end), iso(r.created_at), r.type, r.status, r.summary, r.farm_id, r.report_id],
  },
});

// Marks each reading the way the farm page does. `rows` are in zone order, oldest first
// inside a zone. Whether a drop is believed depends on the pass after it, so the last
// zone of a cut-off file is judged with `next`, the first reading that did not fit.
// In a later part, the first zone may have begun in an earlier part: `before` are its
// readings there, oldest first, so a reading is judged with the passes before it too.
// `checkSeries` is the kit's. → the same rows, each with `check`
export function withChecks(rows, next, checkSeries, before = []) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && rows[j].zone_id === rows[i].zone_id) j++;
    const series = rows.slice(i, j);
    const behind = i === 0 ? before.filter((r) => r.zone_id === rows[0].zone_id) : [];
    const ahead = j === rows.length && next && next.zone_id === rows[i].zone_id ? [next] : [];
    const checked = checkSeries([...behind, ...series, ...ahead].map((r) => ({ date: iso(r.acquired_at), value: r.value })));
    series.forEach((r, k) => out.push({ ...r, check: checked[behind.length + k].status }));
    i = j;
  }
  return out;
}

// --- the download ------------------------------------------------------------------
// 'zones.geojson' → 'report-farm-zones-2026-12-18.geojson'. A file that is not whole says
// so in its name, because the name is all that travels with a CSV: one file in parts is
// '…-part-2.csv'; a zip with a file cut short is '…-partial.zip'.
// `part` is the part number of a single file that comes in parts, else null.
export function downloadName(file, day, { cut = false, part = null } = {}) {
  const dot = file.lastIndexOf('.');
  const tail = part !== null ? `-part-${part}` : cut ? '-partial' : '';
  return `report-farm-${file.slice(0, dot)}-${day}${tail}${file.slice(dot)}`;
}

// `contents`: [{ file, part, first, included, total, cut }] for every file in the answer.
// nosniff and the attachment line keep a browser from deciding for itself what a file
// with a customer's text in it is, and from showing it as a page.
export const downloadHeaders = ({ type, name, bytes, contents }) => ({
  'content-type': type,
  'content-length': bytes,
  'content-disposition': `attachment; filename="${name}"`,
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
  'x-export-contents': JSON.stringify(contents),
});

// "3 farms", "1 parcel", "none yet"
export function countWords(file, n) {
  const { one, many } = FILES[file];
  return n === 0 ? 'none yet' : `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}
export const megabytes = (bytes) => Math.max(1, Math.round(bytes / (1024 * 1024)));

// What the export does not hold. The page shows the same list (index.tsx NOT_INCLUDED);
// docs/features/data-export.md has it with the tables behind each line.
export const NOT_INCLUDED = Object.freeze([
  'The pages of your reports (only the list of them is here).',
  'Report schedules and report links you shared.',
  'Alert rules for zones, and weather alert settings.',
  'Suppliers and sourcing regions that have no farm (those with farms are named in farms.geojson).',
  'Livestock farms and pastures, irrigation zones, equipment and other assets, and sensor connections.',
  'Action cards with their steps, notes and values, and recommendations.',
  'Readings other than greenness (NDVI), and greenness readings of zones you removed.',
  'Scans, satellite image records, soil and land look-ups, stored forecasts, risk scores, outlooks and other figures worked out from your data.',
  'Supply disruption alerts, stewardship windows, fix checks, partner offers, questions you asked the assistant, feedback you gave, and webhook settings.',
  'The people in your account, email settings, billing and credit history, and the audit log.',
  'Anything newer in Report.Farm that this list does not name.',
]);

// The guide that goes in the zip. `account` may be missing.
export function readme({ account, at, contents, limits }) {
  const cut = contents.some((c) => c.cut);
  const list = contents.map((c) => `  ${c.file.padEnd(24)} ${c.cut
    ? `NOT COMPLETE: ${c.included.toLocaleString('en-US')} of ${countWords(c.file, c.total)} (${FILES[c.file].first})`
    : countWords(c.file, c.included)}`);
  return [
    'YOUR REPORT.FARM DATA',
    `Made ${iso(at).slice(0, 16).replace('T', ' ')} UTC${account ? ` for ${account}` : ''}.`,
    '',
    'WHAT IS HERE',
    ...list,
    ...(cut ? [
      '',
      'SOME FILES ARE NOT COMPLETE',
      `  One file holds at most ${limits.rows.toLocaleString('en-US')} rows and about ${megabytes(limits.bytes)} MB. A file marked`,
      '  NOT COMPLETE above stopped there. The rest is still in your account and is not in',
      '  this zip. To get all of it, open "Your data" in Report.Farm and download that file',
      '  on its own: it comes in parts, and the page offers each next part until you have it all.',
    ] : []),
    '',
    'NOT IN THESE FILES',
    ...NOT_INCLUDED.map((x) => `  - ${x}`),
    '',
    'OPENING THE FILES',
    '  .geojson  Outlines with their details, for mapping software such as QGIS.',
    '            Positions are longitude and latitude (WGS 84).',
    '  .csv      Tables for a spreadsheet. Text is UTF-8. Dates and times are in UTC,',
    '            written like 2026-12-18T14:03:00.000Z.',
    '  Text that would begin with =, +, - or @ has a \' put in front of it, so a spreadsheet',
    '  shows it as text and does not run it as a formula. Numbers are left as they are.',
    '  An empty cell, or null in a .geojson file, means we do not have that value. It',
    '  never means zero.',
    '  Columns ending in _id are the same in every file, so rows can be matched between files.',
    '',
    'WHAT THE COLUMNS MEAN',
    '  farms.geojson',
    '    acres             The area recorded for the farm, or else the area of its outline.',
    '    supplier, sourcing_region   Filled in only for farms you grouped under a supplier.',
    '  parcels.geojson, zones.geojson',
    '    acres             For a zone, the area of its outline. For a parcel, the area',
    '                      recorded for it, or else the area of its outline.',
    '    settings          What was chosen for the zone when it was set up.',
    `  ${READINGS}`,
    '    One row for each satellite pass that gave a reading for a zone.',
    '    greenness         NDVI, a number from -1 to 1 worked out from one satellite image:',
    '                      the average over the part of the zone that was clear of cloud.',
    '                      Higher means more green plant cover.',
    '    greenness_low, greenness_high   A tenth of the clear part of the zone was below',
    '                      the first, and a tenth above the second.',
    '    cloud_percent     How much of the zone was not clear in that pass.',
    '    check             ok: the reading is counted.',
    '                      sharp drop, waiting for a second pass: not counted until the next',
    '                      clear pass agrees with it.',
    '                      ignored, likely haze: the next pass went straight back up.',
    '                      These are the same marks as on your farm\'s page.',
    '    source, image     The satellite data set and the image the reading came from.',
    '    Greenness shows how green a zone looked from above. It does not say why it changed.',
    '    Readings of zones you have removed are not in the file.',
    '  alerts.csv',
    '    kind, severity, title, summary   As they were shown to you.',
    '    status            open, seen, closed or hidden.',
    '    close_reason, close_note   What was recorded when the alert was closed. Who closed',
    '                      it is not in the file.',
    '    evidence          The numbers the alert was raised on, as JSON.',
    '  reports.csv',
    '    The list of your reports, not what is in them. Open a report in Report.Farm to',
    '    read or print it.',
    '    made_how          How the report was made, as recorded: scheduled, or on-demand',
    '                      when a person asked for it.',
    '',
  ].join('\r\n');
}
