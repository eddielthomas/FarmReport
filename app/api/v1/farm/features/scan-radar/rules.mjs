// =============================================================================
// features/scan-radar/rules.mjs: what a stored radar reading may show, and the two
// reports (flood, all-weather change) arranged from them.
// -----------------------------------------------------------------------------
// Pure: no I/O. feature.mjs reads the rows; this decides. Unit tests:
// tests/unit/scan-radar.test.mjs.
//
// The honesty rules, checked here again for every row read back (a row stored before a
// rule existed must not slip through):
//   * below tier T1 a reading is shown only with the "Not yet qualified" label;
//   * soil moisture is never shown finer than its minimum scale, nor for a zone smaller
//     than one square of that scale;
//   * NISAR values touching days before its calibration fix are never shown;
//   * only observed values are shown; a missing value or uncertainty is never a number;
//   * moisture is shown as moisture, never as a sign that a field was watered (W-F2 is
//     exploratory only).
// =============================================================================

import {
  STORED, NISAR_VALID_FROM, isNisar, qualifiedTier, tierOf, minMoistureScale, SINGLE_DATE_FLOOR_M,
} from './contract.mjs';

// The label every reading below T1 carries. In the words of the certainty labels
// (features/certainty-labels): a level of support, never a measured accuracy.
export const NOT_QUALIFIED = Object.freeze({
  level: 'not_qualified',
  words: 'Not yet qualified',
  means: 'Our science team has not yet checked this kind of reading well enough to rely on. It is shown so you know it exists. Do not act on it alone.',
});

export const ACRES_PER_M2 = 1 / 4046.8564;
// The smallest zone a moisture reading may stand for: one square of the minimum scale.
export const moistureMinAcres = (minScaleM) => (minMoistureScale(minScaleM) ** 2) * ACRES_PER_M2;

// Starting points, not tested thresholds (docs/features/scan-radar.md).
export const RULES = Object.freeze({
  waterShare: 0.05,     // a zone is called wet on a pass when its water share is clearly above 5%
  changeDb: 1.5,        // a backscatter change clearly beyond ±1.5 dB is called a change
  changeShare: 0.10,    // or a changed share clearly above 10% of the zone
  gapDays: 10,          // an optical gap: more than 10 days without a clear crop-health pass
  spread: 2,            // "clearly": the reading ± 2 of its stated uncertainties
  historyDays: 90,      // what the panels show
  historyMax: 60,       // readings per zone in a panel
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d) => (v === null ? null : Number(v.toFixed(d)));
const ymd = (d) => new Date(d).toISOString().slice(0, 10);

// One stored row (farm.observation: measurement, value, unit, acquired_at, props) → what
// may be shown of it, or null when nothing may be. `zoneAcres` is needed for moisture.
export function present(row, { zoneAcres = null } = {}) {
  if (!row || !Object.hasOwn(STORED, row.measurement)) return null;
  const m = STORED[row.measurement];
  const d = row.props && typeof row.props === 'object' ? row.props : {};
  const value = typeof row.value === 'number' ? row.value : Number(row.value);
  if (row.value === null || row.value === undefined || !Number.isFinite(value)) return null;   // missing is not zero
  if (!(value >= m.range[0] && value <= m.range[1])) return null;
  if (d.origin !== 'observed') return null;                                                     // never simulated
  const sigma = Number(d.sigma);
  if (!(Number.isFinite(sigma) && sigma > 0)) return null;                                      // no uncertainty, no reading
  const at = row.acquired_at ? new Date(row.acquired_at) : null;
  if (!at || Number.isNaN(at.getTime())) return null;
  const date = ymd(at);
  if (isNisar(d.mission) && (date < NISAR_VALID_FROM || (d.reference_from && String(d.reference_from) < NISAR_VALID_FROM))) return null;
  if (m.moisture) {
    const min = minMoistureScale(Number(d.min_scale_m));
    if (!(Number(d.scale_m) >= min) || Number(d.scale_m) <= SINGLE_DATE_FLOOR_M) return null;
    if (!(zoneAcres !== null && zoneAcres >= moistureMinAcres(d.min_scale_m))) return null;
  }
  const tier = tierOf(d.tier);
  const qualified = qualifiedTier(tier);
  return {
    measurement: m.stored, date, acquired_at: at.toISOString(), value, sigma, unit: m.unit,
    mission: d.mission ?? null, sensor: d.sensor ?? null, pass: d.pass ?? null,
    scale_m: d.scale_m ?? null, reference_from: d.reference_from ?? null, reference_to: d.reference_to ?? null,
    tier, qualified, label: qualified ? null : NOT_QUALIFIED,
  };
}

// Why a zone shows no moisture: too small for the minimum scale, or no reading yet.
export function moistureNone(zoneAcres) {
  if (!(zoneAcres >= moistureMinAcres(null))) return 'zone_too_small';
  return 'no_reading';
}

// The newest reading of each measurement, and the history, newest first. Rows must be
// one zone's, already passed through present().
export function zoneSeries(shown, { now = Date.now() } = {}) {
  const since = ymd(now - RULES.historyDays * 86_400_000);
  const recent = shown.filter((r) => r.date >= since).sort((a, b) => (a.acquired_at < b.acquired_at ? 1 : -1));
  const latest = {};
  for (const r of recent) if (!latest[r.measurement]) latest[r.measurement] = r;
  return { latest, history: recent.slice(0, RULES.historyMax) };
}

// --- wording ------------------------------------------------------------------------

const pct = (v) => `${Math.round(v * 100)}%`;
const day = (ymdStr) => new Date(`${ymdStr}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const acresWords = (v) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US'));

// --- the flood report -----------------------------------------------------------------

// One water reading of a zone → the pass as the report shows it.
//   state: 'wet' (clearly above the mark), 'dry' (clearly below it), 'unclear'.
export function waterPass(r, acres) {
  const k = RULES.spread;
  const low = clamp(r.value - k * r.sigma, 0, 1); const high = clamp(r.value + k * r.sigma, 0, 1);
  const state = low > RULES.waterShare ? 'wet' : high < RULES.waterShare ? 'dry' : 'unclear';
  const a = acres !== null && acres > 0 ? acres : null;
  return {
    date: r.date, share: round(r.value, 3), low: round(low, 3), high: round(high, 3), sigma: round(r.sigma, 3),
    acres: a === null ? null : round(r.value * a, 1), acres_low: a === null ? null : round(low * a, 1), acres_high: a === null ? null : round(high * a, 1),
    state, mission: r.mission, pass: r.pass, tier: r.tier, qualified: r.qualified, label: r.label,
  };
}

const FLOOD_METHOD = [
  'Each pass is one radar image of the zone. Radar sees through cloud, so a cloudy day still gives a reading.',
  'The water share is the part of the zone the radar service read as open standing water. The range beside it is the reading plus or minus twice its stated uncertainty.',
  `A zone is called wet on a pass when even the low end of that range is above ${pct(RULES.waterShare)} of the zone, and dry when even the high end is below it. Anything between is unclear. The ${pct(RULES.waterShare)} mark is a starting point, not a tested threshold.`,
  'Acres are the water share times the zone\'s area. They say how much, not exactly where.',
  'Water under a dense crop canopy, and smooth wet soil, can read wrongly. A wet pass is a reason to look, not proof of damage.',
];

// g: { farm, zones: [{ name, acres, water: [presented water readings] }], radarOn } → body
export function composeFlood(g, { start, end }) {
  const from = ymd(start); const to = ymd(end);
  const zones = g.zones.map((z) => {
    const passes = z.water.filter((r) => r.date >= from && r.date <= to)
      .sort((a, b) => (a.date < b.date ? -1 : 1)).map((r) => waterPass(r, z.acres));
    const counted = passes.filter((p) => p.qualified);
    const wet = counted.filter((p) => p.state === 'wet');
    const most = wet.reduce((best, p) => (!best || p.share > best.share ? p : best), null);
    return { name: z.name, acres: z.acres === null ? null : round(z.acres, 1), passes, wet_passes: wet.length, counted: counted.length, most };
  });
  if (!zones.some((z) => z.passes.length)) return null;   // nothing to report: nobody is charged

  const highlights = [];
  for (const z of [...zones].sort((a, b) => (b.most?.share ?? -1) - (a.most?.share ?? -1))) {
    if (z.most) {
      const where = z.most.acres === null ? `${pct(z.most.share)} of the zone`
        : `about ${acresWords(z.most.acres)} acres (between ${acresWords(z.most.acres_low)} and ${acresWords(z.most.acres_high)})`;
      highlights.push(`${z.name}: standing water on ${z.wet_passes} of ${z.counted} qualified passes. The most was ${where} on ${day(z.most.date)}.`);
    }
  }
  const quiet = zones.filter((z) => z.counted && !z.wet_passes).map((z) => z.name);
  if (quiet.length) highlights.push(`No standing water clearly seen in ${quiet.join(', ')}.`);
  const unqualifiedOnly = zones.filter((z) => z.passes.length && !z.counted).map((z) => z.name);
  if (unqualifiedOnly.length) highlights.push(`Only readings not yet qualified for ${unqualifiedOnly.join(', ')}: they are listed below and not counted here.`);

  const missing = [];
  const none = zones.filter((z) => !z.passes.length).map((z) => z.name);
  if (none.length) missing.push(`No radar pass in this period for ${none.join(', ')}.`);
  if (zones.some((z) => z.passes.some((p) => !p.qualified))) missing.push('Some readings are not yet qualified by our science team. They are marked and left out of the summary.');
  missing.push('Where in each zone the water lies: the reading is a share of the zone, not a map.');
  return {
    farm: g.farm, highlights, zones, method: FLOOD_METHOD, missing,
    sources: g.sources, contract: g.contract, draft: true,
  };
}

// --- the all-weather change report ------------------------------------------------------

// Clear crop-health days (YYYY-MM-DD, sorted) → the gaps longer than RULES.gapDays inside
// [from, to], as { from, to, days, clearFrom, clearTo }: from and to are the clear days
// either side (clearFrom/clearTo true), or the period's ends. With no optical record at
// all, the whole period is one gap.
export function opticalGaps(clearDays, { from, to }) {
  const days = [...new Set(clearDays)].filter((d) => d >= from && d <= to).sort();
  const edges = [{ d: from, clear: days[0] === from }, ...days.filter((d) => d !== from && d !== to).map((d) => ({ d, clear: true })),
    { d: to, clear: days.at(-1) === to }];
  const gaps = [];
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1]; const b = edges[i];
    const n = Math.round((Date.parse(`${b.d}T00:00:00Z`) - Date.parse(`${a.d}T00:00:00Z`)) / 86_400_000);
    if (n > RULES.gapDays) gaps.push({ from: a.d, to: b.d, days: n, clearFrom: a.clear, clearTo: b.clear });
  }
  return gaps;
}
// A day inside a gap: strictly between two clear days; a period end that is not a clear day counts.
export const inGap = (date, gap) => (gap.clearFrom ? date > gap.from : date >= gap.from) && (gap.clearTo ? date < gap.to : date <= gap.to);

// One change reading → 'changed' (clearly past the mark), 'steady' (clearly within it),
// or 'unclear'.
export function changeState(r) {
  const k = RULES.spread;
  if (r.measurement === 'radar_backscatter_change') {
    const lo = Math.abs(r.value) - k * r.sigma; const hi = Math.abs(r.value) + k * r.sigma;
    return lo > RULES.changeDb ? 'changed' : hi < RULES.changeDb ? 'steady' : 'unclear';
  }
  const lo = r.value - k * r.sigma; const hi = r.value + k * r.sigma;
  return lo > RULES.changeShare ? 'changed' : hi < RULES.changeShare ? 'steady' : 'unclear';
}

const CHANGE_METHOD = [
  'The crop-health satellite cannot see through cloud. A gap is a stretch of more than 10 days with no clear crop-health pass on a zone.',
  'Radar sees through cloud. For each gap, every radar pass inside it is listed with how much the radar picture changed against the reference period the radar service compared it with.',
  `A pass is called a change when even after allowing for twice its stated uncertainty the change is beyond ${RULES.changeDb} dB, or more than ${pct(RULES.changeShare)} of the zone changed; steady when it is clearly within those marks; unclear otherwise. The marks are starting points, not tested thresholds.`,
  'A radar change can be harvest, tillage, flattened crops, standing water or wet soil. It shows that something changed, never why.',
];

// g: { farm, zones: [{ name, acres, clearDays, changes: [presented change readings] }], optical: bool } → body
export function composeAllWeather(g, { start, end }) {
  const from = ymd(start); const to = ymd(end);
  const zones = g.zones.map((z) => {
    const gaps = opticalGaps(g.optical ? z.clearDays : [], { from, to }).map((gap) => {
      const passes = z.changes.filter((r) => inGap(r.date, gap))
        .sort((a, b) => (a.date < b.date ? -1 : 1))
        .map((r) => ({
          date: r.date, measurement: r.measurement === 'radar_backscatter_change' ? 'backscatter' : 'changed_share',
          value: round(r.value, r.unit === 'dB' ? 2 : 3), sigma: round(r.sigma, r.unit === 'dB' ? 2 : 3), unit: r.unit,
          reference_from: r.reference_from, reference_to: r.reference_to,
          state: changeState(r), mission: r.mission, pass: r.pass, tier: r.tier, qualified: r.qualified, label: r.label,
        }));
      return { ...gap, passes };
    });
    return { name: z.name, acres: z.acres === null ? null : round(z.acres, 1), gaps };
  });
  if (!zones.some((z) => z.gaps.some((gap) => gap.passes.length))) return null;

  const highlights = [];
  for (const z of zones) {
    for (const gap of z.gaps) {
      // One pass can give two readings (changed share and echo): passes are counted by day.
      const days = [...new Set(gap.passes.filter((p) => p.qualified && p.state === 'changed').map((p) => p.date))];
      if (days.length) highlights.push(`${z.name}: radar saw change on ${days.length === 1 ? day(days[0]) : `${days.length} passes from ${day(days[0])}`} while the crop-health satellite had no clear view (${day(gap.from)} to ${day(gap.to)}).`);
    }
  }
  const counted = zones.flatMap((z) => z.gaps.flatMap((gap) => gap.passes.filter((p) => p.qualified)));
  if (counted.length && !highlights.length) highlights.push('No clear change seen by radar in any cloudy gap.');
  if (!counted.length) highlights.push('Only readings not yet qualified by our science team: they are listed below and not counted here.');

  const missing = [];
  if (!g.optical) missing.push('No crop-health readings were available for this report, so the whole period is treated as one gap.');
  const noGap = zones.filter((z) => !z.gaps.length).map((z) => z.name);
  if (noGap.length) missing.push(`No cloudy gap longer than ${RULES.gapDays} days for ${noGap.join(', ')}.`);
  const noRadar = zones.filter((z) => z.gaps.length && !z.gaps.some((gap) => gap.passes.length)).map((z) => z.name);
  if (noRadar.length) missing.push(`No radar pass inside the gaps for ${noRadar.join(', ')}.`);
  if (zones.some((z) => z.gaps.some((gap) => gap.passes.some((p) => !p.qualified)))) missing.push('Some readings are not yet qualified by our science team. They are marked and left out of the summary.');
  missing.push('Why anything changed: radar shows change, never its cause.');
  return { farm: g.farm, highlights, zones, method: CHANGE_METHOD, missing, sources: g.sources, contract: g.contract, draft: true, optical: g.optical };
}
