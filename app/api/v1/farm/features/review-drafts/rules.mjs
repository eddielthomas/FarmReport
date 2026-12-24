// =============================================================================
// review-drafts/rules.mjs: which open alerts become a notification draft, and its words.
// -----------------------------------------------------------------------------
// A port of the RF2 kit's digest (gateway.py) as previewed by notify.py, read-only copy
// of 2026-12-23. The kit's own words: "It suppresses stale rows after 14 days and repeats
// of the same rule and zone inside seven days. Those defaults are for rehearsal only."
// They are REHEARSAL DEFAULTS, provisional triage settings, not tuned for any source,
// crop or person. Before anything is ever delivered, freshness per source and crop,
// opt-in channels, recipient roles, quiet hours and escalation limits must be decided
// (RF2-Board.md, "Notification and field loop"). Nothing here sends anything.
//
// Pure: no I/O, so each rule has a unit test (tests/unit/review-drafts.test.mjs).
// =============================================================================

import { createHash } from 'node:crypto';

export const STALE_DAYS = 14;     // rehearsal default (kit): newer than this, or not drafted
export const COOLDOWN_DAYS = 7;   // rehearsal default (kit): same rule and zone, once a week
export const MAX_TITLE = 200;
export const MAX_BODY = 600;
export const STATES = Object.freeze(['draft', 'accepted', 'dismissed']);
export const DECISIONS = Object.freeze(['accepted', 'dismissed']);
export const ORIGINS = Object.freeze(['observed', 'public_reference', 'simulated']);

export const REHEARSAL_NOTE =
  'These are drafts for review. Nothing is sent: no email, no text, no webhook. They use rehearsal '
  + `settings: an alert older than ${STALE_DAYS} days is left out, and the same kind of alert on the same zone `
  + `is drafted at most once in ${COOLDOWN_DAYS} days. Those settings are starting points, not tuned for your farm.`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (s) => typeof s === 'string' && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
// Whole days from a to b ('YYYY-MM-DD'), b − a.
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

// The cooldown key: zone (or '' for a farm-wide alert) and rule. Kept per customer and farm.
export const zoneKey = (zoneId) => (zoneId ? String(zoneId).toLowerCase() : '');
export const stateKey = (zoneId, rule) => `${zoneKey(zoneId)}|${rule}`;

// The draft's stable id, as the kit makes it: sha256 of the scope and zone, then rule and day.
export function draftKey(scope, zoneId, rule, day) {
  const k = `${createHash('sha256').update(JSON.stringify([...scope, zoneKey(zoneId)])).digest('hex')}|${rule}`;
  return createHash('sha256').update(k + day).digest('hex');
}

// --- no coordinates in a message -------------------------------------------------------
// Messages may be forwarded, so they carry no location (board: "Avoid sensitive
// coordinates in messages"). Anything that reads as a coordinate is taken out:
// decimal degrees (3+ decimals, or a pair), degrees with ° or N/S/E/W, and lat/lon labels.
const COORD_PATTERNS = [
  /\b(?:lat(?:itude)?|lon(?:gitude)?|lng)\s*[:=]?\s*[-+]?\d{1,3}(?:\.\d+)?/gi,
  /[-+]?\d{1,3}(?:\.\d+)?\s*°\s*(?:\d{1,2}\s*['′]\s*(?:\d{1,2}(?:\.\d+)?\s*["″]\s*)?)?[NSEW]?/gi,
  /[-+]?\d{1,3}\.\d+\s*[NSEW]\b/g,
  /[-+]?\d{1,3}\.\d+\s*,\s*[-+]?\d{1,3}\.\d+/g,
  /[-+]?\d{1,3}\.\d{3,}/g,
];
export function withoutCoordinates(text) {
  let s = String(text ?? '');
  for (const re of COORD_PATTERNS) s = s.replace(re, '[location left out]');
  return s.replace(/(?:\[location left out\][\s,;]*){2,}/g, '[location left out] ');
}

// One line of plain text: no control characters, spaces squeezed, cut on a word.
export function clean(text, max) {
  if (typeof text !== 'string') return null;
  const s = withoutCoordinates(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const at = cut.lastIndexOf(' ');
  return `${(at > max / 2 ? cut.slice(0, at) : cut).trimEnd()}…`;
}

// The draft's words. Missing parts stay out; nothing is made up.
export function compose({ title, summary, zoneName, farmName }) {
  const what = clean(title, MAX_TITLE) ?? 'An alert';
  const where = clean(zoneName, 80);
  const farm = clean(farmName, 80);
  const place = where && farm ? `${where}, ${farm}` : where ?? farm ?? null;
  const said = clean(summary, 360);
  const body = [
    place ? `${what} (${place}).` : `${what}.`,
    said,
    'Open Report.Farm to see the details.',
  ].filter(Boolean).join(' ');
  return { title: what, body: clean(body, MAX_BODY) };
}

// --- the digest ----------------------------------------------------------------------
// alerts: [{ id, zoneId|null, rule, day: 'YYYY-MM-DD' (farm-local), title, summary, severity, origin }]
// state:  Map stateKey → last drafted day (this customer's, this farm's)
// asof:   today on the farm, 'YYYY-MM-DD'
// scope:  [tenantId, farmId]
// → { drafts: [{ key, alertId, zoneId, rule, day, severity, origin }], state: Map of changed keys }
// The kit takes each zone's newest record; one alert is one rule, so here the newest
// open alert of each rule on each zone is taken. Future days and unknown origins are skipped.
export function digest(alerts, state, asof, scope) {
  if (!isDay(asof)) throw new Error('review-drafts: asof must be a day');
  if (!Array.isArray(scope) || scope.length !== 2 || !scope.every((x) => typeof x === 'string' && x)) throw new Error('review-drafts: scope is [tenant, farm]');
  const newest = new Map();
  for (const a of alerts) {
    if (!a || !isDay(a.day) || typeof a.rule !== 'string' || !a.rule) continue;
    if (a.day > asof) continue;
    if (!ORIGINS.includes(a.origin)) continue;
    const k = stateKey(a.zoneId, a.rule);
    const had = newest.get(k);
    if (!had || a.day > had.day || (a.day === had.day && String(a.id) > String(had.id))) newest.set(k, a);
  }
  const drafts = []; const changed = new Map();
  for (const [k, a] of [...newest].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))) {
    if (daysBetween(a.day, asof) > STALE_DAYS) continue;
    const old = changed.get(k) ?? state.get(k) ?? null;
    if (old && daysBetween(old, a.day) < COOLDOWN_DAYS) continue;
    changed.set(k, a.day);
    drafts.push({ key: draftKey(scope, a.zoneId, a.rule, a.day), alertId: a.id ?? null, zoneId: a.zoneId ?? null, rule: a.rule, day: a.day, severity: a.severity ?? null, origin: a.origin });
  }
  return { drafts, state: changed };
}
