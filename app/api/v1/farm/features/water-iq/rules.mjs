// =============================================================================
// water-iq/rules.mjs: what the meters delivered to a zone in a period, with rain and probes.
// -----------------------------------------------------------------------------
// From the readings farm-instruments stores (657). Nothing is filled in:
//   - a register meter delivers the difference between two good readings; a register that
//     went down (reset, rollover) leaves that interval unknown;
//   - an interval meter's reading is what came through since the reading before;
//   - each interval counts on the farm-local day of the reading that ends it;
//   - one unknown interval makes the period's total unknown. What was readable is still
//     given as "at least", never as the total.
// Applied depth = delivered litres / verified wetted area in m² (1 L/m² = 1 mm), only when
// someone has checked the wetted area (RF2 board: "Show applied mm only with verified
// wetted area"). It is an average over that area, not what any one spot received.
// The interval rules are the same as farm-instruments/derive.mjs (features may not import
// from each other's folders); keep the two alike.
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const L_PER_GAL = 3.785411784;
export const MM_PER_IN = 25.4;
export const M2_PER_ACRE = 4046.8564224;
export const MAX_DAYS = 366;
export const DEFAULT_DAYS = 30;

const round = (v, k = 3) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
const good = (r) => r.ok && r.v !== null;
export const gallons = (l) => (l === null ? null : round(l / L_PER_GAL, 1));
export const inches = (mm) => (mm === null ? null : round(mm / MM_PER_IN, 2));
const inchWords = (mm) => `${inches(mm)} ${inches(mm) === 1 ? 'inch' : 'inches'}`;

// readings [{ t, v, ok, day }] by time → [{ to, day, litres }]
export function intervals(mode, readings) {
  const out = [];
  let prev = null;
  for (const r of readings) {
    if (mode === 'total') {
      if (!good(r)) continue;
      if (prev) out.push({ to: r.t, day: r.day, litres: r.v < prev.v ? null : round(r.v - prev.v, 6), reset: r.v < prev.v });
      prev = r;
    } else {
      if (prev) out.push({ to: r.t, day: r.day, litres: good(r) ? r.v : null });
      else if (good(r)) out.push({ to: r.t, day: r.day, litres: r.v });   // what it says came through; its start is not known
      else out.push({ to: r.t, day: r.day, litres: null });
      prev = r;
    }
  }
  return out;
}

const inPeriod = (from, to) => (x) => x.day >= from && x.day <= to;

// Every meter of a zone over a period → its delivery, or why it cannot be said.
export function delivered(meters, from, to) {
  if (!meters.length) return unavailable('no_instrument');
  let known = 0; let unknown = 0; let n = 0; let last = null; const byDay = new Map();
  for (const m of meters) {
    for (const iv of intervals(m.mode, m.readings).filter(inPeriod(from, to))) {
      n++;
      if (last === null || iv.to > last) last = iv.to;
      const d = byDay.get(iv.day) ?? { day: iv.day, litres: 0, unknown: false };
      if (iv.litres === null) { unknown++; d.unknown = true; } else { known += iv.litres; d.litres += iv.litres; }
      byDay.set(iv.day, d);
    }
  }
  if (!n) return unavailable('no_data');
  const days = [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day))
    .map((d) => ({ day: d.day, litres: d.unknown ? null : round(d.litres), at_least_litres: d.unknown ? round(d.litres) : null }));
  const litres = unknown ? null : round(known);
  const atLeast = unknown ? round(known) : null;
  return {
    ...finding({
      observation: unknown
        ? `The meter record has ${unknown} interval${unknown === 1 ? '' : 's'} that could not be read, so the total is not known. What could be read comes to ${gallons(atLeast).toLocaleString('en-US')} gallons.`
        : `The meters recorded ${gallons(litres).toLocaleString('en-US')} gallons delivered to this zone.`,
      inference: null,
      alternatives: ['A meter measures what passed it, not where the water went.', 'Water through a meter can serve more than the zone it is linked to.'],
      observedAt: last === null ? null : new Date(last).toISOString(),
      support: { intervals: n, unreadable: unknown, meters: meters.length },
      nextCheck: unknown ? 'Check the meter log for the gaps: a reset, a rollover or a failed reading.' : null,
      provisional: false,
      source: 'meter records you brought in',
    }),
    litres, at_least_litres: atLeast, unknown_intervals: unknown, days,
  };
}

// Rain over the period from the zone's own gauges or, failing those, the farm-wide ones.
export function rain(gauges, from, to) {
  if (!gauges.length) return unavailable('no_instrument');
  const own = gauges.filter((g) => g.zoneId !== null);
  const use = own.length ? own : gauges;
  const results = use.map((g) => {
    const rs = g.readings.filter(inPeriod(from, to));
    return { n: rs.length, failed: rs.filter((r) => !good(r)).length, mm: rs.filter(good).reduce((s, r) => s + r.v, 0), last: rs.at(-1)?.t ?? null };
  }).filter((x) => x.n > 0);
  if (!results.length) return unavailable('no_data');
  // The gauge with the fewest failed readings speaks; on a tie, the wettest.
  const best = results.sort((a, b) => a.failed - b.failed || b.mm - a.mm)[0];
  const mm = best.failed ? null : round(best.mm, 2);
  return {
    ...finding({
      observation: best.failed
        ? `The rain gauge has ${best.failed} reading${best.failed === 1 ? '' : 's'} that failed, so the rain total is not known.`
        : `The rain gauge recorded ${inchWords(mm)}.`,
      observedAt: best.last === null ? null : new Date(best.last).toISOString(),
      support: { readings: best.n, failed: best.failed, gauges: results.length, own_zone: own.length > 0 },
      provisional: false,
      source: 'rain gauge records you brought in',
    }),
    mm, at_least_mm: best.failed ? round(best.mm, 2) : null,
  };
}

// Each probe over the period: how many readings, how many failed, the newest good one, low and high.
export function probes(list, from, to) {
  return list.map((p) => {
    const rs = p.readings.filter(inPeriod(from, to));
    const ok = rs.filter(good);
    const latest = ok.at(-1) ?? null;
    return {
      label: p.label, depth_cm: p.depthCm, readings: rs.length, failed: rs.length - ok.length,
      latest: latest ? { theta: round(latest.v, 4), at: new Date(latest.t).toISOString() } : null,
      low: ok.length ? round(Math.min(...ok.map((r) => r.v)), 4) : null,
      high: ok.length ? round(Math.max(...ok.map((r) => r.v)), 4) : null,
    };
  });
}

// Applied depth over the verified wetted area, or why not.
export function applied(delivery, wetted) {
  if (!wetted) return unavailable('no_data', { detail: 'no_verified_wetted_area' });
  if (delivery.state !== 'shown' || delivery.litres === null) return unavailable('no_data', { detail: 'delivery_unknown' });
  const mm = round(delivery.litres / wetted.area_m2, 2);
  return {
    ...finding({
      observation: `Spread over the ${round(wetted.area_m2 / M2_PER_ACRE, 2)} acres you checked as wetted, that is ${inchWords(mm)} on average.`,
      alternatives: ['Water is not spread evenly: some of the wetted area gets more and some less.'],
      observedAt: delivery.observedAt,
      support: { wetted_area_m2: wetted.area_m2, method: wetted.method },
      provisional: false,
      source: 'meter records and the wetted area you checked',
    }),
    mm,
  };
}

// The period asked for → { from, to } | { error }
export function period(query, today) {
  const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
  const add = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const to = query.to ?? today;
  if (!isDay(to)) return { error: 'invalid_to' };
  const from = query.from ?? add(to, -(DEFAULT_DAYS - 1));
  if (!isDay(from)) return { error: 'invalid_from' };
  if (from > to) return { error: 'from_after_to' };
  if (add(from, MAX_DAYS - 1) < to) return { error: 'period_too_long' };
  return { from, to };
}
