// =============================================================================
// report-passport/rules.mjs: what goes into a field passport. Pure: no database, no clock.
// -----------------------------------------------------------------------------
// One zone, everything we hold about it, oldest first: its outline and acres, its land
// profile, one line per season of greenness, its crop alerts and how they closed, the
// actions people recorded, and green-cover evidence. Each fact says where it came from
// and when. Each kind of fact we do not hold is named in `missing`, never left out quietly.
//
// The stored body ends with a seal: a document number, the moment it was made and a
// SHA-256 fingerprint of everything else in it, so a printed or shared copy can be
// checked against the stored one. See canonical() for exactly what is fingerprinted.
//
// Outsiders read passports through shared links: no ids, no people, no notes. The words
// people typed for an action are therefore left out; only its date and how it was recorded.
// =============================================================================

import { createHash } from 'node:crypto';

export const ALERT_KINDS = ['greenness-drop', 'below-minimum'];   // what change-alerts raises on a zone

// How an alert was closed, in words (the same words as the field report).
const CLOSED = { harvest: 'Harvest, mowing or planned work', dealt_with: 'Dealt with', false_alarm: 'Nothing was wrong', other: 'Closed',
  recovered: 'Greenness came back', passed: 'Over', forecast_changed: 'Withdrawn: the forecast changed' };

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// "Jun 3, 2025", in UTC, the same everywhere.
export const sayDay = (iso) => { const d = new Date(iso); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
const year = (iso) => new Date(iso).getUTCFullYear();
const round = (v, n) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(n)));
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// --- the seal ---------------------------------------------------------------------
// The text that is fingerprinted: JSON with every object's keys in sorted order (plain
// code-unit order, as Array.prototype.sort gives), no spaces, keys whose value is
// undefined left out, as JSON.stringify would. The browser does the same to check a copy.
export function canonical(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : canonical(x))).join(',')}]`;
  return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
}

// SHA-256 (hex) of every section of a stored body except the seal itself.
export function fingerprint(body) {
  const { seal: _seal, ...rest } = body ?? {};
  return createHash('sha256').update(canonical(rest), 'utf8').digest('hex');
}

// → true when a stored body still matches the fingerprint printed in it
export const sealHolds = (body) => typeof body?.seal?.sha256 === 'string' && fingerprint(body) === body.seal.sha256;

// --- the parts ----------------------------------------------------------------------
// The platform's checkSeries holds back a sharp drop until a clear pass within this many
// days agrees (farm/crop-series.mjs CONFIRM_DAYS). Kept here because features may import
// only the kit; if the platform's number changes, change this one too.
const CONFIRM_DAYS = 20;

// What a season's passes that were not counted mean, in words. Only the newest pass,
// made less than CONFIRM_DAYS before the passport, is still waiting: any other unconfirmed
// pass will never be confirmed, because the next pass came too late.
export function greennessNote(s) {
  const parts = [];
  if (s.waiting) parts.push(`${plural(s.waiting, 'sharp drop')} held back, waiting for a second clear pass.`);
  if (s.unconfirmed) parts.push(`${plural(s.unconfirmed, 'sharp drop')} not counted: no clear pass came soon enough after to confirm ${s.unconfirmed === 1 ? 'it' : 'them'}.`);
  if (s.ignored) parts.push(`${plural(s.ignored, 'pass', 'passes')} ignored as likely haze.`);
  return parts.length ? parts.join(' ') : null;
}

// Checked readings of one zone (each with status ok | unconfirmed | rejected), any order,
// and the moment of the passport → one line per calendar year that has any reading,
// oldest first. Only counted passes make the peak. Calendar years, because US field
// crops grow inside one.
export function greennessBySeason(readings, asOf) {
  const by = new Map();
  const rows = [...readings].sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
  rows.forEach((r, i) => {
    const y = year(r.date);
    if (!by.has(y)) by.set(y, { year: y, clear: 0, peak: null, peak_date: null, first: null, last: null, waiting: 0, unconfirmed: 0, ignored: 0 });
    const s = by.get(y);
    if (r.status === 'ok') {
      s.clear += 1; s.first ??= r.date; s.last = r.date;
      if (s.peak === null || r.value > s.peak) { s.peak = r.value; s.peak_date = r.date; }
    } else if (r.status === 'unconfirmed') {
      const recent = i === rows.length - 1 && (Date.parse(asOf) - Date.parse(r.date)) / 86_400_000 <= CONFIRM_DAYS;
      if (recent) s.waiting += 1; else s.unconfirmed += 1;
    } else s.ignored += 1;
  });
  return [...by.values()].map((s) => ({ ...s, peak: round(s.peak, 2), note: greennessNote(s) }));
}

// An alert row → what the passport says of it. Still open: no outcome.
export function alertOut(a) {
  const open = a.status === 'open' || a.status === 'ack';
  return {
    title: a.title, summary: a.summary ?? null, raised: new Date(a.created_at).toISOString(),
    closed: open || !a.closed_at ? null : new Date(a.closed_at).toISOString(),
    outcome: open ? null : (Object.hasOwn(CLOSED, a.close_reason ?? '') ? CLOSED[a.close_reason] : 'Closed'),
  };
}

// A fix-check action row → its day and how it was recorded. Not the words typed.
export const actionOut = (a) => ({ date: String(a.acted_on).slice(0, 10), how: a.from_alert ? 'alert' : 'hand' });

// What each green-cover verdict can and cannot tell, printed with it.
const COVER_CAVEAT = {
  green_cover: 'It shows that the field was green, not which plant or whether anything was sown.',
  no_green_cover: 'None seen does not mean nothing was sown: thin or young growth can stay under the line.',
  not_enough: 'Too few clear passes to say either way.',
};

// Stored green-cover reports of the farm, newest first, the field's name and the moment
// it was added → for each season, what the newest usable report said about a field with
// this name, and why any report naming it was not used. Reports hold no ids, so the name
// is the link, and it is used only when it cannot point at another field:
//   a report naming two fields so is skipped (ambiguous);
//   a report made before this field was added is skipped (older): it was about an
//   earlier field that had the name.
// The caller must also check that no other field of the farm has this name now.
// A field renamed since is not found, and the passport says so.
export function coverFor(reports, name, since = null) {
  const seen = new Map(); let ambiguous = 0; let older = 0;
  const from = since ? Date.parse(since) : -Infinity;
  for (const r of reports) {
    const s = r.sections ?? {}; const season = Number(s.season);
    if (!Number.isInteger(season) || seen.has(season) || !Array.isArray(s.fields)) continue;
    const named = s.fields.filter((x) => x?.name === name);
    if (!named.length) continue;
    if (named.length > 1) { ambiguous += 1; continue; }
    if (new Date(r.created_at).getTime() < from) { older += 1; continue; }
    const f = named[0];
    if (f.looked === false) continue;
    const verdict = typeof f.verdict === 'string' ? f.verdict : null;
    seen.set(season, { season, verdict, says: typeof f.says === 'string' ? f.says : null, clear: f.clear ?? null, green: f.green ?? null,
      cash_off: f.cash_off ?? null, next_in: f.next_in ?? null, is_default: !!f.is_default, made: new Date(r.created_at).toISOString(),
      caveat: verdict && Object.hasOwn(COVER_CAVEAT, verdict) ? COVER_CAVEAT[verdict] : null });
  }
  return { seasons: [...seen.values()].sort((a, b) => a.season - b.season), ambiguous, older };
}

// What the land profile keeps for one outline → the parts a passport shows, each with the
// day it was looked up, and a line for every part we do not hold.
const LAND = { soil: 'Soil', crops: 'Crop history', terrain: 'Slope' };
function landParts(p, has) {
  const missing = [];
  if (!has) return { land: { soil: null, crops: null, slope: null }, missing: ['Soil, slope and crop history: not part of this account\'s plan, so not included.'] };
  const why = (part) => {
    const x = p?.[part];
    if (!x) return 'not looked up for this outline yet.';
    if (x.failed) return 'the public map could not be reached when we last asked.';
    if (x.none === 'no_map') return 'the public map does not cover this field.';
    if (x.none) return 'this outline does not suit the map.';
    return 'not held.';
  };
  const at = (part) => (p?.[part]?.at ? String(p[part].at) : null);
  const soilD = p?.soil?.data; const cropD = p?.crops?.data; const terrD = p?.terrain?.data;
  const soil = soilD ? { at: at('soil'), mapped: round(soilD.mapped, 3),
    soils: (soilD.soils ?? []).map((s) => ({ name: s.name, share: round(s.share, 3), drainage: s.drainage ?? null })), others: soilD.others ?? 0 } : null;
  const crops = cropD?.years?.length ? { at: at('crops'),
    years: [...cropD.years].sort((a, b) => a.year - b.year).map((y) => ({ year: y.year, cover: (y.cover ?? []).map((c) => ({ name: c.name, share: round(c.share, 3) })) })) } : null;
  const slope = terrD ? { at: at('terrain'), mean_pct: round(terrD.slope_mean_pct, 1), low_ft: terrD.low_ft ?? null, high_ft: terrD.high_ft ?? null } : null;
  if (!soil) missing.push(`${LAND.soil}: ${why('soil')}`);
  if (!crops) missing.push(`${LAND.crops}: ${why('crops')}`);
  if (!slope) missing.push(`${LAND.terrain}: ${why('terrain')}`);
  if (crops) {
    const ys = crops.years.map((y) => y.year);
    for (let y = ys[0] + 1; y < ys.at(-1); y++) if (!ys.includes(y)) missing.push(`Crop history: the map has nothing for ${y}.`);
  }
  return { land: { soil, crops, slope }, missing };
}

// --- the whole passport -------------------------------------------------------------
// g: {
//   farm: { name }, zone: { name, acres, since, shape, twin }, asOf (ISO, the moment it is made),
//     twin: another field of the farm has the same name, so green-cover reports cannot be matched
//   has: { greenness, alerts, land, actions, cover },   what the customer's plan gives (actions: and the table exists)
//   readings: checked readings, alerts: alert rows, land: the zone's land profile row or null,
//   actions: action rows, cover: stored green-cover reports (newest first),
//   number, madeAt
// }
// → the stored body with its seal, or null when we hold nothing beyond the outline.
export function compose(g) {
  const missing = [];
  const asOfYear = year(g.asOf);

  const green = g.has.greenness ? greennessBySeason(g.readings, g.asOf) : [];
  const alerts = g.has.alerts ? g.alerts.map(alertOut) : [];
  const actions = g.has.actions ? g.actions.map(actionOut) : [];
  const found = g.has.cover && !g.zone.twin ? coverFor(g.cover, g.zone.name, g.zone.since) : { seasons: [], ambiguous: 0, older: 0 };
  const cover = found.seasons;
  const { land, missing: landMissing } = landParts(g.land, g.has.land);

  const held = green.length || alerts.length || actions.length || cover.length || land.soil || land.crops || land.slope;
  if (!held) return null;

  // One line per year from the first one we hold anything for to the year of the passport.
  const years = [...green.map((s) => s.year), ...alerts.map((a) => year(a.raised)), ...actions.map((a) => year(a.date))];
  const seasons = [];
  if (years.length) {
    for (let y = Math.min(...years); y <= Math.max(asOfYear, ...years); y++) {
      seasons.push({ year: y, greenness: green.find((s) => s.year === y) ?? null,
        alerts: alerts.filter((a) => year(a.raised) === y), actions: actions.filter((a) => year(a.date) === y) });
    }
  }

  // What we do not hold, kind by kind.
  if (!g.has.greenness) missing.push('Greenness: not part of this account\'s plan, so not included.');
  else if (!green.some((s) => s.clear)) missing.push('Greenness: we hold no clear satellite pass for this field.');
  else {
    const counted = green.filter((s) => s.clear).map((s) => s.year);
    missing.push(`Greenness before ${Math.min(...counted)}: we hold none.`);
    for (const s of seasons) if (s.year > Math.min(...counted) && !s.greenness?.clear) missing.push(`Greenness in ${s.year}: no clear satellite pass was counted.`);
  }
  missing.push(...landMissing);
  if (!g.has.alerts) missing.push('Crop alerts: not part of this account\'s plan, so not included.');
  if (!g.has.actions) missing.push('Actions taken: not part of this account\'s plan, so not included.');
  else if (!actions.length) missing.push('Actions taken: none recorded for this field.');
  else missing.push('Actions taken: only their dates are given here. What was done is kept with the account and not printed.');
  if (!g.has.cover) missing.push('Green-cover evidence: not part of this account\'s plan, so not included.');
  else if (g.zone.twin) missing.push('Green-cover evidence: another field on this farm has the same name, so green-cover reports cannot be matched to this one.');
  else {
    if (found.ambiguous) missing.push('Green-cover evidence: a green-cover report names two fields this way, so it cannot be matched to this one.');
    if (found.older) missing.push('Green-cover evidence: reports made before this field was added are not used, since they were about an earlier field with the same name.');
    if (!cover.length) missing.push('Green-cover evidence: no green-cover report has been made that names this field.');
  }
  missing.push('Yields, seed, sprays, fertilizer, ownership and anything else that was not recorded in Report.Farm.');

  const highlights = [];
  if (g.zone.since) highlights.push(`${g.zone.acres !== null ? `${g.zone.acres.toLocaleString('en-US')} acres, a` : 'A'}dded to Report.Farm on ${sayDay(g.zone.since)}.`);
  const counted = green.filter((s) => s.clear);
  if (counted.length) highlights.push(`Greenness for ${plural(counted.length, 'season')}, ${counted[0].year === counted.at(-1).year ? counted[0].year : `${counted[0].year} to ${counted.at(-1).year}`}, from ${plural(counted.reduce((a, s) => a + s.clear, 0), 'clear satellite pass', 'clear satellite passes')}.`);
  if (alerts.length) { const open = alerts.filter((a) => !a.outcome).length; highlights.push(`${plural(alerts.length, 'crop alert')}, ${open ? `${open} still open` : 'all closed'}.`); }
  else if (g.has.alerts) highlights.push('No crop alerts on record.');
  if (actions.length) highlights.push(`${plural(actions.length, 'action')} recorded.`);
  if (cover.length) highlights.push(`Green-cover evidence for ${plural(cover.length, 'season')}.`);

  const passYears = [...new Set(counted.map((s) => s.year))];
  const at = (x) => (x?.at ? `, looked up ${sayDay(x.at)}` : '');
  const sources = [
    'Outline: drawn by the account holder in Report.Farm. Acres are measured from it.',
    counted.length && `Greenness: Copernicus Sentinel-2 satellite images. Contains modified Copernicus Sentinel data ${passYears.length > 1 ? `${passYears[0]} to ${passYears.at(-1)}` : passYears[0]}. It is the NDVI index, averaged over the field on days with a clear view; higher means more green cover. A sharp drop is not counted until a second clear pass agrees. It shows change, not its cause, and has not been checked against measurements on this field.`,
    land.soil && `Soil: USDA Natural Resources Conservation Service, SSURGO soil survey${at(land.soil)}. It describes mapped areas and does not replace a soil test.`,
    land.crops && `Crop history: USDA National Agricultural Statistics Service, Cropland Data Layer${at(land.crops)}. Read from satellites: about 9 in 10 right for corn and soybeans, less for other crops; years before 2024 have 30 m pixels.`,
    land.slope && `Slope: U.S. Geological Survey, 1/3 arc-second elevation${at(land.slope)}.`,
    alerts.length && 'Crop alerts: Report.Farm\'s own record. An alert is raised when two clear passes in a row are well below the weeks before, or below the minimum the account set for this field; it is closed by a person, or by itself when greenness comes back.',
    actions.length && 'Actions: recorded by people in the account, on the day they give. Not checked.',
    cover.length && 'Green-cover evidence: Report.Farm green-cover reports, each on the day it was made. The crop dates in them were given by the account holder or are defaults, and were not checked.',
  ].filter(Boolean);

  const body = {
    version: 2, kind: 'passport',
    field: { name: g.zone.name, farm: g.farm.name, acres: g.zone.acres, since: g.zone.since, shape: g.zone.shape ?? null },
    as_of: g.asOf, highlights, land, seasons, green_cover: cover, missing, sources,
  };
  return { ...body, seal: { number: g.number, made_at: g.madeAt, sha256: fingerprint(body) } };
}
