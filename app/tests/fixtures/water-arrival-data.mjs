// Made-up instrument records for the water-arrival and irrigation-recovery tests. Not from any
// real farm. Built on the package C fixture (hourly register meter, three probes at 30 cm and
// three at 60 cm, a farm-wide rain gauge), with waterings two days apart at 06:00 UTC.
//
// waterings: [{ lag30, lag60, ports30?, ports60?, litres? }], one per watering in order.
// A lag is the whole number of hours after the meter start at which the probes read 0.01 above
// their 0.200 (null: no rise). Only the ports listed rise (default all three).
import { records, H } from './farm-instruments-data.mjs';

export const START = Date.UTC(2026, 6, 8, 0);
export const EVERY_H = 48;
export const startOf = (k, start = START) => start + 6 * H + k * EVERY_H * H;

// An imported window (as the Gallipoli or Pivot 07 loaders write them) with onsets: three
// probes at 30 cm and three at 60 cm. onset null: the probe did not rise.
export async function importedArrival(harness, { tenant, farm, zone, origin, at, onset30 = 1, onset60 = 3, kind = 'event' }) {
  const [{ id }] = (await harness.db.query(
    `INSERT INTO farm.irrigation_window (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id, derived_from)
     VALUES ($1, $2, $3, $4, to_timestamp($5 / 1000.0), (to_timestamp($5 / 1000.0) AT TIME ZONE 'UTC')::date, 0, 9000, $6, $7, 'imported') RETURNING id`,
    [tenant, farm, zone, kind, at, origin, `test:${origin}:${at}`])).rows;
  for (const [port, depth, onset] of [[1, 30, onset30], [3, 30, onset30], [5, 30, onset30], [2, 60, onset60], [4, 60, onset60], [6, 60, onset60]]) {
    await harness.db.query('INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise, onset_h) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, tenant, `Port${port}`, depth, onset === null ? 0 : 0.02, onset]);
  }
  return id;
}

// The same records for a second block: its own meter, gauge and probe labels (labels are one
// per farm, so another block's probes need their own).
export const relabel = (csv, prefix) => csv.replace(/^Port/gm, `${prefix} Port`);
export const DAY = 24 * H;
// Midnight UTC `days` days ago: recent records, so the 60 days after a repair are still open.
export const daysAgo = (days, now = Date.now()) => Math.floor(now / DAY) * DAY - days * DAY;

export function arrivals(zoneId, waterings, { start = START, first = 0, extraDays = 2, blankProbe, rain, meter, gauge } = {}) {
  const at = waterings.map((w, i) => ({ ...w, s: startOf(first + i, start) }));
  const from = startOf(first, start) - 6 * H;
  const days = Math.ceil((at.at(-1).s - from) / (24 * H)) + extraDays;
  return records(zoneId, {
    start: from, days, meter, gauge, blankProbe, rain,
    water: at.map((w) => [w.s, 3, w.litres ?? 6000]),
    rise: (port, t) => {
      const deep = port % 2 === 0;
      for (const w of at) {
        const lag = deep ? w.lag60 : w.lag30;
        const ports = (deep ? w.ports60 : w.ports30) ?? (deep ? [2, 4, 6] : [1, 3, 5]);
        if (lag === null || lag === undefined || !ports.includes(port)) continue;
        if (t >= w.s + lag * H && t < w.s + 30 * H) return 0.01;
      }
      return 0;
    },
  });
}
