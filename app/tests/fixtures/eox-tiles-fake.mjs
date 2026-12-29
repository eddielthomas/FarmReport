// Stand-ins for the EOX tile cache tests: a real (tiny) JPEG made here, and a fake EOX.
import http from 'node:http';

// A valid baseline JPEG, 256 x 256, plain grey: one quantisation table, one DC and one AC
// Huffman table each holding a single 1-bit code, and every 8 x 8 block coded as "no change,
// end of block" (two 0 bits). 1024 blocks x 2 bits = 256 zero bytes of scan data.
export function tinyJpeg() {
  const seg = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff]), Buffer.from(body)]);
  const oneCode = (tableClass) => [tableClass, 1, ...new Array(15).fill(0), 0];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    seg(0xdb, [0, ...new Array(64).fill(1)]),
    seg(0xc0, [8, 1, 0, 1, 0, 1, 1, 0x11, 0]),
    seg(0xc4, oneCode(0x00)),
    seg(0xc4, oneCode(0x10)),
    seg(0xda, [1, 1, 0, 0, 0x3f, 0]),
    Buffer.alloc(256, 0),
    Buffer.from([0xff, 0xd9]),
  ]);
}

// A fake tiles.maps.eox.at. `mode`: 'ok' | 'missing' (404) | 'slow-down' (429) | 'down' (503)
// | 'html' (200 with a web page). `calls` lists every path asked for; `delayMs` holds answers.
export async function startFakeEox(port) {
  const jpeg = tinyJpeg();
  const eox = { mode: 'ok', calls: [], agents: [], delayMs: 0, retryAfter: '7' };
  const server = http.createServer(async (req, res) => {
    eox.calls.push(req.url); eox.agents.push(req.headers['user-agent']);
    if (eox.delayMs) await new Promise((r) => setTimeout(r, eox.delayMs));
    const m = /^\/wmts\/1\.0\.0\/s2cloudless_3857\/default\/GoogleMapsCompatible\/\d+\/\d+\/\d+\.jpg$/.test(req.url);
    if (!m || eox.mode === 'missing') { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('no tile'); }
    if (eox.mode === 'slow-down') { res.writeHead(429, { 'retry-after': eox.retryAfter }); return res.end(); }
    if (eox.mode === 'down') { res.writeHead(503); return res.end(); }
    if (eox.mode === 'html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<html>busy</html>'); }
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': jpeg.length });
    res.end(jpeg);
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  eox.base = `http://127.0.0.1:${port}`;
  eox.jpeg = jpeg;
  eox.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return eox;
}
