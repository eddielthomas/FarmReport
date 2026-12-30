// =============================================================================
// pump-efficiency/inputs.mjs: checking what a person sends: a period, a pump and its meters,
// a valve setting. (Tariffs are checked in tariff.mjs.) Anything not understood is refused,
// never guessed. Pure.
// =============================================================================

import { parseStamp, isDay, addDays } from './time.mjs';

export const MAX_PUMPS = 50;
export const MAX_WATER_METERS = 8;
export const MAX_SETTINGS = 200;
export const MAX_DAYS = 366;
export const DEFAULT_DAYS = 30;
const LABEL_MAX = 64;

export const clean = (s) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim() : null);
export const isBody = (b) => !!b && typeof b === 'object' && !Array.isArray(b) && !Buffer.isBuffer(b);
const isLabel = (s) => typeof s === 'string' && s.trim().length >= 1 && s.trim().length <= LABEL_MAX;

// The period asked for, in farm-local days → { from, to } | { error }. As WaterIQ's.
export function period(query, endDay) {
  const to = query.to ?? endDay;
  if (!isDay(to)) return { error: 'invalid_to' };
  const from = query.from ?? addDays(to, -(DEFAULT_DAYS - 1));
  if (!isDay(from)) return { error: 'invalid_from' };
  if (from > to) return { error: 'from_after_to' };
  if (addDays(from, MAX_DAYS - 1) < to) return { error: 'period_too_long' };
  return { from, to };
}

// The body of a create (all three) or a change (any of them) → { fields } | { error }
export function readPump(body, { partial = false } = {}) {
  if (!isBody(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!['name', 'energy_meter', 'water_meters'].includes(k)) return { error: 'unknown_field' };
  const f = {};
  if (body.name !== undefined || !partial) {
    const name = clean(body.name);
    if (!name || name.length > 60 || !/[\p{L}\p{N}]/u.test(name)) return { error: 'invalid_name' };
    f.name = name;
  }
  if (body.energy_meter !== undefined || !partial) {
    if (!isLabel(body.energy_meter)) return { error: 'invalid_energy_meter' };
    f.energy_meter = body.energy_meter.trim();
  }
  if (body.water_meters !== undefined || !partial) {
    const w = body.water_meters;
    if (!Array.isArray(w) || w.length < 1 || w.length > MAX_WATER_METERS || !w.every(isLabel)) return { error: 'invalid_water_meters' };
    const labels = w.map((x) => x.trim());
    if (new Set(labels).size !== labels.length) return { error: 'invalid_water_meters' };
    f.water_meters = [...labels].sort();
  }
  if (!Object.keys(f).length) return { error: 'nothing_to_change' };
  return { fields: f };
}

// A valve setting from a time onwards → { setting: { fromMs, valve, head_m } } | { error }.
// `from` without an offset is the farm's own clock, as in the instrument files.
export function readSetting(body, tz, now = Date.now()) {
  if (!isBody(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!['from', 'valve', 'head_ft', 'head_m'].includes(k)) return { error: 'unknown_field' };
  if (typeof body.from !== 'string') return { error: 'invalid_from' };
  const at = parseStamp(body.from, tz, now);
  if (at.error) return { error: at.error === 'invalid_time' ? 'invalid_from' : at.error };
  const valve = clean(body.valve);
  if (!valve || valve.length > 60) return { error: 'invalid_valve' };
  const hasFt = body.head_ft !== undefined && body.head_ft !== null;
  const hasM = body.head_m !== undefined && body.head_m !== null;
  if (hasFt && hasM) return { error: 'give_head_ft_or_head_m' };
  let headM = null;
  if (hasFt || hasM) {
    const v = hasFt ? body.head_ft : body.head_m;
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return { error: 'invalid_head' };
    headM = hasFt ? v * 0.3048 : v;
    if (headM > 2000) return { error: 'invalid_head' };
  }
  return { setting: { fromMs: at.ms, valve, head_m: headM } };
}
