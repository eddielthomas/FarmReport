// =============================================================================
// farm-settings/rules.mjs: what a change to a farm's details may be. No database.
// -----------------------------------------------------------------------------
// Three things can change here: the farm's name, its crops and its supplier. Not its
// outline and not deleting it: what those do to readings, alerts, reports, share links
// and credits is the owner's decision (docs/features/farm-settings.md).
// =============================================================================

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Letters can be anything. Refused: control characters (new lines, tabs and the like),
// line and paragraph separators, and invisible format characters (zero-width spaces,
// text-direction overrides, byte-order marks), which could make a name look empty or
// read differently from what is stored. The two joiners (U+200C, U+200D) are allowed:
// some scripts and emoji need them.
const CONTROL = /[\p{Cc}\u2028\u2029]|(?![\u200c\u200d])\p{Cf}/u;
// A name, and each crop, must have at least one letter or digit to show.
const VISIBLE = /[\p{L}\p{N}]/u;

export const NAME_MAX = 120;
export const CROP_MAX = 40;
export const CROPS_MAX = 20;
const FIELDS = new Set(['name', 'crops', 'supplier_id']);

const tidy = (s) => s.trim().replace(/\s+/g, ' ');

// A name: 1 to NAME_MAX characters after tidying, with a letter or digit in it.
// → the name, or null when it is not one.
export function readName(v) {
  if (typeof v !== 'string' || CONTROL.test(v)) return null;
  const n = tidy(v);
  return n.length >= 1 && n.length <= NAME_MAX && VISIBLE.test(n) ? n : null;
}

// Crops: a list of up to CROPS_MAX names, stored in lower case as the onboarding does,
// each said once. An empty list is allowed: "no crops recorded". A crop may not hold a
// comma: the screen shows crops joined by commas and splits on them when saving, so a
// crop with a comma would quietly become two the next time anyone saves. → the list, or null.
export function readCrops(v) {
  if (!Array.isArray(v) || v.length > CROPS_MAX) return null;
  const out = [];
  for (const c of v) {
    if (typeof c !== 'string' || CONTROL.test(c) || c.includes(',')) return null;
    const n = tidy(c).toLowerCase();
    if (n.length < 1 || n.length > CROP_MAX || !VISIBLE.test(n)) return null;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

// A supplier: an id, or null for "no supplier". → { id } or null when it is neither.
export function readSupplier(v) {
  if (v === null) return { id: null };
  return typeof v === 'string' && UUID_RE.test(v) ? { id: v.toLowerCase() } : null;
}

// The request body → { edit: { name?, crops?, supplierId? } } or { error }.
// Anything not understood is refused rather than ignored.
export function readEdit(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_body' };
  const keys = Object.keys(body);
  if (keys.some((k) => !FIELDS.has(k))) return { error: 'unknown_field' };
  if (!keys.length) return { error: 'nothing_to_change' };
  const edit = {};
  if (Object.hasOwn(body, 'name')) {
    const n = readName(body.name);
    if (n === null) return { error: 'invalid_name' };
    edit.name = n;
  }
  if (Object.hasOwn(body, 'crops')) {
    const c = readCrops(body.crops);
    if (c === null) return { error: 'invalid_crops' };
    edit.crops = c;
  }
  if (Object.hasOwn(body, 'supplier_id')) {
    const s = readSupplier(body.supplier_id);
    if (s === null) return { error: 'invalid_supplier' };
    edit.supplierId = s.id;
  }
  return { edit };
}

// May this person put the farm under `asked` (an id or null)? scope is the supplier the
// person is limited to, or null for the whole account. A limited person may keep the
// farm where it is but never move it: not to another supplier, and not to "none",
// which would take it out of their own sight. → null, or the reason it is refused.
export function supplierRefusal(scope, current, asked) {
  if (!scope) return null;
  const same = (a, b) => (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
  return asked !== null && same(asked, scope) && same(current, scope) ? null : 'farm_must_stay_with_your_supplier';
}

// The supplier search typed on the screen → text to look for, '' for none, or null when
// it is not usable. Bounded so the query stays small.
export const FIND_MAX = 80;
export function readFind(v) {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'string' || CONTROL.test(v)) return null;
  const n = tidy(v);
  return n.length <= FIND_MAX ? n : null;
}

// Text → a LIKE pattern that matches it anywhere, with LIKE's own wildcards taken literally.
export const likeAnywhere = (s) => `%${s.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;

// The fields whose value would really change. current: { name, crops, supplierId }.
// Saving what is already there changes nothing, so running twice is safe.
export function changes(current, edit) {
  const out = {};
  if (Object.hasOwn(edit, 'name') && edit.name !== current.name) out.name = edit.name;
  if (Object.hasOwn(edit, 'crops')) {
    const was = current.crops ?? [];
    if (was.length !== edit.crops.length || was.some((c, i) => c !== edit.crops[i])) out.crops = edit.crops;
  }
  if (Object.hasOwn(edit, 'supplierId') && (edit.supplierId ?? null) !== ((current.supplierId ?? null) && current.supplierId.toLowerCase())) {
    out.supplierId = edit.supplierId;
  }
  return out;
}
