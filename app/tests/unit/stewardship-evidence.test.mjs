// How the server puts a farm's evidence together, run against a stand-in for the
// database: it answers the three reads evidence() makes and nothing else. The real
// database, the routes and the report are covered in tests/integration/stewardship.test.mjs.
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';

// The feature imports the platform kit, which wants database settings. These point nowhere.
for (const [k, v] of Object.entries({ PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGPASSWORD: 'x', PGDATABASE: 'none_test' })) process.env[k] ??= v;
const { evidence } = await import('../../api/v1/farm/features/stewardship/feature.mjs');
after(async () => { await (await import('../../api/v1/db/pool.mjs')).pool.end(); });

const TENANT = 'aaaaaaaa-0000-4000-8000-000000000001'; const FARM = 'bbbbbbbb-0000-4000-8000-000000000002';
const A = 'cccccccc-0000-4000-8000-00000000000a'; const B = 'cccccccc-0000-4000-8000-00000000000b';
const ZONES = [{ id: A, name: 'North', type: 'field', intent: {}, acres: 40.26 }, { id: B, name: 'South', type: 'field', intent: {}, acres: 81.04 }];

// zones, saved dates and readings ({ zone, day, value }) → a client, and the reads it was asked for
function stand(zones, saved, obs) {
  const asked = [];
  return { asked, query: async (sql, params) => {
    asked.push({ sql, params });
    if (/FROM farm\.stewardship_window/.test(sql)) return { rows: saved.filter((w) => w.season === params[2]).map(({ season, ...w }) => w) };
    if (/LEFT JOIN farm\.observation/.test(sql)) {
      const [from, to] = [new Date(params[2]), new Date(params[3])];
      return { rows: zones.flatMap((z) => {
        const mine = obs.filter((o) => o.zone === z.id).map((o) => ({ ...o, date: new Date(`${o.day}T17:00:00Z`) })).filter((o) => o.date >= from && o.date <= to).sort((x, y) => x.date - y.date);
        const row = { zone_id: z.id, name: z.name, type: z.type };
        return mine.length ? mine.map((o) => ({ ...row, value: o.value, date: o.date, cloud_pct: null, props: {} })) : [{ ...row, value: null, date: null, cloud_pct: null, props: null }];
      }) };
    }
    if (/FROM farm\.zone/.test(sql)) return { rows: zones };
    throw new Error(`unexpected read: ${sql}`);
  } };
}
const run = (c, o = {}) => evidence(c, { tenantId: TENANT, farmId: FARM, season: 2025, until: '2026-12-01', ...o });
const north = (pairs) => pairs.map(([day, value]) => ({ zone: A, day, value }));

describe('a farm\'s evidence', () => {
  test('each zone gets its own dates and its own answer; a zone with nothing stays at nothing', async () => {
    const c = stand(ZONES, [{ zone_id: A, season: 2025, cash_off: '2025-10-01', next_in: '2026-03-25' }, { zone_id: B, season: 2024, cash_off: '2024-09-01', next_in: '2025-05-01' }],
      north([['2025-09-20', 0.8], ['2025-10-25', 0.28], ['2025-11-20', 0.22], ['2026-03-20', 0.47], ['2026-04-05', 0.61]]));
    const [a, b] = await run(c);
    assert.deepEqual([a.zone_id, a.name, a.acres, a.cash_off, a.next_in, a.is_default, a.phase], [A, 'North', 40.3, '2025-10-01', '2026-03-25', false, 'over']);
    assert.deepEqual([a.verdict, a.green, a.clear, a.says, a.passes.map((p) => p.date)], ['green_cover', 1, 3, 'Green cover seen on 1 of 3 clear passes only. The other 2 passes showed none.', ['2025-10-25', '2025-11-20', '2026-03-20']]);
    assert.deepEqual([b.cash_off, b.next_in, b.is_default, b.verdict, b.clear, b.green, b.passes], ['2025-11-10', '2026-04-15', true, 'not_enough', 0, 0, []]);
    assert.deepEqual(b.looked, { start: '2025-11-11', end: '2026-04-14', whole: true });
  });
  test('the fall when the cash crop comes off is not held back; a sharp drop after it still is', async () => {
    // Against the standing crop (0.82) every pass below would be an unconfirmed drop: they are over 20 days apart.
    const bare = await run(stand(ZONES, [], north([['2025-10-25', 0.82], ['2025-11-20', 0.2], ['2025-12-30', 0.21], ['2026-02-08', 0.2], ['2026-03-20', 0.22]])));
    assert.deepEqual([bare[0].verdict, bare[0].clear, bare[0].passes.every((p) => p.counted)], ['no_green_cover', 4, true]);
    const hazy = await run(stand(ZONES, [], north([['2025-11-15', 0.5], ['2025-11-20', 0.2], ['2025-11-25', 0.52], ['2026-04-10', 0.3]])));
    assert.deepEqual(hazy[0].passes.map((p) => [p.counted, p.held]), [[true, null], [false, 'rejected'], [true, null], [false, 'unconfirmed']]);
    assert.deepEqual([hazy[0].verdict, hazy[0].green, hazy[0].clear], ['green_cover', 2, 2]);
  });
  test('a pass after the next crop is in can back up a late drop, and is never listed itself', async () => {
    const [z] = await run(stand(ZONES, [], north([['2026-03-20', 0.5], ['2026-04-10', 0.25], ['2026-04-25', 0.2]])));
    assert.deepEqual(z.passes.map((p) => [p.date, p.counted]), [['2026-03-20', true], ['2026-04-10', true]]);
  });
  test('no days to look at: the counts are unknown, not zero', async () => {
    const [z] = await run(stand(ZONES, [], north([['2025-11-05', 0.6]])), { until: '2025-11-08' });
    assert.deepEqual([z.phase, z.looked, z.verdict, z.clear, z.green, z.gap, z.passes, z.says], ['ahead', null, null, null, null, null, [], 'There are no days to look at between these dates.']);
  });
  test('a season still open looks no further than the day given', async () => {
    const [z] = await run(stand(ZONES, [], north([['2025-11-20', 0.5], ['2025-12-10', 0.55], ['2026-01-15', 0.6]])), { until: '2025-12-18' });
    assert.deepEqual([z.phase, z.looked, z.green, z.clear], ['open', { start: '2025-11-11', end: '2025-12-18', whole: false }, 2, 2]);
  });
  test('a report\'s period cuts the days looked at, and the passes with them', async () => {
    const [z] = await run(stand(ZONES, [], north([['2025-11-20', 0.22], ['2026-03-20', 0.47], ['2026-04-05', 0.61]])), { from: '2026-03-01', until: '2026-04-15' });
    assert.deepEqual([z.looked, z.passes.map((p) => p.date)], [{ start: '2026-03-01', end: '2026-04-14', whole: false }, ['2026-03-20', '2026-04-05']]);
  });
  test('a reading with no value is left out, not read as zero', async () => {
    const [z] = await run(stand(ZONES, [], north([['2025-11-20', null], ['2026-03-20', 0.47]])));
    assert.deepEqual(z.passes.map((p) => [p.date, p.value]), [['2026-03-20', 0.47]]);
  });
  test('a report starting part way between the crops judges each pass as the panel does', async () => {
    const obs = north([['2025-12-28', 0.5], ['2026-01-05', 0.3], ['2026-01-12', 0.52], ['2026-02-01', 0.5]]);
    const [panel] = await run(stand(ZONES, [], obs));
    const [rep] = await run(stand(ZONES, [], obs), { from: '2026-01-05' });
    assert.deepEqual(panel.passes.find((p) => p.date === '2026-01-05').held, 'rejected');
    assert.deepEqual(rep.passes.map((p) => [p.date, p.held]), [['2026-01-05', 'rejected'], ['2026-01-12', null], ['2026-02-01', null]]);
    assert.deepEqual([rep.green, rep.clear], [2, 2]);
  });
  test('one high pass does not hold back the bare passes after it', async () => {
    const [z] = await run(stand(ZONES, [], north([['2025-11-20', 0.2], ['2025-12-20', 0.21], ['2026-01-10', 0.62], ['2026-01-30', 0.2], ['2026-03-10', 0.2], ['2026-04-10', 0.2]])));
    assert.deepEqual([z.verdict, z.green, z.clear, z.passes.every((p) => p.counted)], ['green_cover', 1, 6, true]);
    assert.equal(z.says, 'Green cover seen on 1 of 6 clear passes only. The other 5 passes showed none.');
  });
  test('two readings on one day are one pass', async () => {
    const obs = [...north([['2025-11-20', 0.2], ['2025-12-20', 0.2], ['2026-01-25', 0.2], ['2026-03-01', 0.2]]), { zone: A, day: '2025-12-20', value: 0.21 }];
    const [z] = await run(stand(ZONES, [], obs));
    assert.deepEqual([z.clear, z.passes.map((p) => p.date)], [4, ['2025-11-20', '2025-12-20', '2026-01-25', '2026-03-01']]);
  });
  test('no zones: nothing, and nothing more is read', async () => {
    const c = stand([], [], []);
    assert.deepEqual(await run(c), []); assert.equal(c.asked.length, 1);
  });
  test('every read names the customer and the farm, and readings are asked for from the first cash crop off', async () => {
    const c = stand(ZONES, [{ zone_id: A, season: 2025, cash_off: '2025-10-01', next_in: '2026-03-25' }], []);
    await run(c);
    assert.equal(c.asked.length, 3);
    for (const { sql, params } of c.asked) { assert.match(sql, /tenant_id = \$\d/); assert.ok(params.includes(TENANT) && params.includes(FARM), sql); }
    const read = c.asked.find((x) => /farm\.observation/.test(x.sql));
    assert.deepEqual(read.params.slice(2), ['2025-10-01T00:00:00Z', '2026-05-06T00:00:00Z']);
  });
});
