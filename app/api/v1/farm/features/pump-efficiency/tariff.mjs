// =============================================================================
// pump-efficiency/tariff.mjs: the electricity tariff a customer enters, and the price of
// the electricity a pump used between two instants.
// -----------------------------------------------------------------------------
// A tariff is what the person typed, kept as typed: a price per kWh from a farm-local day
// onwards, and optional time-of-use bands that replace it at some clock times (weekdays
// 12:00 to 18:00, say). Band edges are on the quarter hour, so with every time zone's
// offset a whole number of quarter hours, the price can only change on a quarter hour of
// UTC: looking at each quarter hour inside a period finds every price it touched.
//
// When a period of metered electricity falls inside one price, its cost is exact. When it
// crosses from one price to another we do not know how the kWh split, so its cost is a
// range, low to high, never a share we made up. No tariff in force: no cost.
// Energy charges only. Fixed, demand and other charges, taxes and holidays are not known
// here; holidays are priced like any other day of their kind.
// Pure.
// =============================================================================

import { isDay, addDays, offsetMin, DAY } from './time.mjs';

const MIN = 60_000;
const QUARTER = 15 * MIN;
const CELLS = 7 * 96;            // quarter hours in a week
export const LIMITS = Object.freeze({ maxBands: 12, maxPrice: 10, maxDecimals: 6, maxPerPump: 50, aheadDays: 366, scanDays: 31 });
export const DAY_SETS = Object.freeze({ every_day: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] });   // 0 = Sunday
export const DAY_WORDS = Object.freeze({ every_day: 'Every day', weekdays: 'Weekdays', weekends: 'Weekends' });

const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim() : null);
const PRICE = /^\d{1,2}(\.\d{1,6})?$/;
const CLOCK = /^(?:([01]\d|2[0-3]):(00|15|30|45)|24:00)$/;
const minutesOf = (hhmm) => (hhmm === '24:00' ? 1440 : Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3)));

// A price as the person typed it → its text, or null. A JSON number is taken as its shortest text.
export function priceText(v) {
  let t = null;
  if (typeof v === 'number' && Number.isFinite(v)) t = String(v);
  else if (typeof v === 'string') t = v.trim();
  if (t === null || !PRICE.test(t)) return null;
  const n = Number(t);
  return n > 0 && n <= LIMITS.maxPrice ? t : null;
}

// Which band covers each quarter hour of the week: -1 for the base price. → { cells } | { error }
export function weekCells(bands) {
  const cells = new Int16Array(CELLS).fill(-1);
  for (const [i, b] of bands.entries()) {
    const from = minutesOf(b.from) / 15; const to = minutesOf(b.to) / 15;
    for (const d of DAY_SETS[b.days]) {
      for (let k = from; k < to; k++) {
        if (cells[d * 96 + k] !== -1) return { error: 'bands_overlap' };
        cells[d * 96 + k] = i;
      }
    }
  }
  return { cells };
}

// The request body → { tariff: { effective_from, price_per_kwh, bands, source } } | { error }.
// today: the farm's own day, so a tariff cannot start more than a year ahead.
export function readTariff(body, today) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!['effective_from', 'price_per_kwh', 'bands', 'source'].includes(k)) return { error: 'unknown_field' };
  const from = body.effective_from;
  if (!isDay(from) || from < '2000-01-01' || from > addDays(today, LIMITS.aheadDays)) return { error: 'invalid_effective_from' };
  const price = priceText(body.price_per_kwh);
  if (!price) return { error: 'invalid_price_per_kwh' };
  const raw = body.bands ?? [];
  if (!Array.isArray(raw)) return { error: 'invalid_bands' };
  if (raw.length > LIMITS.maxBands) return { error: 'too_many_bands' };
  const bands = [];
  for (const b of raw) {
    if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'invalid_bands' };
    for (const k of Object.keys(b)) if (!['name', 'days', 'from', 'to', 'price_per_kwh'].includes(k)) return { error: 'invalid_bands' };
    if (typeof b.days !== 'string' || !Object.hasOwn(DAY_SETS, b.days)) return { error: 'invalid_band_days' };
    if (typeof b.from !== 'string' || typeof b.to !== 'string' || !CLOCK.test(b.from) || !CLOCK.test(b.to) || b.from === '24:00') return { error: 'invalid_band_time' };
    if (minutesOf(b.to) <= minutesOf(b.from)) return { error: 'band_must_end_after_start' };
    const p = priceText(b.price_per_kwh);
    if (!p) return { error: 'invalid_band_price' };
    let name = null;
    if (b.name !== undefined && b.name !== null && b.name !== '') {
      name = clean(b.name);
      if (!name || name.length > 40) return { error: 'invalid_band_name' };
    }
    bands.push({ name, days: b.days, from: b.from, to: b.to, price_per_kwh: p });
  }
  const grid = weekCells(bands);
  if (grid.error) return grid;
  const source = clean(body.source);
  if (!source || source.length < 3 || source.length > 200) return { error: 'invalid_source' };
  return { tariff: { effective_from: from, price_per_kwh: price, bands, source } };
}

export const bandLabel = (b) => b.name ?? `${DAY_WORDS[b.days]} ${b.from} to ${b.to}`;

// Stored versions → what pricing needs, oldest first.
export function compile(tariffs) {
  return [...tariffs].sort((a, b) => String(a.effective_from).localeCompare(String(b.effective_from))).map((t) => {
    const bands = Array.isArray(t.bands) ? t.bands : [];
    const grid = weekCells(bands);
    return {
      id: t.id ?? null, from: String(t.effective_from),
      base: { price: Number(t.price_per_kwh), text: String(t.price_per_kwh), label: 'Standard price' },
      bands: bands.map((b) => ({ price: Number(b.price_per_kwh), text: String(b.price_per_kwh), label: bandLabel(b) })),
      cells: grid.cells ?? new Int16Array(CELLS).fill(-1),
    };
  });
}

// The version in force on a farm-local day, or null.
function versionOn(versions, day) {
  let v = null;
  for (const x of versions) { if (x.from <= day) v = x; else break; }
  return v;
}

const dayText = new Map();
function dayOf(index) {
  let s = dayText.get(index);
  if (!s) { s = new Date(index * DAY).toISOString().slice(0, 10); if (dayText.size > 5000) dayText.clear(); dayText.set(index, s); }
  return s;
}

// The price in force at one instant, given the zone's offset then (minutes). → { key, price, text, label, tariffId } | null
export function priceAt(versions, t, offset) {
  const local = t + offset * MIN;
  const index = Math.floor(local / DAY);
  const v = versionOn(versions, dayOf(index));
  if (!v) return null;
  const weekday = (((index + 4) % 7) + 7) % 7;      // 1970-01-01 was a Thursday
  const cell = weekday * 96 + Math.floor((local - index * DAY) / QUARTER);
  const b = v.cells[cell];
  const p = b === -1 ? v.base : v.bands[b];
  return { key: `${v.from}|${b}`, price: p.price, text: p.text, label: p.label, tariffId: v.id, from: v.from };
}

// The zone's offset at an instant, worked out once per UTC day unless the clocks change that
// day (no zone changes them twice in a day). Asking the time-zone data is the slow part.
const offsets = new Map();
export function offsetAt(tz, t) {
  const d = Math.floor(t / DAY);
  const key = `${tz}|${d}`;
  let o = offsets.get(key);
  if (o === undefined) {
    const a = offsetMin(tz, d * DAY); const b = offsetMin(tz, (d + 1) * DAY - 1);
    o = a === b ? a : null;   // null: the clocks change this day, so ask at the instant
    if (offsets.size > 20_000) offsets.clear();
    offsets.set(key, o);
  }
  return o === null ? offsetMin(tz, t) : o;
}

// Every price in force at some moment of [a, b). → { prices: [...distinct], none } where
// `none` says part of the period had no tariff. Longer than LIMITS.scanDays: every price of
// every version that could apply, so the range is wide rather than wrong.
export function pricesOver(versions, tz, a, b) {
  const seen = new Map();
  let none = false;
  const add = (p) => { if (!p) none = true; else if (!seen.has(p.key)) seen.set(p.key, p); };
  if (!versions.length) return { prices: [], none: true };
  if (b - a > LIMITS.scanDays * DAY) {
    add(priceAt(versions, a, offsetAt(tz, a)));
    const last = priceAt(versions, b - 1, offsetAt(tz, b - 1));
    add(last);
    for (const v of versions) {
      if (v.from > (last?.from ?? '9999')) continue;
      add({ key: `${v.from}|-1`, price: v.base.price, text: v.base.text, label: v.base.label, tariffId: v.id, from: v.from });
      v.bands.forEach((x, i) => add({ key: `${v.from}|${i}`, price: x.price, text: x.text, label: x.label, tariffId: v.id, from: v.from }));
    }
    return { prices: [...seen.values()], none };
  }
  add(priceAt(versions, a, offsetAt(tz, a)));
  for (let g = Math.floor(a / QUARTER) * QUARTER + QUARTER; g < b; g += QUARTER) add(priceAt(versions, g, offsetAt(tz, g)));
  return { prices: [...seen.values()], none };
}
