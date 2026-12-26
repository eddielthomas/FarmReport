// =============================================================================
// irrigation-receipt/rules.mjs: one receipt per watering (RF2 combination 1, "Delivery receipt").
// -----------------------------------------------------------------------------
// What the meter delivered, whether rain fell around it, whether the shallow and deep probes
// responded (the kit's majority rule and its pre/post difference), heat and soil-electrical
// estimates only where the AGEO experimenter has qualified one, a next practical check, and
// always "Water loss: undetermined". It never says water was wasted, lost or saved
// (RF2 board: "Do not label any amount wasted").
// The response rules are the same as response-iq/rules.mjs (features may not import from
// each other's folders); keep the two alike. The 0.003 threshold and the 45 cm line between
// shallow and deep are PROVISIONAL triage settings from the kit.
// Pure.
// =============================================================================

import { finding, unavailable } from '../_rf2/shared.mjs';

export const RISE = 0.003;
export const DEEP_FROM_CM = 45;
export const L_PER_GAL = 3.785411784;
export const band = (depthCm) => (depthCm >= DEEP_FROM_CM ? 'deep' : 'shallow');
const round = (v, k = 4) => (v === null || v === undefined ? null : Math.round(v * 10 ** k) / 10 ** k + 0);
const gallons = (l) => round(l / L_PER_GAL, 0);

export const WATER_LOSS = Object.freeze({
  state: 'undetermined',
  note: 'Water loss: undetermined. Probes that did not rise do not show that water was lost or wasted. The meter shows what passed it, not where it went.',
});

export const rainState = (mm) => (mm === null || mm === undefined ? 'unknown' : mm === 0 ? 'dry' : 'rain');

// One depth: the majority rule and the pre/post difference.
export function depthResult(depthCm, probes) {
  const valid = probes.filter((p) => p.rise !== null);
  const hits = valid.filter((p) => p.rise >= RISE - 1e-12).length;
  const majority = probes.length !== 3 ? { state: 'unavailable', detail: 'needs_three_probes' }
    : valid.length !== 3 ? { state: 'unavailable', detail: 'probe_reading_missing' }
    : { state: 'shown', hits, responds: hits >= 2 };
  const pp = probes.map((p) => p.post_minus_pre).filter((v) => v !== null && v !== undefined);
  const prePost = pp.length ? { state: 'shown', mean: round(pp.reduce((s, v) => s + v, 0) / pp.length, 6), probes: pp.length } : { state: 'unavailable', detail: 'no_pre_post' };
  return { depth_cm: depthCm, band: band(depthCm), probes: probes.length, majority, pre_post: prePost };
}

// Each band's depths, and whether the band responded: yes if any depth in it does,
// no if every depth judged says no, unknown when none could be judged.
export function bands(probes) {
  const at = new Map();
  for (const p of probes) { if (!at.has(p.depth_cm)) at.set(p.depth_cm, []); at.get(p.depth_cm).push(p); }
  const ds = [...at.entries()].sort((a, b) => a[0] - b[0]).map(([d, ps]) => depthResult(d, ps));
  const of = (b) => {
    const list = ds.filter((d) => d.band === b);
    const judged = list.filter((d) => d.majority.state === 'shown');
    const responded = !judged.length ? null : judged.some((d) => d.majority.responds);
    return { depths: list, responded };
  };
  return { shallow: of('shallow'), deep: of('deep') };
}

// A qualified estimate from the experimenter, or why it is not shown.
// rows: farm.science_estimate rows for this zone and day of one kind; null when that table is not there.
export function estimate(rows, kind) {
  if (rows === null) return unavailable('no_data', { detail: 'no_estimates_yet' });
  const mine = rows.filter((r) => r.kind === kind);
  if (!mine.length) return unavailable('no_data');
  const q = mine.find((r) => r.maturity === 'QUALIFIED' && r.value !== null && r.uncertainty !== null && r.uncertainty !== undefined);
  if (!q) return mine.some((r) => r.maturity !== 'QUALIFIED' || (r.value !== null && r.uncertainty == null)) ? unavailable('not_qualified') : unavailable('no_data', { detail: mine[0].null_reason ?? null });
  const isHeat = kind === 'thermal_contrast_k';
  return {
    ...finding({
      observation: isHeat
        ? `The zone's surface read ${q.value >= 0 ? '+' : ''}${round(q.value * 1.8, 1)} °F against matched neighbours on that day's pass.`
        : `The soil-electrical estimate of moisture was ${round(q.value * 100, 1)} percent by volume.`,
      inference: null,
      alternatives: isHeat ? ['Wind, sun angle, canopy and soil all change surface heat.'] : ['Salinity, temperature and probe placement change electrical readings.'],
      observedAt: q.observed_at ? new Date(q.observed_at).toISOString() : null,
      support: { uncertainty: q.uncertainty, maturity: q.maturity, contract_version: q.contract_version },
      provisional: true,
      source: 'AGEO experimenter, qualified estimate',
    }),
    value: q.value, unit: isHeat ? 'K' : 'm3/m3',
  };
}

// The next practical check, in plain words. Rule order matters: the first that applies wins.
export function nextCheck(w, b) {
  if (w.litres === null) return 'Check the meter record for this watering: part of it could not be read.';
  const rain = rainState(w.rain_mm);
  if (rain === 'unknown') return 'No rain record covers this watering. Bring in the rain gauge record, then look again.';
  if (rain === 'rain') return 'Rain fell around this watering, so the probes cannot show the watering on its own. Compare with a watering on a dry day.';
  if (w.overlapped) return 'Another watering came within a day, so the probes show both. Compare with a watering that stood alone.';
  if (b.shallow.responded === null && b.deep.responded === null) return 'The probes could not be judged for this watering. Check they were logging, and that the meter times the start to within two hours.';
  if (b.shallow.responded === false) return 'Compare where the shallow probes sit with where the water goes, and the flow log with the meter.';
  if (b.shallow.responded && b.deep.responded === false) return 'Review the depth response: the shallow probes rose and the deep ones did not.';
  return 'Routine review.';
}

// One watering → its receipt.
export function receipt(w, probes, estimates) {
  const b = bands(probes);
  const rain = rainState(w.rain_mm);
  const deliveredFinding = w.litres === null ? unavailable('no_data', { detail: 'meter_gap' }) : {
    ...finding({
      observation: `The meter recorded ${gallons(w.litres).toLocaleString('en-US')} gallons for this watering.`,
      alternatives: ['A meter measures what passed it, not where the water went.'],
      observedAt: new Date(w.starts_at).toISOString(),
      support: { derived_from: w.derived_from },
      provisional: false,
      source: w.derived_from === 'imported' ? 'research data' : 'meter records you brought in',
    }),
    litres: w.litres,
  };
  return {
    id: w.id, zone_id: w.zone_id, day: w.day, starts_at: new Date(w.starts_at).toISOString(), origin: w.origin, derived_from: w.derived_from,
    delivered: deliveredFinding,
    rain: { state: rain, rain_mm: w.rain_mm },
    overlapped: !!w.overlapped,
    shallow: b.shallow, deep: b.deep,
    thermal: estimate(estimates, 'thermal_contrast_k'),
    electrical: estimate(estimates, 'moisture_theta'),
    next_check: nextCheck(w, b),
    water_loss: WATER_LOSS,
    provisional: true,
  };
}

// Across receipts: what the meter delivered on rain-free waterings, and how much of it went
// to waterings with no shallow response (the kit's "flagged windows"). Litres a meter could
// not read are not added in; such waterings are counted apart. Not waste.
export function summary(receipts) {
  const dry = receipts.filter((r) => r.rain.state === 'dry' && !r.overlapped);
  const known = dry.filter((r) => r.delivered.state === 'shown');
  const review = known.filter((r) => r.shallow.responded === false);
  const sum = (xs) => round(xs.reduce((s, r) => s + r.delivered.litres, 0), 1);
  return {
    waterings: receipts.length, rain_free: dry.length, meter_gaps: dry.length - known.length,
    rain_free_litres: known.length ? sum(known) : null,
    to_review: review.length, to_review_litres: review.length ? sum(review) : (known.length ? 0 : null),
    water_loss: WATER_LOSS,
  };
}
