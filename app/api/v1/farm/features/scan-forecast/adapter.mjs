// =============================================================================
// scan-forecast/adapter.mjs: forecasts from the AlphaGeo gateway, in the scan plug's shape.
// -----------------------------------------------------------------------------
// The same shape as every scan adapter (scans/adapters.mjs): { id, firstRunDays,
// overlapDays, read(job, onRow) }, plus available() and fetchIssue(job).
//
// While the gateway is not set up for forecasts it does nothing: available() is false,
// fetchIssue() answers { unavailable: 'not_available_yet' } without calling anything, and
// read() fails with 'not_available_yet'. Set up means all three of:
//   ALPHAGEO_GATEWAY_ORIGIN (or ALPHAGEO_HARVEST_BASE)   where the gateway is
//   ALPHAGEO_HARVEST_TOKEN                               our server's key to it
//   FARM_FORECAST_GATEWAY=1                              the gateway owner has confirmed
//                                                        the forecast endpoint and its shape
// The last is there because the endpoint and its document are a DRAFT
// (docs/features/scan-forecast.md): a gateway that is set up for scans must still not be
// asked for forecasts until its owner agrees the contract.
//
// What is sent: each field's outline, under a label made for this request (z1, z2, …),
// and how far ahead to look. No customer, farm or field id, no names. The answer is
// checked by contract.check() before anything is kept.
//
// Why read() is not given to the scan engine yet: engine.mjs stores one number per
// reading (farm.observation.value). A forecast is a range and must never be stored as a
// single number, so read() passes rows of type 'forecast' that the engine does not know.
// The feature's own worker stores them (feature.mjs). Registering this adapter with the
// engine needs the engine to store ranges first (docs/features/scan-forecast.md).
// =============================================================================

import { check, CONTRACT_VERSION, SCHEMA } from './contract.mjs';

export const PATH = '/api/farm/forecast';   // DRAFT: to be confirmed with the gateway owner
export const DEADLINE_MS = 20_000;           // the relay's deadline (docs/core/relay.md)
export const MAX_ANSWER_BYTES = 4_000_000;
export const HORIZON_DAYS = 365;

function settings(env = process.env) {
  const harvest = (env.ALPHAGEO_HARVEST_BASE ?? '').replace(/\/+$/, '');
  const origin = (env.ALPHAGEO_GATEWAY_ORIGIN ?? harvest.replace(/\/api\/harvest\/?$/, '')).replace(/\/+$/, '');
  return { origin, token: env.ALPHAGEO_HARVEST_TOKEN ?? '', confirmed: String(env.FARM_FORECAST_GATEWAY ?? '') === '1' };
}
export const configured = (env = process.env) => { const s = settings(env); return Boolean(s.origin && s.token && s.confirmed); };

// The answer's body as text, or null when it is larger than max.
async function capped(res, max) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts).toString('utf8');
}

// job: { zones: [{ id, geometry }] }
// → { ok: true, checked, zoneOf } | { unavailable: 'not_available_yet' } | { failed: reason }
//   zoneOf: label → our zone id. Only codes leave this function; the log gets the detail.
export async function fetchIssue(job, { env = process.env, fetchImpl = fetch } = {}) {
  if (!configured(env)) return { unavailable: 'not_available_yet' };
  const s = settings(env);
  const zones = (job?.zones ?? []).slice(0, 200);
  if (!zones.length) return { failed: 'no_zones' };
  const labels = new Map(zones.map((z, i) => [`z${i + 1}`, z.id]));
  const body = JSON.stringify({
    schema: SCHEMA, version: CONTRACT_VERSION, horizon_days: HORIZON_DAYS,
    zones: zones.map((z, i) => ({ label: `z${i + 1}`, geometry: z.geometry })),
  });
  const signal = AbortSignal.timeout(DEADLINE_MS);
  let text;
  try {
    const res = await fetchImpl(`${s.origin}${PATH}`, {
      method: 'POST', body, signal, redirect: 'manual',
      headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${s.token}`, 'user-agent': 'ReportFarm' },
    });
    if (res.status >= 300 && res.status < 400) { await res.body?.cancel().catch(() => {}); return { failed: 'redirect_refused' }; }
    if (res.status === 404) { await res.body?.cancel().catch(() => {}); return { unavailable: 'not_available_yet' }; }
    if (!res.ok) { await res.body?.cancel().catch(() => {}); console.warn('[scan-forecast] gateway answered', res.status); return { failed: 'gateway_refused' }; }
    if (!String(res.headers.get('content-type') ?? '').startsWith('application/json')) { await res.body?.cancel().catch(() => {}); return { failed: 'not_json' }; }
    text = await capped(res, MAX_ANSWER_BYTES);
    if (text === null) return { failed: 'too_large' };
  } catch (e) {
    console.warn('[scan-forecast] gateway not answering:', signal.aborted ? 'deadline' : (e?.cause?.code ?? e?.name ?? 'error'));
    return { failed: signal.aborted ? 'timeout' : 'unreachable' };
  }
  let doc; try { doc = JSON.parse(text); } catch { return { failed: 'malformed' }; }
  const checked = check(doc, new Set(labels.keys()));
  if (!checked.ok) { console.warn('[scan-forecast] forecast refused:', checked.error, checked.at); return { failed: checked.error, at: checked.at }; }
  return { ok: true, checked, zoneOf: (label) => labels.get(label) ?? null };
}

export default {
  id: 'scan.forecast',
  firstRunDays: 0,     // a forecast looks ahead; there is no history to fetch
  overlapDays: 0,
  available: () => configured(),
  fetchIssue: (job) => fetchIssue(job),
  // The plug: one { type: 'forecast', zone_id, forecast } per field, or 'withheld' rows.
  async read(job, onRow) {
    const got = await fetchIssue(job);
    if (got.unavailable) throw new Error(got.unavailable);
    if (got.failed) throw new Error(`forecast_failed: ${got.failed}`);
    for (const f of got.checked.forecasts) {
      await onRow({ type: 'forecast', zone_id: got.zoneOf(f.zone), issued_at: got.checked.issued_at, model: got.checked.model, version: got.checked.version, forecast: f });
    }
  },
};
