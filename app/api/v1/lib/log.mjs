// =============================================================================
// lib/log.mjs: one JSON line per log event, with its level and request id.
// -----------------------------------------------------------------------------
// The API logs with console.* everywhere ('[scans] run failed …'). Rather than touch
// every call, installJsonConsole() (lib/log-console.mjs, first import of server.mjs)
// wraps console so each call becomes one line:
//   {"t":"2026-12-20T10:00:00.000Z","level":"warn","src":"scans","msg":"run failed …","req":"…"}
// `src` is the bracketed prefix, when there is one. `req` is the id of the request
// being served, when there is one (withRequest), so a request's lines can be found
// together; `up` is the caller's own X-Request-Id, when it sent a plain one. Each request also writes one access line (trackRequest): method, path
// (never the query string: sign-in codes and share tokens travel there), status, time.
// =============================================================================

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { format } from 'node:util';

const MAX_MSG = 8000;
const als = new AsyncLocalStorage();

export const currentRequestId = () => als.getStore()?.id ?? null;
export const currentUpstreamId = () => als.getStore()?.up ?? null;
export const withRequest = (id, fn, up = null) => als.run({ id, up }, fn);

// The request id is always made here: it goes into audit rows and app.request_id, so a
// caller must not be able to choose it (or borrow someone else's). A plain inbound
// X-Request-Id (a proxy's or a caller's) is kept beside it as `up`, on every log line,
// so one request can still be followed through every hop. Anything else is dropped.
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
export const newRequestId = () => randomUUID();
export const upstreamIdFrom = (header) => (typeof header === 'string' && ID_RE.test(header) ? header : null);

const PREFIX = /^\[([A-Za-z0-9._:/-]{1,40})\]\s*/;
// → one JSON line (no newline) for console-style arguments.
export function line(level, args, { now = new Date(), req = null, up = null } = {}) {
  let msg = format(...args);
  let src;
  const m = PREFIX.exec(msg);
  if (m) { src = m[1]; msg = msg.slice(m[0].length); }
  if (msg.length > MAX_MSG) msg = `${msg.slice(0, MAX_MSG)}…`;
  return JSON.stringify({ t: now.toISOString(), level, ...(src ? { src } : {}), msg, ...(req ? { req } : {}), ...(up ? { up } : {}) });
}

let installed = false;
export function installJsonConsole() {
  if (installed) return;
  installed = true;
  const to = (stream, level) => (...args) => { stream.write(`${line(level, args, { req: currentRequestId(), up: currentUpstreamId() })}\n`); };
  console.log = to(process.stdout, 'info');
  console.info = to(process.stdout, 'info');
  console.debug = to(process.stdout, 'debug');
  console.warn = to(process.stderr, 'warn');
  console.error = to(process.stderr, 'error');
}

// --- requests -------------------------------------------------------------------
const counts = { total: 0, in_flight: 0, '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0, aborted: 0 };
const since = new Date().toISOString();
export const requestCounts = () => ({ ...counts, since });

// Probes that answered well are not written: a monitor asks every few seconds.
const QUIET = new Set(['/healthz', '/readyz', '/api/v1/healthz', '/api/v1/readyz']);

// → the access line for a finished request, or null when it is not written.
export function accessLine({ method, url, status, ms, req, up = null, aborted = false, now = new Date() }) {
  const path = String(url ?? '').split('?')[0].slice(0, 300);
  if (QUIET.has(path) && status < 400 && !aborted) return null;
  return JSON.stringify({
    t: now.toISOString(), level: status >= 500 ? 'error' : 'info', src: 'http', msg: `${method} ${path} ${status}`,
    method, path, status, ms, ...(aborted ? { aborted: true } : {}), ...(req ? { req } : {}), ...(up ? { up } : {}),
  });
}

export function trackRequest(req, res) {
  counts.total++; counts.in_flight++;
  const started = process.hrtime.bigint();
  res.once('close', () => {
    counts.in_flight--;
    const aborted = !res.writableFinished;
    if (aborted) counts.aborted++;
    const cls = `${Math.floor(res.statusCode / 100)}xx`;
    if (Object.hasOwn(counts, cls)) counts[cls]++;
    const text = accessLine({
      method: req.method, url: req.url, status: res.statusCode, aborted, req: req.requestId, up: req.upstreamRequestId ?? null,
      ms: Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10,
    });
    if (text) process.stdout.write(`${text}\n`);
  });
}
