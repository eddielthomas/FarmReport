// =============================================================================
// season-weather/power.mjs: daily weather history from NASA POWER.
// -----------------------------------------------------------------------------
// power.larc.nasa.gov, "Prediction Of Worldwide Energy Resources". Free, no key, the
// whole world. Its terms (registry.opendata.aws/nasa-power): "There are no restrictions
// on the use, access, and/or download of data from the NASA POWER Project. We request
// that you cite the NASA POWER Project", licence Creative Commons BY 4.0.
//
// What it is: a weather model checked against observations, not a station. Each figure
// is the average over a square of half a degree by five eighths (about 35 miles), and
// runs two to three days behind. Days are counted by the sun at the place ("LST").
//
// Another source is another file like this one, with the same two exports:
//   SOURCE                      { name, url, about }: `about` is said on the page as it stands
//   daily(lat, lon, from, to, { timeoutMs })   → the series in rules.mjs, `from` to `to` inclusive
// It throws when the source fails; an error with `throttled` set means "slow down".
// =============================================================================

import { dayNum, dayStr } from './rules.mjs';

export const SOURCE = {
  name: 'NASA POWER', url: 'https://power.larc.nasa.gov/',
  about: 'NASA works these figures out with a weather model fed by satellite and ground observations. Each is the average over an area about 35 miles across. '
    + 'They run two to three days behind, and the last few months are first figures that NASA revises later.',
};
const base = () => (process.env.NASA_POWER_BASE_URL ?? 'https://power.larc.nasa.gov').replace(/\/+$/, '');

// Theirs, ours, the unit we expect, and the range a real value falls in.
const FIELDS = [
  ['T2M_MAX', 'tmax_c', 'C', -90, 60], ['T2M_MIN', 'tmin_c', 'C', -90, 60], ['PRECTOTCORR', 'rain_mm', 'mm/day', 0, 2000],
];

// Their answer → a series. Exported for the unit tests.
export function toSeries(body, from, to) {
  const theirs = body?.properties?.parameter;
  if (!theirs || FIELDS.some(([name]) => typeof theirs[name] !== 'object' || theirs[name] === null)) throw new Error('the weather history was not understood');
  // A silent change of units would turn 30 °F into 30 °C, and a change of day would shift every total.
  for (const [name, , unit] of FIELDS) {
    const got = body.parameters?.[name]?.units;
    if (got !== unit) throw new Error(`${name} is in ${got}, expected ${unit}`);
  }
  if (body.header?.time_standard !== 'LST') throw new Error(`days are counted in ${body.header?.time_standard}, expected LST`);
  const fill = body.header?.fill_value ?? -999;
  const out = { from, tmax_c: [], tmin_c: [], rain_mm: [] };
  let whole = 0;
  for (let n = dayNum(from); n <= dayNum(to); n++) {
    const key = dayStr(n).replaceAll('-', '');
    let known = 0;
    for (const [name, ours, , lo, hi] of FIELDS) {
      const v = Object.hasOwn(theirs[name], key) ? theirs[name][key] : null;
      const good = typeof v === 'number' && Number.isFinite(v) && v !== fill && v >= lo && v <= hi;
      out[ours].push(good ? v : null);
      if (good) known++;
    }
    if (known === FIELDS.length) whole++;
  }
  if (!whole) throw new Error('the weather history has no days in it');
  return out;
}

export async function daily(lat, lon, from, to, { timeoutMs = 20_000 } = {}) {
  // Two decimals is about a kilometre: far finer than their grid, and no closer to the farm than needed.
  const ask = new URLSearchParams({
    parameters: FIELDS.map(([name]) => name).join(','), community: 'AG', latitude: lat.toFixed(2), longitude: lon.toFixed(2),
    start: from.replaceAll('-', ''), end: to.replaceAll('-', ''), format: 'JSON', 'time-standard': 'LST',
  });
  const r = await fetch(`${base()}/api/temporal/daily/point?${ask}`, { headers: { 'user-agent': 'ReportFarm', accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw Object.assign(new Error(`weather history answered ${r.status}`), { throttled: r.status === 429 });
  return toSeries(await r.json(), from, to);
}
