// =============================================================================
// Tiny request/response helpers shared across /api/v1 handlers.
// Keeps the existing vanilla-http style (no express) so the v1 router slots
// into api/server.mjs with zero extra dependencies.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { corsOrigin, publicBody, isDevelopment } from './lib/hardening.mjs';

const ORIGIN = corsOrigin(process.env);

export function send(res, code, body) {
  // Outside development a 5xx answer carries no internal `detail`; it goes to the log instead.
  const pub = publicBody(code, body);
  if (pub.withheld) console.error(`[api/v1] ${code} ${body?.error ?? ''} request=${res.req?.requestId ?? '-'} withheld:`, pub.withheld);
  const payload = JSON.stringify(pub.body);
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'access-control-allow-origin': ORIGIN,
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, authorization, x-tenant-id',
    'access-control-expose-headers': 'x-request-id',
    'x-request-id': res.req?.requestId ?? randomUUID(),
  });
  res.end(payload);
}

export const ok    = (res, data)        => send(res, 200, { success: true,  data });
export const created = (res, data)      => send(res, 201, { success: true,  data });
export const noContent = (res)          => send(res, 204, { success: true,  data: null });
export const badReq = (res, error)      => send(res, 400, { success: false, error });
export const unauth = (res, error='unauthorized') => send(res, 401, { success: false, error });
export const forbid = (res, error='forbidden')    => send(res, 403, { success: false, error });
export const notFound = (res, error='not_found') => send(res, 404, { success: false, error });
export const serverErr = (res, err) => {
  console.error(`[api/v1] error request=${res.req?.requestId ?? '-'}:`, err);
  send(res, 500, isDevelopment()
    ? { success: false, error: 'internal_error', detail: String(err?.message ?? err) }
    : { success: false, error: 'internal_error' });
};

const TEXT_TYPES = /^(application\/json|application\/x-www-form-urlencoded|text\/)/i;

// A body over the limit is refused with Error('payload_too_large') (err.status 413).
// The rest of it is read and thrown away, so the caller's answer (413, or its own
// 400) reaches the client before the connection closes; a client that sends more
// than DISCARD_MAX past the limit is cut off, as it would have been before.
export const DISCARD_MAX = 1024 * 1024;

// The body as one Buffer, or null when there is none.
export function readRaw(req, opts = {}) {
  const limit = opts.limit ?? 5 * 1024 * 1024; // 5 MB default
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let over = false;
    const tooLarge = () => {
      over = true;
      chunks.length = 0;
      reject(Object.assign(new Error('payload_too_large'), { status: 413 }));
    };
    // A declared length over the limit is refused before any of it is held.
    if (Number(req.headers?.['content-length']) > limit) tooLarge();
    req.on('data', (chunk) => {
      total += chunk.length;
      if (over) {
        if (total > limit + DISCARD_MAX) req.destroy();
        return;
      }
      if (total > limit) return tooLarge();
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!over) resolve(chunks.length ? Buffer.concat(chunks) : null);
    });
    req.on('error', (err) => { if (!over) reject(err); });
  });
}

export function readBody(req, opts = {}) {
  return readRaw(req, opts).then((buf) => {
    if (buf === null) return null;
    const ctype = (req.headers['content-type'] ?? '').toLowerCase();
    if (ctype.startsWith('application/json')) {
      try { return JSON.parse(buf.toString('utf8')); }
      catch { throw new Error('invalid_json'); }
    }
    if (TEXT_TYPES.test(ctype)) return buf.toString('utf8');
    return buf; // raw buffer for multipart / octet-stream
  });
}

export function getHeader(req, name) {
  const v = req.headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

export function parseQuery(url) {
  return Object.fromEntries(new URL(url, 'http://x').searchParams.entries());
}
