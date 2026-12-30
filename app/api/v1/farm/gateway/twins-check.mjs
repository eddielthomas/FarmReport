// =============================================================================
// farm/gateway/twins-check.mjs: the checks on a gateway twin answer, as pure rules.
// -----------------------------------------------------------------------------
// A port of the RF2 kit's gateway.py (get + connect), read-only, 2026-12-23:
//   * a redirect is refused, never followed;
//   * the answer must be 200 with content type application/json;
//   * at most 4 MB (4,000,000 bytes; the kit reads 4,000,001 and refuses more);
//   * schema 'farm.twin.v1' with active === true;
//   * aoiId equal to the AOI asked for, projectId equal to the project the SERVER
//     expects (from its own access records, never from the browser);
//   * then inventory only: how many signals, rasters and orbiters the twin lists.
//
// Inventory is not a measurement. The kit says so: "Twin inventory alone cannot
// certify a measurement." Nothing here reads a value out of the twin; the readings
// themselves come from the scoped readers (crop health, farm instruments).
// A list the twin does not carry is null (not known), never 0. An empty list is 0.
// No I/O here: farm/gateway.mjs twinInventory() does the call. Tests:
// tests/unit/twins-check.test.mjs. Notes: docs/features/rf2-gateway.md.
// =============================================================================

export const TWIN_SCHEMA = 'farm.twin.v1';
export const TWIN_MAX_BYTES = 4_000_000;
export const INVENTORY = Object.freeze(['signals', 'rasters', 'orbiters']);

// The kit's AOI rule: letters, digits, _ and - only (re.fullmatch('[A-Za-z0-9_-]+')).
// Stricter than the relay's validId, which also lets '.' and ':' through.
const AOI = /^[A-Za-z0-9_-]{1,128}$/;
export const validAoi = (s) => typeof s === 'string' && AOI.test(s);
// A project as the server holds it: printable, one line, not too long.
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
export const validProject = (s) => typeof s === 'string' && PROJECT.test(s);

// Why a twin answer was not used. Stable codes; the log gets the code, never the body.
export const REFUSALS = Object.freeze({
  bad_request: 'The AOI or project asked for is not an id.',
  redirect: 'The gateway answered with a redirect; redirects are never followed.',
  not_found: 'The gateway has no such AOI.',
  upstream_refused: 'The gateway did not answer 200.',
  not_json: 'The answer was not application/json.',
  too_large: 'The answer was larger than 4 MB.',
  malformed: 'The answer was not a JSON object.',
  wrong_schema: 'The answer was not a farm.twin.v1 twin.',
  inactive: 'The twin is not active.',
  wrong_aoi: 'The twin is for another AOI.',
  wrong_project: 'The twin belongs to another project.',
});
const refuse = (reason) => ({ ok: false, reason });

// 'application/json; charset=utf-8' → true. Only the media type counts, case-insensitive.
export function isJsonType(contentType) {
  const media = String(contentType ?? '').split(';', 1)[0].trim().toLowerCase();
  return media === 'application/json';
}

const sizeOf = (bytes) => (typeof bytes === 'string' ? Buffer.byteLength(bytes, 'utf8') : (bytes?.byteLength ?? 0));
const textOf = (bytes) => (typeof bytes === 'string' ? bytes : Buffer.from(bytes ?? []).toString('utf8'));

// How many entries name a scene already named earlier in the list (by id or sceneId).
// Counted, not removed: the twin is the gateway's, and inventory says what it lists.
function repeats(list) {
  const seen = new Set();
  let n = 0;
  for (const x of list) {
    const id = x && typeof x === 'object' ? (x.sceneId ?? x.scene_id ?? x.id ?? null) : null;
    if (id == null) continue;
    const k = String(id);
    if (seen.has(k)) n += 1; else seen.add(k);
  }
  return n;
}

// The counts a twin lists: { signals, rasters, orbiters, repeatedRasters }, null when absent.
export function inventoryOf(twin) {
  const out = {};
  for (const k of INVENTORY) out[k] = Array.isArray(twin?.[k]) ? twin[k].length : null;
  out.repeatedRasters = Array.isArray(twin?.rasters) ? repeats(twin.rasters) : null;
  return out;
}

// One gateway answer → { ok: true, aoiId, projectId, inventory } or { ok: false, reason }.
//   status, contentType: from the answer; redirected: the transport saw a redirect;
//   bytes: the body as read (Buffer, Uint8Array or string), already capped by the reader;
//   aoiId: the AOI asked for; projectId: the project the server expects for it.
export function checkTwin({ status, contentType, redirected = false, bytes, aoiId, projectId }) {
  if (!validAoi(aoiId) || !validProject(projectId)) return refuse('bad_request');
  const s = Number(status);
  if (redirected || (s >= 300 && s < 400)) return refuse('redirect');
  if (s === 404) return refuse('not_found');
  if (s !== 200) return refuse('upstream_refused');
  if (!isJsonType(contentType)) return refuse('not_json');
  if (sizeOf(bytes) > TWIN_MAX_BYTES) return refuse('too_large');
  let twin;
  try { twin = JSON.parse(textOf(bytes)); } catch { return refuse('malformed'); }
  if (!twin || typeof twin !== 'object' || Array.isArray(twin)) return refuse('malformed');
  if (twin.schema !== TWIN_SCHEMA) return refuse('wrong_schema');
  if (twin.active !== true) return refuse('inactive');
  if (twin.aoiId !== aoiId) return refuse('wrong_aoi');
  // The kit compares str(projectId): a number id from the gateway is compared as text.
  // A missing one is never equal (the kit's str(None) is 'None', which no project is).
  const pid = typeof twin.projectId === 'number' && Number.isFinite(twin.projectId) ? String(twin.projectId) : twin.projectId;
  if (typeof pid !== 'string' || pid !== projectId) return refuse('wrong_project');
  return { ok: true, aoiId, projectId, inventory: inventoryOf(twin) };
}
