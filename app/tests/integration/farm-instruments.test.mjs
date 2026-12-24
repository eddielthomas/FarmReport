// farm-instruments: bringing in meter, probe and rain records, what is kept and turned away,
// taking an import out, and the irrigation windows worked out from what is stored.
// Made-up data only (tests/fixtures/farm-instruments-data.mjs).
import test, { before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

process.env.FARM_RF2 = '1';   // the harness hands the environment to the API it starts
const harness = await import('./harness.mjs');
const { start, stop, login, square, PORT } = harness;
const { records, riseFrom, HEADER, H } = await import('../fixtures/farm-instruments-data.mjs');
const { withTenantConn } = await import('../../api/v1/db/pool.mjs');
const db = { query: (...a) => harness.db.query(...a) };
const all = async (sql, p) => (await db.query(sql, p)).rows;

const CAP = 'farm-instruments';
const NEEDED = ['farm-consent', CAP];
const T0 = Date.UTC(2026, 6, 10, 6);
let owner; let manager; let viewer; let rival; let farm; let zone; let otherFarm; let otherZone; let rivalFarm; let rivalZone; let fresh;

const base = (f = farm) => `/farm/farms/${f}/instruments`;
const state = (s, ids = [CAP]) => db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
const agree = (f = farm, tenant = manager.tenant) => db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [tenant, f]);
const count = async (t, where = 'true', p = []) => (await all(`SELECT count(*)::int AS n FROM ${t} WHERE ${where}`, p))[0].n;
// A CSV sent as text, the way a logger export is.
async function upload(who, text, { f = farm, type = 'text/csv' } = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/v1${base(f)}/imports`, {
    method: 'POST', body: text, signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass, 'content-type': type },
  });
  const raw = await r.text();
  let json = null; try { json = JSON.parse(raw); } catch { /* not json */ }
  return { status: r.status, json, data: json?.data, text: raw };
}
const watering = (z = zone) => records(z, { water: [[T0, 3, 6000]], rise: riseFrom(T0 + H, [1, 3, 2, 4]) });

before(async () => {
  await start();
  [fresh] = await all('SELECT state, built, summary, limits_text FROM platform.capability WHERE id = $1', [CAP]);
  [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  await db.query(`UPDATE farm.farm_profile SET timezone = 'America/Chicago' WHERE id = $1`, [farm]);
  const land = async (tenant, name, lon) => {
    const [{ id: f }] = await all('INSERT INTO farm.farm_profile (tenant_id, name) VALUES ($1, $2) RETURNING id', [tenant, name]);
    const [{ id: z }] = await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
      [tenant, f, `${name} zone`, JSON.stringify(square(lon, 42))]);
    return [f, z];
  };
  [otherFarm, otherZone] = await land(manager.tenant, 'Second farm', -93.6);
  [rivalFarm, rivalZone] = await land(rival.tenant, 'Rival farm', -93.7);
});
after(async () => { if (process.env.SHOW_LOG) console.log(harness.serverLog().slice(-6000)); await stop(); });
beforeEach(async () => {
  await state('on', NEEDED);
  await db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [NEEDED]);
  for (const t of ['farm.irrigation_window', 'farm.instrument_reading', 'farm.instrument_import', 'farm.instrument', 'farm.farm_consent', 'platform.demo_account']) await db.query(`DELETE FROM ${t}`);
  await agree();
});

describe('the data agreement', () => {
  test('without it nothing is read or brought in, and the page says why', async () => {
    await db.query('DELETE FROM farm.farm_consent');
    const page = await viewer.get(base());
    assert.equal(page.status, 200, page.text);
    assert.deepEqual([page.data.state, page.data.reason, page.data.consent, page.data.instruments, page.data.imports], ['unavailable', 'no_consent', false, [], []]);
    const r = await upload(manager, watering());
    assert.deepEqual([r.status, r.json.error, r.data.reason], [409, 'no_consent', 'no_consent']);
    assert.equal(await count('farm.instrument_reading'), 0);
  });
  test('a revoked agreement counts as none', async () => {
    await db.query('UPDATE farm.farm_consent SET revoked_at = now()');
    assert.equal((await upload(manager, watering())).status, 409);
  });
});

describe('bringing a file in', () => {
  test('a manager brings one in; everyone in the account sees it', async () => {
    const r = await upload(manager, watering());
    assert.equal(r.status, 201, r.text);
    assert.deepEqual([r.data.rows, r.data.accepted, r.data.rejected, r.data.failed, r.data.removed, r.data.by_you, r.data.timezone], [1152, 1152, 0, 0, false, true, 'America/Chicago']);
    assert.match(r.data.checksum, /^[0-9a-f]{64}$/);
    assert.ok(r.data.windows >= 1);
    const page = (await viewer.get(base())).data;
    assert.deepEqual([page.state, page.consent, page.imports.length, page.imports[0].by_you], ['shown', true, 1, false]);
    assert.deepEqual(page.instruments.map((i) => [i.label, i.kind, i.readings]).sort(), [
      ['Main meter', 'meter_litres', 144], ['Port1', 'probe_theta', 144], ['Port2', 'probe_theta', 144], ['Port3', 'probe_theta', 144],
      ['Port4', 'probe_theta', 144], ['Port5', 'probe_theta', 144], ['Port6', 'probe_theta', 144], ['Rain gauge', 'rain_mm', 144]]);
    assert.ok(page.instruments.filter((i) => i.zone_id).every((i) => i.zone_name === 'Center Pivot A'));
    assert.ok(!JSON.stringify(page).includes(manager.id), 'no person ids');
    const [imp] = await all('SELECT created_by, tenant_id, farm_id FROM farm.instrument_import');
    assert.deepEqual([imp.created_by, imp.tenant_id, imp.farm_id], [manager.id, manager.tenant, farm]);
  });
  test('times are stored in UTC and each reading gets the farm\'s own day', async () => {
    await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10 22:30,0.2,m3/m3\nPort1,probe,${zone},30,2026-07-11T03:30:00Z,0.2,m3/m3\n`);
    const rows = await all(`SELECT observed_at, local_day::text AS d FROM farm.instrument_reading ORDER BY observed_at`);
    assert.deepEqual(rows.map((r) => [r.observed_at.toISOString(), r.d]), [['2026-07-11T03:30:00.000Z', '2026-07-10']],
      'the second line is the same instant written in UTC: a duplicate');
  });
  test('daylight saving: a skipped or repeated clock time is turned away, with a reason', async () => {
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-03-08 02:30,0.2,m3/m3\nPort1,probe,${zone},30,2026-11-01 01:30,0.2,m3/m3\nPort1,probe,${zone},30,2026-11-01T01:30:00-06:00,0.2,m3/m3\n`);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(r.data.rejected_rows, [{ line: 2, reason: 'time_does_not_exist' }, { line: 3, reason: 'time_ambiguous' }]);
    const [row] = await all('SELECT observed_at, local_day::text AS d FROM farm.instrument_reading');
    assert.deepEqual([row.observed_at.toISOString(), row.d], ['2026-11-01T07:30:00.000Z', '2026-11-01']);
  });
  test('failed readings are kept empty, never zero', async () => {
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,,m3/m3\nPort1,probe,${zone},30,2026-07-10T07:00Z,ERR,m3/m3\nPort1,probe,${zone},30,2026-07-10T08:00Z,0,m3/m3\n`);
    assert.deepEqual([r.data.accepted, r.data.failed, r.data.failed_rows], [3, 2, [{ line: 2, reason: 'blank' }, { line: 3, reason: 'not_a_number' }]]);
    assert.deepEqual((await all('SELECT value, quality_ok FROM farm.instrument_reading ORDER BY observed_at')).map((x) => [x.value, x.quality_ok]),
      [[null, false], [null, false], [0, true]]);
  });
  test('rows for a zone that is not this farm\'s are turned away', async () => {
    const lines = [otherZone, rivalZone, randomUUID()].map((z, i) => `P${i},probe,${z},30,2026-07-10T06:00Z,0.2,m3/m3`);
    const r = await upload(manager, `${HEADER}\n${lines.join('\n')}\nGood,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    assert.equal(r.status, 201, r.text);
    assert.deepEqual(r.data.rejected_rows.map((x) => x.reason), ['unknown_zone', 'unknown_zone', 'unknown_zone']);
    assert.deepEqual((await all('SELECT label FROM farm.instrument')).map((x) => x.label), ['Good']);
    const detail = (await viewer.get(`${base()}/imports/${r.data.id}`)).data;
    assert.deepEqual([detail.rejected, detail.rejected_rows.length, detail.accepted], [3, 3, 1]);
  });
  test('an instrument keeps its kind, zone and depth; a later file that changes them is turned away', async () => {
    await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},60,2026-07-10T07:00Z,0.2,m3/m3\nPort1,probe,${zone},30,2026-07-10T08:00Z,0.2,m3/m3\n`);
    assert.deepEqual([r.status, r.data.rejected_rows], [201, [{ line: 2, reason: 'instrument_changed' }]]);
  });
  test('the same file twice is one import; readings already held are not taken twice', async () => {
    const text = watering();
    const first = await upload(manager, text);
    const windows = await all('SELECT id, updated_at FROM farm.irrigation_window ORDER BY id');
    const again = await upload(owner, text);
    assert.deepEqual([again.status, again.data.id, again.data.again], [200, first.data.id, true]);
    assert.deepEqual([await count('farm.instrument_import'), await count('farm.instrument_reading')], [1, 1152]);
    assert.deepEqual(await all('SELECT id, updated_at FROM farm.irrigation_window ORDER BY id'), windows, 'windows unchanged, same ids');
    // A different file holding some of the same readings: those are turned away.
    const overlap = await upload(manager, `${text}Extra,rain,,,2026-07-12T00:30:00Z,0,mm\n`);
    assert.deepEqual([overlap.status, overlap.data.accepted, overlap.data.rejected], [201, 1, 1152]);
    assert.ok(overlap.data.rejected_rows.every((x) => x.reason === 'already_imported'));
    assert.equal(overlap.data.rejected_rows.length, 500, 'the first 500 are kept with the import');
  });
  test('a file where nothing can be used stores nothing', async () => {
    const r = await upload(manager, `${HEADER}\nx,soil,${zone},,2026-07-10T06:00Z,1,L\n`);
    assert.deepEqual([r.status, r.json.error, r.data.accepted, r.data.rejected_rows], [422, 'nothing_imported', 0, [{ line: 2, reason: 'unknown_kind' }]]);
    assert.deepEqual([await count('farm.instrument_import'), await count('farm.instrument')], [0, 0]);
  });
  test('the JSON form works too, with a name; a tenant id in it is ignored', async () => {
    const r = await manager.post(`${base()}/imports`, { csv: `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`, name: '  July\nlogger  ', tenant_id: rival.tenant, farm_id: rivalFarm });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.data.name, 'July logger');
    assert.deepEqual((await all('SELECT tenant_id, farm_id FROM farm.instrument_reading')).map((x) => [x.tenant_id, x.farm_id]), [[manager.tenant, farm]]);
  });
  test('bad input is refused and nothing is stored', async () => {
    for (const [text, error, status = 400] of [
      ['', 'invalid_body'], ['   \n', 'empty_file'], ['instrument,kind\nx,probe', 'missing_columns'], [HEADER, 'no_rows'],
      [`${HEADER}\n"x`, 'unclosed_quote'], [`${HEADER},unit\nx`, 'duplicate_columns'],
    ]) {
      const r = await upload(manager, text);
      assert.deepEqual([r.status, r.json?.error], [status, error], JSON.stringify(text));
    }
    assert.deepEqual((await upload(manager, 'instrument,kind\nx,probe')).data.missing, ['zone_id', 'depth_cm', 'observed_at', 'value', 'unit']);
    const many = Array.from({ length: 20_001 }, (_, i) => `g,rain,,,${new Date(T0 + i * 60_000).toISOString()},0,mm`).join('\n');
    assert.deepEqual([(await upload(manager, `${HEADER}\n${many}`)).json.error], ['too_many_rows']);
    assert.equal((await upload(manager, `${HEADER}\n${'x'.repeat(2 * 1024 * 1024)}`)).status, 413);
    for (const body of [[], 'text', { csv: 7 }, { csv: 'a', name: 5 }]) {
      assert.equal((await manager.post(`${base()}/imports`, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await upload(manager, Buffer.from([1, 2, 3]), { type: 'application/octet-stream' })).status, 400);
    assert.deepEqual([await count('farm.instrument_import'), await count('farm.instrument_reading')], [0, 0]);
  });
});

describe('taking an import out', () => {
  test('its readings go, its record stays marked removed, and the windows follow', async () => {
    const r = await upload(manager, watering());
    assert.ok(await count('farm.irrigation_window') > 0);
    const del = await manager.del(`${base()}/imports/${r.data.id}`);
    assert.deepEqual([del.status, del.data.removed, del.data.readings_removed], [200, true, 1152]);
    assert.deepEqual([await count('farm.instrument_reading'), await count('farm.instrument'), await count('farm.irrigation_window')], [0, 0, 0]);
    const page = (await viewer.get(base())).data;
    assert.deepEqual([page.imports.length, page.imports[0].removed, page.state, page.reason], [1, true, 'unavailable', 'no_instrument']);
    const twice = await manager.del(`${base()}/imports/${r.data.id}`);
    assert.deepEqual([twice.status, twice.data.readings_removed], [200, 0]);
    assert.equal((await upload(manager, watering())).status, 201, 'the same file can come in again');
  });
  test('only that import\'s readings go', async () => {
    const a = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T07:00Z,0.2,m3/m3\n`);
    await manager.del(`${base()}/imports/${a.data.id}`);
    assert.deepEqual((await all('SELECT observed_at FROM farm.instrument_reading')).map((x) => x.observed_at.toISOString()), ['2026-07-10T07:00:00.000Z']);
    assert.equal(await count('farm.instrument'), 1);
  });
});

describe('who may do what', () => {
  test('another customer gets 404 on every route, and sees none of it', async () => {
    const r = await upload(manager, watering());
    await agree(rivalFarm, rival.tenant);
    assert.equal((await rival.get(base())).status, 404);
    assert.equal((await upload(rival, watering(rivalZone))).status, 404);
    assert.equal((await rival.get(`${base()}/imports/${r.data.id}`)).status, 404);
    assert.equal((await rival.del(`${base()}/imports/${r.data.id}`)).status, 404);
    assert.equal((await rival.get(`${base(rivalFarm)}/imports/${r.data.id}`)).status, 404, 'our import under their farm');
    assert.equal((await rival.del(`${base(rivalFarm)}/imports/${r.data.id}`)).status, 404);
    assert.equal((await manager.get(base(rivalFarm))).status, 404);
    assert.equal(await count('farm.instrument_reading'), 1152, 'nothing of ours was removed');
    const theirs = await upload(rival, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`, { f: rivalFarm });
    assert.deepEqual([theirs.status, theirs.json.error, theirs.data.rejected_rows[0].reason], [422, 'nothing_imported', 'unknown_zone'], 'our zone in their file');
    const seen = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT count(*)::int AS n FROM farm.instrument_reading'));
    assert.equal(seen.rows[0].n, 0, 'row-level security hides our readings');
    const windows = await withTenantConn({ tenant: { id: rival.tenant } }, (c) => c.query('SELECT count(*)::int AS n FROM farm.irrigation_window'));
    assert.equal(windows.rows[0].n, 0);
  });
  test('a viewer reads and cannot change anything', async () => {
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    assert.equal((await viewer.get(base())).status, 200);
    assert.equal((await viewer.get(`${base()}/imports/${r.data.id}`)).status, 200);
    assert.equal((await upload(viewer, watering())).status, 403);
    assert.equal((await viewer.del(`${base()}/imports/${r.data.id}`)).status, 403);
    assert.deepEqual([await count('farm.instrument_import'), await count('farm.instrument_reading')], [1, 1]);
  });
  test('an import id from another farm of the same account is 404 here', async () => {
    await agree(otherFarm);
    const r = await upload(manager, `${HEADER}\nPort1,probe,${otherZone},30,2026-07-10T06:00Z,0.2,m3/m3\n`, { f: otherFarm });
    assert.equal(r.status, 201, r.text);
    assert.equal((await viewer.get(`${base()}/imports/${r.data.id}`)).status, 404);
    assert.equal((await manager.del(`${base()}/imports/${r.data.id}`)).status, 404);
  });
  test('a customer never sees reference or simulated instruments; a demo account does', async () => {
    await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    for (const origin of ['public_reference', 'simulated']) {
      await db.query(`INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, depth_cm, origin) VALUES ($1, $2, $3, $4, 'probe_theta', 30, $5)`,
        [manager.tenant, farm, zone, `ref-${origin}`, origin]);
    }
    assert.deepEqual((await viewer.get(base())).data.instruments.map((i) => i.label), ['Port1']);
    await db.query(`INSERT INTO platform.demo_account (tenant_id, scenario) VALUES ($1, 'basic')`, [manager.tenant]);
    assert.deepEqual((await viewer.get(base())).data.instruments.map((i) => [i.label, i.origin]).sort(),
      [['Port1', 'observed'], ['ref-public_reference', 'public_reference'], ['ref-simulated', 'simulated']]);
  });
});

describe('switched off, paused, or not in the plan', () => {
  test('off: every route is refused and nothing is stored', async () => {
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    for (const s of ['retired', 'planned']) {
      await state(s);
      assert.deepEqual([
        (await viewer.get(base())).status, (await viewer.get(`${base()}/imports/${r.data.id}`)).status,
        (await upload(manager, watering())).status, (await manager.del(`${base()}/imports/${r.data.id}`)).status,
      ], [403, 403, 403, 403], s);
    }
    assert.equal(await count('farm.instrument_reading'), 1);
  });
  test('paused: readable, nothing new comes in or goes out', async () => {
    const r = await upload(manager, `${HEADER}\nPort1,probe,${zone},30,2026-07-10T06:00Z,0.2,m3/m3\n`);
    await state('paused');
    assert.equal((await viewer.get(base())).status, 200);
    assert.deepEqual([(await upload(manager, watering())).status, (await manager.del(`${base()}/imports/${r.data.id}`)).status], [403, 403]);
  });
  test('the data agreement switched off refuses it', async () => {
    await state('planned', ['farm-consent']);
    assert.equal((await viewer.get(base())).status, 403);
  });
  test('the catalogue row is built with honest words; its switch is left alone', () => {
    assert.deepEqual([fresh.state, fresh.built], ['planned', true]);
    assert.match(fresh.limits_text, /data agreement/);
    assert.match(fresh.limits_text, /never zero/);
  });
});

describe('windows from readings', () => {
  test('a watering becomes an event with its litres, rain and six probes; dry days become controls', async () => {
    await upload(manager, records(zone, { days: 8, water: [[T0, 3, 6000]], rise: riseFrom(T0 + H, [1, 3, 2, 4]) }));
    const ws = await all(`SELECT kind, litres, rain_mm, derived_from, origin, local_day::text AS d, starts_at FROM farm.irrigation_window ORDER BY starts_at`);
    const ev = ws.filter((w) => w.kind === 'event');
    assert.deepEqual(ev.map((w) => [w.litres, w.rain_mm, w.derived_from, w.origin, w.d, w.starts_at.toISOString()]),
      [[6000, 0, 'readings', 'observed', '2026-07-10', new Date(T0).toISOString()]]);
    assert.ok(ws.filter((w) => w.kind === 'control').length >= 2);
    const probes = await all(`SELECT p.probe_label, p.depth_cm, p.rise FROM farm.irrigation_window_probe p JOIN farm.irrigation_window w ON w.id = p.window_id WHERE w.kind = 'event' ORDER BY p.probe_label`);
    assert.deepEqual(probes.map((p) => [p.probe_label, p.depth_cm, p.rise]), [
      ['Port1', 30, 0.01], ['Port2', 60, 0.01], ['Port3', 30, 0.01], ['Port4', 60, 0.01], ['Port5', 30, 0], ['Port6', 60, 0]]);
  });
  test('windows another loader imported are left alone', async () => {
    await db.query(`INSERT INTO farm.irrigation_window (tenant_id, farm_id, kind, starts_at, local_day, origin, source_id, derived_from)
      VALUES ($1, $2, 'event', now(), current_date, 'public_reference', 'gallipoli:2022-09-07', 'imported')`, [manager.tenant, farm]);
    const r = await upload(manager, watering());
    await manager.del(`${base()}/imports/${r.data.id}`);
    assert.deepEqual((await all('SELECT source_id FROM farm.irrigation_window')).map((x) => x.source_id), ['gallipoli:2022-09-07']);
  });
});
