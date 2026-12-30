// =============================================================================
// Signed customer claim for the gateway's /api/farm/* routes.
// -----------------------------------------------------------------------------
// The gateway checks, on every farm route, which customer a call is for:
//   X-Farm-Tenant: <the signed-in session's customer id>
//   X-Farm-Claim:  v1:<unix seconds>:<hex HMAC-SHA256>
// The HMAC uses the shared claim key (its UTF-8 bytes) over five lines joined by "\n":
//   v1, the same seconds, the customer id, the METHOD, the route path without query.
// Paths signed: /api/farm/scan, /api/farm/jobs/<id>, /api/farm/jobs/<id>/events,
// /api/farm/signals-by-bbox, /api/farm/twins/<id>, with the id exactly as sent.
// The gateway allows 300 seconds of clock difference either way.
//
// Off until ALPHAGEO_FARM_CLAIM_KEY is set: no headers are added, and the gateway
// refuses every farm call (503 while it has no key, 401 once it has one). The key is
// read here only, never logged and never sent anywhere but into the HMAC.
// =============================================================================

import { createHmac } from 'node:crypto';

const TENANT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export const claimKey = (env = process.env) => String(env.ALPHAGEO_FARM_CLAIM_KEY ?? '');

// The route path the gateway rebuilds: no query string, no fragment.
export const signedPath = (gwPath) => String(gwPath).split(/[?#]/, 1)[0];

// → headers to add ({} when no key is set or the path is not a farm route).
// Throws when the customer id cannot be signed: the call must not go out unscoped.
export function claimHeaders({ tenant, method, path, key = claimKey(), now = Date.now() }) {
  const route = signedPath(path);
  if (!key || !route.startsWith('/api/farm/')) return {};
  const id = String(tenant ?? '');
  if (!TENANT.test(id)) throw new Error('farm claim: no valid customer id for this call');
  const ts = String(Math.floor(now / 1000));
  const msg = ['v1', ts, id, String(method || 'GET').toUpperCase(), route].join('\n');
  const mac = createHmac('sha256', Buffer.from(key, 'utf8')).update(msg, 'utf8').digest('hex');
  return { 'x-farm-tenant': id, 'x-farm-claim': `v1:${ts}:${mac}` };
}

// signals-by-bbox: the gateway fixes project_id from the verified customer, so we
// never forward the browser's; drop it (the gateway then uses farm:<customer>).
export function withoutProjectQuery(search) {
  const s = String(search ?? '');
  if (!s || s === '?') return '';
  const sp = new URLSearchParams(s.startsWith('?') ? s.slice(1) : s);
  for (const k of [...sp.keys()]) if (k.toLowerCase().replace(/[-_]/g, '') === 'projectid') sp.delete(k);
  const out = sp.toString();
  return out ? `?${out}` : '';
}
