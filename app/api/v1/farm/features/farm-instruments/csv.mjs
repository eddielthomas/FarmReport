// =============================================================================
// farm-instruments/csv.mjs: reading and checking one CSV of meter, probe and rain readings
// (and, since 680, electricity meter readings).
// -----------------------------------------------------------------------------
// The header (any order, any case; other columns are ignored and listed):
//   instrument,kind,zone_id,depth_cm,observed_at,value,unit[,quality_ok]
//
//   instrument   your name for the meter, probe or gauge (1 to 64 characters)
//   kind         meter_total    a meter's register: the running total it shows
//                meter_interval what a meter delivered in the interval ending at observed_at
//                probe          volumetric soil moisture at one fixed depth
//                rain           rain in the interval ending at observed_at
//                energy_total   an electricity meter's register: the running total of kWh it shows
//                energy_interval  the kWh an electricity meter recorded in the interval ending at observed_at
//   zone_id      the zone it is in (needed for water meters and probes; a rain gauge or an
//                electricity meter may be farm-wide)
//   depth_cm     the probe's depth in whole centimetres; empty for meters and gauges
//   observed_at  2026-07-01T06:00:00Z, with an offset, or the farm's own clock time
//   value        the reading. Empty, or anything that is not a number, is a failed reading:
//                it is kept with no value. It is never taken as zero.
//   unit         meters: L, litres, liters, m3, gal (US gallons); probes: m3/m3, fraction, %;
//                rain: mm, in; electricity: kWh, Wh, MWh
//   quality_ok   optional. 1 means the logger accepted the reading; anything else marks it failed.
//
// Rows that cannot be used at all (no instrument, unknown kind or unit, a zone that is not
// this farm's, a time that does not exist, a duplicate) are turned away with a reason.
// Everything is in source units converted to litres, fraction, mm or kWh; nothing is filled in.
// Pure: the feature checks zones and instruments against the database.
// =============================================================================

import { parseStamp } from './time.mjs';

export const MAX_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS = 20_000;
export const MAX_LISTED = 500;   // rejected and failed rows kept with the import, each

export const REQUIRED = Object.freeze(['instrument', 'kind', 'zone_id', 'depth_cm', 'observed_at', 'value', 'unit']);
const OPTIONAL = Object.freeze(['quality_ok']);

// kind → what is stored
export const KINDS = Object.freeze({
  meter_total: { kind: 'meter_litres', mode: 'total' },
  meter_interval: { kind: 'meter_litres', mode: 'interval' },
  probe: { kind: 'probe_theta', mode: null },
  rain: { kind: 'rain_mm', mode: null },
  energy_total: { kind: 'energy_kwh', mode: 'total' },        // 680_feat_farm-instruments__energy-meters.sql
  energy_interval: { kind: 'energy_kwh', mode: 'interval' },
});
// unit → factor to litres, volumetric fraction, mm or kWh
const UNITS = Object.freeze({
  meter_litres: { l: 1, litre: 1, litres: 1, liter: 1, liters: 1, m3: 1000, 'm³': 1000, gal: 3.785411784, gallon: 3.785411784, gallons: 3.785411784 },
  probe_theta: { 'm3/m3': 1, 'm³/m³': 1, fraction: 1, '%': 0.01, '%vol': 0.01 },
  rain_mm: { mm: 1, in: 25.4, inch: 25.4, inches: 25.4 },
  energy_kwh: { kwh: 1, wh: 0.001, mwh: 1000 },
});
// Plausible bounds once converted. A value outside is a failed reading, kept empty.
const BOUNDS = Object.freeze({ total: [0, 1e12], interval: [0, 1e10], probe_theta: [0, 1], rain_mm: [0, 2000],
  energy_total: [0, 1e10], energy_interval: [0, 1e6] });   // kWh: a farm pump uses far less than 1 GWh between readings
const boundsOf = (kind, mode) => (kind === 'energy_kwh' ? BOUNDS[`energy_${mode}`] : BOUNDS[mode ?? kind]);
// A rain gauge or an electricity meter may be farm-wide; water meters and probes are in a zone.
const ZONE_OPTIONAL = new Set(['rain_mm', 'energy_kwh']);

const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._:/#-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMBER = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

// RFC 4180 rows: quoted fields may hold commas, quotes ("") and line breaks.
// → { rows: [{ line, cells }] } | { error }
export function splitCsv(text) {
  const rows = [];
  let cells = []; let cell = ''; let quoted = false; let line = 1; let start = 1; let i = 0;
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const end = () => { cells.push(cell); cell = ''; };
  const row = () => { end(); if (!(cells.length === 1 && cells[0].trim() === '')) rows.push({ line: start, cells }); cells = []; start = line; };
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i += 2; continue; } quoted = false; i++; continue; }
      if (ch === '\n') line++;
      cell += ch; i++; continue;
    }
    if (ch === '"' && cell.trim() === '') { quoted = true; cell = ''; i++; continue; }
    if (ch === ',') { end(); i++; continue; }
    if (ch === '\r') { i++; continue; }
    if (ch === '\n') { line++; row(); i++; continue; }
    cell += ch; i++;
  }
  if (quoted) return { error: 'unclosed_quote' };
  if (cell !== '' || cells.length) row();
  return { rows };
}

// The header line → { index: {column: i}, ignored } | { error, missing? }
export function readHeader(cells) {
  const names = cells.map((c) => c.trim().toLowerCase());
  const index = {};
  const ignored = [];
  for (const [i, n] of names.entries()) {
    if (!n) continue;
    if (Object.hasOwn(index, n)) return { error: 'duplicate_columns' };
    if (REQUIRED.includes(n) || OPTIONAL.includes(n)) index[n] = i; else ignored.push(n.slice(0, 40));
  }
  const missing = REQUIRED.filter((n) => !Object.hasOwn(index, n));
  if (missing.length) return { error: 'missing_columns', missing };
  return { index, ignored: ignored.slice(0, 20) };
}

// One value cell → { value, failed? }
export function readValue(cellText, factor, bounds) {
  const t = String(cellText ?? '').trim();
  if (t === '') return { value: null, failed: 'blank' };
  if (!NUMBER.test(t)) return { value: null, failed: 'not_a_number' };
  const v = Number(t) * factor;
  if (!Number.isFinite(v)) return { value: null, failed: 'not_a_number' };
  if (v < bounds[0] || v > bounds[1]) return { value: null, failed: 'out_of_range' };
  return { value: Math.round(v * 1e9) / 1e9 };
}

// What an instrument is, as one string: rows of one instrument must all agree.
export const formOf = ({ kind, mode, zoneId, depthCm }) => `${kind}|${mode}|${zoneId}|${depthCm}`;

// The whole file → { header error } | { records, rejected, failed, rowCount, ignored }.
// A record: { line, label, kind, mode, zoneId, depthCm, ms, value, qualityOk }.
// zones: the farm's zone ids (null: not checked). known: label → form of instruments
// already stored (formOf), which a file may not change. Readings earlier imports already
// hold are the caller's to find.
export function readCsv(text, { tz, now = Date.now(), zones = null, known = new Map() }) {
  if (typeof text !== 'string' || text.trim() === '') return { error: 'empty_file' };
  if (Buffer.byteLength(text, 'utf8') > MAX_BYTES) return { error: 'file_too_large' };
  if (text.includes('\u0000')) return { error: 'not_text' };
  const split = splitCsv(text);
  if (split.error) return { error: split.error };
  const [head, ...data] = split.rows;
  if (!head) return { error: 'empty_file' };
  const h = readHeader(head.cells);
  if (h.error) return h;
  if (!data.length) return { error: 'no_rows' };
  if (data.length > MAX_ROWS) return { error: 'too_many_rows' };
  const col = (cells, n) => (Object.hasOwn(h.index, n) ? String(cells[h.index[n]] ?? '').trim() : '');

  const records = []; const rejected = []; const failed = [];
  const seen = new Set();          // label|ms
  const shape = new Map();         // label → form, as first seen in this file
  for (const { line, cells } of data) {
    const no = (reason) => rejected.push({ line, reason });
    const label = col(cells, 'instrument');
    if (!LABEL.test(label)) { no(label ? 'invalid_instrument' : 'missing_instrument'); continue; }
    const kindText = col(cells, 'kind').toLowerCase();
    if (!Object.hasOwn(KINDS, kindText)) { no('unknown_kind'); continue; }
    const { kind, mode } = KINDS[kindText];
    const unit = col(cells, 'unit').toLowerCase();
    if (!Object.hasOwn(UNITS[kind], unit)) { no('unknown_unit'); continue; }
    const zoneText = col(cells, 'zone_id');
    if (zoneText && !UUID.test(zoneText)) { no('invalid_zone'); continue; }
    if (!zoneText && !ZONE_OPTIONAL.has(kind)) { no('missing_zone'); continue; }
    const depthText = col(cells, 'depth_cm');
    let depthCm = null;
    if (kind === 'probe_theta') {
      if (!/^\d{1,3}$/.test(depthText) || +depthText < 1 || +depthText > 500) { no('invalid_depth'); continue; }
      depthCm = +depthText;
    } else if (depthText) { no('depth_not_allowed'); continue; }
    const at = parseStamp(col(cells, 'observed_at'), tz, now);
    if (at.error) { no(at.error); continue; }
    const zoneId = zoneText ? zoneText.toLowerCase() : null;
    if (zoneId && zones && !zones.has(zoneId)) { no('unknown_zone'); continue; }
    const form = formOf({ kind, mode, zoneId, depthCm });
    const fixed = known.get(label) ?? shape.get(label);
    if (fixed !== undefined && fixed !== form) { no('instrument_changed'); continue; }
    const key = `${label}|${at.ms}`;
    if (seen.has(key)) { no('duplicate_row'); continue; }
    shape.set(label, form);
    seen.add(key);
    const v = readValue(col(cells, 'value'), UNITS[kind][unit], boundsOf(kind, mode));
    const qText = col(cells, 'quality_ok');
    const flagged = Object.hasOwn(h.index, 'quality_ok') && qText !== '1';
    if (v.failed) failed.push({ line, reason: v.failed });
    else if (flagged) failed.push({ line, reason: 'logger_flagged' });
    records.push({ line, label, kind, mode, zoneId, depthCm, ms: at.ms, value: v.value, qualityOk: v.value !== null && !flagged });
  }
  return { records, rejected, failed, rowCount: data.length, ignored: h.ignored };
}

// Rows the caller turned away after the fact (zone not this farm's, …) join the list.
export const listed = (items) => items.slice(0, MAX_LISTED);

export const FORMAT = Object.freeze({
  header: [...REQUIRED, ...OPTIONAL].join(','),
  kinds: Object.keys(KINDS),
  units: Object.fromEntries(Object.entries(UNITS).map(([k, u]) => [k, Object.keys(u)])),
  maxBytes: MAX_BYTES,
  maxRows: MAX_ROWS,
});
