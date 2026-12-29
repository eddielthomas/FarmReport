// =============================================================================
// canal-watch/view.mjs: the page's answer, put together from what store.mjs read. Pure.
// The rules that decide are in rules.mjs; this only arranges and rounds.
// =============================================================================

import {
  LABEL, CAVEAT, GROUND_SIGMA, GROUND_MIN_PLACES, BALANCE_MIN_PERIODS, SECTION_KINDS, LININGS, STRUCTURE_KINDS,
  checkedGround, groundEvidence, surveyEvidence, deliveryEvidence, sectionVerdict, rankSections, summary, noConsentVerdict, balanceView,
} from './rules.mjs';

const r1 = (x) => (x === null || x === undefined ? null : Math.round(x * 10) / 10);
const ymd = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : null);

export const MARKS = Object.freeze({
  ground_times_uncertainty: GROUND_SIGMA,
  ground_min_places: GROUND_MIN_PLACES,
  survey: 'the two newest records of a point differ by more than their stated accuracies added together',
  balance_min_periods: BALANCE_MIN_PERIODS,
  balance: 'water not accounted for is more than every measurement\'s stated accuracy added up',
  provisional: true,
});

export const structureOut = (s) => ({
  id: s.id, section_id: s.section_id ?? null, name: s.name, kind: s.kind,
  kind_words: Object.hasOwn(STRUCTURE_KINDS, s.kind) ? STRUCTURE_KINDS[s.kind] : 'Other',
  station_ft: s.station_ft ?? null, note: s.note ?? null,
});

export const sectionOut = (s) => ({
  id: s.id, name: s.name, kind: s.kind, kind_words: SECTION_KINDS[s.kind] ?? s.kind,
  lining: s.lining, lining_words: LININGS[s.lining] ?? s.lining, note: s.note ?? null,
  has_path: !!s.has_path, length_ft: s.has_path ? Math.round(s.length_ft) : null,
  path_from: s.path_from ?? null, from_twin_name: s.from_twin_name ?? null,
});

const placeOut = (p) => {
  const g = p.ground;
  return {
    zone_id: p.zone_id, zone_name: p.zone_name, length_ft: Math.round(p.length_ft),
    ground: g.state === 'checked'
      ? { state: 'checked', los_mm: g.los_mm, sigma_mm: g.sigma_mm, los_in: g.los_in, sigma_in: g.sigma_in, beyond: g.beyond, observedAt: g.observedAt, origin: g.origin }
      : { state: g.state, reason: g.reason ?? null, origin: g.origin ?? null },
  };
};

// The newest survey recorded on or after the day a survey was planned, if any.
const planOut = (plan, surveys) => {
  if (!plan) return null;
  const since = ymd(plan.planned_at);
  const done = surveys.filter((p) => p.source === 'survey' && ymd(p.surveyed_on) >= since).map((p) => ymd(p.surveyed_on)).sort().at(-1) ?? null;
  return { due_day: plan.due_day ?? null, planned_on: since, surveyed_since: done };
};

// → the whole answer of GET /farm/farms/:farmId/canal-watch
export function pageView({ sections, structures, plans, crossings, consent, demo = false, groundAccess, ground = new Map(), surveys = new Map(), balances = new Map() }) {
  const onSection = new Map();
  for (const s of structures) if (s.section_id) { if (!onSection.has(s.section_id)) onSection.set(s.section_id, []); onSection.get(s.section_id).push(s); }
  const out = sections.map((s) => {
    const kit = onSection.get(s.id) ?? [];
    const places = (crossings.get(s.id) ?? []).map((p) => ({ ...p, ground: consent ? checkedGround(ground.get(p.zone_id)) : { state: 'none' } }));
    const pts = consent ? surveys.get(s.id) ?? [] : [];
    const bal = consent ? balances.get(s.id) ?? [] : [];
    const base = {
      ...sectionOut(s),
      zones: places.map(placeOut),
      structures: kit.map(structureOut),
      plan: planOut(plans.get(s.id), pts),
      records: consent ? { surveys: pts.length, balances: bal.length } : null,
    };
    if (!consent) return { ...base, newest_survey: null, verdict: noConsentVerdict() };
    const ground_ = groundEvidence(places, { hasPath: !!s.has_path, access: groundAccess });
    const survey = surveyEvidence(pts);
    const delivery = deliveryEvidence(bal);
    return { ...base, newest_survey: survey.newest_survey ?? null, verdict: sectionVerdict({ ground: ground_, survey, delivery, structures: kit }) };
  });
  const ordered = rankSections(out);
  return {
    label: LABEL, validated: false, caveat: CAVEAT, marks: MARKS,
    consent, demo, ground: consent ? groundAccess : 'no_consent',
    ...(consent ? summary(ordered) : { ranked: 0, no_signal: 0, abstain_count: 0, abstain: false, note: 'This farm has not given its data agreement, so its records are not used and no order is suggested.' }),
    sections: ordered,
    structures_off_section: structures.filter((s) => !s.section_id).map(structureOut),
  };
}

// One section's records, newest first, for GET .../canal-watch/sections/:sectionId
export function recordsView({ section, structures, crossings, consent, surveys = [], balances = [] }) {
  const names = new Map(structures.map((s) => [s.id, s.name]));
  return {
    label: LABEL, consent,
    section: { ...sectionOut(section), zones: crossings.map((p) => ({ zone_id: p.zone_id, zone_name: p.zone_name, length_ft: Math.round(p.length_ft) })) },
    structures: structures.filter((s) => s.section_id === section.id).map(structureOut),
    surveys: consent ? [...surveys].reverse().slice(0, 500).map((p) => ({
      id: p.id, point_label: p.point_label, station_ft: p.station_ft ?? null, measured: p.measured, source: p.source,
      elevation_ft: p.elevation_ft, accuracy_ft: p.accuracy_ft ?? null, datum: p.datum, surveyed_on: ymd(p.surveyed_on), method: p.method ?? null, origin: p.origin,
    })) : null,
    survey_count: consent ? surveys.length : null,
    balances: consent ? [...balances].reverse().slice(0, 200).map((b) => ({
      id: b.id, from_day: ymd(b.from_day), to_day: ymd(b.to_day), inflow_af: b.inflow_af, outflow_af: b.outflow_af, taken_out_af: b.taken_out_af ?? null,
      in_accuracy_pct: b.in_accuracy_pct ?? null, out_accuracy_pct: b.out_accuracy_pct ?? null, taken_out_accuracy_pct: b.taken_out_accuracy_pct ?? null,
      in_at: b.in_structure_id ? names.get(b.in_structure_id) ?? null : null, out_at: b.out_structure_id ? names.get(b.out_structure_id) ?? null : null,
      note: b.note ?? null, origin: b.origin,
      ...(({ state, why, unexplained_af, band_af, share_of_inflow }) => ({ state, why: why ?? null, unexplained_af: r1(unexplained_af), band_af: r1(band_af), share_of_inflow: share_of_inflow ?? null }))(balanceView(b)),
    })) : null,
    balance_count: consent ? balances.length : null,
  };
}
