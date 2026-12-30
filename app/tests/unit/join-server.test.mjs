// join-server: request bodies over the limit are answered before the connection
// closes (api/v1/http.mjs readRaw/readBody), and a 500 says nothing internal
// outside development (send/serverErr). See docs/core/join-server.md.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { readRaw, readBody, DISCARD_MAX, send, serverErr } from '../../api/v1/http.mjs';

// A request stand-in: the given pieces, then the end. Counts destroy() calls made
// before the end (a stream destroys itself once it has ended).
function fakeReq(pieces, headers = {}) {
  const req = Readable.from(pieces.map((p) => Buffer.from(p)), { objectMode: false });
  req.headers = headers;
  req.destroyed_ = 0;
  const destroy = req.destroy.bind(req);
  req.destroy = (...a) => { if (!req.readableEnded) req.destroyed_ += 1; return destroy(...a); };
  return req;
}
const ended = (req) => new Promise((r) => { if (req.readableEnded || req.destroyed) r(); else { req.once('end', r); req.once('close', r); } });

describe('reading a body', () => {
  test('within the limit: the bytes, parsed by content type', async () => {
    assert.deepEqual(await readBody(fakeReq(['{"a":', '1}'], { 'content-type': 'application/json' })), { a: 1 });
    assert.equal(await readBody(fakeReq(['hi'], { 'content-type': 'text/plain' })), 'hi');
    assert.deepEqual(await readRaw(fakeReq(['ab', 'c'])), Buffer.from('abc'));
    assert.equal(await readBody(fakeReq([])), null);
    await assert.rejects(readBody(fakeReq(['{'], { 'content-type': 'application/json' })), /invalid_json/);
  });

  test('over the limit: refused with 413, the rest read and thrown away, the connection kept', async () => {
    const req = fakeReq(['x'.repeat(10), 'y'.repeat(10), 'z'.repeat(10)]);
    await assert.rejects(readRaw(req, { limit: 15 }), (e) => e.message === 'payload_too_large' && e.status === 413);
    await ended(req);
    assert.equal(req.destroyed_, 0, 'not cut off, so the answer can be read');
    assert.equal(req.readableEnded, true, 'the rest was read');
  });

  test('a declared length over the limit is refused before anything is held', async () => {
    const req = fakeReq(['x'.repeat(5)], { 'content-length': '100' });
    await assert.rejects(readRaw(req, { limit: 10 }), /payload_too_large/);
  });

  test('a client that keeps sending far past the limit is cut off', async () => {
    const piece = 'x'.repeat(256 * 1024);
    const pieces = Array.from({ length: Math.ceil(DISCARD_MAX / piece.length) + 3 }, () => piece);
    const req = fakeReq(pieces);
    await assert.rejects(readRaw(req, { limit: 1024 }), /payload_too_large/);
    await ended(req);
    assert.equal(req.destroyed_ >= 1, true);
  });
});

describe('over a real connection', () => {
  test('the client gets the 413, not a reset', async () => {
    const server = http.createServer(async (req, res) => {
      res.req = req;
      try { await readBody(req, { limit: 16 * 1024 }); send(res, 200, { success: true }); }
      catch (err) { send(res, err.status ?? 400, { success: false, error: err.message }); }
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${server.address().port}/`;
      for (const size of [20 * 1024, 512 * 1024]) {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: 'x'.repeat(size) });
        assert.equal(r.status, 413, `body of ${size} bytes`);
        assert.deepEqual(await r.json(), { success: false, error: 'payload_too_large' });
      }
      const small = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(small.status, 200, 'the same server still answers');
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('a 500 outside development', () => {
  const capture = () => {
    const out = { headers: null, body: null };
    return { out, res: { req: { requestId: 'r1' }, writeHead: (c, h) => { out.code = c; out.headers = h; }, end: (b) => { out.body = JSON.parse(b); } } };
  };
  const quiet = (fn) => { const e = console.error; console.error = () => {}; try { fn(); } finally { console.error = e; } };
  const withEnv = (v, fn) => { const was = process.env.NODE_ENV; process.env.NODE_ENV = v; try { fn(); } finally { process.env.NODE_ENV = was; } };

  test('serverErr sends no message, only in development does it', () => {
    withEnv('production', () => {
      const { out, res } = capture();
      quiet(() => serverErr(res, new Error('relation "secret_table" does not exist')));
      assert.equal(out.code, 500);
      assert.deepEqual(out.body, { success: false, error: 'internal_error' });
    });
    withEnv('development', () => {
      const { out, res } = capture();
      quiet(() => serverErr(res, new Error('boom')));
      assert.equal(out.body.detail, 'boom');
    });
  });

  test('send withholds a detail a handler put on a 5xx', () => {
    withEnv('production', () => {
      const { out, res } = capture();
      quiet(() => send(res, 502, { success: false, error: 'x', detail: 'at db.mjs line 4' }));
      assert.deepEqual(out.body, { success: false, error: 'x' });
    });
  });
});
