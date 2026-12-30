// =============================================================================
// action-cards/rules.mjs: what goes on a card. Pure: no database, no network, no clock.
// -----------------------------------------------------------------------------
// The one number here is "what is at stake": the acres of the alert's zone times a
// value per acre that the customer typed in. It is their figure and the size of what
// could be affected. It is not a forecast of loss, and we never fill it in for them.
// =============================================================================

import { LISTS, MADE_BY, SOURCES, ZONE_KINDS } from './checklists.mjs';

export const MAX_NOTE = 1000;            // characters in one note
export const MAX_NOTES = 50;             // notes on one card
export const MAX_USD_PER_ACRE = 1_000_000;

// The list for an alert's category; anything we have no list for gets the general one.
export function listFor(category) {
  const key = typeof category === 'string' && Object.hasOwn(LISTS, category) ? category : 'general';
  return { key, ...LISTS[key] };
}

// → the step, or null when this kind of alert has no such step
export const stepOf = (category, key) => listFor(category).steps.find((s) => s.key === key) ?? null;

// → the capability a customer needs to read this kind of alert, or null when a feature
//   made it (and then the server cannot tell who may read it: see MADE_BY)
export const madeBy = (category) => (typeof category === 'string' && Object.hasOwn(MADE_BY, category) ? MADE_BY[category] : null);

// A value per acre from a request. null means "take the figure away".
// → { value } or { error }
export function readValue(v) {
  if (v === null) return { value: null };
  if (typeof v !== 'number' || !Number.isFinite(v)) return { error: 'value_per_acre_must_be_a_number' };
  const value = Math.round(v * 100) / 100;
  if (value <= 0 || value > MAX_USD_PER_ACRE) return { error: 'value_per_acre_out_of_range' };
  return { value };
}

// A note from a request. → { text } or { error }
export function readNote(v) {
  if (typeof v !== 'string') return { error: 'note_must_be_text' };
  // Line breaks are kept; other control characters are not.
  const text = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim();
  if (!text) return { error: 'note_is_empty' };
  if (text.length > MAX_NOTE) return { error: 'note_too_long' };
  return { text };
}

// Is this note a repeat of the card's last one: the same words from the same person (a
// second click, a retry)? Someone with no id (a staff token, a worker) is stored as
// NULL, and two of them cannot be told apart, so their notes are never a repeat.
//   last  { body, written_by } or null    by  the writer's id or null
export const isRepeat = (last, text, by) =>
  !!(by && last && last.body === text && String(last.written_by ?? '').toLowerCase() === String(by).toLowerCase());

// Acres as the card shows them. The amount is worked out from this rounded number, so
// the reader can redo the multiplication and get the same answer.
const shownAcres = (a) => (a < 10 ? Math.round(a * 100) / 100 : Math.round(a * 10) / 10);

// What is at stake for one alert.
//   zoneId     the alert's zone, or null
//   zoneKind   true when the alert's kind is always about one zone (ZONE_KINDS): then
//              a null zoneId means the zone was removed, not that it is about the farm
//   acres      the zone's area from its outline
//   zoneValue  { usd_per_acre, entered_at, entered_by } typed in for this zone, or null
//   farmValue  the same, typed in for the farm: used by zones with no figure of their own
// → { stake: { usd, acres, usd_per_acre, from: 'zone'|'farm', entered_at, entered_by }, no_stake: null }
//   or { stake: null, no_stake: 'whole_farm' | 'zone_gone' | 'no_figure' | 'no_acres' }
export function stake({ zoneId, zoneKind = false, acres, zoneValue = null, farmValue = null }) {
  if (!zoneId) return { stake: null, no_stake: zoneKind ? 'zone_gone' : 'whole_farm' };
  const figure = zoneValue ?? farmValue;
  if (!figure || !(figure.usd_per_acre > 0)) return { stake: null, no_stake: 'no_figure' };
  const shown = typeof acres === 'number' && Number.isFinite(acres) ? shownAcres(acres) : 0;
  if (!(shown > 0)) return { stake: null, no_stake: 'no_acres' };
  return {
    stake: {
      usd: Math.round(shown * figure.usd_per_acre), acres: shown, usd_per_acre: figure.usd_per_acre, from: zoneValue ? 'zone' : 'farm',
      entered_at: figure.entered_at ?? null, entered_by: figure.entered_by ?? null,
    },
    no_stake: null,
  };
}

// The kinds of alert that get a card when the customer may read them, by the capability
// that makes them. → { 'change-alerts': [...], 'weather-alerts': [...] }
export function kindsByCapability() {
  const out = {};
  for (const [kind, cap] of Object.entries(MADE_BY)) (out[cap] ??= []).push(kind);
  return out;
}

// One card.
//   alert  { id, category, zone_id, zone_acres }
//   ticks  [{ step, by, at }]   notes [{ id, text, by, at }], oldest first
// A tick for a step that is no longer on the list is left out.
export function card(alert, { ticks = [], notes = [], zoneValue = null, farmValue = null } = {}) {
  const list = listFor(alert.category);
  const done = new Map(ticks.map((t) => [t.step, t]));
  return {
    alert_id: alert.id,
    zone_id: alert.zone_id ?? null,
    list: list.key,
    about: list.about,
    steps: list.steps.map((s) => {
      const t = done.get(s.key);
      return { key: s.key, text: s.text, done: t ? { by: t.by ?? null, at: t.at } : null };
    }),
    notes: notes.map((n) => ({ id: n.id, text: n.text, by: n.by ?? null, at: n.at })),
    sources: list.sources.map((k) => SOURCES[k]),
    ...stake({ zoneId: alert.zone_id ?? null, zoneKind: typeof alert.category === 'string' && ZONE_KINDS.has(alert.category), acres: alert.zone_acres, zoneValue, farmValue }),
    // What the form starts from when someone changes a figure.
    figures: { zone: zoneValue?.usd_per_acre ?? null, farm: farmValue?.usd_per_acre ?? null },
  };
}
