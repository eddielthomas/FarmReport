// =============================================================================
// _rf2/shared.mjs: what every RF2 view shares. The folder starts with "_" so the
// feature loader skips it; RF2 features may import from here and from kit.mjs only.
// Contract: docs/features/rf2-contract.md.
// =============================================================================

// The whole RF2 family is off unless FARM_RF2=1. Off answers 404, as if the route were not there.
export const rf2On = (env = process.env) => String(env.FARM_RF2 ?? '') === '1';

// The current consent version text lives in docs/features/farm-consent.md.
export const CONSENT_VERSION = 'v1';

// The newest agreement not withdrawn, whatever words it was given to, or null.
// Only farm-consent itself needs this (to show "outdated" and replace it); views ask consentOf.
export async function liveAgreement(c, farmId, tenantId) {
  const { rows } = await c.query(
    `SELECT id, version, given_by AS "givenBy", given_at AS "givenAt"
       FROM farm.farm_consent
      WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL
      ORDER BY given_at DESC LIMIT 1`, [tenantId, farmId]);
  return rows[0] ?? null;
}

// The live agreement to the CURRENT words (CONSENT_VERSION), or null. An agreement to older
// words is no agreement: the view answers no_consent until the owner agrees again.
// Call inside withTenantConn; tenantId checked too.
export async function consentOf(c, farmId, tenantId) {
  const live = await liveAgreement(c, farmId, tenantId);
  return live && live.version === CONSENT_VERSION ? live : null;
}

// Why something cannot be shown. Codes are stable; screens turn them into words.
export const REASONS = Object.freeze({
  no_data: 'No usable reading for this period.',
  no_instrument: 'No meter or probe records for this farm.',
  no_consent: 'The farm has not agreed to its own records being used.',
  not_qualified: 'Not yet checked well enough to show.',
  no_reference: 'No comparison zone or reference to measure against.',
  stale: 'The newest reading is too old to rely on.',
  upstream_unavailable: 'The source did not answer.',
  simulated_only: 'Only a simulated example exists; never shown on a real farm.',
});

export const unavailable = (reason, extra = {}) => {
  if (!Object.hasOwn(REASONS, reason)) throw new Error(`rf2: unknown reason ${reason}`);
  return { state: 'unavailable', reason, note: REASONS[reason], ...extra };
};

// Every finding a view shows carries the same frame (board directive RF2):
// what was seen, what we infer, what else could explain it, how old, how much support,
// and the next practical check. Missing values stay null.
export function finding({ observation, inference = null, alternatives = [], observedAt = null,
  support = null, nextCheck = null, provisional = true, source = null }) {
  if (!observation) throw new Error('rf2: a finding needs an observation');
  const ageDays = observedAt ? Math.floor((Date.now() - new Date(observedAt).getTime()) / 86_400_000) : null;
  return { state: 'shown', observation, inference, alternatives, observedAt, ageDays, support, nextCheck, provisional, source };
}

// Where a row came from. Only 'observed' may ever be shown on a customer's farm.
// 'public_reference' (e.g. the Gallipoli research data, CC BY 4.0) and 'simulated'
// (e.g. Pivot 07) are shown only to demo accounts (platform.demo_account, 640).
export const ORIGINS = Object.freeze(['observed', 'public_reference', 'simulated']);

export async function isDemoAccount(c, tenantId) {
  const { rows } = await c.query('SELECT 1 FROM platform.demo_account WHERE tenant_id = $1', [tenantId]);
  return rows.length > 0;
}

// The origins a caller may see: real customers see observed rows only.
export const visibleOrigins = async (c, tenantId) =>
  ((await isDemoAccount(c, tenantId)) ? ORIGINS : ['observed']);
