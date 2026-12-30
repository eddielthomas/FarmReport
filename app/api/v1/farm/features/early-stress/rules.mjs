// =============================================================================
// early-stress/rules.mjs: heat that came before greenness fell. Pure: no database, no clock.
// -----------------------------------------------------------------------------
// RF2 board, "New high-value combinations", row 9: "Thermal anomaly preceding change in
// stage-adjusted canopy observations. Test prospective lead time against blinded field
// reports. Offer inspection, never automatic irrigation."
//
//   heat      a zone's heat contrast from our science team (thermal-iq's figure, kind
//             thermal_contrast_k), only where they marked it QUALIFIED with an uncertainty.
//             A reading is "warm" at or above WARM_K (thermal-iq's +2 K review mark) AND
//             warmer than its neighbours by more than its own uncertainty. A run of warm
//             readings with no cooler checked reading between them is one episode; it
//             starts on its first warm day.
//   greenness the zone's clear crop-health readings (NDVI). Stage-adjusted where the data
//             allows: the zone minus the middle of the farm's other zones of the same kind
//             on the same day (as persistence-iq does), so the season's own rise and fall,
//             shared by those zones, cancels out. Where no day has MIN_PEERS such zones,
//             the zone's own readings are used, and that is said: they are NOT
//             stage-adjusted, and a crop ripening looks the same as a fall.
//   a fall    two comparable readings in a row, at most AGREE_DAYS apart (one is never
//             enough: missed haze looks the same), both at least FALL below the level of the
//             BACK_DAYS before the warm day (their median).
//
// For each episode: did greenness fall within LEAD_MAX_DAYS after it ("came before"), had it
// already fallen ("not first"), is it still holding, or can nothing be said yet? The lead
// time is given as a range: from the last reading at the usual level to the first low one,
// counted from the warm day, because passes are irregular and the fall began somewhere in
// between. Lead times are listed one by one, never averaged into a forecast.
//
// What this is: a reason to walk a zone, with what was seen so far on this farm. What it is
// NOT: a prediction that greenness will fall, a diagnosis, or a reason to water. Nothing here
// controls irrigation. Every setting is a PROVISIONAL starting point taken from the RF2 kit
// and the platform's own rules (docs/features/early-stress.md). Not validated against field
// reports, and every answer says so.
// =============================================================================

export const WARM_K = 2;           // thermal-iq's review mark, from the RF2 kit (provisional)
export const FALL = 0.10;          // persistence-iq's deficit / change-alerts' "small" level (provisional)
export const BACK_DAYS = 35;       // change-rules: how far back "usual" is looked for (provisional)
export const AGREE_DAYS = 20;      // change-rules: the two low readings must be this close (provisional)
export const LEAD_MAX_DAYS = 45;   // a fall later than this is not counted as following the heat (ours, provisional)
export const STALE_DAYS = 21;      // an episode older than this is no longer offered for a look (field-watch, provisional)
export const MIN_PEERS = 2;        // persistence-iq (provisional)
export const MAX_EPISODES = 20;    // per zone, newest kept

export const NEEDS_CHECKING = 'Needs checking before use: not yet validated against field reports';

const DAY = 86_400_000;
const dayNo = (ymd) => Math.round(Date.parse(`${ymd}T00:00:00Z`) / DAY);
const days = (a, b) => dayNo(b) - dayNo(a);
const plus = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const r3 = (v) => Math.round(v * 1000) / 1000;
const r1 = (v) => Math.round(v * 10) / 10;
const num = (v) => typeof v === 'number' && Number.isFinite(v);
const EPS = 1e-9;
// A real calendar day, written YYYY-MM-DD. (An impossible month makes an invalid date: no throw.)
export const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export function median(values) {
  const v = values.filter(num).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ---- heat -----------------------------------------------------------------------------
// rows: [{ day, value, uncertainty, maturity }] → the checked readings, one per day, oldest first.
export function checkedHeat(rows) {
  const by = new Map();
  for (const r of rows ?? []) {
    if (r?.maturity !== 'QUALIFIED' || !isDay(r.day) || !num(r.value) || !(num(r.uncertainty) && r.uncertainty > 0)) continue;
    by.set(r.day, { day: r.day, value: r.value, uncertainty: r.uncertainty });   // the caller sends the newest import last
  }
  return [...by.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
}
export const isWarm = (h) => h.value >= WARM_K - EPS && h.value - h.uncertainty > 0;

// → [{ start, end, readings: [...] }], oldest first.
export function episodes(heat) {
  const out = [];
  let cur = null;
  for (const h of heat) {
    if (isWarm(h)) {
      // A checked cooler reading ends a run, and so does a gap longer than LEAD_MAX_DAYS.
      if (cur && days(cur.end, h.day) > LEAD_MAX_DAYS) cur = null;
      if (!cur) { cur = { start: h.day, end: h.day, readings: [] }; out.push(cur); }
      cur.end = h.day; cur.readings.push(h);
    } else cur = null;
  }
  return out;
}

// ---- greenness --------------------------------------------------------------------------
const qualified = (r) => r?.status === 'ok' && num(r.value) && r.value >= -1 && r.value <= 1;
// One zone's checked readings → Map(day → median value).
export function byDay(checked) {
  const d = new Map();
  for (const r of checked ?? []) {
    if (!qualified(r)) continue;
    const k = new Date(r.date).toISOString().slice(0, 10);
    d.set(k, [...(d.get(k) ?? []), r.value]);
  }
  return new Map([...d].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, median(v)]));
}
// zones: [{ id, type, days: Map }] → Map(zoneId → { peers: [{day, level}], own: [{day, level}] })
export function greennessSeries(zones) {
  const kind = (z) => String(z.type ?? '').trim().toLowerCase();
  const out = new Map();
  for (const z of zones) {
    const others = zones.filter((o) => o.id !== z.id && kind(o) === kind(z));
    const peers = []; const own = [];
    for (const [day, value] of z.days) {
      own.push({ day, level: value });
      const vals = others.map((o) => o.days.get(day)).filter(num);
      if (vals.length >= MIN_PEERS) peers.push({ day, level: value - median(vals) });
    }
    out.set(z.id, { peers, own });
  }
  return out;
}

// Was there a fall in series s whose first low reading is in (after, until]? The usual level
// is the median of the readings in the BACK_DAYS up to and including `anchor`.
// → { first, second, usual, lastUsual } or null
function fallBetween(s, anchor, after, until) {
  const back = s.filter((x) => x.day <= anchor && days(x.day, anchor) <= BACK_DAYS);
  if (!back.length) return null;
  const usual = median(back.map((x) => x.level));
  for (let i = 0; i < s.length - 1; i += 1) {
    const a = s[i]; const b = s[i + 1];
    if (a.day <= after || a.day > until) continue;
    if (days(a.day, b.day) > AGREE_DAYS) continue;
    if (usual - Math.max(a.level, b.level) >= FALL - EPS) {
      const lastUsual = [...s.slice(0, i)].reverse().find((x) => usual - x.level < FALL - EPS) ?? null;
      return { first: a, second: b, usual, lastUsual };
    }
  }
  return null;
}

// One episode against one greenness series (peers or own). → its outcome.
//   came_before     greenness was at its usual level on or after the warm day, then fell
//                   within LEAD_MAX_DAYS of it; the lead range is given
//   order_unclear   it fell, but the last reading at the usual level was before the warm
//                   day, so the fall may have begun before the heat
//   not_first       greenness had already fallen in the BACK_DAYS up to the warm day
//   holding         no fall yet, and less than LEAD_MAX_DAYS of greenness since: still open
//   no_fall         LEAD_MAX_DAYS of greenness came after it with no fall
//   no_greenness    no greenness reading to compare with, before or after
export function outcomeOf(ep, s) {
  const start = ep.start;
  const before = s.filter((x) => x.day <= start && days(x.day, start) <= BACK_DAYS);
  const after = s.filter((x) => x.day > start);
  if (!before.length || !after.length) return { state: 'no_greenness', before: before.length, after: after.length };
  // Had it fallen already? A fall whose first low reading is in the BACK_DAYS before the warm
  // day (or on it), measured against the level before that fall.
  for (const x of s) {
    if (x.day > start || days(x.day, start) > BACK_DAYS) continue;
    const prev = s.filter((y) => y.day < x.day);
    if (!prev.length) continue;
    const f = fallBetween(s, prev.at(-1).day, prev.at(-1).day, x.day);
    if (f && f.first.day === x.day) return { state: 'not_first', first: f.first.day, second: f.second.day };
  }
  const f = fallBetween(s, start, start, plus(start, LEAD_MAX_DAYS));
  if (f) {
    const fell = { first: f.first.day, second: f.second.day, last_usual: f.lastUsual?.day ?? null, usual: r3(f.usual), low: r3(Math.max(f.first.level, f.second.level)) };
    // The heat came first only if greenness was seen at its usual level on or after the warm day.
    if (!f.lastUsual || f.lastUsual.day < start) return { state: 'order_unclear', ...fell };
    return { state: 'came_before', ...fell, lead_min_days: days(start, f.lastUsual.day), lead_max_days: days(start, f.first.day) };
  }
  const span = days(start, after.at(-1).day);
  if (span >= LEAD_MAX_DAYS) return { state: 'no_fall', seen_days: span };
  const usual = median(before.map((x) => x.level));
  // One lower reading after the heat waits for the next clear pass to agree.
  return { state: 'holding', seen_days: span, last: after.at(-1).day, pending_low: usual - after.at(-1).level >= FALL - EPS };
}
// Which series an episode is judged on: stage-adjusted (peers) when there are readings both
// sides of the warm day, otherwise the zone's own.
export function judgeEpisode(ep, series) {
  const p = outcomeOf(ep, series.peers);
  if (p.state !== 'no_greenness') return { ...p, basis: 'peers' };
  return { ...outcomeOf(ep, series.own), basis: 'own' };
}

// ---- words ------------------------------------------------------------------------------
const say = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const BASIS = {
  peers: 'compared with your other zones of the same kind on the same days, so the crop\'s normal season mostly cancels out',
  own: 'compared with this zone\'s own earlier readings only, NOT adjusted for crop stage: a crop ripening looks the same as a fall',
};
export const ALTERNATIVES = Object.freeze([
  'Bare or drier soil showing through, or a thinner canopy, can read warmer without any stress.',
  'Wind, sun angle or the time of the satellite pass can make one pass read warm.',
  'Greenness can fall for many reasons: ripening, harvest, cutting, pests, disease or dry soil.',
  'A different crop, variety or planting date from the zones it is compared with.',
]);
const lead = (o) => (o.lead_min_days === o.lead_max_days ? `${o.lead_max_days} days` : `${o.lead_min_days} to ${o.lead_max_days} days`);

export function episodeWords(ep, o) {
  const heat = `Heat contrast reached ${r1(Math.max(...ep.readings.map((h) => h.value)))} K (${r1(Math.max(...ep.readings.map((h) => h.value)) * 1.8)} °F) on ${say(ep.start)}`;
  switch (o.state) {
    case 'came_before': return `${heat}. Greenness was lower on ${say(o.first)} and ${say(o.second)}: the heat came ${lead(o)} before the fall was seen.`;
    case 'order_unclear': return `${heat}. Greenness was lower on ${say(o.first)} and ${say(o.second)}, but the last clear reading at its usual level was before the heat, so the fall may have begun first.`;
    case 'not_first': return `${heat}, but greenness had already fallen by ${say(o.first)}. The heat did not come first.`;
    case 'holding': return `${heat}. Greenness has not fallen in the ${o.seen_days} ${o.seen_days === 1 ? 'day' : 'days'} of readings since${o.pending_low ? ': the newest reading is lower, and the next clear pass will say whether it agrees' : ''}.`;
    case 'no_fall': return `${heat}. Greenness did not fall in the ${LEAD_MAX_DAYS} days after.`;
    default: return `${heat}. There are not enough clear greenness readings around that day to compare.`;
  }
}

// One zone → its answer. heatRows: thermal rows for the zone (any maturity: only checked ones
// count); series: from greennessSeries; today: 'YYYY-MM-DD'; frame: { finding, unavailable }.
export function judgeZone(name, heatRows, series, { today, frame }) {
  const { finding, unavailable } = frame;
  const heat = checkedHeat(heatRows);
  if (!heat.length) {
    const any = (heatRows ?? []).length > 0;
    return { result: any ? unavailable('not_qualified') : unavailable('no_data', { note: 'No checked heat figure for this zone yet. Nothing is shown until our science team has checked one. A missing figure is not an all-clear.' }), episodes: [], offer: null };
  }
  if (!series || (!series.own.length)) {
    return { result: unavailable('no_data', { note: 'No clear greenness readings for this zone, so there is nothing to compare the heat with.' }), episodes: [], offer: null };
  }
  const eps = episodes(heat);
  const judged = eps.map((ep) => {
    const o = judgeEpisode(ep, series);
    return {
      start: ep.start, end: ep.end, peak_k: r1(Math.max(...ep.readings.map((h) => h.value))),
      peak_f: r1(Math.max(...ep.readings.map((h) => h.value)) * 1.8), readings: ep.readings.length,
      ...o, words: episodeWords(ep, o),
    };
  }).slice(-MAX_EPISODES);
  const newest = heat.at(-1).day;
  const support = { heat_readings: heat.length, warm_episodes: judged.length, greenness_readings: series.own.length, stage_adjusted_readings: series.peers.length };
  if (!judged.length) {
    return {
      result: finding({
        observation: `${heat.length} checked heat ${heat.length === 1 ? 'reading' : 'readings'} up to ${say(newest)}; none reached the ${WARM_K} K (${(WARM_K * 1.8).toFixed(1)} °F) mark by more than its uncertainty.`,
        inference: 'No warm spell to follow up. That is not an all-clear: it says only that the checked heat figures stayed below the mark.',
        alternatives: [], observedAt: `${newest}T00:00:00.000Z`, support,
        nextCheck: 'Nothing to do from this. It is looked at again with each checked heat figure.', provisional: true,
        source: 'Heat figures checked by our science team; greenness readings stored by crop health',
      }),
      episodes: [], offer: null,
    };
  }
  // What may be offered for a look now: the newest episode, while it is recent and either still
  // holding or followed by a fall.
  const last = judged.at(-1);
  const recent = days(last.end, today) <= STALE_DAYS;
  const offer = recent && (last.state === 'holding' || last.state === 'came_before') ? last : null;
  const seen = judged.filter((e) => e.state === 'came_before');
  return {
    result: finding({
      observation: last.words,
      inference: offer
        ? (offer.state === 'holding'
          ? 'Worth an inspection: this zone read warm while its greenness has held so far. This does not tell what greenness does next, and it is not a reason to change watering on its own.'
          : 'Worth an inspection: the heat came before the greenness fell. This does not say why, and it is not a reason to change watering on its own.')
        : 'Nothing to inspect from this now.',
      alternatives: offer ? [...ALTERNATIVES] : [],
      observedAt: `${last.end}T00:00:00.000Z`,
      support: {
        ...support, came_before: seen.length, order_unclear: judged.filter((e) => e.state === 'order_unclear').length,
        not_first: judged.filter((e) => e.state === 'not_first').length, no_fall: judged.filter((e) => e.state === 'no_fall').length,
      },
      nextCheck: offer ? 'Walk the zone and a neighbouring one: look at the canopy, the soil surface and any dry patches. Record what you found.' : 'Nothing to do from this. It is looked at again with each checked heat figure.',
      provisional: true,
      source: `Heat figures checked by our science team; greenness from crop health, ${last.basis === 'peers' ? 'stage-adjusted against your other zones of the same kind' : 'this zone alone, not stage-adjusted'}`,
    }),
    episodes: [...judged].reverse(),
    offer: offer && { start: offer.start, end: offer.end, state: offer.state, basis: offer.basis, words: offer.words, basis_words: BASIS[offer.basis] },
  };
}

// The lead times seen so far on the farm, one by one, never averaged.
export function leadSeen(zones) {
  const all = zones.flatMap((z) => (z.episodes ?? []).map((e) => ({ zone: z.name, ...e })));
  const came = all.filter((e) => e.state === 'came_before').map((e) => ({ zone: e.zone, start: e.start, lead_min_days: e.lead_min_days, lead_max_days: e.lead_max_days, basis: e.basis }));
  return {
    came_before: came,
    order_unclear: all.filter((e) => e.state === 'order_unclear').length,
    not_first: all.filter((e) => e.state === 'not_first').length,
    no_fall: all.filter((e) => e.state === 'no_fall').length,
    open: all.filter((e) => e.state === 'holding' || e.state === 'no_greenness').length,
    note: 'Lead times seen on this farm so far, one by one. They are not a forecast, and they have not been checked against what was found in the field.',
  };
}

export const RULE = Object.freeze({
  warm_k: WARM_K, warm_f: WARM_K * 1.8, fall: FALL, back_days: BACK_DAYS, agree_days: AGREE_DAYS,
  lead_max_days: LEAD_MAX_DAYS, stale_days: STALE_DAYS, min_peers: MIN_PEERS, provisional: true,
});
