// A stand-in for a customer's own system, for the webhooks tests. It listens on this
// machine only and keeps every request it was sent: receiver.calls.
//
// What it answers depends on the path that was asked for:
//   /redirect…   302 to /moved on this same stand-in (which must never be asked for)
//   /silent…     takes the request and never answers (receiver.mostSilent: the most
//                of these open at the same moment)
//   /big…        200, then a body that never ends
//   anything else: receiver.status (200 unless a test sets another), or what
//   receiver.answer(call) returns when a test sets it
//
// With { tls: { key, cert } } it speaks https, for the tests of the real connection.
import http from 'node:http';
import https from 'node:https';

export async function startReceiver(port = 0, { tls = null } = {}) {
  const receiver = {
    calls: [], status: 200, answer: null, port: null, silentOpen: 0, mostSilent: 0,
    reset() { receiver.calls.length = 0; receiver.status = 200; receiver.answer = null; receiver.mostSilent = receiver.silentOpen; },
    paths: () => receiver.calls.map((c) => c.path),
  };
  const drips = new Set();
  const handle = (req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const call = { method: req.method, path: req.url, headers: req.headers, body: raw, servername: req.socket.servername ?? null, at: Date.now() };
      receiver.calls.push(call);
      if (req.url.startsWith('/silent')) {
        receiver.silentOpen += 1;
        receiver.mostSilent = Math.max(receiver.mostSilent, receiver.silentOpen);
        res.on('close', () => { receiver.silentOpen -= 1; });
        return;
      }
      if (req.url.startsWith('/redirect')) { res.writeHead(302, { location: `http://127.0.0.1:${receiver.port}/moved` }); res.end(); return; }
      if (req.url.startsWith('/big')) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        const drip = setInterval(() => { res.write('x'.repeat(64 * 1024)); }, 20);
        drips.add(drip);
        res.on('close', () => { clearInterval(drip); drips.delete(drip); });
        return;
      }
      res.writeHead(receiver.answer ? receiver.answer(call) : receiver.status, { 'content-type': 'text/plain' });
      res.end('a reply nobody reads');
    });
  };
  const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  receiver.port = server.address().port;
  receiver.close = () => new Promise((r) => { for (const d of drips) clearInterval(d); server.closeAllConnections(); server.close(r); });
  return receiver;
}
