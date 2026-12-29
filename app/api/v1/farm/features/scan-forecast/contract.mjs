// =============================================================================
// scan-forecast/contract.mjs: the DRAFT forecast document, checked, and the honesty rules.
// -----------------------------------------------------------------------------
// DRAFT: to be confirmed with the gateway owner. The shape is ours (docs/features/
// scan-forecast.md, "The draft data contract"); the gateway has not agreed to it yet.
// Schema 'farm.forecast.v0', version 0.1.x. A 0.x schema is never treated as final.
//
// Pure: no database, no network, no clock (now is passed in).
//
//   check(doc, labels)   the whole document, field by field: { ok, forecasts } | { ok:false, error, at }
//   present(row, opts)   one stored forecast as a screen or report may show it, or why not
//   toSignals(doc)       the same forecasts in farm.signal.v1 form (value is always null)
//
// The honesty rules live here, in one place, and each has a unit test
// (tests/unit/scan-forecast.test.mjs):
//   1. Always ranges, never single numbers. A forecast is a low and a high end (p10 and
//      p90). A document that gives one number, or a range with no width, is refused.
//      The middle (p50) is kept but never shown on its own.
//   2. Nothing below tier T1 is shown unless the gateway itself labels it
//      'not_yet_qualified'. Shown, it always carries that label. An unknown tier counts
//      as below T1.
//   3. Too little history: abstain plainly. Fewer than MIN_SEASONS seasons, or history
//      not stated, gives no range at all, only the reason.
//   4. Missing is not zero. A part that is not there stays null with its reason. A real 0
//      given by the gateway stays 0.
//   5. Simulated (and public reference) forecasts are never shown on a customer's farm.
//      Only an account marked as a demo (platform.demo_account) sees them, labelled.
// =============================================================================

export const SCHEMA = 'farm.forecast.v0';
export const CONTRACT_VERSION = '0.1.0';
const VERSION_RE = /^0\.1\.[0-9]{1,3}$/;
export const DRAFT_NOTE = 'DRAFT: to be confirmed with the gateway owner.';

// AlphaGeo's qualification tiers, lowest first ('T0' is development work, not qualified).
// The names follow AlphaGeo's tier vocabulary; which one a forecast reaches is the
// gateway's statement, never ours. DRAFT: the gateway owner confirms the list.
export const TIERS = Object.freeze(['T0', 'T1_L', 'T1_F', 'T2_COMPONENT', 'T2_SCIENCE_CORE', 'T2_PRODUCT', 'RWR_OPERATIONAL']);
export const FIRST_QUALIFIED = 'T1_L';
export const atLeastT1 = (tier) => TIERS.indexOf(tier) >= TIERS.indexOf(FIRST_QUALIFIED);
export const NOT_YET_QUALIFIED = 'not_yet_qualified';

export const VARIABLES = Object.freeze(['greenness', 'harvest_window', 'yield']);
export const ORIGINS = Object.freeze(['observed', 'public_reference', 'simulated']);
export const ABSTAIN = Object.freeze({
  too_little_history: 'Not enough past seasons for this field to forecast it yet.',
  no_crop: 'We do not know what is planted in this field, so there is nothing to forecast.',
  no_coverage: 'The forecast service does not cover this field.',
  not_applicable: 'This kind of forecast does not apply to this field.',
});

// Starting point, not a measurement: three seasons is the fewest from which a season's
// shape can be compared with others at all. docs/features/scan-forecast.md says why.
export const MIN_SEASONS = 3;
// How far ahead a forecast may reach. Longer is refused as not credible for this data.
export const MAX_HORIZON_DAYS = 400;
export const MAX_STEPS = 120;
export const MAX_FORECASTS = 1000;
const MAX_TEXT = 300;
const MAX_LIST = 20;

// Yield units we can read, and what one acre of each adds up to.
//   t/ha (metric tonnes per hectare) is turned into US short tons per acre.
export const YIELD_UNITS = Object.freeze({
  'bu/ac': { total: 'bu', perAcre: 1 },
  'ton/ac': { total: 'ton', perAcre: 1 },
  'cwt/ac': { total: 'cwt', perAcre: 1 },
  't/ha': { total: 'ton', perAcre: 1000 / 907.18474 / 2.4710538 },
});
// Greenness is the same index the crop-health scan reads (NDVI, -1 to 1).
const NDVI = [-1, 1];

// --- small checks ------------------------------------------------------------------
class Refused extends Error { constructor(error, at) { super(error); this.error = error; this.at = at; } }
const refuse = (error, at) => { throw new Refused(error, at); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isText = (v, max = MAX_TEXT) => typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const DAY_RE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
export const isDay = (v) => typeof v === 'string' && DAY_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
  && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
const isInstant = (v) => typeof v === 'string' && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && !Number.isNaN(Date.parse(v));
const dayNum = (d) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const only = (o, keys, at) => { for (const k of Object.keys(o)) if (!keys.includes(k)) refuse('unexpected_field', `${at}.${k}`); };
const need = (o, keys, at) => { for (const k of keys) if (!Object.hasOwn(o, k)) refuse('missing_field', `${at}.${k}`); };

// A single number where a range belongs is refused by name: it is the rule that matters most.
const POINT_KEYS = ['value', 'point', 'estimate', 'mean', 'median'];
function noPoint(o, at) {
  for (const k of POINT_KEYS) if (Object.hasOwn(o, k)) refuse('point_not_range', `${at}.${k}`);
}

// { p10, p50?, p90 }: numbers, in order, with width. → { p10, p50, p90 } (p50 null when absent)
function range(o, at, [min, max] = [-Infinity, Infinity]) {
  if (!isObj(o)) refuse('invalid_value', at);
  noPoint(o, at);
  only(o, ['p10', 'p50', 'p90', 'date', 'crop', 'unit', 'season', 'interval'], at);
  need(o, ['p10', 'p90'], at);
  for (const k of ['p10', 'p50', 'p90']) {
    if (k === 'p50' && (o.p50 === undefined || o.p50 === null)) continue;
    if (!isNum(o[k]) || o[k] < min || o[k] > max) refuse('invalid_value', `${at}.${k}`);
  }
  const mid = o.p50 ?? null;
  if (!(o.p10 <= o.p90) || (mid !== null && !(o.p10 <= mid && mid <= o.p90))) refuse('range_out_of_order', at);
  if (o.p10 === o.p90) refuse('point_not_range', at);
  if (o.interval !== undefined && o.interval !== 'p10_p90') refuse('invalid_value', `${at}.interval`);
  return { p10: o.p10, p50: mid, p90: o.p90 };
}

function horizon(o, at, issuedDay) {
  if (!isObj(o)) refuse('invalid_value', at);
  only(o, ['from', 'to'], at); need(o, ['from', 'to'], at);
  if (!isDay(o.from)) refuse('invalid_value', `${at}.from`);
  if (!isDay(o.to)) refuse('invalid_value', `${at}.to`);
  if (dayNum(o.to) < dayNum(o.from)) refuse('range_out_of_order', at);
  if (dayNum(o.to) - dayNum(issuedDay) > MAX_HORIZON_DAYS) refuse('horizon_too_long', at);
  return { from: o.from, to: o.to };
}

// A variable is a forecast, an abstention, or null (not given, and so missing).
function abstention(o, at) {
  only(o, ['abstain', 'detail'], at);
  if (!Object.hasOwn(ABSTAIN, o.abstain)) refuse('invalid_value', `${at}.abstain`);
  if (o.detail !== undefined && o.detail !== null && !isText(o.detail)) refuse('invalid_value', `${at}.detail`);
  return { abstain: o.abstain };
}

function greenness(o, at, issuedDay) {
  if (Object.hasOwn(o, 'abstain')) return abstention(o, at);
  noPoint(o, at);
  only(o, ['horizon', 'interval', 'steps'], at); need(o, ['horizon', 'steps'], at);
  if (o.interval !== undefined && o.interval !== 'p10_p90') refuse('invalid_value', `${at}.interval`);
  const h = horizon(o.horizon, `${at}.horizon`, issuedDay);
  if (!Array.isArray(o.steps) || o.steps.length < 1 || o.steps.length > MAX_STEPS) refuse('invalid_value', `${at}.steps`);
  let last = -Infinity;
  const steps = o.steps.map((s, i) => {
    const a = `${at}.steps[${i}]`;
    if (!isObj(s) || !isDay(s.date)) refuse('invalid_value', `${a}.date`);
    if (dayNum(s.date) <= last) refuse('range_out_of_order', `${a}.date`);
    if (dayNum(s.date) < dayNum(h.from) || dayNum(s.date) > dayNum(h.to)) refuse('outside_horizon', `${a}.date`);
    last = dayNum(s.date);
    return { date: s.date, ...range(s, a, NDVI) };
  });
  return { horizon: h, steps };
}

function harvestWindow(o, at, issuedDay) {
  if (Object.hasOwn(o, 'abstain')) return abstention(o, at);
  noPoint(o, at);
  only(o, ['crop', 'p10', 'p50', 'p90', 'interval'], at); need(o, ['crop', 'p10', 'p90'], at);
  if (!isText(o.crop, 60)) refuse('invalid_value', `${at}.crop`);
  if (o.interval !== undefined && o.interval !== 'p10_p90') refuse('invalid_value', `${at}.interval`);
  for (const k of ['p10', 'p50', 'p90']) {
    if (k === 'p50' && (o.p50 === undefined || o.p50 === null)) continue;
    if (!isDay(o[k])) refuse('invalid_value', `${at}.${k}`);
  }
  const [a, m, b] = [dayNum(o.p10), o.p50 ? dayNum(o.p50) : null, dayNum(o.p90)];
  if (!(a <= b) || (m !== null && !(a <= m && m <= b))) refuse('range_out_of_order', at);
  if (a === b) refuse('point_not_range', at);
  if (b - dayNum(issuedDay) > MAX_HORIZON_DAYS) refuse('horizon_too_long', at);
  return { crop: o.crop.toLowerCase(), p10: o.p10, p50: o.p50 ?? null, p90: o.p90 };
}

function yieldOf(o, at) {
  if (Object.hasOwn(o, 'abstain')) return abstention(o, at);
  if (!isObj(o)) refuse('invalid_value', at);
  need(o, ['crop', 'unit', 'season'], at);
  if (!isText(o.crop, 60)) refuse('invalid_value', `${at}.crop`);
  if (!Object.hasOwn(YIELD_UNITS, o.unit)) refuse('unknown_unit', `${at}.unit`);
  if (!Number.isInteger(o.season) || o.season < 2000 || o.season > 2100) refuse('invalid_value', `${at}.season`);
  const r = range(o, at, [0, 1e6]);
  return { crop: o.crop.toLowerCase(), unit: o.unit, season: o.season, ...r };
}

function oneForecast(f, at, labels, issuedDay) {
  if (!isObj(f)) refuse('invalid_value', at);
  only(f, ['zone', 'origin', 'qualification', 'history', 'basis', ...VARIABLES], at);
  need(f, ['zone', 'origin', 'qualification', 'history', 'basis'], at);
  if (typeof f.zone !== 'string' || !labels.has(f.zone)) refuse('unknown_zone', `${at}.zone`);
  if (!ORIGINS.includes(f.origin)) refuse('invalid_value', `${at}.origin`);
  const q = f.qualification;
  if (!isObj(q)) refuse('invalid_value', `${at}.qualification`);
  only(q, ['tier', 'label', 'contract'], `${at}.qualification`); need(q, ['tier'], `${at}.qualification`);
  // An unknown tier is kept as given (shown as below T1); it is not refused, so a new tier
  // name from the gateway does not stop the rest. It must still be short plain text.
  if (!isText(q.tier, 40)) refuse('invalid_value', `${at}.qualification.tier`);
  if (q.label !== undefined && q.label !== null && q.label !== NOT_YET_QUALIFIED) refuse('invalid_value', `${at}.qualification.label`);
  if (q.contract !== undefined && q.contract !== null && !isText(q.contract, 120)) refuse('invalid_value', `${at}.qualification.contract`);
  const h = f.history;
  if (h !== null) {
    if (!isObj(h)) refuse('invalid_value', `${at}.history`);
    only(h, ['seasons', 'first_season'], `${at}.history`);
    if (h.seasons !== null && !(Number.isInteger(h.seasons) && h.seasons >= 0 && h.seasons <= 100)) refuse('invalid_value', `${at}.history.seasons`);
    if (h.first_season !== undefined && h.first_season !== null && !(Number.isInteger(h.first_season) && h.first_season >= 1980 && h.first_season <= 2100)) refuse('invalid_value', `${at}.history.first_season`);
  }
  const b = f.basis;
  if (!isObj(b)) refuse('invalid_value', `${at}.basis`);
  only(b, ['inputs', 'method'], `${at}.basis`); need(b, ['inputs'], `${at}.basis`);
  if (!Array.isArray(b.inputs) || b.inputs.length < 1 || b.inputs.length > MAX_LIST || !b.inputs.every((s) => isText(s))) refuse('invalid_value', `${at}.basis.inputs`);
  if (b.method !== undefined && b.method !== null && !isText(b.method)) refuse('invalid_value', `${at}.basis.method`);

  const out = {
    zone: f.zone, origin: f.origin,
    tier: q.tier, label: q.label ?? null, qualification_contract: q.contract ?? null,
    history_seasons: h?.seasons ?? null, first_season: h?.first_season ?? null,
    basis: { inputs: [...b.inputs], method: b.method ?? null },
    variables: {},
  };
  let any = false;
  for (const v of VARIABLES) {
    if (f[v] === undefined || f[v] === null) { out.variables[v] = null; continue; }   // missing stays missing
    if (!isObj(f[v])) refuse('invalid_value', `${at}.${v}`);
    any = true;
    out.variables[v] = v === 'greenness' ? greenness(f[v], `${at}.${v}`, issuedDay)
      : v === 'harvest_window' ? harvestWindow(f[v], `${at}.${v}`, issuedDay) : yieldOf(f[v], `${at}.${v}`);
  }
  if (!any) refuse('no_forecast', at);
  return out;
}

// doc: the gateway's answer. labels: the zone labels we sent (z1, z2, …), a Set.
// → { ok: true, issued_at, model, forecasts: [...] } | { ok: false, error, at }
export function check(doc, labels) {
  try {
    if (!isObj(doc)) refuse('invalid_document', '$');
    only(doc, ['schema', 'version', 'issued_at', 'model', 'forecasts'], '$');
    need(doc, ['schema', 'version', 'issued_at', 'model', 'forecasts'], '$');
    if (doc.schema !== SCHEMA) refuse('wrong_schema', '$.schema');
    if (typeof doc.version !== 'string' || !VERSION_RE.test(doc.version)) refuse('unsupported_version', '$.version');
    if (!isInstant(doc.issued_at)) refuse('invalid_value', '$.issued_at');
    const m = doc.model;
    if (!isObj(m)) refuse('invalid_value', '$.model');
    only(m, ['name', 'version'], '$.model'); need(m, ['name', 'version'], '$.model');
    if (!isText(m.name, 80)) refuse('invalid_value', '$.model.name');
    if (!isText(m.version, 80)) refuse('invalid_value', '$.model.version');
    if (!Array.isArray(doc.forecasts) || doc.forecasts.length > MAX_FORECASTS) refuse('invalid_value', '$.forecasts');
    const issuedDay = new Date(doc.issued_at).toISOString().slice(0, 10);
    const seen = new Set();
    const forecasts = doc.forecasts.map((f, i) => {
      const one = oneForecast(f, `$.forecasts[${i}]`, labels, issuedDay);
      if (seen.has(one.zone)) refuse('duplicate_zone', `$.forecasts[${i}].zone`);
      seen.add(one.zone);
      return one;
    });
    return { ok: true, version: doc.version, issued_at: new Date(doc.issued_at).toISOString(), model: { name: m.name, version: m.version }, forecasts };
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.error, at: e.at };
    throw e;
  }
}

// --- what may be shown ---------------------------------------------------------------
// row: one stored forecast for one zone and variable (store.mjs), with
//   { variable, origin, tier, label, history_seasons, abstain, ranges, crop, unit, season,
//     issued_at, model_version, basis }
// opts: { demo } true when the account is a demo account.
// → { state: 'shown', … } | { state: 'abstain', reason, words, seasons } | { state: 'withheld', reason, words }
export const WITHHELD = Object.freeze({
  simulated_only: 'Only a simulated example exists for this field. Simulated forecasts are never shown on a real farm.',
  not_qualified: 'The forecast service has not checked this forecast well enough to show it.',
  missing: 'No forecast for this yet.',
});

export function certaintyOf(row) {
  const qualified = atLeastT1(row.tier);
  return qualified
    ? { qualified: true, tier: row.tier, label: null,
      words: `The forecast service says this kind of forecast has reached its tier ${row.tier.replace('_', '-')} checks.` }
    : { qualified: false, tier: TIERS.includes(row.tier) ? row.tier : null, label: NOT_YET_QUALIFIED,
      words: 'Not yet qualified: the forecast service has not finished checking this kind of forecast against real harvests. Use it as a rough guide only.' };
}

export function present(row, { demo = false } = {}) {
  if (!row) return { state: 'withheld', reason: 'missing', words: WITHHELD.missing };
  // 5. Simulated and public reference: demo accounts only, and labelled there.
  if (row.origin !== 'observed' && !(demo && ORIGINS.includes(row.origin))) return { state: 'withheld', reason: 'simulated_only', words: WITHHELD.simulated_only };
  // 2. Below T1 only when the gateway itself calls it not yet qualified.
  if (!atLeastT1(row.tier) && row.label !== NOT_YET_QUALIFIED) return { state: 'withheld', reason: 'not_qualified', words: WITHHELD.not_qualified };
  const certainty = certaintyOf(row);
  const common = { issued_at: row.issued_at, model_version: row.model_version, origin: row.origin, certainty };
  // 3. Abstain: the gateway's own, or too little history by our rule (unknown counts as too little).
  const seasons = row.history_seasons ?? null;
  if (row.abstain) return { state: 'abstain', reason: row.abstain, words: ABSTAIN[row.abstain] ?? ABSTAIN.not_applicable, seasons, ...common };
  if (seasons === null || seasons < MIN_SEASONS) {
    return { state: 'abstain', reason: 'too_little_history', seasons, ...common,
      words: seasons === null
        ? `How many past seasons stand behind this forecast was not stated, so it is not shown. A forecast needs at least ${MIN_SEASONS}.`
        : `Only ${seasons} past season${seasons === 1 ? '' : 's'} for this field. A forecast needs at least ${MIN_SEASONS}, so none is shown.` };
  }
  // 1. Ranges only: low and high, never the middle on its own.
  const r = row.ranges;
  const basis = row.basis ?? { inputs: [], method: null };
  if (row.variable === 'greenness') {
    if (!r?.steps?.length) return { state: 'withheld', reason: 'missing', words: WITHHELD.missing };
    return { state: 'shown', ...common, seasons, basis, horizon: r.horizon,
      steps: r.steps.map((s) => ({ date: s.date, low: s.p10, high: s.p90 })) };
  }
  if (row.variable === 'harvest_window') {
    if (!r?.p10 || !r?.p90) return { state: 'withheld', reason: 'missing', words: WITHHELD.missing };
    return { state: 'shown', ...common, seasons, basis, crop: row.crop, from: r.p10, to: r.p90 };
  }
  if (row.variable === 'yield') {
    if (!isNum(r?.p10) || !isNum(r?.p90)) return { state: 'withheld', reason: 'missing', words: WITHHELD.missing };
    return { state: 'shown', ...common, seasons, basis, crop: row.crop, unit: row.unit, season: row.season, low: r.p10, high: r.p90 };
  }
  return { state: 'withheld', reason: 'missing', words: WITHHELD.missing };
}

// --- farm.signal.v1 -------------------------------------------------------------------
// The same forecasts as signal features, so the gateway's indicator surface and this
// document agree. `value` is null: a forecast has no single value (rule 1); the range is in
// p10/p90. acquiredAt is the issue time, not an observation. zoneOf maps a label to our zone.
export function toSignals(checked, zoneOf = (z) => z) {
  const features = [];
  for (const f of checked.forecasts) {
    for (const v of VARIABLES) {
      const x = f.variables[v];
      if (!x) continue;
      features.push({
        type: 'Feature', geometry: null,
        properties: {
          measurement: `forecast.${v}`, value: null, confidence: null,
          p10: x.abstain ? null : v === 'greenness' ? null : x.p10, p90: x.abstain ? null : v === 'greenness' ? null : x.p90,
          steps: v === 'greenness' && !x.abstain ? x.steps.map((s) => ({ date: s.date, p10: s.p10, p90: s.p90 })) : null,
          abstain: x.abstain ?? null, unit: x.unit ?? (v === 'greenness' ? 'index' : v === 'harvest_window' ? 'date' : null),
          tier: f.tier, category: 'forecast', source: 'alphageo', modelSource: `${checked.model.name} ${checked.model.version}`,
          acquiredAt: checked.issued_at, sceneId: null, cloudPct: null, origin: f.origin, zone: zoneOf(f.zone),
        },
      });
    }
  }
  return { type: 'FeatureCollection', features, count: features.length, schema: 'farm.signal.v1' };
}
