// RF2 package C with FARM_RF2 not set: every route of farm-instruments, water-iq,
// response-iq, irrigation-receipt and data-quality-watch answers 404, even with every
// capability switched on, the data agreement given and readings stored.
//   node scripts/dev/test.mjs --features farm-instruments,water-iq,response-iq,irrigation-receipt,data-quality-watch tests/integration/farm-instruments-off.test.mjs
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

delete process.env.FARM_RF2;   // the harness hands the environment to the API it starts
const harness = await import('./harness.mjs');
const { setup, switchOn, agree, HEADER } = await import('../fixtures/farm-instruments-setup.mjs');

const CAPS = ['farm-consent', 'farm-instruments', 'water-iq', 'response-iq', 'irrigation-receipt', 'data-quality-watch'];
let s;

before(async () => {
  await harness.start();
  s = await setup(harness);
  await switchOn(harness, CAPS);
  await agree(harness, s.farm, s.manager.tenant);
});
after(harness.stop);

test('every route is as if it were not there', async () => {
  const f = `/farm/farms/${s.farm}`;
  const id = randomUUID();
  const calls = [
    ['get', `${f}/instruments`], ['post', `${f}/instruments/imports`, { csv: `${HEADER}\nP,probe,${s.zone},30,2026-07-10T06:00Z,0.2,m3/m3\n` }],
    ['get', `${f}/instruments/imports/${id}`], ['del', `${f}/instruments/imports/${id}`],
    ['get', `${f}/water-iq`], ['put', `${f}/water-iq/zones/${s.zone}/wetted-area`, { area_m2: 100, method: 'tape' }], ['del', `${f}/water-iq/zones/${s.zone}/wetted-area`],
    ['get', `${f}/response-iq`], ['get', `${f}/irrigation-receipt`], ['get', `${f}/irrigation-receipt/${id}`], ['get', `${f}/data-quality`],
  ];
  for (const [method, p, body] of calls) {
    const r = await s.manager[method](p, body);
    assert.equal(r.status, 404, `${method} ${p}: ${r.text}`);
  }
  const counts = await s.all(`SELECT (SELECT count(*) FROM farm.instrument_import)::int AS i, (SELECT count(*) FROM farm.water_wetted_area)::int AS w`);
  assert.deepEqual(counts, [{ i: 0, w: 0 }], 'nothing was stored');
});
