// =============================================================================
// partner-shelf/rules.mjs: what an offer must be, and which farms it fits.
// -----------------------------------------------------------------------------
// Pure: no database, no network. feature.mjs gathers the facts and asks here.
//
// An offer's rules say which farms it is for:
//   { crops: [...], alerts: [...], drainage: [...], states: [...] }
// Every rule an offer has must be met (any one entry of its list is enough), and a
// fact we do not have never meets one. An offer with no rules is refused, so every
// offer a customer sees comes with a reason.
// =============================================================================

import { readFileSync } from 'node:fs';

// Starting points, not findings. docs/features/partner-shelf.md says where each came from.
export const LIMITS = {
  name: 80, summary: 160, url: 500, crop: 40, list: 60,
  offers: 200,   // in the whole list
  shown: 3,      // to one customer at a time
  farms: 25,     // of one customer that are looked at, oldest first
};
// A soil rule is met when the listed classes cover at least this much of one field.
export const DRAINAGE_MIN_SHARE = 0.25;

// The alert categories the platform makes today (farm/alerts.mjs), the feature each
// belongs to, and what to call it. A new category is added here.
export const ALERT_KINDS = {
  'greenness-drop': { feature: 'change-alerts', label: 'alert for a drop in greenness' },
  'below-minimum': { feature: 'change-alerts', label: 'alert for greenness below its minimum' },
  frost: { feature: 'weather-alerts', label: 'frost warning' },
  heat: { feature: 'weather-alerts', label: 'heat warning' },
  wind: { feature: 'weather-alerts', label: 'wind warning' },
  rain: { feature: 'weather-alerts', label: 'heavy rain warning' },
};

// The soil survey's own drainage classes, wettest last, spelled as it spells them.
export const DRAINAGE = ['Excessively drained', 'Somewhat excessively drained', 'Well drained', 'Moderately well drained',
  'Somewhat poorly drained', 'Poorly drained', 'Very poorly drained'];

// State outlines from the U.S. Census Bureau, simplified to about a kilometre.
const BOOK = JSON.parse(readFileSync(new URL('./us-states.json', import.meta.url), 'utf8'));
export const STATES = BOOK.states.map((s) => {
  let w = 180; let e = -180; let so = 90; let n = -90;
  for (const r of s.rings) for (let i = 0; i < r.length; i += 2) { w = Math.min(w, r[i]); e = Math.max(e, r[i]); so = Math.min(so, r[i + 1]); n = Math.max(n, r[i + 1]); }
  return { code: s.code, name: s.name, rings: s.rings, box: [w, so, e, n] };
});
const STATE_NAME = new Map(STATES.map((s) => [s.code, s.name]));

// Is the point inside an odd number of rings? Holes and islands both come out right.
function inside(rings, x, y) {
  let odd = false;
  for (const r of rings) {
    for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
      const xi = r[i]; const yi = r[i + 1]; const xj = r[j]; const yj = r[j + 1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) odd = !odd;
    }
  }
  return odd;
}

// → { code, name } or null. Null also when two simplified outlines both claim the
// point, which can happen on a state line: not knowing is better than guessing.
export function stateAt(lat, lon, states = STATES) {
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const hits = states.filter((s) => lon >= s.box[0] && lon <= s.box[2] && lat >= s.box[1] && lat <= s.box[3] && inside(s.rings, lon, lat));
  return hits.length === 1 ? { code: hits[0].code, name: hits[0].name } : null;
}

// --- reading what staff typed -----------------------------------------------------

// → the link as it will be stored, or null. Only plain https web addresses: no other
// scheme, no sign-in details, no odd port, no bare IP address or machine name.
export function readLink(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  if (!t || t.length > LIMITS.url || /[\s\u0000-\u001f\u007f<>"`\\]/.test(t) || !/^https:\/\//i.test(t)) return null;
  let u;
  try { u = new URL(t); } catch { return null; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(xn--[a-z0-9-]+|[a-z]{2,})$/.test(u.hostname)) return null;
  return u.href.length <= LIMITS.url ? u.href : null;
}

// Characters that are not seen but change what is: control characters (C0, DEL, C1),
// zero-width marks, line and paragraph separators, and the bidirectional overrides and
// isolates that can make text read backwards (a name like "Safe\u202Eelif.exe").
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/;

// One line of text, or null.
function line(v, max) {
  if (typeof v !== 'string' || HIDDEN.test(v)) return null;
  const t = v.trim().replace(/ {2,}/g, ' ');
  return t.length >= 1 && t.length <= max ? t : null;
}

// Crops are compared by this, so "Soybeans" in a rule meets "soybean" on a farm.
// Only a final s is dropped: "potato" and "potatoes" are different to it.
export const cropKey = (c) => String(c).trim().toLowerCase().replace(/\s+/g, ' ').replace(/([^s])s$/, '$1');

const RULE_KEYS = ['crops', 'alerts', 'drainage', 'states'];
const READ = {
  crops: (v) => {
    if (typeof v !== 'string') return null;
    const c = v.trim().toLowerCase().replace(/\s+/g, ' ');
    return c.length >= 1 && c.length <= LIMITS.crop && /^\p{L}[\p{L} '-]*$/u.test(c) ? c : null;
  },
  alerts: (v) => (typeof v === 'string' && Object.hasOwn(ALERT_KINDS, v) ? v : null),
  drainage: (v) => (typeof v === 'string' ? DRAINAGE.find((d) => d.toLowerCase() === v.trim().toLowerCase()) ?? null : null),
  states: (v) => (typeof v === 'string' && STATE_NAME.has(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null),
};

// → { rules } with the lists tidied and in a fixed order, or { error }
export function readRules(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { error: 'rules_required' };
  for (const k of Object.keys(input)) if (!RULE_KEYS.includes(k)) return { error: 'unknown_rule' };
  const rules = {};
  for (const k of RULE_KEYS) {
    if (!Object.hasOwn(input, k)) continue;
    const list = input[k];
    if (!Array.isArray(list) || list.length > LIMITS.list) return { error: `invalid_${k}` };
    const seen = new Set(); const out = [];
    for (const v of list) {
      const x = READ[k](v);
      if (x === null) return { error: `invalid_${k}` };
      const key = k === 'crops' ? cropKey(x) : x;
      if (!seen.has(key)) { seen.add(key); out.push(x); }
    }
    if (out.length) rules[k] = out;   // an empty list is no rule
  }
  return Object.keys(rules).length ? { rules } : { error: 'rules_required' };
}

const OFFER_KEYS = ['name', 'summary', 'url', 'paid', 'rules'];

// → { offer: { name, summary, url, paid, rules } } or { error: 'reason' }
export function readOffer(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_body' };
  for (const k of Object.keys(body)) if (!OFFER_KEYS.includes(k)) return { error: 'unknown_field' };
  const name = line(body.name, LIMITS.name);
  if (!name) return { error: 'invalid_name' };
  const summary = line(body.summary, LIMITS.summary);
  if (!summary) return { error: 'invalid_summary' };
  const url = readLink(body.url);
  if (!url) return { error: 'invalid_link' };
  if (typeof body.paid !== 'boolean') return { error: 'paid_not_said' };   // never assumed either way
  const r = readRules(body.rules);
  if (r.error) return r;
  return { offer: { name, summary, url, paid: body.paid, rules: r.rules } };
}

// --- which farms an offer fits ------------------------------------------------------

// "a", "a and b", "a, b and c"; at most four are named.
function listOf(items, word = 'and') {
  const a = items.slice(0, 4);
  return a.length <= 1 ? a.join('') : `${a.slice(0, -1).join(', ')} ${word} ${a.at(-1)}`;
}
const short = (s, max = 60) => { const t = String(s ?? '').trim(); return t.length > max ? `${t.slice(0, max - 1)}…` : t; };
const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// The reasons one farm fits, in plain words for the customer, or null when it does not.
// facts: { farm, crops: [text], alerts: [category], state: { code, name } | null,
//          soil: [[{ name, share }], ...] }   one list of drainage classes per field
export function fits(rules, facts) {
  if (!rules || typeof rules !== 'object' || !facts) return null;
  // A rule this code cannot check is never taken as met, so such an offer is shown to nobody.
  for (const [k, v] of Object.entries(rules)) if (!RULE_KEYS.includes(k) || !Array.isArray(v)) return null;
  const farm = short(facts.farm) || 'your farm';
  const why = [];
  if (rules.crops) {
    const want = new Set(rules.crops.map(cropKey));
    const grown = [...new Set((facts.crops ?? []).filter((c) => typeof c === 'string' && want.has(cropKey(c))).map((c) => short(c.trim().toLowerCase(), LIMITS.crop)))];
    if (!grown.length) return null;
    // Worded so it reads right whether a crop's name is singular or plural ("grapes").
    why.push(`Your crop list for ${farm} includes ${listOf(grown)}.`);
  }
  if (rules.alerts) {
    const live = rules.alerts.filter((k) => Object.hasOwn(ALERT_KINDS, k) && (facts.alerts ?? []).includes(k));
    if (!live.length) return null;
    why.push(`${upperFirst(farm)} has a live ${listOf(live.map((k) => ALERT_KINDS[k].label), 'and a live')}.`);
  }
  if (rules.drainage) {
    let best = null;
    for (const field of facts.soil ?? []) {
      const hit = (Array.isArray(field) ? field : []).filter((d) => rules.drainage.includes(d?.name) && Number.isFinite(d.share) && d.share > 0);
      const share = hit.reduce((a, d) => a + d.share, 0);
      if (share >= DRAINAGE_MIN_SHARE && (!best || share > best.share)) best = { share, names: hit.map((d) => d.name.toLowerCase()) };
    }
    if (!best) return null;
    why.push(`The USDA soil survey maps about ${Math.round(Math.min(1, best.share) * 100)}% of a field on ${farm} as ${listOf(best.names, 'or')}.`);
  }
  if (rules.states) {
    if (!facts.state || !rules.states.includes(facts.state.code)) return null;
    why.push(`${upperFirst(farm)} is in ${facts.state.name}.`);
  }
  return why.length ? why : null;
}

// → [{ offer, why }]: each offer that fits one of the farms, with the reasons from the
// first farm it fits, in the order given (the order staff added them). Nothing else
// moves an offer up: not being paid, and not having more rules, since staff write the
// rules and extra ones that always hold would otherwise buy a better place.
export function pick(offers, farms, max = LIMITS.shown) {
  const out = [];
  for (const offer of offers) {
    if (out.length >= max) break;
    for (const f of farms) {
      const why = fits(offer.rules, f);
      if (why) { out.push({ offer, why }); break; }
    }
  }
  return out;
}

// What the offers in the list ask about, so nothing else is read.
export function needsOf(offers) {
  const has = (k) => offers.some((o) => Array.isArray(o.rules?.[k]) && o.rules[k].length > 0);
  const alerts = [...new Set(offers.flatMap((o) => (Array.isArray(o.rules?.alerts) ? o.rules.alerts : [])))].filter((k) => Object.hasOwn(ALERT_KINDS, k));
  return { crops: has('crops'), alerts, drainage: has('drainage'), states: has('states') };
}

// The rules in words, for the staff page.
export function describe(rules) {
  const of = (k) => (Array.isArray(rules?.[k]) ? rules[k].map(String) : []);
  const parts = [];
  if (of('crops').length) parts.push(`list ${listOf(of('crops'), 'or')} as a crop`);
  if (of('alerts').length) parts.push(`have a live ${listOf(of('alerts').map((k) => (Object.hasOwn(ALERT_KINDS, k) ? ALERT_KINDS[k].label : k)), 'or')}`);
  if (of('drainage').length) parts.push(`have a field mapped at least a quarter ${listOf(of('drainage').map((d) => d.toLowerCase()), 'or')}`);
  if (of('states').length) parts.push(`are in ${listOf(of('states').map((c) => STATE_NAME.get(c) ?? c), 'or')}`);
  return parts.length ? `Farms that ${parts.join(', and ')}.` : 'No farms: this offer has no rules.';
}

// What staff can choose from, for the form.
export const CHOICES = {
  alerts: Object.entries(ALERT_KINDS).map(([id, k]) => ({ id, label: upperFirst(k.label) })),
  drainage: DRAINAGE,
  states: STATES.map((s) => ({ code: s.code, name: s.name })),
};
