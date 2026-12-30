// Stands in for the two USDA services the land report asks: the soil survey (Soil Data
// Access) and the crop map (the Cropland Data Layer image server). It answers the way
// they do, including the way each one fails. No network.
import http from 'node:http';

const YEARS = [2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025];

export async function startFakeUsda(port) {
  const usda = { calls: [], bodies: [], agents: new Set() };
  usda.reset = () => {
    Object.assign(usda, { soilDown: false, cropsDown: false, empty: false, slowSoilMs: 0, years: YEARS, counts: {} });
    usda.calls.length = 0; usda.bodies.length = 0; usda.agents.clear();
  };
  usda.reset();

  const server = http.createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c;
    let text = body; try { text = decodeURIComponent(body.replace(/\+/g, ' ')); } catch { /* kept as sent */ }
    usda.calls.push(req.url); usda.bodies.push(text); usda.agents.add(req.headers['user-agent']);
    const send = (status, j) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(j)); };

    if (req.url === '/soil') {
      if (usda.slowSoilMs) await new Promise((r) => { setTimeout(r, usda.slowSoilMs); });
      if (usda.soilDown) return send(400, '<ServiceException>maintenance</ServiceException>');
      if (usda.empty) return send(200, {});   // no table at all: the survey has nothing here
      if (body.includes('STIntersection')) return send(200, { Table: [['mukey', 'share'], ['11', '0.5'], ['12', '0.3'], ['13', '0.15'], ['14', '0.0001']] });
      if (body.includes('muaggatt')) return send(200, { Table: [['mukey', 'muname', 'drclassdcd', 'aws0100wta', 'flodfreqdcd', 'niccdcd'],
        ['11', 'Clarion loam', 'Well drained', '18.0', 'None', '2'], ['12', 'Coland clay loam', 'Poorly drained', '20.32', 'Occasional', '2'], ['13', 'Clarion loam', 'Well drained', '18.0', 'None', '2']] });
      return send(200, { Table: [['mukey', 'comppct_r', 'om_r', 'ph1to1h2o_r', 'sandtotal_r', 'claytotal_r'], ['11', '85', '3', '6.2', '45', '21'], ['11', '10', '9', '9', '9', '9'], ['12', '90', '7', '6.7', '22', null]] });
    }
    if (usda.cropsDown) return send(200, { error: { code: 500, message: 'down' } });   // this service fails with status 200
    if (req.url === '/crops/query') return send(200, { features: usda.years.map((Year) => ({ attributes: { Year } })) });
    // 1 is corn, 5 soybeans, 176 grass and pasture; 0 is "no data" and is never counted.
    const year = Number(/Year=(\d+)/.exec(text)?.[1]); const counts = Array(256).fill(0);
    if (!usda.empty) for (const [k, n] of Object.entries(usda.counts[year] ?? { [year % 2 ? 5 : 1]: 180, 176: 20, 0: 999 })) counts[k] = n;
    send(200, { histograms: [{ counts }] });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  usda.port = server.address().port;   // the one given, or a free one when 0 was asked for
  usda.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return usda;
}
