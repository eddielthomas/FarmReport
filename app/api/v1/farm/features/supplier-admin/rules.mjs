// =============================================================================
// supplier-admin/rules.mjs: what a supplier or region change may be, decided
// without the database.
// -----------------------------------------------------------------------------
// Pure: no database, no clock, nothing imported. feature.mjs asks the database
// what only it knows (which names are taken, what still uses a supplier).
//
//   readName(v)                     a name typed by a person → { name } | { error }
//   nameKey(v)                      when two names are the same
//   nameTaken(rows, name, selfId)   is another row already called this?
//   readSupplier(body, { partial }) the body of an add or a change → { name?, regionId? } | { error }
//   readRegion(body)                → { name } | { error }
//   supplierInUse(counts)           why a supplier cannot be deleted, or null
//   regionInUse(counts)             why a region cannot be deleted, or null
//
// Names are compared exactly as supplier-import compares them (its rules.mjs), so a
// supplier added here and a row in an import file mean the same supplier. The code is
// copied, not imported: a feature imports only from the kit and its own folder.
// =============================================================================

export const LIMITS = {
  name: 200,     // the same as a farm, supplier or region name in the import and the farm form
  list: 2000,    // suppliers or regions in one answer; the answer says when there are more
  body: 16 * 1024,
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Control characters become spaces; marks nobody can see (zero-width, text direction)
// are dropped, so two names that look the same are the same.
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
const clean = (v) => String(v).replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().normalize('NFC');
// A spreadsheet runs a cell that begins with = + - or @ as a formula, and names go into
// every export. Refused at the door, as the import does.
const FORMULA = /^[\s\u00AD\u180E\u200B-\u200F\u2060-\u2064\uFEFF]*[=+\-@\uFF1D\uFF0B\uFF0D\uFF20]/;
// Tested on the name as it will be stored, not only as typed: clean() turns control
// characters into spaces and drops direction marks, so a typed '\u0001=SUM(1)' would
// otherwise be stored as '=SUM(1)'. Anything invisible in front (controls, format marks,
// separators) is skipped, and letter forms are folded (NFKC) before the test.
const LEADING_INVISIBLE = /^[\p{C}\p{Z}\s]+/u;
const looksLikeFormula = (v) => {
  const s = String(v).replace(LEADING_INVISIBLE, '');
  return FORMULA.test(s) || FORMULA.test(s.normalize('NFKC'));
};

/** Two names are the same when they differ only in capitals, spacing or letter forms. */
export const nameKey = (v) => clean(v).normalize('NFKC').toLowerCase();

/** → { name } or { error: 'name_required' | 'name_too_long' | 'name_invalid' } */
export function readName(v) {
  if (v === undefined || v === null) return { error: 'name_required' };
  if (typeof v !== 'string') return { error: 'name_invalid' };
  const name = clean(v);
  if (looksLikeFormula(v) || looksLikeFormula(name)) return { error: 'name_invalid' };
  if (!name) return { error: 'name_required' };
  if (name.length > LIMITS.name) return { error: 'name_too_long' };
  return { name };
}

/** rows: [{ id, name }]. Is a row other than selfId already called `name`? */
export function nameTaken(rows, name, selfId = null) {
  const key = nameKey(name);
  const self = selfId ? String(selfId).toLowerCase() : null;
  return rows.some((r) => String(r.id).toLowerCase() !== self && nameKey(r.name ?? '') === key);
}

const plain = (b) => b !== null && typeof b === 'object' && !Array.isArray(b);

// region_id: absent (no change), null (no region) or the id of one of the account's regions.
function readRegionId(v) {
  if (v === undefined) return { regionId: undefined };
  if (v === null || v === '') return { regionId: null };
  if (typeof v === 'string' && UUID_RE.test(v)) return { regionId: v.toLowerCase() };
  return { error: 'region_invalid' };
}

/**
 * { name, region_id? } to add a supplier; { name?, region_id? } with `partial` to change one.
 * → { name?, regionId? } (undefined = leave as it is) or { error }
 */
export function readSupplier(body, { partial = false } = {}) {
  if (!plain(body)) return { error: 'invalid_body' };
  const out = {};
  if (!partial || body.name !== undefined) {
    const n = readName(body.name);
    if (n.error) return n;
    out.name = n.name;
  }
  const r = readRegionId(body.region_id);
  if (r.error) return r;
  if (r.regionId !== undefined) out.regionId = r.regionId;
  if (partial && out.name === undefined && out.regionId === undefined) return { error: 'nothing_to_change' };
  return out;
}

/** { name } to add or rename a region. → { name } or { error } */
export function readRegion(body) {
  if (!plain(body)) return { error: 'invalid_body' };
  return readName(body.name);
}

// What still uses a supplier. Deleting it would quietly take farms out of the supplier
// (their link is cleared by the database), and people limited to it would have nothing.
// The owner may later choose to allow unassigning; until then it is refused.
// `removed_people`: people removed from the team who were limited to it. Clearing their
// limit would let them see the whole account if they were ever made active again
// (PUT /iam/users/:id changes the status only), so they keep it, and the supplier stays.
// counts: { farms, people, schedules, removed_people } → null, or { error, in_use }
export function supplierInUse({ farms = 0, people = 0, schedules = 0, removed_people = 0 } = {}) {
  if (farms > 0 || people > 0 || schedules > 0 || removed_people > 0) {
    return { error: 'supplier_in_use', in_use: { farms, people, schedules, removed_people } };
  }
  return null;
}

// counts: { suppliers } → null, or { error, in_use }
export function regionInUse({ suppliers = 0 } = {}) {
  return suppliers > 0 ? { error: 'region_in_use', in_use: { suppliers } } : null;
}
