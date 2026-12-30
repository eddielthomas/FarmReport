// Stands in for USDA's soil survey service, with just enough for the land module to
// store a soil profile: two soils, 65% and 30% of the outline, holding 18.0 and 20.32 cm
// of water (7.1 and 8.0 in). Every other address answers 500, as a crop map that is down.
import http from 'node:http';

export async function startFakeSoil(port) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    calls.push(req.url);
    const send = (status, j) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.url !== '/soil') return send(500, {});
    if (body.includes('STIntersection')) return send(200, { Table: [['mukey', 'share'], ['11', '0.65'], ['12', '0.3']] });
    if (body.includes('muaggatt')) return send(200, { Table: [['mukey', 'muname', 'drclassdcd', 'aws0100wta', 'flodfreqdcd', 'niccdcd'],
      ['11', 'Clarion loam', 'Well drained', '18.0', 'None', '2'], ['12', 'Coland clay loam', 'Poorly drained', '20.32', 'Occasional', '2']] });
    return send(200, { Table: [['mukey', 'comppct_r', 'om_r', 'ph1to1h2o_r', 'sandtotal_r', 'claytotal_r'], ['11', '85', '3', '6.2', '45', '21'], ['12', '90', '7', '6.7', '22', '30']] });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  return { calls, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
