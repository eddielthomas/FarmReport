// Turns an hourly forecast into warnings, spray windows and a daily table. Pure: no
// database, no network, no clock.
//
// An hour: { t, temp_c, rh, wind_kmh, gust_kmh, pop, rain_mm }. Any value may be null,
// and null means "the forecast does not say", never "nothing will happen".

export const DEFAULTS = { frost_f: 36, frost_from: '03-15', frost_to: '11-15', heat_f: 95, gust_mph: 40, rain_in: 1.5 };
export const KINDS = ['frost', 'heat', 'wind', 'rain'];
const LEAD_H = 72;        // warn this far ahead; forecasts beyond it move too much
const GAP_H = 24;         // two cold nights in a row are one spell
const H = 3_600_000;

export const toF = (c) => c * 9 / 5 + 32;
const mph = (k) => k / 1.609344;
const inch = (mm) => mm / 25.4;
const ms = (h) => Date.parse(h.t);

// --- local time -------------------------------------------------------------------
const part = (tz, opts) => { const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, ...opts }); return (t) => f.format(new Date(t)); };
export const localDay = (tz) => { const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return (t) => f.format(new Date(t)); };
const dayName = (t, tz) => part(tz, { weekday: 'short', month: 'short', day: 'numeric' })(t);
const hourName = (t, tz) => part(tz, { hour: 'numeric' })(t);

export function inSeason(mmdd, from, to) {
  return from <= to ? mmdd >= from && mmdd <= to : mmdd >= from || mmdd <= to;   // may run over New Year
}

// --- warnings ---------------------------------------------------------------------
// What each kind measures, in the units people set, and how to tell which is worse.
function measure(hours, kind, rule, tz) {
  const day = localDay(tz);
  if (kind === 'frost') return hours.map((h) => (h.temp_c == null || !inSeason(day(h.t).slice(5), rule.frost_from, rule.frost_to) ? null : toF(h.temp_c)));
  if (kind === 'heat') return hours.map((h) => (h.temp_c == null ? null : toF(h.temp_c)));
  if (kind === 'wind') return hours.map((h) => (h.gust_kmh == null && h.wind_kmh == null ? null : mph(Math.max(h.gust_kmh ?? 0, h.wind_kmh ?? 0))));
  // Rain: what falls in the 24 hours starting with this one, if that is dry-start rain.
  return hours.map((h, i) => {
    if (!h.rain_mm) return h.rain_mm == null ? null : 0;
    let sum = 0;
    for (let j = i; j < hours.length && ms(hours[j]) - ms(h) < 24 * H; j++) sum += hours[j].rain_mm ?? 0;
    return inch(sum);
  });
}
const limitOf = (kind, rule) => rule[{ frost: 'frost_f', heat: 'heat_f', wind: 'gust_mph', rain: 'rain_in' }[kind]];
const MARGIN = { frost: 2, heat: 2, wind: 5, rain: 0.25 };
const isHigh = (kind, peak, limit) => ({ frost: peak <= 28, heat: peak >= limit + 10, wind: peak >= 58, rain: peak >= limit * 2 })[kind];

// The first spell that starts within the lead time. `loosen` widens the limit a little:
// a warning is only withdrawn when the forecast is clearly past it, so it does not flap.
export function findEvent(hours, kind, rule, { now, tz, loosen = false }) {
  const limit = limitOf(kind, rule);
  if (limit == null) return null;
  const cold = kind === 'frost';
  const edge = limit + (loosen ? (cold ? MARGIN[kind] : -MARGIN[kind]) : 0);
  const ahead = hours.filter((h) => ms(h) >= now - H);
  const v = measure(ahead, kind, rule, tz);
  const EPS = 1e-6;
  const hits = ahead.map((h, i) => ({ at: ms(h), v: v[i] })).filter((x) => x.v != null && (cold ? x.v <= edge + EPS : x.v >= edge - EPS));
  if (!hits.length || hits[0].at > now + LEAD_H * H) return null;
  const spell = [hits[0]];
  for (const h of hits.slice(1)) { if (h.at - spell.at(-1).at > GAP_H * H) break; spell.push(h); }
  const peak = spell.reduce((a, b) => ((cold ? b.v < a.v : b.v > a.v) ? b : a));
  const day = localDay(tz);
  return {
    kind, limit, start: new Date(spell[0].at).toISOString(), end: new Date(spell.at(-1).at + (kind === 'rain' ? 24 : 1) * H).toISOString(),
    peak: Number(peak.v.toFixed(2)), peak_at: new Date(peak.at).toISOString(),
    hours: spell.length, days: new Set(spell.map((x) => day(x.at))).size, severity: isHigh(kind, peak.v, limit) ? 'high' : 'medium',
  };
}

// Does the forecast say enough about this stretch to call the warning off?
export function covers(hours, kind, start, end, now) {
  const from = Math.max(now, Date.parse(start)); const to = Date.parse(end);
  const need = Math.max(1, Math.round((to - from) / H));
  const known = hours.filter((h) => ms(h) >= from - H && ms(h) < to
    && (kind === 'rain' ? h.rain_mm != null : kind === 'wind' ? h.gust_kmh != null || h.wind_kmh != null : h.temp_c != null)).length;
  return known >= need * 0.9;
}

export function describe(e, tz) {
  const first = dayName(e.start, tz); const when = e.days > 1 ? `${first} to ${dayName(Date.parse(e.end) - H, tz)}` : first;
  const peakAt = `around ${hourName(e.peak_at, tz)} on ${dayName(e.peak_at, tz)}`;
  const n = Math.round(e.peak);
  if (e.kind === 'frost') return {
    title: `${e.peak <= 32 ? 'Freeze' : 'Frost'} forecast, ${when}`,
    summary: `The lowest temperature is forecast at ${n}°F, ${peakAt}. It is ${e.limit}°F or colder for ${e.hours === 1 ? 'about an hour' : `about ${e.hours} hours`} in all. Low spots can get colder than the forecast.` };
  if (e.kind === 'heat') return {
    title: `Heat forecast, ${when}`,
    summary: `Up to ${n}°F is forecast, ${peakAt}. It reaches ${e.limit}°F on ${e.days === 1 ? 'one day' : `${e.days} days`}.` };
  if (e.kind === 'wind') return {
    title: `Strong wind forecast, ${when}`,
    summary: `Gusts up to ${n} mph are forecast, ${peakAt}.` };
  return {
    title: `Heavy rain forecast, ${first}`,
    summary: `About ${e.peak.toFixed(1)} inches of rain is forecast within 24 hours, from ${hourName(e.peak_at, tz)} on ${dayName(e.peak_at, tz)}. Local amounts can be quite different.` };
}

// --- spraying ---------------------------------------------------------------------
// Wind, Delta T and the no-inversion rule follow Washington State University's
// AgWeatherNet guide (wind 4 to 10 mph, Delta T 2 to 8 °C); the hours after sunrise and
// before sunset follow NDSU's inversion advice and dicamba label timing. Gust, rain and
// temperature limits are our own cautious choices. The product label always decides.
const SPRAY = { wind: [4, 10], gust: 15, deltaT: [2, 8], minF: 40, pop: 20, dryHours: 4, light: 2, atLeast: 2 };

// Wet-bulb temperature from air temperature and humidity (Stull, 2011).
export function wetBulb(t, rh) {
  return t * Math.atan(0.151977 * Math.sqrt(rh + 8.313659)) + Math.atan(t + rh) - Math.atan(rh - 1.676331)
    + 0.00391838 * rh ** 1.5 * Math.atan(0.023101 * rh) - 4.686035;
}

// Sunrise and sunset on the UTC day around local noon, to within a few minutes.
export function sun(t, lat, lon) {
  const rad = Math.PI / 180;
  const n = Math.round(t / 86_400_000 - 10957.5 + lon / 360);              // days since 2000-01-01 noon
  const noon = n - lon / 360;
  const M = (357.5291 + 0.98560028 * noon) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const L = (M + C + 282.9372) % 360;
  const transit = noon + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * L * rad);
  const dec = Math.asin(Math.sin(L * rad) * Math.sin(23.44 * rad));
  const cos = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(dec)) / (Math.cos(lat * rad) * Math.cos(dec));
  if (cos < -1 || cos > 1) return null;                                    // no sunrise or no sunset that day
  const half = Math.acos(cos) / rad / 360;
  const at = (d) => (d + 10957.5) * 86_400_000;
  return { rise: at(transit - half), set: at(transit + half) };
}

export function sprayWindows(hours, { now, lat, lon }) {
  const ok = hours.map((h, i) => {
    if (ms(h) < now - H || ms(h) > now + LEAD_H * H) return false;
    if ([h.temp_c, h.rh, h.wind_kmh, h.pop].some((x) => x == null)) return false;   // unknown is not "good"
    const w = mph(h.wind_kmh); const dT = h.temp_c - wetBulb(h.temp_c, h.rh); const s = sun(ms(h), lat, lon);
    const dry = hours.slice(i, i + 1 + SPRAY.dryHours);
    return w >= SPRAY.wind[0] && w <= SPRAY.wind[1] && mph(h.gust_kmh ?? h.wind_kmh) <= SPRAY.gust
      && dT >= SPRAY.deltaT[0] && dT <= SPRAY.deltaT[1] && toF(h.temp_c) >= SPRAY.minF
      && dry.length === 1 + SPRAY.dryHours && dry.every((x) => x.pop != null && x.pop < SPRAY.pop)
      && !!s && ms(h) >= s.rise + SPRAY.light * H && ms(h) + H <= s.set - SPRAY.light * H;
  });
  const out = [];
  for (let i = 0; i < hours.length; i++) {
    if (!ok[i]) continue;
    let j = i; while (ok[j + 1]) j++;
    if (j - i + 1 >= SPRAY.atLeast) out.push({ start: hours[i].t, end: new Date(ms(hours[j]) + H).toISOString() });
    i = j;
  }
  return out;
}

// --- the week ---------------------------------------------------------------------
export function daily(hours, { now, tz }) {
  const day = localDay(tz); const days = new Map();
  for (const h of hours) { if (ms(h) >= now - H) { const d = day(h.t); if (!days.has(d)) days.set(d, []); days.get(d).push(h); } }
  const best = (list, f, pick) => { const v = list.map(f).filter((x) => x != null); return v.length ? pick(...v) : null; };
  return [...days].slice(0, 8).filter(([, l], i) => i === 0 || l.length >= 20).slice(0, 7).map(([date, l]) => ({
    date,
    low_f: best(l, (h) => h.temp_c == null ? null : Math.round(toF(h.temp_c)), Math.min),
    high_f: best(l, (h) => h.temp_c == null ? null : Math.round(toF(h.temp_c)), Math.max),
    gust_mph: best(l, (h) => (h.gust_kmh ?? h.wind_kmh) == null ? null : Math.round(mph(h.gust_kmh ?? h.wind_kmh)), Math.max),
    rain_chance: best(l, (h) => h.pop, Math.max),
    rain_in: l.some((h) => h.rain_mm != null) ? Number(inch(l.reduce((a, h) => a + (h.rain_mm ?? 0), 0)).toFixed(2)) : null,
  }));
}
