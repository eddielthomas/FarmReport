// =============================================================================
// farm-consent/rules.mjs: where a farm's agreement stands. Pure: no database, no clock.
// =============================================================================

export const HISTORY = 20;   // the newest changes shown on the page

// The body of "I agree". It must name the version of the words the owner was shown, so
// nobody agrees to words they did not see. → {} or { error }
export function readGive(body, current) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) return { error: 'invalid_body' };
  if (typeof body.version !== 'string' || body.version.length > 32) return { error: 'version_must_be_text' };
  if (body.version !== current) return { error: 'not_the_current_version' };
  return {};
}

// → { state, current_version, live, history }
//   state  'given'      the live agreement is to the current words
//          'outdated'   the live agreement is to older words: ask the owner again
//          'not_given'  no live agreement (never given, or withdrawn)
//   live   { version, given_at, given_by } or null
//   history [{ version, given_at, given_by, revoked_at, revoked_by }], newest first
// `live` is what liveAgreement() returned; `history` rows carry names already.
export function standing(live, history, current) {
  const at = (t) => (t ? new Date(t).toISOString() : null);
  const row = live ? history.find((h) => h.id === live.id) : null;
  return {
    state: !live ? 'not_given' : live.version === current ? 'given' : 'outdated',
    current_version: current,
    live: live ? { version: live.version, given_at: at(live.givenAt), given_by: row ? row.given_by : null } : null,
    history: history.map((h) => ({ version: h.version, given_at: at(h.given_at), given_by: h.given_by ?? null, revoked_at: at(h.revoked_at), revoked_by: h.revoked_at ? h.revoked_by ?? null : null })),
  };
}
