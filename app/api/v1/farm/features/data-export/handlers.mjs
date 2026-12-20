// =============================================================================
// data-export/handlers.mjs: what the two routes do.
// -----------------------------------------------------------------------------
// The kit is handed in, so tests/unit/data-export-routes.test.mjs can run these
// against a stand-in with no database. feature.mjs hands in the real one.
// =============================================================================

import JSZip from 'jszip';
import { FILES, GUIDE, MOST_PARTS, TYPES, ZIP, askedPart, downloadHeaders, downloadName, megabytes, readme } from './rules.mjs';
import { build, claim, counts } from './files.mjs';
import { corsOrigin } from '../../../lib/hardening.mjs';

// The same origin rule as every other answer (http.mjs), so the page can read the headers.
const CORS = {
  'access-control-allow-origin': corsOrigin(process.env),
  'access-control-expose-headers': 'content-disposition, x-export-contents, x-request-id',
};

// Only a part of a single file can be chosen. Anything else after a "?" is something we
// do not understand.
const search = (req) => new URL(req.url, 'http://x').search;
const hasQuery = (req) => search(req) !== '';

// Thrown inside the connection when the account already has a download running.
const BUSY = Symbol('export_in_progress');

// limits: { rows, bytes }, the most one file may hold; atOnce, the most downloads the
// whole server makes at the same time.
export function handlers({ ok, badReq, notFound, forbid, send, withTenantConn, recordAudit }, limits) {
  // Downloads running now, in this process: how many, and for which accounts. A download
  // holds a database connection while it reads and builds its file in memory, so one
  // owner (or many) asking again and again must not slow everyone else down.
  const running = new Set();
  const tooMany = (res, error) => send(res, 429, { success: false, error });

  // The caller's own account, always. Staff can work inside a customer's account, and the
  // owner check lets staff through; a customer's data is still not theirs to take from there.
  function ownAccount(req, res) {
    if (req.user?.tenant_id && req.user.tenant_id === req.tenant.id) return true;
    recordAudit({ req, action: 'farm.data_export.refused', resource: 'farm.data_export', payload: { reason: 'own_account_only' } });
    forbid(res, 'own_account_only');
    return false;
  }

  async function list(req, res) {
    if (!ownAccount(req, res)) return;
    if (hasQuery(req)) return badReq(res, 'no_parameters_accepted');
    const have = await withTenantConn(req, (c) => counts(c, req.tenant.id));
    ok(res, {
      files: Object.keys(FILES).map((file) => ({ file, total: have[file] })),
      zip: ZIP,
      limits: { rows: limits.rows, megabytes: megabytes(limits.bytes) },
    });
  }

  async function download(req, res, { file }) {
    const all = file === ZIP;
    if (!all && !Object.hasOwn(FILES, file)) return notFound(res);
    if (!ownAccount(req, res)) return;
    const part = all ? (hasQuery(req) ? null : 1) : askedPart(search(req));
    if (part === null || part > MOST_PARTS) return badReq(res, 'no_parameters_accepted');

    const tenant = req.tenant.id;
    if (running.has(tenant)) return tooMany(res, 'export_in_progress');
    if (running.size >= limits.atOnce) return tooMany(res, 'busy_try_again');
    running.add(tenant);
    try {
      await answer(req, res, file, all, part);
    } finally {
      running.delete(tenant);
    }
  }

  async function answer(req, res, file, all, part) {
    const at = new Date();
    let made;
    try {
      made = await withTenantConn(req, async (c) => {
        if (!(await claim(c, req.tenant.id))) throw BUSY;   // another server process is making one
        const out = [];
        for (const name of all ? Object.keys(FILES) : [file]) out.push(await build(c, req.tenant.id, name, limits, part));
        return out;
      });
    } catch (e) {
      if (e === BUSY) return tooMany(res, 'export_in_progress');
      throw e;
    }
    if (made.some((f) => f === null)) return notFound(res, 'no_such_part');   // the file has fewer parts now
    const contents = made.map(({ file: name, part: p, first, included, total, cut }) => ({ file: name, part: p, first, included, total, cut }));

    let body;
    if (all) {
      const zip = new JSZip();
      for (const f of made) zip.file(f.file, Buffer.from(f.text, 'utf8'), { date: at });
      zip.file(GUIDE, readme({ account: req.tenant.display_name ?? null, at, contents, limits }), { date: at });
      body = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    } else {
      body = Buffer.from(made[0].text, 'utf8');
    }

    // A single file that comes in parts is named by its part; a whole one has no suffix.
    const inParts = !all && (part > 1 || contents[0].cut);
    const name = downloadName(file, at.toISOString().slice(0, 10), { cut: contents.some((c) => c.cut), part: inParts ? part : null });
    res.writeHead(200, {
      ...downloadHeaders({ type: all ? TYPES.zip : TYPES[FILES[file].kind], name, bytes: body.length, contents }),
      ...CORS,
      ...(req.requestId ? { 'x-request-id': req.requestId } : {}),
    });
    res.end(body);
    recordAudit({ req, action: 'farm.data_export.download', resource: 'farm.data_export', resourceId: file, payload: { name, bytes: body.length, contents } });
  }

  return { list, download };
}
