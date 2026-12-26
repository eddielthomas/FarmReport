// =============================================================================
// farm/gateway/rules.mjs — the pure rules of the gateway relay (farm/gateway.mjs).
// No I/O here, so each rule has a unit test (tests/unit/relay.test.mjs).
//
//   * deadlines: how long any one gateway call may take;
//   * the customer: the id sent to the gateway comes from the session, never from
//     what the browser sent (a body or query naming another customer is ignored);
//   * ids: an AOI or job id from the address must look like an id;
//   * answers: a 4xx from the gateway is passed on with its status and a short code,
//     plus the gateway's own sentence only when it shows nothing internal; anything
//     else becomes a plain "not answering" with no internals.
// See docs/core/relay.md.
// =============================================================================

// Starting points, not measured: the gateway's own synchronous calls (parcel,
// twins, signals) answer in a few seconds when healthy; 20 s matches the Meridian
// render cap (farm/meridian.mjs). A scan stream may stay quiet between progress
// ticks, so it is only ended after two minutes with no bytes at all. The object is
// exported so a test can shorten the deadlines in its own process.
export const DEADLINES = {
  callMs: 20_000,          // one JSON call, from sending to the last byte of the answer
  streamConnectMs: 20_000, // a progress stream, until the gateway starts answering
  streamIdleMs: 120_000,   // a progress stream, longest silence before we let go of it
};

// Largest request body we forward. An outline can be large; the rest are small.
export const BODY_LIMITS = { outline: 1024 * 1024, other: 256 * 1024 };
// Largest unframed piece of a progress stream we hold before giving up on it.
export const STREAM_FRAME_MAX = 1024 * 1024;

// What the customer is told when the gateway fails, times out or cannot be reached.
// Deliberately says nothing about hosts, ports, tokens or stack traces.
export const NOT_ANSWERING_MESSAGE = 'The scanning service is not answering. Try again in a few minutes.';
export const notAnswering = () => ({ success: false, error: 'gateway_not_answering', detail: NOT_ANSWERING_MESSAGE });

// A scan request that ran out of time may still have started on the gateway, so
// "try again" would invite a second (charged) scan.
export const SCAN_UNKNOWN_MESSAGE = 'We could not confirm the scan started. Check your scans before starting another.';
export const scanUnknown = () => ({ success: false, error: 'scan_status_unknown', detail: SCAN_UNKNOWN_MESSAGE });

// Any key a caller might use to name a customer or account for the gateway.
const TENANT_KEY = /^(?:tenant|tenant[_-]?id|customer|customer[_-]?id|account[_-]?id|org(?:ani[sz]ation)?[_-]?id)$/i;
export const isTenantKey = (k) => TENANT_KEY.test(String(k));
const MAX_DEPTH = 32;

// A JSON value as the browser sent it, minus any customer key at any depth.
function strip(v, depth) {
  if (Array.isArray(v)) return depth > MAX_DEPTH ? [] : v.map((x) => strip(x, depth + 1));
  if (!v || typeof v !== 'object') return v;
  const out = {};
  if (depth > MAX_DEPTH) return out;
  for (const [k, x] of Object.entries(v)) {
    if (k === '__proto__' || isTenantKey(k)) continue;
    out[k] = strip(x, depth + 1);
  }
  return out;
}

// A JSON body minus any customer key (at any depth). Not an object → {}.
export function withoutTenant(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  return strip(body, 0);
}

// The scan body: whatever the browser asked for, with the customer set from the session.
export function scanBody(body, tenantId) {
  return { ...withoutTenant(body), tenant_id: tenantId };
}

// A query string ('?a=1&tenant_id=x' or '') with any customer id removed.
export function withoutTenantQuery(search) {
  const s = String(search ?? '');
  if (!s || s === '?') return '';
  const sp = new URLSearchParams(s.startsWith('?') ? s.slice(1) : s);
  for (const k of [...sp.keys()]) if (isTenantKey(k)) sp.delete(k);
  const out = sp.toString();
  return out ? `?${out}` : '';
}

// An AOI or job id: letters, digits and _ . : - only, never a path step.
const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
export const validId = (s) => typeof s === 'string' && ID.test(s) && s !== '.' && s !== '..';

// The AOI and job ids in a gateway answer (top level), when they look like ids.
export function idsIn(text) {
  let json = null;
  try { json = JSON.parse(String(text ?? '')); } catch { return { aoi: null, job: null }; }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return { aoi: null, job: null };
  const pick = (...keys) => {
    for (const k of keys) {
      const v = json[k];
      const s = typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : v;
      if (validId(s)) return s;
    }
    return null;
  };
  return { aoi: pick('aoi_id', 'aoiId'), job: pick('jobId', 'job_id') };
}

// A 401/403/407 from the gateway is about OUR server's credentials, not the
// customer's request; passing it on would read as "you are signed out".
const OUR_CREDENTIALS = new Set([401, 403, 407]);
// A code we pass on: lower-case words joined by _, like bbox_too_large.
const CODE = /^[a-z][a-z0-9_]{1,63}$/;
// A sentence we pass on: plain words and punctuation only, one line…
const PLAIN = /^[\p{L}\p{N} ,.'’()%°;:?!_-]+$/u;
// …and nothing that reads as our insides: addresses, ports, secrets, code, files, ids.
const INTERNAL = /(:\/\/|\d{1,3}(?:\.\d{1,3}){3}|\w:\d{2,5}\b|password|passwd|token|secret|bearer|api[_-]?key|credential|traceback|exception|stack|errno|psycopg|sqlalchemy|postgres|redis|sql\b|select\s|insert\s|\.py\b|\.js\b|\.mjs\b|line \d|[0-9a-f]{8}-[0-9a-f]{4}|\b[0-9a-f]{16,}\b)/i;

// A gateway code we pass on: code-shaped, and nothing inside when read as words
// (e.g. 'postgres_password_authentication_failed' is withheld).
export const plainCode = (v) => typeof v === 'string' && CODE.test(v) && !INTERNAL.test(v.replace(/_/g, ' '));

export const plainSentence = (s) => {
  if (typeof s !== 'string') return null;
  const t = s.trim();
  if (!t || t.length > 300 || !PLAIN.test(t) || INTERNAL.test(t) || CODE.test(t)) return null;
  return t;
};

// The gateway's own words for a refused request, if it gave any that are safe to show.
function reason(json) {
  if (!json || typeof json !== 'object') return null;
  for (const k of ['message', 'detail', 'error']) {
    const v = json[k];
    const said = plainSentence(v);
    if (said) return said;
    if (k === 'detail' && Array.isArray(v)) { // FastAPI validation errors: their msg only
      const msgs = v.map((d) => (d && typeof d === 'object' ? plainSentence(d.msg) : null)).filter(Boolean);
      if (msgs.length) return msgs.join('; ').slice(0, 300);
    }
  }
  return null;
}

// Upstream status + body text → what we answer, when the gateway did not say yes.
// label: the route's short name, used when the gateway gave no code of its own.
//   → { status, body }
export function failureAnswer(status, text, label) {
  const s = Number(status);
  if (!(s >= 400 && s < 500) || OUR_CREDENTIALS.has(s)) return { status: 502, body: notAnswering() };
  let json = null;
  try { json = JSON.parse(String(text ?? '')); } catch { /* not JSON: e.g. a proxy's HTML page */ }
  const own = json && typeof json === 'object'
    ? [json.error, json.code, json.detail].find((v) => typeof v === 'string' && plainCode(v)) : null;
  const body = { success: false, error: own ?? `${label}_rejected` };
  const why = reason(json);
  if (why) body.detail = why;
  return { status: s, body };
}

// The gateway could not be reached, or did not finish in time. → { status, body }
// A scan that timed out may have started, so it is told apart (scanUnknown).
export function unreachableAnswer({ timedOut }, { scan = false } = {}) {
  if (timedOut && scan) return { status: 504, body: scanUnknown() };
  return { status: timedOut ? 504 : 502, body: notAnswering() };
}

// The gateway refused a progress stream (e.g. it has no such job). The browser's scan
// runner treats a farm.error event as the end of the scan, and any other answer as a
// dropped line to reconnect, so a refusal is sent as a farm.error event.
// 408 and 429 are "later", not "no", and are not refusals.
export const isStreamRefusal = (status) => status >= 400 && status < 500 && status !== 408 && status !== 429 && !OUR_CREDENTIALS.has(status);
export function refusalFrame(status, text) {
  const a = failureAnswer(status, text, 'farm_job_events');
  const message = a.body.detail
    ?? (status === 404 ? 'The scanning service has no record of this scan.' : 'The scanning service turned this scan down.');
  return `event: farm.error\ndata: ${JSON.stringify({ type: 'error', error: a.body.error, message, status })}\n\n`;
}
