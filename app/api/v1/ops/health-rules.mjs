// =============================================================================
// ops/health-rules.mjs: when the API may take traffic, and what /readyz says.
// -----------------------------------------------------------------------------
// Pure: no database, no clock. ops/health.mjs gathers the facts and calls these.
//
// Ready means: the database answers, every migration this build ships is in the
// ledger (public._migrations), the file store answers when one is set up
// (MINIO_ENDPOINT; s3 'up' | 'down' | 'not_used'), and the process is not shutting down. Anyone may ask;
// only a caller with the health token sees why (docs/core/lifecycle.md).
// =============================================================================

import { createHash, timingSafeEqual } from 'node:crypto';

const SHOWN_MISSING = 20;   // enough to see what is wrong, never the whole list

// expected: the migration files this build ships; applied: the ledger's names.
// → { expected, applied, missing: [names] }   counts are of the expected files only
export function migrationGap(expected, applied) {
  const have = new Set(applied);
  const missing = expected.filter((f) => !have.has(f));
  return { expected: expected.length, applied: expected.length - missing.length, missing };
}

// state: { db: 'up'|'down', migrations: migrationGap()|null, stopping: boolean, s3?: 'up'|'down'|'not_used' }
export const isReady = (state) =>
  !state.stopping && state.db === 'up' && !!state.migrations && state.migrations.missing.length === 0 && state.s3 !== 'down';

// → { status, body }. The body without detail is only { ok }: no database error text,
// no names, nothing a stranger could use. Detail is for the operator's monitor.
export function readyReply(state, { detail = false, extra = {} } = {}) {
  const ok = isReady(state);
  const body = { ok };
  if (detail) {
    const m = state.migrations;
    body.detail = {
      db: state.db,
      migrations: m ? { expected: m.expected, applied: m.applied, missing: m.missing.slice(0, SHOWN_MISSING) } : null,
      stopping: !!state.stopping,
      ...(state.s3 === undefined ? {} : { s3: state.s3 }),
      ...extra,
    };
  }
  return { status: ok ? 200 : 503, body };
}

// The token is compared in constant time. With no token set, or one too short to be
// a secret, nobody gets the detail.
export const MIN_TOKEN_LENGTH = 16;
export function tokenMatches(given, want) {
  if (typeof want !== 'string' || want.length < MIN_TOKEN_LENGTH) return false;
  if (typeof given !== 'string' || !given) return false;
  const digest = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(given), digest(want));
}
