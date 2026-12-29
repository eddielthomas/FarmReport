// =============================================================================
// pump-efficiency/rules.mjs: electricity per unit of water for one pump, what it cost,
// and whether it is rising against the pump's own earlier weeks (RF2 combination 6).
// -----------------------------------------------------------------------------
// From the readings farm-instruments stores: one electricity meter (energy_kwh) and the
// water meter(s) (meter_litres) a manager linked to the pump. Nothing is filled in.
//
// 1. Each meter becomes a running count at its own reading times. Register meters count
//    the difference between good readings (a failed one in between is bridged: the register
//    kept counting); a register that went down (a reset, a rollover or a new meter) makes
//    that step unknown. Interval meters add what each reading says came through; a failed
//    reading, or readings missing (a gap of more than 1.5 of the meter's usual steps), makes
//    that step unknown. Unknown is never zero.
// 2. Matched periods: the times at which the electricity meter and every water meter all
//    have a reading, within 5 minutes (less for meters that read more often than every 20
//    minutes). Between two such times both quantities are exactly what the meters say,
//    with no share of anything worked out by us. Meters that never read at the same times
//    cannot be matched, and nothing is shown.
// 3. Totals, intensity and cost over a period count the matched periods that end in it.
//    One unknown matched period leaves the total unknown; what could be read is "at least".
//    Intensity = kWh while water was flowing ÷ m³. Electricity with no water flowing is
//    shown apart, and counted in the cost.
// 4. The rise check (SETTINGS, all provisional): it uses only steady pumping, matched
//    periods with water before and after them and no gap, at a known valve setting. Each
//    steady period of the last 14 days is compared with steady periods of the 90 days
//    before at the same valve setting (and head, when recorded) and a flow within 10%.
//    The rise is the median, over the recent periods, of their kWh per m³ against the
//    median of their matched earlier ones. Flagged at 10% or more, with enough data.
//    A reset or rollover in the last 14 days stops the check; one before it starts the
//    baseline afresh after it (the meter may have changed).
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';
import { addDays, mondayOf, daysBetween } from './time.mjs';
import { pricesOver } from './tariff.mjs';

const MIN = 60_000;
const H = 60 * MIN;
export const M3_PER_ACRE_FOOT = 1233.48183754752;
export const GAL_PER_M3 = 264.172052358148;
export const FT_PER_M = 1 / 0.3048;

// PROVISIONAL settings, chosen for this first version and not fitted to any pump. Change them here.
export const SETTINGS = Object.freeze({
  alignToleranceMin: 5,    // readings this close count as the same time ...
  alignShareOfStep: 0.25,  // ... but never more than a quarter of the shortest reading step
  gapSteps: 1.5,           // interval meters: a reading this many usual steps after the last means some are missing
  longSteps: 3,            // a matched period this many times the usual one (and an hour more) holds a gap
  recentDays: 14,          // the recent period, ending on the last day shown
  baselineDays: 90,        // the pump's own earlier days it is compared with
  flowMatch: 0.10,         // flows within 10% of each other are compared
  headMatch: 0.10,         // heads within 10%, when both are recorded
  riseFlag: 0.10,          // a rise of 10% or more is flagged
  minBaselinePeriods: 12, minBaselineDays: 3,   // for one recent period to be compared
  minRecentPeriods: 6, minRecentDays: 2,        // for the check to say anything
});

const round = (v, k = 6) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
const good = (r) => r.ok && r.v !== null && r.v !== undefined;
export const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
export const perAcreFoot = (kwhPerM3) => (kwhPerM3 === null ? null : kwhPerM3 * M3_PER_ACRE_FOOT);
const fmt = (n, d = 0) => (n === null ? 'unknown' : n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const iso = (t) => new Date(t).toISOString();

// The usual step between readings (median gap), or null with fewer than 3.
export function step(readings) {
  if (readings.length < 3) return null;
  const gaps = [];
  for (let i = 1; i < readings.length; i++) { const g = readings[i].t - readings[i - 1].t; if (g > 0) gaps.push(g); }
  return median(gaps);
}

// One meter's readings (by time, { t, v, ok, day }) → its running count at each reading time.
// → { points: [{ t, cum, unk, day }], resets: [{ at, day, before, after }], failed, missing, step }
// `unk` counts steps that could not be read; between two points with the same `unk` the
// difference in `cum` is exactly what the meter recorded.
export function series(mode, readings) {
  const points = []; const resets = [];
  let cum = 0; let unk = 0; let failed = 0; let missing = 0; let prev = null;
  const s = step(readings);
  if (mode === 'total') {
    for (const r of readings) {
      if (!good(r)) { failed++; continue; }
      if (prev) {
        const d = r.v - prev.v;
        if (d < 0) { unk++; resets.push({ at: r.t, day: r.day, before: prev.v, after: r.v }); } else cum += d;
      }
      points.push({ t: r.t, cum, unk, day: r.day });
      prev = r;
    }
  } else {
    for (const r of readings) {
      if (prev) {
        if (s !== null && r.t - prev.t > SETTINGS.gapSteps * s) { unk++; missing++; if (!good(r)) failed++; }
        else if (!good(r)) { unk++; failed++; }
        else cum += r.v;
      } else if (!good(r)) failed++;   // the first reading's interval began before anything we have
      points.push({ t: r.t, cum, unk, day: r.day });
      prev = r;
    }
  }
  return { points, resets, failed, missing, step: s };
}

// The times all meters read together. energy: a series; waters: [series]. → { boundaries, tolerance }
export function align(energy, waters) {
  const steps = [energy.step, ...waters.map((w) => w.step)].filter((x) => x !== null);
  const tol = Math.min(SETTINGS.alignToleranceMin * MIN, steps.length ? SETTINGS.alignShareOfStep * Math.min(...steps) : Infinity);
  const at = waters.map(() => 0);
  const used = waters.map(() => -1);
  const boundaries = [];
  for (const e of energy.points) {
    const ws = [];
    for (const [k, w] of waters.entries()) {
      const pts = w.points;
      while (at[k] + 1 < pts.length && pts[at[k] + 1].t <= e.t) at[k]++;
      let best = -1; let gap = Infinity;
      for (const j of [at[k], at[k] + 1]) {
        if (j < 0 || j >= pts.length || j <= used[k]) continue;
        const g = Math.abs(pts[j].t - e.t);
        if (g <= tol && g < gap) { best = j; gap = g; }
      }
      if (best === -1) break;
      ws.push(best);
    }
    if (ws.length !== waters.length) continue;
    ws.forEach((j, k) => { used[k] = j; });
    boundaries.push({ t: e.t, e, ws: ws.map((j, k) => waters[k].points[j]) });
  }
  return { boundaries, tolerance: tol };
}

// Consecutive matched times → matched periods { from, to, hours, kwh, m3, day, startDay, long }.
export function periods(boundaries) {
  const out = [];
  for (let i = 1; i < boundaries.length; i++) {
    const a = boundaries[i - 1]; const b = boundaries[i];
    const kwhKnown = a.e.unk === b.e.unk;
    const m3Known = a.ws.every((w, k) => w.unk === b.ws[k].unk);
    out.push({
      from: a.t, to: b.t, hours: (b.t - a.t) / H,
      kwh: kwhKnown ? round(b.e.cum - a.e.cum) : null,
      m3: m3Known ? round(a.ws.reduce((s, w, k) => s + (b.ws[k].cum - w.cum), 0) / 1000) : null,
      day: b.e.day, startDay: a.e.day, energyUnknown: !kwhKnown, waterUnknown: !m3Known, long: false,
    });
  }
  const usual = median(out.map((p) => p.hours));
  if (usual !== null) for (const p of out) p.long = p.hours > Math.max(SETTINGS.longSteps * usual, usual + 1);
  return out;
}

// Matched periods of one bucket → totals. A period holding a gap that began in an earlier
// bucket cannot be split, so it leaves this bucket unknown (inBucket says where it began).
export function totals(list, inBucket = () => true) {
  let kwh = 0; let m3 = 0; let kwhUnknown = 0; let m3Unknown = 0; let flowingKwh = 0; let idleKwh = 0;
  let noPower = 0; let noPowerM3 = 0; let split = 0;
  for (const p of list) {
    const straddles = p.long && !inBucket(p.startDay);
    if (straddles) split++;
    if (p.kwh === null || straddles) kwhUnknown++; else kwh += p.kwh;
    if (p.m3 === null || straddles) m3Unknown++; else m3 += p.m3;
    if (straddles || p.kwh === null || p.m3 === null) continue;
    if (p.m3 > 0) flowingKwh += p.kwh; else idleKwh += p.kwh;
    if (p.m3 > 0 && p.kwh === 0) { noPower++; noPowerM3 += p.m3; }
  }
  const known = !kwhUnknown && !m3Unknown;
  return {
    periods: list.length,
    kwh: kwhUnknown ? null : round(kwh, 3), at_least_kwh: kwhUnknown ? round(kwh, 3) : null,
    m3: m3Unknown ? null : round(m3, 3), at_least_m3: m3Unknown ? round(m3, 3) : null,
    unknown_energy: kwhUnknown, unknown_water: m3Unknown, split_gaps: split,
    kwh_flowing: known ? round(flowingKwh, 3) : null, kwh_idle: known ? round(idleKwh, 3) : null,
    kwh_per_m3: known && m3 > 0 ? round(flowingKwh / m3, 6) : null,
    water_without_power: { periods: noPower, m3: round(noPowerM3, 3) },
  };
}

// Cost of the electricity in some matched periods at the tariff as entered.
// → { state: 'shown', low, high, exact, lines, crossing, per_m3_low, per_m3_high } | unavailable
export function cost(list, versions, tz, m3) {
  if (!versions.length) return unavailable('no_data', { detail: 'no_tariff' });
  const lines = new Map(); const crossing = { kwh: 0, low: 0, high: 0, periods: 0, prices: new Map() };
  let unknown = 0; let atLeast = 0; const uncovered = [];
  for (const p of list) {
    if (p.kwh === null) { unknown++; continue; }
    if (p.kwh === 0) continue;
    const { prices, none } = pricesOver(versions, tz, p.from, p.to);
    if (none) { uncovered.push(p.day); continue; }
    if (prices.length === 1) {
      const x = prices[0];
      const l = lines.get(x.key) ?? { label: x.label, price_text: x.text, price: x.price, effective_from: x.from, kwh: 0, cost: 0 };
      l.kwh += p.kwh; l.cost += p.kwh * x.price;
      lines.set(x.key, l);
      atLeast += p.kwh * x.price;
    } else {
      const lo = Math.min(...prices.map((x) => x.price)); const hi = Math.max(...prices.map((x) => x.price));
      crossing.kwh += p.kwh; crossing.low += p.kwh * lo; crossing.high += p.kwh * hi; crossing.periods++;
      for (const x of prices) crossing.prices.set(x.key, { label: x.label, price_text: x.text, effective_from: x.from });
      atLeast += p.kwh * lo;
    }
  }
  if (uncovered.length) return unavailable('no_data', { detail: 'tariff_gap', first_day: uncovered.sort()[0], last_day: uncovered.at(-1) });
  if (unknown) return unavailable('no_data', { detail: 'energy_unknown', unknown_periods: unknown, at_least: round(atLeast, 2) });
  const fixed = [...lines.values()].sort((a, b) => b.kwh - a.kwh)
    .map((l) => ({ ...l, kwh: round(l.kwh, 3), cost: round(l.cost, 4) }));
  const base = fixed.reduce((s, l) => s + l.cost, 0);
  const low = round(base + crossing.low, 4); const high = round(base + crossing.high, 4);
  return {
    state: 'shown', low, high, exact: crossing.periods === 0,
    lines: fixed,
    crossing: crossing.periods ? { kwh: round(crossing.kwh, 3), low: round(crossing.low, 4), high: round(crossing.high, 4), periods: crossing.periods, prices: [...crossing.prices.values()] } : null,
    per_m3_low: m3 ? round(low / m3, 6) : null, per_m3_high: m3 ? round(high / m3, 6) : null,
    basis: 'The tariff as you entered it: energy charges only.',
  };
}

// The valve setting in force at an instant: the latest recorded at or before it, or null.
export function settingAt(settings, t) {
  let s = null;
  for (const x of settings) { if (x.fromMs <= t) s = x; else break; }
  return s;
}
const sameSetting = (a, b) => {
  if (a === null || b === null) return a === b;
  if (a.valve.trim().toLowerCase().replace(/\s+/g, ' ') !== b.valve.trim().toLowerCase().replace(/\s+/g, ' ')) return false;
  if ((a.head_m === null) !== (b.head_m === null)) return false;
  return a.head_m === null || Math.abs(a.head_m - b.head_m) <= SETTINGS.headMatch * Math.max(a.head_m, b.head_m);
};

// Steady pumping: water known and flowing before, during and after, no gap, one valve setting throughout.
export function steady(list, settings) {
  const out = [];
  for (let i = 1; i + 1 < list.length; i++) {
    const [b, p, a] = [list[i - 1], list[i], list[i + 1]];
    if (p.long || b.long || a.long || p.kwh === null || p.m3 === null || !(p.m3 > 0) || !(p.kwh > 0)) continue;
    if (!(b.m3 > 0) || !(a.m3 > 0)) continue;
    const s = settingAt(settings, p.from);
    if (settingAt(settings, p.to - 1) !== s) continue;
    out.push({ ...p, flow: p.m3 / p.hours, intensity: p.kwh / p.m3, setting: s });
  }
  return out;
}

const ALTERNATIVES = Object.freeze([
  'A lower water level in the well, or a higher pressure where the water goes, makes the pump lift against more head.',
  'A partly closed valve, a clogged screen or filter, or a different set of zones open moves the pump away from its usual point.',
  'Wear in the pump or the motor uses more electricity for the same water.',
  'A water meter that reads low, or an electricity meter that also counts something else, changes the figure without the pump changing.',
]);

// Recent steady pumping against the pump's own earlier steady pumping at similar flow.
// all: every matched period; resets: [{ at, day }] of all the pump's meters; endDay: the last day shown.
export function trend(all, settings, resets, endDay) {
  const S = SETTINGS;
  const recentFrom = addDays(endDay, -(S.recentDays - 1));
  const baselineFrom = addDays(recentFrom, -S.baselineDays);
  const baselineTo = addDays(recentFrom, -1);
  const window = { recent_from: recentFrom, recent_to: endDay, baseline_from: baselineFrom, baseline_to: baselineTo };
  const inRecent = resets.filter((r) => r.day >= recentFrom && r.day <= endDay);
  if (inRecent.length) return unavailable('no_data', { detail: 'meter_reset_recent', reset_day: inRecent[0].day, window });
  // The latest reset before the recent days: the baseline uses only what came after it.
  const before = resets.filter((r) => r.day < recentFrom && r.day >= baselineFrom).sort((a, b) => b.at - a.at)[0] ?? null;
  const usable = steady(all, settings);
  const recent = usable.filter((p) => p.day >= recentFrom && p.day <= endDay);
  const baseline = usable.filter((p) => p.day >= baselineFrom && p.day <= baselineTo && (!before || p.from >= before.at));
  if (!recent.length) return unavailable('no_data', { detail: 'no_recent_pumping', window });
  const compared = []; const matchedBase = new Set();
  for (const s of recent) {
    const m = baseline.filter((b) => sameSetting(b.setting, s.setting) && Math.abs(b.flow - s.flow) <= S.flowMatch * s.flow);
    if (m.length < S.minBaselinePeriods || new Set(m.map((b) => b.day)).size < S.minBaselineDays) continue;
    const ref = median(m.map((b) => b.intensity));
    m.forEach((b) => matchedBase.add(b));
    compared.push({ ...s, ratio: s.intensity / ref });
  }
  const support = {
    recent_periods: recent.length, compared_periods: compared.length, compared_days: new Set(compared.map((p) => p.day)).size,
    baseline_periods: matchedBase.size, baseline_days: new Set([...matchedBase].map((b) => b.day)).size,
    baseline_restarted_after_reset: before ? before.day : null,
    settings_recorded: settings.length > 0,
    head_recorded: compared.some((p) => p.setting?.head_m !== null && p.setting?.head_m !== undefined),
    thresholds: { rise: S.riseFlag, flow_within: S.flowMatch, head_within: S.headMatch, min_recent_periods: S.minRecentPeriods, min_recent_days: S.minRecentDays, min_baseline_periods: S.minBaselinePeriods, min_baseline_days: S.minBaselineDays },
  };
  if (compared.length < S.minRecentPeriods || support.compared_days < S.minRecentDays) return unavailable('no_data', { detail: 'not_enough_comparable', window, support });
  const rise = median(compared.map((p) => p.ratio)) - 1;
  const recentI = median(compared.map((p) => p.intensity));
  const baseI = median([...matchedBase].map((b) => b.intensity));
  const flows = compared.map((p) => p.flow);
  const flagged = rise >= S.riseFlag;
  const pct = Math.round(Math.abs(rise) * 100);
  const words = pct === 0 ? 'the same as' : rise > 0 ? `${pct}% more than` : `${pct}% less than`;
  const span = (a, b) => `${shortDay(a)} to ${shortDay(b)}`;
  const last = compared.reduce((m, p) => Math.max(m, p.to), -Infinity);
  return {
    ...finding({
      observation: `In steady pumping from ${span(recentFrom, endDay)}, the pump used ${fmt(perAcreFoot(recentI))} kWh per acre-foot, ${words} its own ${fmt(perAcreFoot(baseI))} kWh per acre-foot from ${span(baselineFrom, baselineTo)} at similar flow${support.settings_recorded ? ' and the same valve setting' : ''}.`,
      inference: flagged ? 'The pump is using more electricity for the same water than it did.' : null,
      alternatives: [...ALTERNATIVES, ...(support.settings_recorded ? [] : ['No valve setting is recorded, so a change of valve setting looks the same as a change in the pump.']),
        ...(support.head_recorded ? [] : ['Head is not recorded, so similar flow is taken to mean similar head; it may not be.'])],
      observedAt: iso(last),
      support,
      nextCheck: flagged ? 'Compare the pressure gauge and the pumping water level with earlier readings, check the screen and filters, and consider a pump efficiency test before changing anything.' : null,
      provisional: true,
      source: 'electricity and water meter records you brought in, and the valve settings you recorded',
    }),
    flagged, direction: flagged ? 'rose' : rise <= -S.riseFlag ? 'fell' : 'steady', rise: round(rise, 4),
    recent_kwh_per_m3: round(recentI, 6), baseline_kwh_per_m3: round(baseI, 6),
    flow_m3_per_h: { low: round(Math.min(...flows), 3), high: round(Math.max(...flows), 3) },
    window,
  };
}

export const shortDay = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// The period's totals as a finding, or why not.
export function totalsFinding(t, { from, to }, last) {
  if (!t.periods) return unavailable('no_data', { detail: 'no_matched_readings' });
  const af = (m3) => fmt(m3 / M3_PER_ACRE_FOOT, 2);
  const unknown = t.kwh === null || t.m3 === null;
  const observation = unknown
    ? `Some of the meter record from ${shortDay(from)} to ${shortDay(to)} could not be read (${[
      t.unknown_energy ? `electricity: ${t.unknown_energy} period${t.unknown_energy === 1 ? '' : 's'}` : null,
      t.unknown_water ? `water: ${t.unknown_water} period${t.unknown_water === 1 ? '' : 's'}` : null].filter(Boolean).join('; ')}), so the totals are not known. What could be read comes to at least ${fmt(t.kwh ?? t.at_least_kwh, 1)} kWh and ${af(t.m3 ?? t.at_least_m3)} acre-feet.`
    : t.m3 > 0
      ? `From ${shortDay(from)} to ${shortDay(to)} the meters recorded ${af(t.m3)} acre-feet (${fmt(t.m3 * GAL_PER_M3)} gallons) of water and ${fmt(t.kwh, 1)} kWh of electricity: ${fmt(perAcreFoot(t.kwh_per_m3))} kWh per acre-foot while water was flowing.`
      : `From ${shortDay(from)} to ${shortDay(to)} the water meters recorded no water. The electricity meter recorded ${fmt(t.kwh, 1)} kWh.`;
  return {
    ...finding({
      observation,
      alternatives: ['A meter measures what passed it; a meter that reads high or low moves this figure too.', 'The electricity meter may also count other things on the same supply.'],
      observedAt: last === null ? null : iso(last),
      support: { periods: t.periods, unknown_energy: t.unknown_energy, unknown_water: t.unknown_water, split_gaps: t.split_gaps },
      nextCheck: unknown ? 'Check both meter logs for the gaps: a reset, a rollover, a failed reading or readings missing.' : null,
      provisional: false,
      source: 'electricity and water meter records you brought in',
    }),
    ...t,
  };
}

// Week rows (Monday to Sunday, cut to the period), each with its totals and cost.
export function weeks(list, period, versions, tz) {
  const rows = [];
  for (let w = mondayOf(period.from); w <= period.to; w = addDays(w, 7)) {
    const from = w < period.from ? period.from : w;
    const to = addDays(w, 6) > period.to ? period.to : addDays(w, 6);
    const mine = list.filter((p) => p.day >= from && p.day <= to);
    const t = totals(mine, (d) => d >= from && d <= to);
    const c = !t.periods ? null : t.kwh === null ? { state: 'unavailable', detail: 'energy_unknown' } : cost(mine, versions, tz, t.m3);
    rows.push({
      from, to, periods: t.periods, kwh: t.kwh, m3: t.m3, kwh_per_m3: t.kwh_per_m3,
      at_least_kwh: t.at_least_kwh, at_least_m3: t.at_least_m3,
      cost: c?.state === 'shown' ? { low: c.low, high: c.high, exact: c.exact } : null,
      cost_detail: c && c.state !== 'shown' ? c.detail : null,
    });
  }
  return rows;
}

// The whole period for one pump. readings by meter label; returns totals, cost, weeks, trend.
// pump: { energy: { mode, readings }, waters: [{ mode, readings }], settings: [{ fromMs, valve, head_m }] }
export function analyse({ energy, waters, settings }, period, versions, tz) {
  const e = series(energy.mode, energy.readings);
  const ws = waters.map((w) => series(w.mode, w.readings));
  const { boundaries, tolerance } = align(e, ws);
  const all = periods(boundaries);
  const resets = [...e.resets.map((r) => ({ ...r, meter: 'electricity' })), ...ws.flatMap((w) => w.resets.map((r) => ({ ...r, meter: 'water' })))];
  const meters = {
    electricity: { readings: energy.readings.length, failed: e.failed, missing: e.missing, resets: e.resets.length, step_min: e.step === null ? null : round(e.step / MIN, 1) },
    water: ws.map((w, i) => ({ readings: waters[i].readings.length, failed: w.failed, missing: w.missing, resets: w.resets.length, step_min: w.step === null ? null : round(w.step / MIN, 1) })),
    matched_times: boundaries.length, tolerance_min: round(tolerance / MIN, 2),
  };
  if (energy.readings.length && waters.every((w) => w.readings.length) && boundaries.length < 2) {
    const none = unavailable('no_data', { detail: 'meters_not_aligned' });
    return { meters, totals: none, cost: none, weeks: [], trend: none };
  }
  const inPeriod = all.filter((p) => p.day >= period.from && p.day <= period.to);
  const t = totals(inPeriod, (d) => d >= period.from && d <= period.to);
  const last = inPeriod.length ? inPeriod.at(-1).to : null;
  const tf = totalsFinding(t, period, last);
  let c;
  if (!inPeriod.length) c = unavailable('no_data', { detail: 'no_matched_readings' });
  else if (!versions.length) c = unavailable('no_data', { detail: 'no_tariff' });
  else if (t.kwh === null) {
    // What the readable part cost at least (a gap that began before the period is left out).
    const readable = inPeriod.filter((p) => p.kwh !== null && !(p.long && p.startDay < period.from));
    const partial = cost(readable, versions, tz, null);
    c = unavailable('no_data', { detail: 'energy_unknown', at_least: partial.state === 'shown' ? partial.low : null });
  } else c = cost(inPeriod, versions, tz, t.m3);
  return {
    meters, totals: tf, cost: c,
    weeks: inPeriod.length ? weeks(inPeriod, period, versions, tz) : [],
    trend: trend(all.filter((p) => p.day <= period.to), settings, resets, period.to),
    days_shown: daysBetween(period.from, period.to) + 1,
  };
}
