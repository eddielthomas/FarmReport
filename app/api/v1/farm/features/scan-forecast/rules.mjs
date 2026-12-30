// =============================================================================
// scan-forecast/rules.mjs: the yield report and the contract-risk report, worked out.
// -----------------------------------------------------------------------------
// Pure: no database, no network, no clock. feature.mjs reads what is stored, runs each
// forecast through contract.present() and passes the results in.
//
//   readContract(body)   a contracted volume the buyer typed in → { ok, value } | { error }
//   production()         per-acre range × acres, for one field
//   composeYield()       the yield report's body
//   contractStatus()     one contract: likely / at_risk / not_enough_data, and why
//   composeContract()    the contract-risk report's body
//
// Ranges only, everywhere: a body holds { low, high } pairs and never a middle value
// (tests/unit/scan-forecast.test.mjs walks every body to check). Missing stays null.
// =============================================================================

import { YIELD_UNITS, MIN_SEASONS, DRAFT_NOTE } from './contract.mjs';

export const CONTRACT_UNITS = Object.freeze({ bu: 'bushels', ton: 'tons', cwt: 'hundredweight' });
export const LIMITS = Object.freeze({ volume: 1e10, crop: 60, list: 500, body: 4096 });
export const STATUS = Object.freeze({
  likely: 'Likely to deliver',
  at_risk: 'At risk',
  not_enough_data: 'Not enough data',
});
const CROP_RE = /^[a-z][a-z .'-]{0,59}$/;

// "corn", "Sweet corn " → "sweet corn"; null when it is not a crop name we can store.
export const cropName = (s) => {
  if (typeof s !== 'string') return null;
  const c = s.trim().replace(/\s+/g, ' ').toLowerCase();
  return CROP_RE.test(c) ? c : null;
};

// { supplier_id, crop, season, volume, unit } → { ok: true, value } | { error }
export function readContract(b, uuidRe) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'body_must_be_json_object' };
  for (const k of Object.keys(b)) if (!['supplier_id', 'crop', 'season', 'volume', 'unit'].includes(k)) return { error: 'unknown_field' };
  if (typeof b.supplier_id !== 'string' || !uuidRe.test(b.supplier_id)) return { error: 'invalid_supplier_id' };
  const crop = cropName(b.crop);
  if (!crop) return { error: 'invalid_crop' };
  if (!Number.isInteger(b.season) || b.season < 2000 || b.season > 2100) return { error: 'invalid_season' };
  // A contracted volume is a real amount: more than nothing, and never guessed.
  if (typeof b.volume !== 'number' || !Number.isFinite(b.volume) || b.volume <= 0 || b.volume > LIMITS.volume) return { error: 'invalid_volume' };
  if (!Object.hasOwn(CONTRACT_UNITS, b.unit)) return { error: 'invalid_unit' };
  return { ok: true, value: { supplier_id: b.supplier_id.toLowerCase(), crop, season: b.season, volume: b.volume, unit: b.unit } };
}

const round = (x, places = 0) => { const f = 10 ** places; const r = Math.round(x * f) / f; return r === 0 ? 0 : r; };
// A sensible number of places for a per-acre yield: 152 bu/ac, 4.6 ton/ac.
const perAcrePlaces = (x) => (Math.abs(x) >= 20 ? 0 : 1);
export const words = (x, places) => x.toLocaleString('en-US', { maximumFractionDigits: places, minimumFractionDigits: 0 });

// One field's production range in whole units (bu, ton, cwt), or null when it cannot be
// worked out (no acres, unknown unit). shown: present()'s answer for a yield forecast.
export function production(shown, acres) {
  if (shown?.state !== 'shown' || !(typeof acres === 'number' && acres > 0)) return null;
  const u = YIELD_UNITS[shown.unit];
  if (!u) return null;
  return { unit: u.total, low: shown.low * u.perAcre * acres, high: shown.high * u.perAcre * acres };
}

const fmtDay = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const fmtDayYear = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const issuedDay = (iso) => (iso ? new Date(iso).toISOString().slice(0, 10) : null);

export const NOT = [
  'A forecast, not a measurement. Nothing here was measured in the field or at harvest.',
  'Every figure is a likely range: the forecast service expects the result to land inside it about 8 times in 10. It can land outside.',
  'It says nothing about why a field might do better or worse.',
];
export const SOURCES = [
  `AlphaGeo forecast service, through the Report.Farm gateway relay. ${DRAFT_NOTE} The shape of its forecasts is not final.`,
  'Field outlines and acres: drawn in Report.Farm by the account holder.',
];

// --- the yield report ------------------------------------------------------------------
// zones: [{ name, acres, yield: present(...), harvest: present(...) }]
// → the body, or null when there is no range to report at all.
export function composeYield({ farm, zones, madeAt }) {
  const fields = zones.map((z) => {
    const y = z.yield; const h = z.harvest;
    const row = { name: z.name, acres: typeof z.acres === 'number' ? round(z.acres, 1) : null };
    if (y?.state === 'shown') {
      const p = production(y, z.acres);
      Object.assign(row, {
        state: 'shown', crop: y.crop, season: y.season,
        per_acre: { unit: y.unit, low: round(y.low, perAcrePlaces(y.low)), high: round(y.high, perAcrePlaces(y.high)) },
        total: p && { unit: p.unit, low: round(p.low), high: round(p.high) },
        issued: issuedDay(y.issued_at), model_version: y.model_version, origin: y.origin,
        certainty: y.certainty, seasons: y.seasons, basis: y.basis.inputs,
      });
    } else if (y?.state === 'abstain') {
      Object.assign(row, { state: 'abstain', why: y.words, issued: issuedDay(y.issued_at), certainty: y.certainty ?? null });
    } else {
      Object.assign(row, { state: 'none', why: y?.words ?? 'No forecast for this field yet.' });
    }
    row.harvest = h?.state === 'shown' ? { from: h.from, to: h.to, crop: h.crop } : null;
    return row;
  });
  const shown = fields.filter((f) => f.state === 'shown');
  if (!shown.length) return null;

  // A farm total only when every field has a range in the same unit, crop and season:
  // a field left out would make the total look smaller than the farm.
  let farmTotal = null; let totalWhy = null;
  const same = (k) => new Set(shown.map((f) => (k === 'unit' ? f.total?.unit : f[k]))).size === 1;
  if (shown.length !== fields.length) totalWhy = 'No total for the farm: some fields have no forecast range, and leaving them out would make the farm look smaller.';
  else if (shown.some((f) => !f.total)) totalWhy = 'No total for the farm: some fields have no acres.';
  else if (!same('crop') || !same('season') || !same('unit')) totalWhy = 'No total for the farm: its fields have different crops, seasons or units.';
  else farmTotal = { unit: shown[0].total.unit, crop: shown[0].crop, season: shown[0].season,
    low: shown.reduce((a, f) => a + f.total.low, 0), high: shown.reduce((a, f) => a + f.total.high, 0) };

  const unqualified = shown.some((f) => !f.certainty?.qualified);
  const issued = shown.map((f) => f.issued).filter(Boolean).sort();
  const missing = [];
  for (const f of fields) if (f.state !== 'shown') missing.push(`${f.name}: ${f.why}`);
  if (totalWhy) missing.push(totalWhy);
  const highlights = [];
  if (farmTotal) highlights.push(`${farm.name}: likely ${words(farmTotal.low, 0)} to ${words(farmTotal.high, 0)} ${CONTRACT_UNITS[farmTotal.unit] ?? farmTotal.unit} of ${farmTotal.crop} in ${farmTotal.season}.`);
  highlights.push(`${shown.length} of ${fields.length} field${fields.length === 1 ? ' has' : 's have'} a forecast range.`);
  if (unqualified) highlights.push('Some forecasts here are not yet qualified: use them as a rough guide only.');
  return {
    farm: { name: farm.name, acres: typeof farm.acres === 'number' ? round(farm.acres, 1) : null },
    made_at: madeAt, issued: { from: issued[0] ?? null, to: issued.at(-1) ?? null },
    fields, farm_total: farmTotal && { ...farmTotal, low: round(farmTotal.low), high: round(farmTotal.high) },
    unqualified, min_seasons: MIN_SEASONS, highlights, not: NOT, missing,
    sources: [...SOURCES, 'How a farm total is made: each field\'s low ends are added up, and so are its high ends. That gives a cautious low end and a generous high end for the farm.'],
  };
}

// --- the contract-risk report ------------------------------------------------------------
// contract: { supplier, crop, season, volume, unit }
// farms: the supplier's farms that grow this crop or have a forecast for it:
//   [{ name, fields: [{ acres, yield: present(...) }] }], only fields with a yield forecast
//   row for this crop and season (any state).
// → { status, why, forecast: { unit, low, high } | null, farms_counted, farms_short, unqualified }
//
// likely:  the cautious low end (every field's p10 added up) reaches the contracted volume.
// at_risk: it does not. The forecast still may reach it; the low end is where the risk shows.
// Thresholds are starting points (docs/features/scan-forecast.md).
export function contractStatus(contract, farms) {
  const base = { forecast: null, farms_counted: farms.length, farms_short: 0, unqualified: false };
  if (!farms.length) return { ...base, status: 'not_enough_data', why: `No farm of this supplier lists ${contract.crop}, and none has a forecast for it.` };
  let low = 0; let high = 0; let unit = null; let short = 0; let unqualified = false;
  const reasons = new Set();
  for (const f of farms) {
    const shown = f.fields.filter((z) => z.yield?.state === 'shown');
    if (!f.fields.length) { short++; reasons.add('a farm has no yield forecast for this crop and season'); continue; }
    if (shown.length !== f.fields.length) {
      short++;
      for (const z of f.fields) if (z.yield?.state !== 'shown') reasons.add(z.yield?.reason === 'too_little_history' ? 'some fields have too little history' : z.yield?.reason === 'simulated_only' ? 'some fields have only simulated forecasts' : z.yield?.reason === 'not_qualified' ? 'some forecasts are not checked well enough to show' : 'some fields have no forecast range');
      continue;
    }
    for (const z of shown) {
      const p = production(z.yield, z.acres);
      if (!p) { short++; reasons.add('some fields have no acres or an unknown unit'); break; }
      if (unit && p.unit !== unit) { short++; reasons.add('the forecasts are in different units'); break; }
      unit = p.unit; low += p.low; high += p.high;
      if (!z.yield.certainty?.qualified) unqualified = true;
    }
  }
  if (short) return { ...base, farms_short: short, status: 'not_enough_data', why: `Not enough data: ${[...reasons].join('; ')}. Missing fields are not counted as zero.` };
  if (unit !== contract.unit) {
    return { ...base, status: 'not_enough_data', why: `The forecast is in ${CONTRACT_UNITS[unit] ?? unit} and the contract in ${CONTRACT_UNITS[contract.unit]}. Turning one into the other needs a weight per bushel we do not have.` };
  }
  const forecast = { unit, low: round(low), high: round(high) };
  const amount = (x) => `${words(round(x), 0)} ${CONTRACT_UNITS[unit]}`;
  if (low >= contract.volume) {
    return { ...base, forecast, unqualified, status: 'likely',
      why: `Even the low end of the forecast, ${amount(low)}, reaches the ${amount(contract.volume)} contracted.` };
  }
  return { ...base, forecast, unqualified, status: 'at_risk',
    why: high < contract.volume
      ? `Even the high end of the forecast, ${amount(high)}, is below the ${amount(contract.volume)} contracted.`
      : `The ${amount(contract.volume)} contracted is above the low end of the forecast, ${amount(low)}. It may be reached, but a shortfall is a real possibility.` };
}

// rows: [{ supplier, crop, season, volume, unit, farms }] (farms as for contractStatus)
// → the body, or null when there is no contract to report.
export function composeContract({ rows, madeAt, season }) {
  if (!rows.length) return null;
  const contracts = rows.map((c) => {
    const s = contractStatus(c, c.farms);
    return { supplier: c.supplier, crop: c.crop, season: c.season, contracted: { volume: c.volume, unit: c.unit },
      status: s.status, status_words: STATUS[s.status], why: s.why, forecast: s.forecast,
      farms_counted: s.farms_counted, farms_short: s.farms_short, unqualified: s.unqualified };
  });
  const count = (st) => contracts.filter((c) => c.status === st).length;
  const highlights = [
    `${contracts.length} contract${contracts.length === 1 ? '' : 's'}${season ? ` for ${season}` : ''}: ${count('likely')} likely to deliver, ${count('at_risk')} at risk, ${count('not_enough_data')} without enough data.`,
  ];
  if (contracts.some((c) => c.unqualified)) highlights.push('Some of these rest on forecasts that are not yet qualified: use them as a rough guide only.');
  return {
    made_at: madeAt, season: season ?? null, contracts, highlights, not: [...NOT,
      'Contracted volumes are as entered in Report.Farm by the account holder. They are not read from any contract document.'],
    missing: contracts.filter((c) => c.status === 'not_enough_data').map((c) => `${c.supplier}, ${c.crop} ${c.season}: ${c.why}`),
    sources: [...SOURCES, 'Contracted volumes: entered by the account holder.',
      'How a supplier\'s range is made: each field\'s low ends are added up, and so are its high ends. "Likely" means even that cautious low end reaches the contracted volume.'],
  };
}

// For a report's title.
export const seasonWords = (s) => (s ? String(s) : 'every season');
export { fmtDay, fmtDayYear };
