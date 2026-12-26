// =============================================================================
// farm/report-executive-rules.mjs: what goes into an executive report. Pure: no database,
// no clock. report-executive.mjs reads; this arranges.
// -----------------------------------------------------------------------------
// One farm, and where it sits among the other farms in the same account that grow the
// same crop. No scores: counts, and where this farm's change in greenness falls among
// theirs, only when enough of them have readings to make that mean something.
//
// Stored whole and never recalculated. Outsiders read it through shared links: no ids,
// no people's names, no notes.
// =============================================================================

import { checkSeries } from './crop-series.mjs';
import { withNotice } from './copernicus-notice.mjs';

// Fewer other farms with readings than this and the farm is not placed among them.
// A starting point chosen by us, not measured: with four others, "2nd largest fall"
// says very little. Change it here.
export const MIN_PEERS = 5;
// A farm-wide change smaller than this is called steady, as in the field report.
export const STEADY = 0.05;

const r2 = (v) => (v === null || v === undefined ? null : Number(v.toFixed(2)));
const r3 = (v) => (v === null || v === undefined ? null : Number(v.toFixed(3)));
const t = (iso) => Date.parse(iso);
export const cropKey = (c) => String(c ?? '').trim().toLowerCase();

// readings: one zone's readings, any order, from a little before `start` so a drop at the
// start can be judged. → the change between the first and last trusted pass inside the
// period (null with fewer than two), how many there were, and whether the newest is an
// unconfirmed drop that is left out.
export function zoneTrend(readings, start, end) {
  const checked = checkSeries(readings);
  const inside = checked.filter((r) => t(r.date) >= t(start) && t(r.date) <= t(end));
  const ok = inside.filter((r) => r.status === 'ok');
  const first = ok[0] ?? null; const last = ok.at(-1) ?? null;
  return {
    first: first && { date: first.date, value: r3(first.value) }, last: last && { date: last.date, value: r3(last.value) },
    change: ok.length >= 2 ? r3(last.value - first.value) : null, passes: ok.length,
    unconfirmed: inside.at(-1)?.status === 'unconfirmed',
    series: inside.map((r) => ({ date: r.date, value: r3(r.value), low: null, high: null, cloud_pct: null, status: r.status })),
  };
}

// zones: [{ acres, change }] → the farm's change, weighted by each zone's acres when every
// zone with a change has them, else a plain average. null when no zone has a change.
export function farmChange(zones) {
  const known = zones.filter((z) => z.change !== null && z.change !== undefined);
  if (!known.length) return null;
  const weighted = known.every((z) => z.acres > 0);
  const w = (z) => (weighted ? z.acres : 1);
  return r3(known.reduce((a, z) => a + z.change * w(z), 0) / known.reduce((a, z) => a + w(z), 0));
}

// zones: [{ acres, readings }] of one farm → its change over the period, as above.
export const changeOfZones = (zones, start, end) => farmChange(zones.map((z) => ({ acres: z.acres, change: zoneTrend(z.readings, start, end).change })));

// own: this farm's change; others: the other farms' changes (null: no readings). → where
// this farm sits, or null when it has no change or fewer than MIN_PEERS others have one.
// A change smaller than STEADY is steady, as the highlights call it: not placed, and other
// farms count as fallen or risen only by STEADY or more. Placed at two decimals, the
// precision shown. Ties share a place.
const steady = (v) => Math.abs(v) < STEADY;
export function standing(own, others) {
  const known = others.filter((c) => c !== null && c !== undefined);
  if (own === null || own === undefined || known.length < MIN_PEERS) return null;
  const peers = known.map(r2); const me = r2(own);
  const of = peers.length + 1;
  const fell = known.filter((c) => c < 0 && !steady(c)).length; const rose = known.filter((c) => c > 0 && !steady(c)).length;
  if (steady(own)) return { direction: 'none', place: null, of, fell, rose };
  if (me < 0) return { direction: 'fall', place: 1 + peers.filter((c) => c < me).length, of, fell, rose };
  if (me > 0) return { direction: 'rise', place: 1 + peers.filter((c) => c > me).length, of, fell, rose };
  return { direction: 'none', place: null, of, fell, rose };
}

const ordinal = (n) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;

export function standingWords(s, crop) {
  if (s.direction === 'none') return `Greenness on this farm held steady. Of the ${s.of - 1} other ${crop} farms, ${s.fell} fell and ${s.rose} rose by ${STEADY.toFixed(2)} or more.`;
  const which = s.place === 1 ? `the largest ${s.direction}` : `the ${ordinal(s.place)} largest ${s.direction}`;
  return `This farm's change in greenness was ${which} of ${s.of} ${crop} farms in your account.`;
}

const CLOSED = { harvest: 'Harvest, mowing or planned work', dealt_with: 'Dealt with', false_alarm: 'Nothing was wrong', other: 'Closed',
  recovered: 'Greenness came back', passed: 'Over', forecast_changed: 'Withdrawn: the forecast changed' };
const alertOut = (a) => ({ title: a.title, summary: a.summary ?? null, field: a.zone ?? null, raised: new Date(a.created_at).toISOString(),
  closed: a.closed_at ? new Date(a.closed_at).toISOString() : null, outcome: a.closed_at ? (CLOSED[a.close_reason] ?? 'Closed') : null });

export const WEATHER = ['frost', 'heat', 'wind', 'rain'];

// g = { farm: { name, account, supplier, crops, acres }, zones: [{ name, acres, readings }],
//       alerts: [{ zone, category, title, summary, status, created_at, closed_at, close_reason }],
//       peers: [{ crops, change, open }] | null (open: null when crop alerts are not in the plan),
//       peersCut: more farms than were compared, forecast: a current forecast was read,
//       has: { capability: bool }, start, end }
// → the stored report body, or null when there is nothing about this farm to say.
export function compose(g) {
  const missing = [];
  const zones = g.zones.map((z) => ({ name: z.name, acres: z.acres === null || z.acres === undefined ? null : Number(z.acres.toFixed(1)), trend: g.has['crop-health'] ? zoneTrend(z.readings, g.start, g.end) : null }));
  if (g.has['crop-health']) {
    if (!zones.length) missing.push('Crop health is measured per zone, and this farm has no zones yet.');
    for (const z of zones) if (!z.trend.passes) missing.push(`${z.name}: no clear satellite pass in this period.`);
    for (const z of zones) if (z.trend.passes === 1) missing.push(`${z.name}: only one clear satellite pass in this period, so no change is given.`);
  }
  const change = g.has['crop-health'] ? changeOfZones(g.zones, g.start, g.end) : null;
  if (!g.has['change-alerts']) missing.push('Crop alerts are not part of your plan, so open alerts are not shown or counted.');
  if (g.has['weather-alerts'] && !g.forecast) missing.push('Weather: no current forecast for this farm, so warnings may be missing.');

  const alerts = g.alerts.filter((a) => !WEATHER.includes(a.category) && ['open', 'ack'].includes(a.status)).map(alertOut);
  const warnings = g.alerts.filter((a) => WEATHER.includes(a.category)).map(alertOut);

  if (!zones.some((z) => z.trend?.passes) && !alerts.length && !warnings.length) return null;

  // The account's other farms, one comparison for each crop this farm grows.
  let portfolio = null;
  if (g.peers) {
    const crops = [...new Map((g.farm.crops ?? []).map((c) => [cropKey(c), String(c).trim()])).entries()].filter(([k]) => k).slice(0, 10);
    if (!crops.length) missing.push('No crops are recorded for this farm, so it is not compared with your other farms.');
    if (g.peersCut) missing.push(`Your account has more than ${g.peers.length.toLocaleString('en-US')} other farms growing these crops. Only the first ${g.peers.length.toLocaleString('en-US')} are counted and compared.`);
    portfolio = crops.map(([key, crop]) => {
      const same = g.peers.filter((p) => p.crops.some((c) => cropKey(c) === key));
      const withReadings = same.filter((p) => p.change !== null).length;
      const s = g.has['crop-health'] ? standing(change, same.map((p) => p.change)) : null;
      const why = !g.has['crop-health'] ? null
        : !same.length ? `No other farm in your account grows ${crop}.`
        : change === null ? 'This farm has no change in greenness for this period, so it is not placed among them.'
          : withReadings < MIN_PEERS ? `Too few to compare: ${withReadings === 0 ? 'none' : `only ${withReadings}`} of them ${withReadings === 1 ? 'has' : 'have'} readings for this period, and at least ${MIN_PEERS} are needed.` : null;
      return { crop, others: same.length, others_with_open_alerts: g.has['change-alerts'] ? same.filter((p) => p.open).length : null, others_with_readings: withReadings,
        standing: s, words: s ? standingWords(s, crop) : why };
    });
  }

  const highlights = [];
  if (change !== null) highlights.push(Math.abs(change) < STEADY ? `Greenness held steady across the farm in this period (${change >= 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)}).`
    : `Greenness ${change < 0 ? 'fell' : 'rose'} ${Math.abs(change).toFixed(2)} across the farm in this period.`);
  if (g.has['change-alerts']) highlights.push(alerts.length ? `${alerts.length} open crop ${alerts.length === 1 ? 'alert' : 'alerts'}.` : 'No open crop alerts.');
  if (warnings.length) highlights.push(`${warnings.length} weather ${warnings.length === 1 ? 'warning' : 'warnings'} in this period.`);
  else if (g.has['weather-alerts'] && g.forecast) highlights.push('No weather warnings in this period.');
  for (const p of portfolio ?? []) if (p.standing) highlights.push(p.words);

  const sources = [
    zones.some((z) => z.trend?.passes) && withNotice('Crop health: Copernicus Sentinel-2 satellite images. Greenness is the NDVI index, averaged over each field; higher means more green cover. A drop on the newest pass is not counted until a second clear pass agrees. It shows change, not its cause, and has not been checked against measurements on this farm.',
      zones.flatMap((z) => (z.trend?.series ?? []).map((r) => r.date))),
    (alerts.length || g.has['change-alerts']) && 'Crop alerts: raised by Report.Farm when a field\'s greenness drops or falls below the level set for it.',
    (warnings.length || (g.has['weather-alerts'] && g.forecast)) && 'Weather warnings: from National Weather Service forecasts. A forecast, not a record of what happened.',
    portfolio?.length && `Your other farms: the farms in this account and the crops recorded for them. A farm's change is the change between the first and last clear pass in the period, averaged over its fields by acres, and checked the same way as this farm's. Farms are placed only when at least ${MIN_PEERS} others have readings. This is not a score: it says nothing about yield, quality or risk.`,
  ].filter(Boolean);

  return { version: 2, kind: 'executive-monthly', account: g.farm.account,
    farm: { name: g.farm.name, supplier: g.farm.supplier ?? null, crops: g.farm.crops ?? [], acres: g.farm.acres === null || g.farm.acres === undefined ? null : Math.round(g.farm.acres) },
    highlights, change, zones, alerts, warnings, portfolio, missing, sources };
}
