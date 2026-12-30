// A stand-in for every outside service the platform can call (weather, soil, crop map).
// Certainty labels must never call one: the test points them all here and counts.
import http from 'node:http';

export async function startOutside(port) {
  const outside = { base: `http://127.0.0.1:${port}`, calls: [] };
  const server = http.createServer((req, res) => {
    outside.calls.push(`${req.method} ${req.url}`);
    res.writeHead(503, { 'content-type': 'application/json' }); res.end('{}');
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  outside.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return outside;
}
