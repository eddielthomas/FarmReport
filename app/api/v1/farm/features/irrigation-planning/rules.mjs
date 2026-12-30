// Turns the stored hourly forecast into an estimate of how much water a crop will use
// over the next seven days. Pure: no database, no network, no clock.
//
// The method is FAO Irrigation and Drainage Paper 56 (Allen, Pereira, Raes and Smith,
// 1998), https://www.fao.org/4/x0490e/x0490e00.htm :
//   reference evapotranspiration ETo   Equation 52 (Hargreaves): temperature only
//   extraterrestrial radiation Ra      Equations 21, 23, 24 and 25
//   crop water use ETc = Kc x ETo      Equation 58, Kc from Table 12 (crops.mjs)
//
// An hour of forecast: { t, temp_c, rh, wind_kmh, gust_kmh, pop, rain_mm }. Any value may
// be null, and null means "the forecast does not say". A day with an hour whose
// temperature is missing gets no number at all.

const H = 3_600_000;
export const MM_PER_IN = 25.4;
const GSC = 0.0820;          // solar constant, MJ per m2 per minute (Eq. 21)
const TO_MM = 0.408;         // MJ per m2 per day → mm of water per day (Eq. 20)

// How forecast rain is counted. All three are deliberately cautious starting points.
export const RAIN = {
  // Count this share of the forecast amount: amounts are often wrong, and part of any
  // rain runs off or drains past the roots. Our own choice; needs an agronomist's check.
  share: 0.5,
  // Count rain only when the forecast puts its chance at this or more at some hour of
  // the day ("more likely than not"). Our own choice.
  minChance: 50,
  // Ignore a day's rain below this share of that day's ETo. FAO-56, chapter 8: "Daily
  // precipitation in amounts less than about 0.2 ETo is normally entirely evaporated and
  // can usually be ignored".
  minShareOfEto: 0.2,
};

const r2 = (x) => Math.round(x * 100) / 100;
const toF = (c) => c * 9 / 5 + 32;
const inches = (mm) => r2(mm / MM_PER_IN);

// --- FAO-56 -----------------------------------------------------------------------
// The number of the day in the year, 1 for 1 January. `date` is "YYYY-MM-DD".
export function dayOfYear(date) {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 0)) / 86_400_000);
}

// Ra in MJ per m2 per day, for a latitude in degrees (south is negative) and a day number.
export function extraterrestrial(latDeg, J) {
  if (!Number.isFinite(latDeg) || !Number.isFinite(J) || Math.abs(latDeg) > 90) return null;
  const phi = latDeg * Math.PI / 180;                                     // Eq. 22
  const dr = 1 + 0.033 * Math.cos(2 * Math.PI * J / 365);                 // Eq. 23
  const delta = 0.409 * Math.sin(2 * Math.PI * J / 365 - 1.39);           // Eq. 24
  // Beyond the polar circles the sun may not set or not rise: no angle past the ends.
  const ws = Math.acos(Math.max(-1, Math.min(1, -Math.tan(phi) * Math.tan(delta))));   // Eq. 25
  const ra = (24 * 60 / Math.PI) * GSC * dr * (ws * Math.sin(phi) * Math.sin(delta) + Math.cos(phi) * Math.cos(delta) * Math.sin(ws));   // Eq. 21
  return Math.max(0, ra);
}

// ETo in mm per day from the day's lowest and highest temperature (°C) and Ra (Eq. 52).
// → null when a value is missing. Never below zero: the formula goes negative in hard frost.
export function hargreaves({ tminC, tmaxC, raMJ }) {
  if (![tminC, tmaxC, raMJ].every(Number.isFinite) || tmaxC < tminC) return null;
  const tmean = (tmaxC + tminC) / 2;                                      // Eq. 9
  return Math.max(0, 0.0023 * (tmean + 17.8) * Math.sqrt(tmaxC - tminC) * TO_MM * raMJ);
}

// --- local days -------------------------------------------------------------------
// → a function from a time to its local date, "YYYY-MM-DD". Throws on a bad time zone.
export function localDay(tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  return (t) => {
    const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  };
}
export function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
// Every whole hour that starts on this local date: 24 of them, or 23 or 25 when the
// clocks change. Local midnight is at most 14 hours before and 12 hours after UTC's.
export function hoursOfDay(date, day) {
  const [y, m, d] = date.split('-').map(Number);
  const from = Date.UTC(y, m - 1, d) - 14 * H; const out = [];
  for (let t = from; t < from + 52 * H; t += H) if (day(t) === date) out.push(t);
  return out;
}

// --- the farm's week --------------------------------------------------------------
// One entry for each of the `count` local days after today. Today is left out: the
// forecast no longer holds its first hours, so its low and high cannot be known.
//   { date, complete, tmin_c, tmax_c, eto_mm, rain_mm, rain_chance, counted_mm, rain }
// complete: every hour of the day has a temperature. If not, the numbers are null.
// rain_mm: null unless every hour of the day has an amount.
// rain says what was done with the rain:
//   'counted'    RAIN.share of it is taken off
//   'none'       the forecast says no rain
//   'no_amount'  the forecast gives no amount for some hour: nothing is taken off
//   'no_chance'  an amount but no chance of rain: nothing is taken off
//   'unlikely'   the chance stays under RAIN.minChance: nothing is taken off
//   'small'      under RAIN.minShareOfEto of the day's ETo: nothing is taken off
//   null         no number for this day at all
// → null when there is no forecast to work from.
export function week(forecast, now, count = 7) {
  if (!forecast || !Array.isArray(forecast.hours) || !Number.isFinite(forecast.lat) || !Number.isFinite(now)) return null;
  let day;
  try { day = localDay(forecast.tz); } catch { return null; }
  const at = new Map();
  for (const h of forecast.hours) { const t = Date.parse(h?.t); if (Number.isFinite(t)) at.set(t, h); }
  const today = day(now); const out = [];
  for (let i = 1; i <= count; i++) {
    const date = addDays(today, i);
    const hours = hoursOfDay(date, day).map((t) => at.get(t));
    const temps = hours.map((h) => h?.temp_c);
    const complete = hours.length >= 23 && temps.every(Number.isFinite);
    const eto = complete ? hargreaves({ tminC: Math.min(...temps), tmaxC: Math.max(...temps), raMJ: extraterrestrial(forecast.lat, dayOfYear(date)) }) : null;
    const amounts = hours.map((h) => h?.rain_mm);
    const rainMm = hours.length >= 23 && amounts.every((x) => Number.isFinite(x) && x >= 0) ? amounts.reduce((a, x) => a + x, 0) : null;
    const chances = hours.map((h) => h?.pop).filter(Number.isFinite);
    const chance = chances.length ? Math.max(...chances) : null;
    const base = { date, complete: eto !== null, tmin_c: eto === null ? null : Math.min(...temps), tmax_c: eto === null ? null : Math.max(...temps), eto_mm: eto, rain_mm: rainMm, rain_chance: chance };
    out.push({ ...base, ...countRain({ etoMm: eto, rainMm, chance }) });
  }
  return out;
}

// → { counted_mm, rain }. See week() for what `rain` says.
export function countRain({ etoMm, rainMm, chance }) {
  if (etoMm === null) return { counted_mm: null, rain: null };
  if (rainMm === null) return { counted_mm: null, rain: 'no_amount' };
  if (rainMm === 0) return { counted_mm: 0, rain: 'none' };
  if (chance === null) return { counted_mm: 0, rain: 'no_chance' };
  if (chance < RAIN.minChance) return { counted_mm: 0, rain: 'unlikely' };
  if (rainMm < RAIN.minShareOfEto * etoMm) return { counted_mm: 0, rain: 'small' };
  return { counted_mm: RAIN.share * rainMm, rain: 'counted' };
}

// A day as the page shows it: °F and inches.
export const publicDay = (d) => ({
  date: d.date, complete: d.complete,
  low_f: d.tmin_c === null ? null : Math.round(toF(d.tmin_c)), high_f: d.tmax_c === null ? null : Math.round(toF(d.tmax_c)),
  reference_in: d.eto_mm === null ? null : inches(d.eto_mm),
  rain_in: d.rain_mm === null ? null : inches(d.rain_mm), rain_chance: d.rain_chance === null ? null : Math.round(d.rain_chance),
  rain_counted_in: d.counted_mm === null ? null : inches(d.counted_mm), rain: d.rain,
});

// --- one zone ---------------------------------------------------------------------
// What a crop with coefficient `kc` uses on each day, and what is left to supply once
// the counted rain is taken off. In inches, to a hundredth.
//   days: [{ date, use_in, rain_off_in, need_in }]   all null on a day with no number,
//          or when no crop is chosen. rain_off_in is null when the forecast gives no
//          rain amount for the day: then nothing is taken off and need_in = use_in.
//   total: { use_in, rain_off_in, need_in, days, of } over the `days` of `of` that have
//          a number, or null when none has. The rows add up to it.
// Rain is taken off only up to what the crop uses that day. The rest is not carried to
// the next day: we do not track water held in the soil. So need_in is never below
// zero, and after a soaking rain the real need is lower than this says.
export function zoneWeek(days, kc) {
  const rows = (days ?? []).map((d) => {
    if (!Number.isFinite(kc) || kc < 0 || d.eto_mm === null) return { date: d.date, use_in: null, rain_off_in: null, need_in: null };
    const use = inches(kc * d.eto_mm);
    const off = d.counted_mm === null ? null : Math.min(use, inches(d.counted_mm));
    return { date: d.date, use_in: use, rain_off_in: off, need_in: r2(use - (off ?? 0)) };
  });
  const have = rows.filter((r) => r.use_in !== null);
  const sum = (k) => r2(have.reduce((a, r) => a + (r[k] ?? 0), 0));
  return {
    days: rows,
    total: have.length ? { use_in: sum('use_in'), rain_off_in: sum('rain_off_in'), need_in: sum('need_in'), days: have.length, of: rows.length } : null,
  };
}

// --- soil, as context -------------------------------------------------------------
// How much water the zone's soil can hold for plants in its top 100 cm (about 3 ft),
// from the land profile's soil part: the survey's figure for each soil, weighted by the
// share of the zone it covers. → { inches, share } or null. `share` is how much of the
// zone the figure speaks for. It is shown beside the estimate and never used in it.
export function soilWater(soil) {
  const list = soil?.data?.soils;
  if (!Array.isArray(list)) return null;
  let share = 0; let sum = 0;
  for (const s of list) {
    if (!Number.isFinite(s?.water_in) || !Number.isFinite(s?.share) || s.share <= 0) continue;
    share += s.share; sum += s.share * s.water_in;
  }
  return share > 0 ? { inches: Math.round(sum / share * 10) / 10, share: Math.min(1, r2(share)) } : null;
}
