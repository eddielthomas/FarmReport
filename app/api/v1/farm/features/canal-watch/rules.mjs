// =============================================================================
// canal-watch/rules.mjs: which canal and ditch sections to survey first. Pure, no database.
// -----------------------------------------------------------------------------
// RF2 board, row 10 ("Canal and grade watch"): ground movement, survey elevations, delivery
// balances and structure inventory -> "Prioritize survey sections. Do not infer grade from
// single LOS or identify seepage automatically."
//
// Three independent kinds of record can put a section on the survey list. Each is counted
// once; more kinds put a section earlier, they never make the reason surer (board: "Reasons
// never multiply confidence").
//
//   ground    checked ground movement (the AGEO experimenter's los_mm, read the way
//             ground-iq reads it) for the zones the section's line runs through. Counted
//             only when two or more places along the section are each at or beyond
//             ground-iq's three-sigma mark, never from one (board: "Do not infer grade
//             from single LOS").
//   survey    the customer's own elevations: the two newest records of one point (same
//             point name, same thing measured, same datum) differ by more than their
//             stated accuracies added together.
//   delivery  the customer's own water balances: water in at the top, minus water out at
//             the bottom, minus water taken out between, is more than the measurements'
//             stated accuracy allows, in two or more separate periods.
//
// Structures are context only: they are listed for the survey, never counted as a reason.
// Every mark here is a PROVISIONAL starting point, not a tested threshold. Nothing here
// says a section's grade changed, why, or where water went. With no checked ground figure
// and nothing else that can be judged, a section is not placed at all (abstain).
// =============================================================================

import { unavailable, finding } from '../_rf2/shared.mjs';

export const GROUND_KIND = 'los_mm';
export const GROUND_SIGMA = 3;          // ground-iq's exploratory review mark (RF2 kit farm.py, board GroundIQ row)
export const GROUND_MIN_PLACES = 2;     // board row 10: never from a single line-of-sight value
export const BALANCE_MIN_PERIODS = 2;   // ours: one period can be upset by water in transit or held in the channel
export const FT_PER_M = 3.280839895;
export const MM_PER_IN = 25.4;

export const LIMITS = Object.freeze({
  sections: 200, structures: 1000, surveys: 20_000, balances: 5000,
  name: 80, note: 500, label: 40, datum: 40, method: 200, point: 80,
  pathPoints: 5000, pathKm: 200,
});

export const LABEL = Object.freeze({
  key: 'needs_checking',
  text: 'Needs checking before use',
  why: 'This order has not yet been checked against surveys on real canals. Use it to choose where to survey first. It is not a finding about any section.',
});

export const CAVEAT = 'Canal and grade watch suggests which canal and ditch sections to survey first, from the records you keep here '
  + 'and, where your plan has it, ground movement our science team has checked. It does not say whether a section\'s slope or '
  + 'banks have changed, or where any water went: only a survey on the ground can tell. Ground movement is measured along the '
  + 'satellite\'s line of sight for the whole zone a section runs through, not for the canal bank itself and not straight up or '
  + 'down. Every mark used here is a provisional starting point, not a tested threshold.';

export const SECTION_KINDS = Object.freeze({ canal: 'Canal', lateral: 'Lateral', ditch: 'Ditch', drain: 'Drain' });
export const LININGS = Object.freeze({ earth: 'Earth', concrete: 'Concrete', pipe: 'Pipe', other: 'Other', unknown: 'Not recorded' });
export const STRUCTURE_KINDS = Object.freeze({
  headgate: 'Headgate', check: 'Check', turnout: 'Turnout', measuring_point: 'Measuring point',
  culvert: 'Culvert', drop: 'Drop', siphon: 'Siphon', bridge: 'Bridge', other: 'Other',
});
export const MEASURED = Object.freeze({ bed: 'bed', bank: 'bank top', water: 'water surface', structure: 'structure' });
export const SOURCES = Object.freeze({ survey: 'survey', design: 'design or as-built drawing' });

// --- small helpers ------------------------------------------------------------
const own = (o, k) => typeof k === 'string' && Object.hasOwn(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => typeof v === 'number' && Number.isFinite(v);
// Compared in millionths, so 0.1 + 0.1 against 0.2 is not decided by floating-point dust.
const micro = (x) => Math.round(x * 1e6);
const r = (x, d) => (x === null || x === undefined ? null : Math.round(x * 10 ** d) / 10 ** d);
const signed = (x, d) => (x > 0 ? `+${x.toFixed(d)}` : x.toFixed(d));
const NUMBER_WORDS = ['no', 'one', 'two', 'three'];
const words = (n) => NUMBER_WORDS[n] ?? String(n);
const plural = (n, one, many = `${one}s`) => `${words(n)} ${n === 1 ? one : many}`;
const Cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dayWords = (ymd) => {
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
export const mmToIn = (mm) => mm / MM_PER_IN;
const inches = (mm) => `${signed(mmToIn(mm), 2)} in`;
const ft = (x) => `${x.toFixed(2)} ft`;
const af = (x) => `${x >= 100 ? x.toFixed(0) : String(Math.round(x * 10) / 10)} acre-feet`;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ymdOf = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? '').slice(0, 10));

// --- input -----------------------------------------------------------------------
// Text a person typed: trimmed, one line or a paragraph, nothing Postgres cannot keep.
function text(v, { max, min = 1, optional = false, lines = false }) {
  if (v === undefined || v === null || v === '') return optional ? { value: null } : { error: true };
  if (typeof v !== 'string') return { error: true };
  const s = v.trim().replace(lines ? /[ \t]+/g : /\s+/g, ' ');
  if (!s) return optional ? { value: null } : { error: true };
  if (s.length < min || s.length > max || !s.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s)) return { error: true };
  return { value: s };
}
function number(v, { min, max, optional = false, above = false }) {
  if (v === undefined || v === null || v === '') return optional ? { value: null } : { error: true };
  if (!num(v) || v > max || (above ? v <= min : v < min)) return { error: true };
  return { value: v };
}
// A calendar day 'YYYY-MM-DD' between `from` and `to` (both 'YYYY-MM-DD').
export function day(v, { from = '1900-01-01', to, optional = false } = {}) {
  if (v === undefined || v === null || v === '') return optional ? { value: null } : { error: true };
  if (typeof v !== 'string' || !DAY_RE.test(v)) return { error: true };
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v) return { error: true };
  if (v < from || (to && v > to)) return { error: true };
  return { value: v };
}
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const todayUtc = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

// The line of a section, as GeoJSON (a LineString, or a Feature holding one), in [lon, lat].
// → { value: { type: 'LineString', coordinates } } or { error }
export function cleanPath(g) {
  const geom = isObj(g) && g.type === 'Feature' ? g.geometry : g;
  if (!isObj(geom) || geom.type !== 'LineString' || !Array.isArray(geom.coordinates)) return { error: 'invalid_path' };
  const pts = geom.coordinates;
  if (pts.length < 2 || pts.length > LIMITS.pathPoints) return { error: 'invalid_path' };
  const out = [];
  for (const p of pts) {
    if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !num(p[0]) || !num(p[1]) || Math.abs(p[0]) > 180 || Math.abs(p[1]) > 90) return { error: 'invalid_path' };
    out.push([p[0], p[1]]);
  }
  const km = pathLengthM(out) / 1000;
  if (!(km > 0)) return { error: 'invalid_path' };
  if (km > LIMITS.pathKm) return { error: 'path_too_long' };
  return { value: { type: 'LineString', coordinates: out } };
}

const EARTH_M = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
// Length in metres along [lon, lat] points (great circle between each pair).
export function pathLengthM(points) {
  let m = 0;
  for (let i = 1; i < points.length; i++) {
    const [lng1, lat1] = points[i - 1]; const [lng2, lat2] = points[i];
    const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
    m += 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  return m;
}

// A Studio line (twin geometry { type: 'polyline', points: [[lon, lat], ...] }) as a section path.
export function pathFromTwin(geometry) {
  if (!isObj(geometry) || geometry.type !== 'polyline' || !Array.isArray(geometry.points)) return { error: 'not_a_line' };
  return cleanPath({ type: 'LineString', coordinates: geometry.points });
}

export const TWIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

// POST (all) or PUT (partial: only what is given). path: GeoJSON or null (PUT: remove the line).
export function cleanSection(b, { partial = false } = {}) {
  if (!isObj(b)) return { error: 'invalid_body' };
  const out = {};
  if (!partial || b.name !== undefined) { const n = text(b.name, { max: LIMITS.name }); if (n.error) return { error: 'invalid_name' }; out.name = n.value; }
  if (!partial || b.kind !== undefined) { if (!own(SECTION_KINDS, b.kind)) return { error: 'invalid_kind' }; out.kind = b.kind; }
  if (b.lining !== undefined) { if (!own(LININGS, b.lining)) return { error: 'invalid_lining' }; out.lining = b.lining; } else if (!partial) out.lining = 'unknown';
  if (b.note !== undefined) { const n = text(b.note, { max: LIMITS.note, optional: true, lines: true }); if (n.error) return { error: 'invalid_note' }; out.note = n.value; } else if (!partial) out.note = null;
  if (b.path !== undefined && b.from_twin !== undefined) return { error: 'path_or_twin' };
  if (b.from_twin !== undefined) {
    if (typeof b.from_twin !== 'string' || !TWIN_ID_RE.test(b.from_twin)) return { error: 'invalid_twin' };
    out.from_twin = b.from_twin;
  } else if (b.path !== undefined) {
    if (b.path === null) { if (!partial) return { error: 'invalid_path' }; out.path = null; } else {
      const p = cleanPath(b.path); if (p.error) return { error: p.error }; out.path = p.value;
    }
  }
  if (partial && !Object.keys(out).length) return { error: 'nothing_to_change' };
  return { value: out };
}

export function cleanStructure(b) {
  if (!isObj(b)) return { error: 'invalid_body' };
  const name = text(b.name, { max: LIMITS.name }); if (name.error) return { error: 'invalid_name' };
  if (!own(STRUCTURE_KINDS, b.kind)) return { error: 'invalid_kind' };
  if (b.section_id !== undefined && b.section_id !== null && (typeof b.section_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.section_id))) return { error: 'invalid_section' };
  const station = number(b.station_ft, { min: 0, max: 1_000_000, optional: true }); if (station.error) return { error: 'invalid_station' };
  const note = text(b.note, { max: LIMITS.note, optional: true, lines: true }); if (note.error) return { error: 'invalid_note' };
  return { value: { name: name.value, kind: b.kind, section_id: b.section_id ? b.section_id.toLowerCase() : null, station_ft: station.value, note: note.value } };
}

// One recorded elevation. Feet, as the person entered it; the datum is their words ("NAVD 88").
export function cleanSurvey(b, now = Date.now()) {
  if (!isObj(b)) return { error: 'invalid_body' };
  const label = text(b.point_label, { max: LIMITS.label }); if (label.error) return { error: 'invalid_point' };
  if (!own(MEASURED, b.measured)) return { error: 'invalid_measured' };
  if (!own(SOURCES, b.source)) return { error: 'invalid_source' };
  const elev = number(b.elevation_ft, { min: -1500, max: 30_000 }); if (elev.error) return { error: 'invalid_elevation' };
  const acc = number(b.accuracy_ft, { min: 0, max: 50, optional: true, above: true }); if (acc.error) return { error: 'invalid_accuracy' };
  const datum = text(b.datum, { max: LIMITS.datum }); if (datum.error) return { error: 'invalid_datum' };
  const on = day(b.surveyed_on, { to: addDays(todayUtc(now), 1) }); if (on.error) return { error: 'invalid_date' };
  const station = number(b.station_ft, { min: 0, max: 1_000_000, optional: true }); if (station.error) return { error: 'invalid_station' };
  const method = text(b.method, { max: LIMITS.method, optional: true }); if (method.error) return { error: 'invalid_method' };
  return { value: {
    point_label: label.value, measured: b.measured, source: b.source, elevation_ft: elev.value, accuracy_ft: acc.value,
    datum: datum.value, surveyed_on: on.value, station_ft: station.value, method: method.value,
  } };
}

// One period's water balance, in acre-feet, with each measurement's stated accuracy (± percent).
// taken_out_af null = not recorded (never read as zero); 0 = nothing was taken out between.
export function cleanBalance(b, now = Date.now()) {
  if (!isObj(b)) return { error: 'invalid_body' };
  const today = todayUtc(now);
  const from = day(b.from_day, { to: addDays(today, 1) }); if (from.error) return { error: 'invalid_period' };
  const to = day(b.to_day, { to: addDays(today, 1) }); if (to.error) return { error: 'invalid_period' };
  if (to.value < from.value || to.value > addDays(from.value, 366)) return { error: 'invalid_period' };
  const vol = (v, optional = false) => number(v, { min: 0, max: 10_000_000, optional });
  const pct = (v) => number(v, { min: 0, max: 100, optional: true, above: true });
  const inflow = vol(b.inflow_af); if (inflow.error) return { error: 'invalid_inflow' };
  const outflow = vol(b.outflow_af); if (outflow.error) return { error: 'invalid_outflow' };
  const taken = vol(b.taken_out_af, true); if (taken.error) return { error: 'invalid_taken_out' };
  const ai = pct(b.in_accuracy_pct); const ao = pct(b.out_accuracy_pct); const at = pct(b.taken_out_accuracy_pct);
  if (ai.error || ao.error || at.error) return { error: 'invalid_accuracy' };
  const id = (v) => (v === undefined || v === null ? { value: null } : typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? { value: v.toLowerCase() } : { error: true });
  const inAt = id(b.in_structure_id); const outAt = id(b.out_structure_id);
  if (inAt.error || outAt.error) return { error: 'invalid_structure' };
  const note = text(b.note, { max: LIMITS.note, optional: true, lines: true }); if (note.error) return { error: 'invalid_note' };
  return { value: {
    from_day: from.value, to_day: to.value, inflow_af: inflow.value, outflow_af: outflow.value, taken_out_af: taken.value,
    in_accuracy_pct: ai.value, out_accuracy_pct: ao.value, taken_out_accuracy_pct: at.value,
    in_structure_id: inAt.value, out_structure_id: outAt.value, note: note.value,
  } };
}

export function cleanPlan(b, now = Date.now()) {
  if (!isObj(b)) return { error: 'invalid_body' };
  const today = todayUtc(now);
  const due = day(b.due_day, { from: addDays(today, -1), to: addDays(today, 730), optional: true });
  if (due.error) return { error: 'invalid_due_day' };
  return { value: { due_day: due.value } };
}

// --- ground ---------------------------------------------------------------------
// The same reading of a science estimate as ground-iq/rules.mjs zoneView (features may not
// import each other: keep the two alike). Only QUALIFIED figures with an uncertainty count.
export function checkedGround(row) {
  if (!row) return { state: 'none' };
  const meta = { origin: row.origin ?? null };
  if (row.value === null || row.value === undefined) return { state: 'unavailable', reason: 'no_data', ...meta };
  if (row.maturity !== 'QUALIFIED' || !(row.uncertainty > 0)) return { state: 'unavailable', reason: 'not_qualified', ...meta };
  const v = row.value; const s = row.uncertainty;
  return {
    state: 'checked', los_mm: v, sigma_mm: s, los_in: r(mmToIn(v), 3), sigma_in: r(mmToIn(s), 3),
    beyond: micro(Math.abs(v)) >= micro(GROUND_SIGMA * s),
    digest: row.source_digest ?? null, observedAt: ymdOf(row.observed_at ?? row.local_day ?? null) || null, ...meta,
  };
}

const placeWords = (p) => `${p.zone_name} ${inches(p.ground.los_mm)} (give or take ${mmToIn(p.ground.sigma_mm).toFixed(2)} in)`;

// places: [{ zone_id, zone_name, length_ft, ground: checkedGround(...) }] for the zones the line crosses.
// access: 'ok' | 'not_in_plan'. → { state, ... } with state
//   'counted'   two or more places beyond the mark, or an uneven same-export pair
//   'one_place' exactly one place beyond the mark and nothing else: never counted on its own
//   'within'    checked figures, none of the above
//   'none'      no checked figure for any zone the line crosses
//   'no_path'   the section has no line, so no zone can be matched
//   'not_in_plan'
export function groundEvidence(places, { hasPath, access = 'ok' }) {
  if (access !== 'ok') return { state: 'not_in_plan', observation: 'Ground movement is not part of your plan, so it is not used here.' };
  if (!hasPath) return { state: 'no_path', observation: 'This section has no line yet, so ground figures cannot be matched to it.' };
  const checked = places.filter((p) => p.ground.state === 'checked');
  if (!checked.length) {
    return { state: 'none', observation: places.length
      ? `No checked ground figure for the ${places.length === 1 ? 'zone' : 'zones'} this section runs through.`
      : 'This section runs through none of your zones, so no ground figure applies to it.' };
  }
  // Each place must pass the mark on its own. A difference between two places (one large
  // figure beside a quiet one) is not used: it would come close to placing a section on one
  // figure. Left for the owner to decide (docs/features/canal-watch.md).
  const beyond = checked.filter((p) => p.ground.beyond);
  const counted = beyond.length >= GROUND_MIN_PLACES;
  const observation = counted
    ? `Checked ground movement is at or beyond three times its uncertainty at ${words(beyond.length)} places along this section: ${beyond.map(placeWords).join('; ')}. Movement is along the satellite's line of sight, not straight up or down.`
    : beyond.length === 1
      ? `One place along this section (${beyond[0].zone_name}) is at or beyond three times its uncertainty. One figure alone is never used to place a section.`
      : `Checked ground figures for ${plural(checked.length, 'place')} along this section are within three times their uncertainty.`;
  return {
    state: counted ? 'counted' : beyond.length === 1 ? 'one_place' : 'within',
    observation, checked: checked.length, beyond: beyond.length,
    newest: beyond.map((p) => p.ground.observedAt).filter(Boolean).sort().at(-1) ?? null,
  };
}

// --- survey -----------------------------------------------------------------------
const pointKey = (p) => [p.point_label.toLowerCase().replace(/\s+/g, ' '), p.measured, p.datum.toLowerCase().replace(/\s+/g, '')].join('\u0001');

// points: the section's recorded elevations. For each point (same name, thing measured and
// datum) the two newest records are compared; older ones are history.
export function surveyEvidence(points) {
  const surveys = points.filter((p) => p.source === 'survey').map((p) => ymdOf(p.surveyed_on)).sort();
  const newestSurvey = surveys.at(-1) ?? null;
  if (!points.length) return { state: 'none', observation: 'No elevations recorded for this section.', newest_survey: null };
  const groups = new Map();
  for (const p of points) { const k = pointKey(p); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
  const disagree = []; let compared = 0; let noAccuracy = 0;
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    g.sort((x, y) => ymdOf(x.surveyed_on).localeCompare(ymdOf(y.surveyed_on)) || (x.source === 'design' ? -1 : 1) - (y.source === 'design' ? -1 : 1));
    const [a, b] = g.slice(-2);
    if (!(a.accuracy_ft > 0) || !(b.accuracy_ft > 0)) { noAccuracy++; continue; }
    compared++;
    const diff = b.elevation_ft - a.elevation_ft; const allow = a.accuracy_ft + b.accuracy_ft;
    if (micro(Math.abs(diff)) > micro(allow)) disagree.push({ a, b, diff, allow });
  }
  if (disagree.length) {
    const top = disagree.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff))[0];
    const at = (p) => `${ft(p.elevation_ft)} (${SOURCES[p.source]}, ${dayWords(ymdOf(p.surveyed_on))})`;
    return {
      state: 'counted', compared, disagree: disagree.length, newest_survey: newestSurvey,
      newest: disagree.map((d) => ymdOf(d.b.surveyed_on)).sort().at(-1),
      observation: `At ${plural(disagree.length, 'point')}, the two newest recorded elevations differ by more than their stated accuracies added together. `
        + `The largest: ${top.a.point_label} (${MEASURED[top.a.measured]}, ${top.a.datum}), ${at(top.a)} against ${at(top.b)}: `
        + `${Math.abs(top.diff).toFixed(2)} ft apart, more than the ${top.allow.toFixed(2)} ft their accuracies allow.`,
    };
  }
  if (compared) {
    return { state: 'within', compared, newest_survey: newestSurvey,
      observation: `${Cap(plural(compared, 'point'))} recorded more than once ${compared === 1 ? 'agrees' : 'agree'} within ${compared === 1 ? 'its' : 'their'} stated accuracy.` };
  }
  return { state: 'not_compared', newest_survey: newestSurvey, observation: noAccuracy
    ? `Elevations are recorded, but ${plural(noAccuracy, 'point')} recorded twice ${noAccuracy === 1 ? 'has' : 'have'} no stated accuracy, so ${noAccuracy === 1 ? 'it was' : 'they were'} not compared.`
    : 'Elevations are recorded, but no point has two records to compare yet.' };
}

// --- delivery ---------------------------------------------------------------------
// One period: water not accounted for = in - out - taken out between. The band is every
// measurement's stated accuracy added up (in x in%, out x out%, taken out x its %): the
// largest amount measuring alone could explain. Beyond it is "not accounted for", never "lost".
export function balanceView(b) {
  const inflow = b.inflow_af; const outflow = b.outflow_af; const taken = b.taken_out_af;
  const base = { from_day: ymdOf(b.from_day), to_day: ymdOf(b.to_day) };
  if (taken === null || taken === undefined) return { ...base, state: 'not_judged', why: 'taken_out_not_recorded', unexplained_af: null, band_af: null };
  if (!(b.in_accuracy_pct > 0) || !(b.out_accuracy_pct > 0) || (taken > 0 && !(b.taken_out_accuracy_pct > 0))) {
    return { ...base, state: 'not_judged', why: 'accuracy_not_recorded', unexplained_af: r(inflow - outflow - taken, 3), band_af: null };
  }
  const unexplained = inflow - outflow - taken;
  const band = (inflow * b.in_accuracy_pct + outflow * b.out_accuracy_pct + (taken > 0 ? taken * b.taken_out_accuracy_pct : 0)) / 100;
  const state = micro(unexplained) > micro(band) ? 'loss_beyond' : micro(-unexplained) > micro(band) ? 'gain_beyond' : 'within';
  return { ...base, state, unexplained_af: r(unexplained, 3), band_af: r(band, 3), share_of_inflow: inflow > 0 ? r(unexplained / inflow, 4) : null };
}

export function deliveryEvidence(balances) {
  if (!balances.length) return { state: 'none', observation: 'No water balances recorded for this section.' };
  const views = balances.map(balanceView);
  const losses = views.filter((v) => v.state === 'loss_beyond').sort((a, b) => a.from_day.localeCompare(b.from_day) || a.to_day.localeCompare(b.to_day));
  // Separate periods only: one that overlaps a period already counted is the same water.
  let separate = 0; let lastEnd = '';
  for (const v of losses) if (v.from_day > lastEnd) { separate++; lastEnd = v.to_day; }
  const gains = views.filter((v) => v.state === 'gain_beyond').length;
  const judged = views.filter((v) => v.state !== 'not_judged').length;
  const gainWords = gains ? ` ${Cap(plural(gains, 'period'))} ${gains === 1 ? 'shows' : 'show'} more water out than in beyond the accuracy: check the measuring points.` : '';
  if (losses.length) {
    const newest = [...losses].sort((a, b) => b.to_day.localeCompare(a.to_day))[0];
    const share = newest.share_of_inflow !== null ? `, ${Math.round(newest.share_of_inflow * 100)}% of what went in` : '';
    const top = `Newest: ${dayWords(newest.from_day)} to ${dayWords(newest.to_day)}, ${af(newest.unexplained_af)} not accounted for${share}.`;
    if (separate >= BALANCE_MIN_PERIODS) {
      return { state: 'counted', periods: separate, newest: newest.to_day,
        observation: `In ${words(separate)} separate periods, the water that went in at the top was more than what came out at the bottom and was taken out between, by more than the measurements' stated accuracy. ${top}${gainWords}` };
    }
    return { state: 'one_period', periods: separate,
      observation: `${separate === 1 && losses.length === 1 ? 'One period shows' : 'Overlapping periods show'} water not accounted for beyond the measurements' stated accuracy. ${top} `
        + 'A second, separate period is needed before this counts: water on its way between the two points, or held in the channel, can upset a single period.' + gainWords };
  }
  if (judged) {
    return { state: 'no_loss', observation: `No recorded period shows water not accounted for beyond the measurements' stated accuracy (${plural(judged, 'period')} judged).${gainWords}` };
  }
  const why = views.some((v) => v.why === 'taken_out_not_recorded') ? 'the water taken out between the two points is not recorded' : 'the accuracy of a measurement is not recorded';
  return { state: 'not_judged', observation: `Water balances are recorded, but none can be judged: ${why}.` };
}

// --- one section ------------------------------------------------------------------
const ALTERNATIVES = Object.freeze({
  ground: [
    'A change at the reference point rather than along the canal',
    'A step from equipment or processing, not the ground',
    'Seasonal swelling and shrinking of the soil',
    'Changing soil moisture or crop cover affecting the radar signal',
    'The figure is for the whole zone, not the canal bank itself',
  ],
  survey: [
    'A different benchmark or datum than the one written down',
    'A different spot measured under the same point name',
    'Silt, weeds or water on the bed when it was measured',
    'A slip in taking or writing down a reading',
    'A drawing that differs from what was built',
  ],
  delivery: [
    'More or less water held in the channel at the end of the period than at the start',
    'Water still on its way between the two measuring points',
    'A turnout or water user that was not recorded',
    'A meter or measuring structure reading high or low',
    'Evaporation, or rain falling into the channel',
  ],
});
const FAMILY = Object.freeze({ ground: 'ground movement checked by our science team', survey: 'your survey elevations', delivery: 'your water balances' });
const structureWords = (structures) => {
  if (!structures.length) return '';
  const counts = new Map();
  for (const s of structures) counts.set(s.kind, (counts.get(s.kind) ?? 0) + 1);
  return [...counts].map(([k, n]) => `${n} ${(own(STRUCTURE_KINDS, k) ? STRUCTURE_KINDS[k] : 'Other').toLowerCase()}${n === 1 ? '' : 's'}`).join(', ');
};
const list = (xs) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

// → { state: 'ranked' | 'no_signal' | 'abstain', families, ground, survey, delivery, ...finding }
export function sectionVerdict({ ground, survey, delivery, structures = [] }) {
  const families = ['ground', 'survey', 'delivery'].filter((f) => ({ ground, survey, delivery })[f].state === 'counted');
  const judged = ['counted', 'one_place', 'within'].includes(ground.state)
    || ['counted', 'within'].includes(survey.state)
    || ['counted', 'one_period', 'no_loss'].includes(delivery.state);
  const parts = { ground, survey, delivery };
  if (!families.length) {
    return judged
      ? { state: 'no_signal', families, ...parts, note: 'Nothing recorded puts this section ahead of others. That is not an all-clear: it only means nothing here passed a mark.' }
      : { state: 'abstain', families, ...parts, note: 'Not enough to place this section: there is no checked ground figure for it, and no survey or water balance that can be judged.' };
  }
  const kit = structureWords(structures);
  const newest = families.map((f) => parts[f].newest).filter(Boolean).sort().at(-1) ?? null;
  return {
    families, ...parts,
    ...finding({
      observation: families.map((f) => parts[f].observation).join(' '),
      inference: `Suggested for an early survey: ${families.length === 1 ? 'one kind' : `${words(families.length)} kinds`} of record point to this section. `
        + 'This is a reason to look, not a finding about the section.',
      alternatives: families.flatMap((f) => ALTERNATIVES[f]),
      observedAt: newest,
      support: `From ${list(families.map((f) => FAMILY[f]))}. Each kind is counted once; more kinds put a section earlier in the list, they do not make the reason surer.`,
      nextCheck: `Survey this section: take elevations at the points recorded before, on the same datum, and look over its banks${kit ? ` and structures (${kit})` : ''}.`,
      provisional: true,
      source: 'Canal and grade watch',
    }),
    state: 'ranked',
  };
}

// Ranked sections first: more kinds of record, then the one surveyed longest ago (never
// surveyed first), then by name. Then the rest by name: no signal, then not placed.
// sections: [{ name, verdict, newest_survey }] → the same objects in order, ranked ones with `rank`.
export function rankSections(sections) {
  const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }) || String(a.id ?? '').localeCompare(String(b.id ?? ''));
  const ranked = sections.filter((s) => s.verdict.state === 'ranked').sort((a, b) =>
    (b.verdict.families.length - a.verdict.families.length)
    || (a.newest_survey ? 1 : 0) - (b.newest_survey ? 1 : 0)
    || String(a.newest_survey ?? '').localeCompare(String(b.newest_survey ?? ''))
    || byName(a, b));
  ranked.forEach((s, i) => { s.rank = i + 1; });
  const rest = (st) => sections.filter((s) => s.verdict.state === st).sort(byName);
  return [...ranked, ...rest('no_signal'), ...rest('abstain'), ...rest('unavailable')];
}

// The page's summary line. abstain: nothing ranked and no checked ground figure anywhere.
export function summary(sections) {
  const n = (st) => sections.filter((s) => s.verdict.state === st).length;
  const ranked = n('ranked');
  const anyGround = sections.some((s) => ['counted', 'one_place', 'within'].includes(s.verdict.ground?.state));
  return {
    ranked, no_signal: n('no_signal'), abstain_count: n('abstain'),
    abstain: sections.length > 0 && ranked === 0 && !anyGround,
    note: !sections.length ? 'Add your canal and ditch sections to start.'
      : ranked ? `${Cap(plural(ranked, 'section'))} ${ranked === 1 ? 'is' : 'are'} suggested for an early survey.`
        : anyGround ? 'Nothing recorded puts any section ahead of the others yet. That is not an all-clear.'
          : 'Not enough to suggest an order yet. No section has a checked ground figure, and no survey or water balance points to any section. Add survey elevations or water balances, or wait for checked ground figures.',
  };
}

// Without the farm's data agreement the records are not used: every section says so.
export const noConsentVerdict = () => ({ ...unavailable('no_consent'), families: [] });
