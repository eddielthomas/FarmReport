// =============================================================================
// /api/v1/farm/gw/* — thin byte-forwarding relay to the AlphaGeo gateway's
// additive /api/farm/* surface (twins, signals, scan, jobs, job-events SSE).
// -----------------------------------------------------------------------------
// This module is a DUMB relay. The gateway already: resolves bbox from AOI,
// enforces the 0.25° span limit (→ 422 bbox_too_large), normalizes signals to
// farm.signal.v1 (measurement/value/confidence/acquiredAt/sceneId:null/…),
// launches orbiters + run_harvest, and emits farm.* named SSE events with the
// exact harvest tick shape. We MUST NOT redo any of that — we only:
//   (a) map /api/v1/farm/gw/* → gateway /api/farm/*,
//   (b) inject Authorization: Bearer <ALPHAGEO_HARVEST_TOKEN>, and on /api/farm/*
//       the signed customer claim (gateway/claim.mjs, off until ALPHAGEO_FARM_CLAIM_KEY),
//   (c) gate every handler with farmGate (tenant/permission scoping),
//   (d) passthrough JSON or SSE, with the rules in gateway/rules.mjs:
//       - every call has a deadline (DEADLINES);
//       - the customer id the gateway sees is the session's, never the browser's;
//       - an AOI or job id is answered only for the customer who registered or
//         started it (gateway/owners.mjs; anyone else gets 404);
//       - a 4xx from the gateway passes through with its status and a short code
//         (its own sentence only when it shows nothing internal); 5xx, timeouts and
//         an unreachable gateway become a plain "not answering" (no hosts, tokens or
//         tracebacks reach the browser — they go to the log);
//   (e) return 503 {gateway_unconfigured} when env is unset — the app then
//       behaves exactly as today (stub mode, no crash).
// The only database work is the owner record (gateway/owners.mjs): one short
// transaction before or after a gateway call, never open while the gateway works.
// See docs/core/relay.md.
//
// Self-contained (mirrors farm/farms.mjs) — re-derives GATEWAY_ORIGIN + token
// from env and re-implements the fetch/SSE clones so there is no import cycle
// back into server.mjs (server → v1/index → farm/gateway).
//
// Routes (dispatched from api/v1/index.mjs, all behind farmGate):
//   GET  /farm/gw/twins/:aoiId
//   GET  /farm/gw/signals-by-bbox?bbox=W,S,E,N&…
//   GET  /farm/gw/surface/menu
//   GET  /farm/gw/parcel?lat&lon,  /farm/gw/parcel-by-address?q
//   POST /farm/gw/aoi/from-geom,  /farm/gw/vision/{segment,segment/refine,delineate}
//   POST /farm/gw/scan
//   GET  /farm/gw/jobs/:jobId
//   GET  /farm/gw/jobs/:jobId/events            (SSE passthrough)
// =============================================================================

import { readBody, send, badReq, notFound } from '../http.mjs';
import { farmGate } from './gate.mjs';
import {
  BODY_LIMITS, DEADLINES, STREAM_FRAME_MAX, failureAnswer, idsIn, isStreamRefusal, refusalFrame, scanBody,
  unreachableAnswer, validId, withoutTenant, withoutTenantQuery,
} from './gateway/rules.mjs';
import { owns, remember } from './gateway/owners.mjs';
import { claimHeaders, withoutProjectQuery } from './gateway/claim.mjs';
import { corsOrigin, isDevelopment } from '../lib/hardening.mjs';
// RF2 (added 2026-12-23, server-side only): twinInventory() below.
import { TWIN_MAX_BYTES, checkTwin, validAoi, validProject } from './gateway/twins-check.mjs';
import { rf2On } from './features/_rf2/shared.mjs';
import { access } from '../platform/catalogue.mjs';
import { hasAddress, middleOf, pointInAccountArea, withoutAddresses } from './account-area.mjs';

// The most a relayed answer may hold. Larger answers are refused as not answering.
const RELAY_MAX_BYTES = 16 * 1024 * 1024;
// The body as text, or null when it is larger than max (reading stops there).
async function cappedText(upstream, max) {
  if (!upstream.body) return '';
  const reader = upstream.body.getReader();
  const parts = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  return Buffer.concat(parts.map((p) => Buffer.from(p))).toString('utf8');
}

const ORIGIN = corsOrigin(process.env);

// GATEWAY_ORIGIN derivation mirrors server.mjs L233-258: prefer an explicit
// ALPHAGEO_GATEWAY_ORIGIN, else strip the trailing /api/harvest off the harvest
// base. Farm paths hang off the bare origin (…/api/farm/scan). Empty in the
// current stub state (env unset) → every handler short-circuits to a 503.
const HARVEST_BASE   = (process.env.ALPHAGEO_HARVEST_BASE ?? '').replace(/\/+$/, '');
const HARVEST_TOKEN  = process.env.ALPHAGEO_HARVEST_TOKEN ?? '';
const GATEWAY_ORIGIN = (process.env.ALPHAGEO_GATEWAY_ORIGIN
  ?? HARVEST_BASE.replace(/\/api\/harvest\/?$/, '')).replace(/\/+$/, '');

// --- FIND-MY-FARM parcel lookup — CONFIRMED gateway surface (GATEWAY_TO_
// REPORTFARM_RESPONSE.md §B1). Parcel is NOT farm-namespaced: it lives in the
// gis_parcel router as POST /api/gis/parcel {point:{lat,lon} | address}. The app
// relay paths (/api/v1/farm/gw/parcel?lat&lon, /parcel-by-address?q) stay fixed —
// this module POSTs the JSON body the gateway expects. No cadastral table is
// loaded yet → the gateway returns source=osm_landuse (T3) or honest nocoverage;
// the client prefers the gateway boundary only when source==cadastral.
const GW_PARCEL = '/api/gis/parcel'; // POST {point:{lat,lon}} | {address}

// True only when we can actually reach the gateway (origin + bearer token).
function configured() { return Boolean(GATEWAY_ORIGIN && HARVEST_TOKEN); }
function unconfigured(res) {
  return send(res, 503, { success: false, error: 'gateway_unconfigured' });
}

// What went wrong stays on our side: the log gets it, the customer does not.
function logFailure(label, what) {
  console.warn(`[farm/gw] ${label}: ${what}`);
}

// Server-to-server call to the gateway with the Bearer harvest token (matches
// the gateway's ALPHAGEO_FARM_TOKEN→ALPHAGEO_HARVEST_TOKEN fallback). Optional
// Basic retry mirrors server.mjs gatewayFetch for a prod nginx auth mismatch.
// One deadline covers both attempts and reading the answer.
//   → { status, ok, text }  or  { failed: true, timedOut }
// opts.tenant: the session's customer id, signed into the farm claim (gateway/claim.mjs).
async function callGateway(gwPath, { method = 'GET', body = null, tenant = null } = {}) {
  const target = `${GATEWAY_ORIGIN}${gwPath}`;
  const basic = process.env.ALPHAGEO_GATEWAY_BASIC || '';
  const signal = AbortSignal.timeout(DEADLINES.callMs);
  let claim;
  try { claim = claimHeaders({ tenant, method, path: gwPath }); } catch {
    return { failed: true, timedOut: false, why: 'no_customer_for_claim' };
  }
  const attempt = (authHeader) => fetch(target, {
    method,
    headers: {
      accept: 'application/json',
      ...(body != null ? { 'content-type': 'application/json' } : {}),
      ...(authHeader ? { authorization: authHeader } : {}),
      ...claim,
    },
    ...(body != null ? { body } : {}),
    signal,
    // Never follow a redirect: it would carry the bearer token and the claim elsewhere.
    redirect: 'manual',
  });
  try {
    let upstream = await attempt(HARVEST_TOKEN ? `Bearer ${HARVEST_TOKEN}` : '');
    if (upstream.status === 401 && basic) {
      await upstream.body?.cancel().catch(() => {});
      upstream = await attempt(`Basic ${Buffer.from(basic).toString('base64')}`);
    }
    if (upstream.status >= 300 && upstream.status < 400 || upstream.type === 'opaqueredirect') {
      await upstream.body?.cancel().catch(() => {});
      return { failed: true, timedOut: false, why: 'redirect_refused' };
    }
    const text = await cappedText(upstream, RELAY_MAX_BYTES);
    if (text === null) return { failed: true, timedOut: false, why: 'answer_too_large' };
    return { status: upstream.status, ok: upstream.ok, text };
  } catch (err) {
    return { failed: true, timedOut: signal.aborted, why: String(err?.cause?.code ?? err?.name ?? 'error') };
  }
}

// JSON passthrough: a yes streams the body bytes through verbatim so the
// farm.signal.v1 / farm.twin.v1 envelope reaches the browser un-reshaped; a no is
// answered by the rules (4xx as is, the rest "not answering").
// opts.scan: a timed-out scan may have started, and is answered as such.
function relay(res, result, label, opts = {}) {
  if (result.failed) {
    logFailure(label, result.timedOut ? `no answer within ${DEADLINES.callMs} ms` : `unreachable (${result.why})`);
    const a = unreachableAnswer(result, opts);
    return send(res, a.status, a.body);
  }
  if (!result.ok) {
    if (result.status >= 500 || result.status < 400) logFailure(label, `gateway answered ${result.status}: ${result.text.slice(0, 300)}`);
    const a = failureAnswer(result.status, result.text, label);
    return send(res, a.status, a.body);
  }
  // 200, 201 and 202 ("accepted, still working") keep their status; other 2xx → 200.
  res.writeHead([200, 201, 202].includes(result.status) ? result.status : 200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'access-control-allow-origin': ORIGIN,
  });
  res.end(result.text);
}

// The browser's JSON body as an object ({} when empty). Anything else is refused
// with 400 and null is returned.
async function readObject(req, res, limit = BODY_LIMITS.other) {
  let body;
  try { body = await readBody(req, { limit }); } catch (err) {
    badReq(res, err?.message === 'payload_too_large' ? 'payload_too_large' : 'invalid_json');
    return null;
  }
  if (body == null) return {};
  if (typeof body !== 'object' || Array.isArray(body) || Buffer.isBuffer(body)) { badReq(res, 'body_must_be_json_object'); return null; }
  return body;
}

const queryOf = (req, url) => withoutTenantQuery(url?.search ?? (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));

// Shared wrapper for the JSON read routes: gate → configured? → call → relay.
async function jsonRelay(req, res, gwPath, label, opts = {}) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  if (!configured()) return unconfigured(res);
  return relay(res, await callGateway(gwPath, { ...opts, tenant: req.tenant?.id }), label);
}

// An AOI or job id from the address: it must look like an id (400) and belong to
// the asking customer (404, so ids cannot be probed). True when it may go on.
async function ownedId(req, res, kind, id) {
  if (!validId(id)) { badReq(res, 'invalid_id'); return false; }
  if (!(await owns(req, kind, id))) { notFound(res); return false; }
  return true;
}

// After a yes from the gateway: record the AOI and job ids it named as this
// customer's, so this customer (and nobody else) can read them next.
async function rememberIds(req, result) {
  if (result.failed || !result.ok) return;
  const { aoi, job } = idsIn(result.text);
  if (aoi) await remember(req, 'aoi', aoi);
  if (job) await remember(req, 'job', job);
}

// --- GET /farm/gw/twins/:aoiId ---------------------------------------------
// Composed twin read (farm.twin.v1): aoi + orbiters + rasters + signals.
export async function twins(req, res, aoiId) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  if (!configured()) return unconfigured(res);
  if (!(await ownedId(req, res, 'aoi', aoiId))) return;
  return relay(res, await callGateway(`/api/farm/twins/${encodeURIComponent(aoiId)}`, { tenant: req.tenant?.id }), 'farm_twins');
}

// --- GET /farm/gw/signals-by-bbox?bbox=W,S,E,N&… ---------------------------
// Forward the query string (minus any customer id and any project_id: the gateway
// fixes the project from the signed customer) — the gateway owns the mapping
// layer and returns an honest {type:'FeatureCollection',…,schema:'farm.signal.v1'}.
export async function signalsByBbox(req, res, url) {
  return jsonRelay(req, res, `/api/farm/signals-by-bbox${withoutProjectQuery(queryOf(req, url))}`, 'farm_signals');
}

// GET /farm/gw/surface/menu — the gateway's self-describing capability menu
// (grouped, invokable, tier-chipped, auto-grows). We consume it to auto-grow
// which reports are LIVE. Graceful: on 404/503 the client falls back to the
// static report registry, so a not-yet-reachable menu never breaks the UI.
export async function surfaceMenu(req, res, url) {
  return jsonRelay(req, res, `/api/surface/menu${queryOf(req, url)}`, 'surface_menu');
}

// Shared POST → /api/gis/parcel with a JSON body (point or address). The gateway
// returns {ok, parcel:Feature|null, twinSeed, source, tier, area_ha, ...}; the
// client normalizes it.
//
// Find my farm is part of setting up a farm, so only people who may set one up ask
// (farm.profile.write or farm:onboard). The address rule (owner, 2026-12-29; see
// farm/account-area.mjs): the parcel's outline always comes back, because it is the farm
// being set up; every address field in the answer (addressAtPoint, twinSeed.config.address,
// a parcel's site address, FEMA's PROP_*, ...) only when the pin, and the parcel's middle,
// are inside the account's area. Otherwise they are removed and address_withheld is true.
// An answer that cannot be read, so cannot be cleaned, is not passed on.
async function parcelPost(req, res, body, label, pin = null) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!configured()) return unconfigured(res);
  const result = await callGateway(GW_PARCEL, { method: 'POST', body: JSON.stringify(body) });
  if (result.failed || !result.ok) return relay(res, result, label);
  let parsed;
  try { parsed = JSON.parse(result.text); } catch {
    logFailure(label, 'gateway answered with something that is not JSON');
    const a = unreachableAnswer({ timedOut: false });
    return send(res, a.status, a.body);
  }
  if (!hasAddress(parsed)) return relay(res, result, label);
  const middle = middleOf(parsed?.parcel?.geometry ?? parsed?.twinSeed?.geom ?? parsed?.boundary ?? parsed?.geometry);
  const points = [pin, middle].filter(Boolean);
  let inside = points.length > 0;
  for (const pt of points) {
    if (!inside) break;
    try { inside = (await pointInAccountArea(req, pt.lat, pt.lon)).inside; } catch (err) {
      logFailure(label, `account area check failed: ${err?.message ?? err}`); inside = false;
    }
  }
  if (inside) return relay(res, result, label);
  const kept = withoutAddresses(parsed);
  if (kept && typeof kept === 'object' && !Array.isArray(kept)) kept.address_withheld = true;
  return relay(res, { ...result, text: JSON.stringify(kept) }, label);
}

// --- GET /farm/gw/parcel?lat=<>&lon=<> -------------------------------------
// FIND-MY-FARM (drop-a-pin): resolve an editable parcel boundary from a point.
// POST {point:{lat,lon}} to the gateway's gis_parcel router.
export async function parcel(req, res, url) {
  const sp = url?.searchParams;
  const lat = Number(sp?.get('lat')); const lon = Number(sp?.get('lon'));
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    return send(res, 400, { success: false, error: 'farm_parcel_bad_latlon' });
  }
  return parcelPost(req, res, { point: { lat, lon }, include_context: false }, 'farm_parcel', { lat, lon });
}

// --- GET /farm/gw/parcel-by-address?q=<address> ----------------------------
// FIND-MY-FARM (typed address): same gis_parcel endpoint, POST {address}.
export async function parcelByAddress(req, res, url) {
  const q = (url?.searchParams?.get('q') ?? '').trim();
  if (!q) return send(res, 400, { success: false, error: 'farm_parcel_missing_q' });
  if (q.length > 300) return send(res, 400, { success: false, error: 'farm_parcel_q_too_long' });
  return parcelPost(req, res, { address: q, include_context: false }, 'farm_parcel_by_address');
}

// --- POST /farm/gw/scan -----------------------------------------------------
// Forward the JSON body; tenant_id is ALWAYS the session's customer (a body naming
// another customer is overwritten). An aoi_id must be one this customer registered.
// The gateway owns all other validation (→ 422).
export async function scan(req, res) {
  // Scan launches real orbiter work → gate on the farm write permission. Whether the
  // feature is on and in the plan was settled before this ran (gateFarmRoute).
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!configured()) return unconfigured(res);
  const body = await readObject(req, res);
  if (!body) return;
  for (const k of ['aoi_id', 'aoiId']) {
    if (Object.hasOwn(body, k) && body[k] != null && !(await ownedId(req, res, 'aoi', String(body[k])))) return;
  }
  const payload = scanBody(body, req.tenant.id);
  const result = await callGateway('/api/farm/scan', { method: 'POST', body: JSON.stringify(payload), tenant: req.tenant.id });
  await rememberIds(req, result);
  return relay(res, result, 'farm_scan', { scan: true });
}

// --- POST /farm/gw/aoi/from-geom -------------------------------------------
// FIND-MY-FARM → SCAN keystone: register the operator's REFINED polygon as an AOI
// so a scan can run against the exact boundary. Forward { name, geom_geojson }
// (minus any customer id); the gateway stores the polygon in app_meta.aoi and
// returns { aoi_id }. (Gateway exposes this with NO app-layer auth — the nginx
// allow-list is the gate — but we still inject the Bearer for uniformity.)
export async function aoiFromGeom(req, res) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!configured()) return unconfigured(res);
  const body = await readObject(req, res, BODY_LIMITS.outline);
  if (!body) return;
  const result = await callGateway('/api/aoi/from-geom', { method: 'POST', body: JSON.stringify(withoutTenant(body)) });
  await rememberIds(req, result);
  return relay(res, result, 'aoi_from_geom');
}

// --- POST /farm/gw/vision/segment  and  /farm/gw/vision/segment/refine -----
// AI PARCEL AUTO-TRACE + OBJECT-TO-TWIN: the gateway's unified vision endpoint
// (YOLO-seg + Grounding-DINO one-shot; SAM2 cached-embedding refine). Contract
// agreed in wing_farm-agent (c3b3114b). The endpoint is BUILT but ships in a
// batched gateway recreate — until then it 404s. We forward the JSON body (minus
// any customer id) and, unlike the generic relay, PRESERVE a 404 as a clean
// {error:'vision_not_available'} so the client shows an honest "coming soon"
// instead of a hard error. 200 (cached imagery) or 202 {jobId} (fresh S2 fetch,
// reuses the farm.progress/complete SSE) pass through with their status; a jobId is
// recorded as this customer's. Vision makes the gateway do real work, so it needs
// the same permission as registering an outline (a viewer cannot run it).
async function visionRelay(req, res, gwPath, label) {
  if (!farmGate(req, res, 'farm.profile.write', 'farm:onboard')) return;
  if (!configured()) return unconfigured(res);
  const body = await readObject(req, res);
  if (!body) return;
  const result = await callGateway(gwPath, { method: 'POST', body: JSON.stringify(withoutTenant(body)) });
  await rememberIds(req, result);
  // Endpoint not deployed yet (batched recreate pending) → honest 404 signal.
  if (!result.failed && result.status === 404) {
    return send(res, 404, { success: false, error: 'vision_not_available' });
  }
  return relay(res, result, label);
}

export async function visionSegment(req, res) {
  return visionRelay(req, res, '/api/vision/segment', 'vision_segment');
}
export async function visionRefine(req, res) {
  return visionRelay(req, res, '/api/vision/segment/refine', 'vision_refine');
}
// Purpose-built parcel auto-trace: the gis_parcel delineate alias runs SAM2 at a
// point and returns a CLEAN top-level { ok, boundary:<Polygon>, area_ha, source,
// tier, confidence, twinSeed } — no surface-factory wrapper. Preferred for
// find-my-farm; same graceful-404 posture.
export async function visionDelineate(req, res) {
  return visionRelay(req, res, '/api/gis/parcel/delineate', 'vision_delineate');
}

// --- GET /farm/gw/jobs/:jobId ----------------------------------------------
// Poll-style redis job snapshot (producer results land on .producers).
export async function job(req, res, jobId) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  if (!configured()) return unconfigured(res);
  if (!(await ownedId(req, res, 'job', jobId))) return;
  return relay(res, await callGateway(`/api/farm/jobs/${encodeURIComponent(jobId)}`, { tenant: req.tenant?.id }), 'farm_job');
}

// --- GET /farm/gw/jobs/:jobId/events ---------------------------------------
// SSE passthrough. We forward gateway frames straight through (already
// farm.progress|farm.complete|farm.error named events with the exact harvest
// tick shape — no reshaping). The gateway is reached BEFORE our stream opens:
// a failure (5xx, timeout, 408/429) is answered like any other call, which the
// browser's scan runner treats as a dropped line and retries; a refusal (other 4xx)
// is sent as one farm.error event, which it treats as the end of the scan. Once
// open: 15 s ': ping' heartbeat, teardown when the browser leaves, and an idle
// deadline that ends the stream WITHOUT a farm.error (only the gateway says a scan
// failed): the runner then checks the twin and reconnects.
const SSE_HEAD = {
  'content-type': 'text/event-stream',
  'cache-control': 'no-cache, no-transform',
  'connection': 'keep-alive',
  'x-accel-buffering': 'no',
};

export async function jobEvents(req, res, jobId) {
  if (!farmGate(req, res, 'farm.profile.read', 'farm:view')) return;
  if (!configured()) return unconfigured(res);
  if (!(await ownedId(req, res, 'job', jobId))) return;
  const label = 'farm_job_events';

  const ac = new AbortController();
  let idled = false;
  let timer = setTimeout(() => ac.abort(), DEADLINES.streamConnectMs);
  let left = false;
  res.on('close', () => { left = true; clearTimeout(timer); ac.abort(); });

  const gwPath = `/api/farm/jobs/${encodeURIComponent(jobId)}/events`;
  let claim;
  try { claim = claimHeaders({ tenant: req.tenant?.id, method: 'GET', path: gwPath }); } catch {
    clearTimeout(timer);
    logFailure(label, 'no customer id to sign the farm claim');
    const a = unreachableAnswer({ timedOut: false });
    return send(res, a.status, a.body);
  }
  let upstream;
  try {
    upstream = await fetch(
      `${GATEWAY_ORIGIN}${gwPath}`,
      {
        headers: {
          accept: 'text/event-stream',
          ...(HARVEST_TOKEN ? { authorization: `Bearer ${HARVEST_TOKEN}` } : {}),
          ...claim,
        },
        signal: ac.signal,
        redirect: 'manual',   // never carry the token and claim to another address
      },
    );
  } catch (err) {
    clearTimeout(timer);
    if (left) return;
    const timedOut = ac.signal.aborted;
    logFailure(label, timedOut ? `no answer within ${DEADLINES.streamConnectMs} ms` : `unreachable (${err?.cause?.code ?? err?.name})`);
    const a = unreachableAnswer({ timedOut });
    return send(res, a.status, a.body);
  }
  if (!upstream.ok || !upstream.body) {
    let text = '';
    try { text = await upstream.text(); } catch { /* deadline still applies */ }
    clearTimeout(timer);
    if (left) return;
    const status = upstream.ok || (upstream.status >= 300 && upstream.status < 400) ? 502 : upstream.status;
    if (isStreamRefusal(status)) {
      logFailure(label, `gateway refused the stream: ${status}`);
      res.writeHead(200, { ...SSE_HEAD, 'access-control-allow-origin': ORIGIN });
      return res.end(refusalFrame(status, text));
    }
    return relay(res, { status, ok: false, text }, label);
  }

  res.writeHead(200, { ...SSE_HEAD, 'access-control-allow-origin': ORIGIN });
  res.write(': connected (farm relay)\n\n');

  const heartbeat = setInterval(() => {
    try { res.write(`: ping ${Date.now()}\n\n`); } catch { /* socket gone */ }
  }, 15_000);
  const quiet = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { idled = true; ac.abort(); }, DEADLINES.streamIdleMs);
  };
  quiet();
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    clearInterval(heartbeat);
    clearTimeout(timer);
    try { ac.abort(); } catch { /* ignore */ }
    try { res.end(); } catch { /* ignore */ }
  };
  res.on('close', finish);


  // Byte-forward: reframe on \n\n boundaries and write each complete frame
  // straight through (the gateway's event names + tick shape are already the
  // browser contract, so no normalization — just faithful passthrough).
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of upstream.body) {
      quiet();
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        try { res.write(frame + '\n\n'); } catch { return finish(); }
      }
      if (buf.length > STREAM_FRAME_MAX) {
        logFailure(label, `a stream frame grew past ${STREAM_FRAME_MAX} bytes; let go`);
        return finish();
      }
    }
    if (buf.length) { try { res.write(buf); } catch { /* ignore */ } }
    finish();
  } catch (err) {
    if (!done && !left) {
      // Not a verdict on the scan: say nothing to the browser but a comment, and end.
      logFailure(label, idled ? `stream silent for ${DEADLINES.streamIdleMs} ms` : `stream lost (${err?.cause?.code ?? err?.name})`);
      try { res.write(': the scanning service went quiet; reconnect to follow the scan\n\n'); } catch { /* drop */ }
    }
    finish();
  }
}

// =============================================================================
// RF2: twinInventory(req, { aoiId, projectId }) — server-side only, no route.
// -----------------------------------------------------------------------------
// The RF2 kit's gateway.connect, ported (C:\…\RF2\gateway.py, read-only copy). RF2 code
// calls this to ask "what does the gateway list for this AOI?" and gets counts only:
//   → { ok: true, aoiId, projectId, inventory: { signals, rasters, orbiters, repeatedRasters } }
//   → { ok: false, reason }   (reason codes: twins-check.mjs REFUSALS, plus the ones below)
// It never reads a measurement out of the twin. Readings come from the scoped readers.
//
// Who may ask is settled before the gateway is called, and nothing about the gateway
// reaches the caller but a reason code:
//   * FARM_RF2=1, else 'off';
//   * the session's customer may use 'gateway-scan', else 'not_allowed';
//   * the AOI is one this customer (and their supplier) registered, else 'not_found';
//   * projectId is the project the SERVER holds for that AOI. It is never taken from a
//     browser. The app keeps no AOI→project record yet (docs/features/rf2-gateway.md);
//   * the signed farm claim must be configured (ALPHAGEO_FARM_CLAIM_KEY), else
//     'claim_unconfigured': the kit requires authorization, X-Farm-Tenant and X-Farm-Claim.
// Unlike the relay above (which follows fetch's default), a redirect here is refused and
// never followed, and the answer is read no further than 4 MB.
// =============================================================================

// Reads at most `max` + 1 bytes of a body, then lets go of the rest.
async function readCapped(body, max) {
  if (!body) return Buffer.alloc(0);
  const parts = []; let n = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); n += value.byteLength;
      if (n > max) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return Buffer.concat(parts.map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength)));
}

export async function twinInventory(req, { aoiId, projectId } = {}) {
  if (!rf2On()) return { ok: false, reason: 'off' };
  const tenant = String(req?.tenant?.id ?? '');
  if (!tenant) return { ok: false, reason: 'not_allowed' };
  if (!validAoi(aoiId) || !validProject(projectId)) return { ok: false, reason: 'bad_request' };
  if ((await access(req, 'gateway-scan', { reading: true, looking: true })) !== 'ok') return { ok: false, reason: 'not_allowed' };
  if (!configured()) return { ok: false, reason: 'gateway_unconfigured' };
  if (!(await owns(req, 'aoi', aoiId))) return { ok: false, reason: 'not_found' };
  const gwPath = `/api/farm/twins/${encodeURIComponent(aoiId)}`;
  let claim;
  try { claim = claimHeaders({ tenant, method: 'GET', path: gwPath }); } catch { return { ok: false, reason: 'not_allowed' }; }
  if (claim['x-farm-tenant'] !== tenant || !claim['x-farm-claim']) return { ok: false, reason: 'claim_unconfigured' };

  const signal = AbortSignal.timeout(DEADLINES.callMs);
  let upstream; let bytes;
  try {
    upstream = await fetch(`${GATEWAY_ORIGIN}${gwPath}`, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json', authorization: `Bearer ${HARVEST_TOKEN}`, ...claim },
      signal,
    });
    const status = upstream.status;
    if (status >= 300 && status < 400) {
      await upstream.body?.cancel().catch(() => {});
      logFailure('rf2_twin_inventory', `refused a redirect (${status})`);
      return { ok: false, reason: 'redirect' };
    }
    bytes = await readCapped(upstream.body, TWIN_MAX_BYTES);
  } catch (err) {
    const timedOut = signal.aborted;
    logFailure('rf2_twin_inventory', timedOut ? `no answer within ${DEADLINES.callMs} ms` : `unreachable (${err?.cause?.code ?? err?.name ?? 'error'})`);
    return { ok: false, reason: timedOut ? 'timeout' : 'unreachable' };
  }
  const verdict = checkTwin({
    status: upstream.status, contentType: upstream.headers.get('content-type'),
    redirected: upstream.redirected, bytes, aoiId, projectId,
  });
  if (!verdict.ok) logFailure('rf2_twin_inventory', `twin not used: ${verdict.reason} (gateway status ${upstream.status})`);
  return verdict;
}

// =============================================================================
// Radar scans (added 2026-12-29, server-side only, no route): farmSignals().
// -----------------------------------------------------------------------------
// The scan adapters in scans/gateway-radar.mjs read radar signals through here, so they
// use the relay's one deadline, size cap, redirect refusal and signed customer claim.
// The query is built by the server, never taken from a browser.
//   gatewayReady() → true, or the reason a farm call cannot go out yet:
//     'gateway_unconfigured' (no origin or token, as the relay's 503) or
//     'claim_unconfigured' (no ALPHAGEO_FARM_CLAIM_KEY: the gateway refuses every farm call)
//   farmSignals(tenantId, params) → { ok: true, json } | { ok: false, reason, status? }
// Nothing about the gateway (host, token, body) reaches the caller but a reason code.
// =============================================================================
export function gatewayReady() {
  if (!configured()) return 'gateway_unconfigured';
  if (!process.env.ALPHAGEO_FARM_CLAIM_KEY) return 'claim_unconfigured';
  return true;
}

export async function farmSignals(tenantId, params = {}) {
  const ready = gatewayReady();
  if (ready !== true) return { ok: false, reason: ready };
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null) qs.set(k, String(v));
  const r = await callGateway(`/api/farm/signals-by-bbox${withoutProjectQuery(withoutTenantQuery(`?${qs}`))}`, { tenant: String(tenantId ?? '') });
  if (r.failed) {
    logFailure('farm_radar_signals', r.timedOut ? `no answer within ${DEADLINES.callMs} ms` : `unreachable (${r.why})`);
    return { ok: false, reason: r.timedOut ? 'timeout' : r.why === 'no_customer_for_claim' ? 'not_allowed' : 'unreachable' };
  }
  if (!r.ok) {
    logFailure('farm_radar_signals', `gateway said ${r.status}`);
    return { ok: false, reason: r.status === 404 ? 'not_found' : 'upstream_refused', status: r.status };
  }
  try { return { ok: true, json: JSON.parse(r.text) }; } catch { return { ok: false, reason: 'not_json' }; }
}
