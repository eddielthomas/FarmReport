// Made-up probe and rain records for the drainage-watch tests. Not from any real farm.
//
// A probe reads `base` (volumetric fraction). Each wetting at time s raises it in a straight
// line to `base + rise` over RAMP_H hours, then it falls back by halves: it is half-way back
// `half` hours after its peak. Wettings add up. Readings are hourly, rounded to 6 places.

export const H = 3_600_000;
export const DAY = 24 * H;
export const RAMP_H = 3;
export const START = Date.UTC(2026, 6, 1, 0);   // 1 July 2026, 00:00 UTC

// The probe's value at time t.
export function theta(t, { base = 0.25, rise = 0.06, half = 24, wettings = [] }) {
  let v = base;
  for (const s of wettings) {
    if (t < s) continue;
    const peak = s + RAMP_H * H;
    v += t < peak ? (rise * (t - s)) / (RAMP_H * H) : rise * 0.5 ** ((t - peak) / (half * H));
  }
  return Math.round(v * 1e6) / 1e6;
}

// Hourly series [{ t, v }] for rules.recession; `gap(t)` true leaves the hour out (a failed reading).
export function series({ start = START, days = 30, gap = () => false, ...shape } = {}) {
  const out = [];
  for (let t = start; t < start + days * DAY; t += H) if (!gap(t)) out.push({ t, v: theta(t, shape) });
  return out;
}

// A gauge's hourly readings [{ t, v, ok }]: each rain [start, mm per hour, hours].
// `failed(t)` true makes that reading a failed one (no value).
export function gauge({ start = START, days = 30, rains = [], failed = () => false } = {}) {
  const out = [];
  for (let t = start + H; t <= start + days * DAY; t += H) {
    if (failed(t)) { out.push({ t, v: null, ok: false }); continue; }
    const r = rains.find(([s, , hours]) => t > s && t <= s + hours * H);
    out.push({ t, v: r ? r[1] : 0, ok: true });
  }
  return out;
}

// Rains every `every` days from day `first`, each 4 mm an hour for 3 hours (12 mm, about 0.47 in).
export const rainsEvery = ({ start = START, first = 2, every = 8, count = 4, mm = 4, hours = 3 } = {}) =>
  Array.from({ length: count }, (_, i) => [start + (first + i * every) * DAY + 6 * H, mm, hours]);

// The same as a CSV for the farm-instruments import (its header). zones: [{ zone, label, depth,
// half, base, rise, blank(t) }]; a probe's wettings are the rains' starts. One farm-wide gauge.
export function csv({ zones, rains, start = START, days = 40, gaugeLabel = 'Rain gauge' }) {
  const lines = ['instrument,kind,zone_id,depth_cm,observed_at,value,unit'];
  const wettings = rains.map(([s]) => s);
  for (let t = start + H; t <= start + days * DAY; t += H) {
    const iso = new Date(t).toISOString();
    const r = rains.find(([s, , hours]) => t > s && t <= s + hours * H);
    lines.push(`${gaugeLabel},rain,,,${iso},${r ? r[1] : 0},mm`);
    for (const z of zones) {
      const v = theta(t, { base: z.base ?? 0.25, rise: z.rise ?? 0.06, half: z.half, wettings });
      lines.push(`${z.label},probe,${z.zone},${z.depth ?? 30},${iso},${z.blank?.(t) ? '' : v},m3/m3`);
    }
  }
  return `${lines.join('\n')}\n`;
}
