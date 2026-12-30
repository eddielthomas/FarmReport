// Shared set-up for the RF2 package C integration tests: people, farms, the data agreement,
// switches, and bringing a made-up CSV in through the API the way a person would.
import { HEADER } from './farm-instruments-data.mjs';

export async function setup(harness, { tz = 'America/Chicago' } = {}) {
  const { login, square } = harness;
  const all = async (sql, p) => (await harness.db.query(sql, p)).rows;
  const [owner, manager, viewer, rival] = await Promise.all([login('owner', 'demo-buyer'), login('manager', 'demo-buyer'), login('viewer', 'demo-buyer'), login('owner', 'acme-produce')]);
  const [{ id: farm }] = await all(`SELECT id FROM farm.farm_profile WHERE tenant_id = $1 AND name = 'Demo Corn Farm'`, [manager.tenant]);
  const [{ id: zone }] = await all('SELECT id FROM farm.zone WHERE farm_id = $1', [farm]);
  await harness.db.query('UPDATE farm.farm_profile SET timezone = $2 WHERE id = $1', [farm, tz]);
  const land = async (tenant, name, lon) => {
    const [{ id: f }] = await all('INSERT INTO farm.farm_profile (tenant_id, name, timezone) VALUES ($1, $2, $3) RETURNING id', [tenant, name, tz]);
    const [{ id: z }] = await all(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom) VALUES ($1, $2, $3, 'field', ST_GeomFromGeoJSON($4)::geography) RETURNING id`,
      [tenant, f, `${name} zone`, JSON.stringify(square(lon, 42))]);
    return [f, z];
  };
  const [otherFarm, otherZone] = await land(manager.tenant, 'Second farm', -93.6);
  const [rivalFarm, rivalZone] = await land(rival.tenant, 'Rival farm', -93.7);
  return { all, owner, manager, viewer, rival, farm, zone, otherFarm, otherZone, rivalFarm, rivalZone };
}

export const state = (harness, s, ids) => harness.db.query('UPDATE platform.capability SET state = $1 WHERE id = ANY($2)', [s, ids]);
export async function switchOn(harness, ids) {
  await state(harness, 'on', ids);
  await harness.db.query('INSERT INTO platform.plan_capability (plan_version_id, capability_id) SELECT p.id, c FROM platform.plan_version p, unnest($1::text[]) c ON CONFLICT DO NOTHING', [ids]);
}
export const agree = (harness, farm, tenant) => harness.db.query(`INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, 'v1')`, [tenant, farm]);
export async function clean(harness) {
  for (const t of ['farm.irrigation_window', 'farm.instrument_reading', 'farm.instrument_import', 'farm.instrument', 'farm.farm_consent', 'platform.demo_account']) {
    await harness.db.query(`DELETE FROM ${t}`);
  }
}

// A CSV sent as text, through the API.
export async function upload(harness, who, farm, text) {
  const r = await fetch(`http://127.0.0.1:${harness.PORT}/api/v1/farm/farms/${farm}/instruments/imports`, {
    method: 'POST', body: text, signal: AbortSignal.timeout(30_000),
    headers: { authorization: `Bearer ${who.token}`, 'x-tenant-id': who.tenant, 'x-access-pass': who.pass, 'content-type': 'text/csv' },
  });
  const json = await r.json().catch(() => null);
  if (r.status !== 201 && r.status !== 200) throw new Error(`upload failed: ${r.status} ${JSON.stringify(json)}`);
  return json.data;
}

// A window another loader imported (the Gallipoli loader does this), with three probes at each depth.
export async function importedWindow(harness, { tenant, farm, zone, origin, day = '2022-09-07', litres = 53_091, rain = 0, kind = 'event', shallow = [0.002, -0.001, 0.0005], deep = [0, 0, 0] }) {
  const [{ id }] = (await harness.db.query(
    `INSERT INTO farm.irrigation_window (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id, derived_from)
     VALUES ($1, $2, $3, $4, ($5::date + time '08:00') AT TIME ZONE 'UTC', $5::date, $6, $7, $8, $9, 'imported') RETURNING id`,
    [tenant, farm, zone, kind, day, rain, litres, origin, `test:${origin}:${kind}:${day}`])).rows;
  const ports = [[1, 30, shallow[0]], [3, 30, shallow[1]], [5, 30, shallow[2]], [2, 60, deep[0]], [4, 60, deep[1]], [6, 60, deep[2]]];
  for (const [port, depth, rise] of ports) {
    await harness.db.query('INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise) VALUES ($1, $2, $3, $4, $5)', [id, tenant, `Port${port}`, depth, rise]);
  }
  return id;
}

export { HEADER };
