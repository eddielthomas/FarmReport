#!/usr/bin/env node
// Loads the two RF2 demonstration histories into ONE demo account. Notes, sources, licence
// and credits: docs/core/rf2-demo-data.md.
//
//   DEMO_PORTFOLIO=1 NODE_ENV=development node scripts/demo/load-rf2-demo.mjs \
//       --database farm_demo_test --kit <folder with gallipoli.csv and fixture.csv> [--account pro_160]
//   ... --only gallipoli | --only pivot     load one of the two
//   ... --remove                            removes the two RF2 demo farms of that account, nothing else
//
// (a) Gallipoli: the research team's irrigation windows (Bruni, Selicato, Vivaldi, Vurro,
//     Berardi; Zenodo, CC BY 4.0), as processed by AGEO QFE-201 into the RF2 kit's
//     gallipoli.csv. Stored in farm.irrigation_window / farm.irrigation_window_probe with
//     origin 'public_reference' and derived_from 'imported'. Real data, but not this
//     account's farm: shown only to demo accounts, labelled.
// (b) Pivot 07: the RF2 kit's made-up fixture.csv, stored with origin 'simulated' in the
//     instrument tables (657), the science tables (662) and a sensor pairing (667). NDVI is
//     skipped: it would mix into crop health, which has no origin label.
//
// Where it may write (rf2DemoGuard, unit tested):
//   - DEMO_PORTFOLIO=1 always;
//   - the database must be named farm_demo_test. Only the tests may use another, and then
//     only one whose name ends in _test (the throwaway harness database);
//   - from the command line also NODE_ENV=development and this computer only (target.mjs);
//   - only into an account listed in platform.demo_account.
// It sends nothing. Running it twice changes nothing. A changed source file is refused
// until the old load is removed with --remove.
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONSENT_VERSION, liveAgreement } from '../../api/v1/farm/features/_rf2/shared.mjs';

const NAME = 'load-rf2-demo';
export const DEMO_DATABASE = 'farm_demo_test';
// The RF2 kit's own checksums (manifest.json, 2026-12-23). From the command line only these
// two files are loaded, so no other file can be relabelled as public reference or simulated.
export const KIT_SHA256 = Object.freeze({
  gallipoli: 'b0d515ed78ce66d2e6f108b1c653ed91010b5378d83ad947d7e9d631072d2d92',
  pivot: '8035e8f23730cb0f4804cbdd82b8bf1215ea439e864b7542ebc1be1826e5af9d',
});
export const GALLIPOLI_CITATION = 'Bruni, M., Selicato, L., Vivaldi, G. A., Vurro, M., & Berardi, M. (2025). Time–Series Analysis and Learning Approaches '
  + 'for Soil Moisture Prediction in Precision Irrigation: Dataset and Code. Zenodo. https://doi.org/10.5281/zenodo.15745040. '
  + 'Later probe file: Selicato, L., Bruni, M., Vivaldi, G. A., Vincenzo, Vurro, M., & Berardi, M. (2026). Data Driven Learning Approaches for '
  + 'Short-Term Soil Moisture Forecasting in a Mediterranean Orchard: Dataset and Code (v4). Zenodo. https://doi.org/10.5281/zenodo.24192818. '
  + 'Licence CC BY 4.0, https://creativecommons.org/licenses/by/4.0/. Adapted by AGEO QFE-201 (rain-free windows, port rises and timing). No endorsement.';

// ---- where it may write ---------------------------------------------------------------
/** Throws `refusing: …` unless this database may receive the RF2 demo data. */
export function rf2DemoGuard(env, database, { byTests = false } = {}) {
  if (String(env?.DEMO_PORTFOLIO ?? '') !== '1') throw new Error('refusing: the demo switch is off. Set DEMO_PORTFOLIO=1.');
  const name = String(database ?? '');
  if (name === DEMO_DATABASE) return name;
  if (byTests && /^[a-z0-9_]+_test$/.test(name)) return name;
  throw new Error(`refusing: the RF2 demo data goes only into ${DEMO_DATABASE}, not "${name}".`);
}

// ---- the files ------------------------------------------------------------------------
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => ISO_DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

function table(text, header) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length) throw new Error('the file is empty');
  if (lines.some((l) => l.includes('"'))) throw new Error('quoted cells are not expected in this file');
  const head = lines[0].split(',').map((h) => h.trim());
  const missing = header.filter((h) => !head.includes(h));
  if (missing.length) throw new Error(`the header lacks ${missing.join(', ')}`);
  if (lines.length > 5001) throw new Error('more rows than a demo file should have');
  return lines.slice(1).map((l, i) => {
    const cells = l.split(',');
    if (cells.length !== head.length) throw new Error(`line ${i + 2}: ${cells.length} cells, the header has ${head.length}`);
    return Object.fromEntries(head.map((h, k) => [h, cells[k].trim()]));
  });
}
// A number in range, or null for an empty cell. Never 0 for a blank.
function num(v, lo, hi, what) {
  if (v === '' || v === undefined) return null;
  const x = Number(v);
  if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`${what}: "${v}" is not a number from ${lo} to ${hi}`);
  return x;
}
const need = (v, what) => { if (v === null) throw new Error(`${what} is empty`); return v; };

export const PORTS = Object.freeze([['Port1', 30], ['Port3', 30], ['Port5', 30], ['Port2', 60], ['Port4', 60], ['Port6', 60]]);
const GALLIPOLI_HEADER = ['day', 'cls', 't0', 'rain_mm', 'supply_l', ...PORTS.map(([p]) => p), ...PORTS.map(([p]) => `${p}_onset_h`)];

/** gallipoli.csv → windows. The kit's checks (farm.py `orchard`): one row per day, rain-free,
 *  an event metered at 2,000 L or more, a control metered at zero, rises from -1 to 1. */
export function readGallipoli(text) {
  const seen = new Set();
  return table(text, GALLIPOLI_HEADER).map((r, i) => {
    const at = `gallipoli.csv line ${i + 2}`;
    if (!validDay(r.day) || seen.has(r.day)) throw new Error(`${at}: day "${r.day}" is not a new ISO date`);
    seen.add(r.day);
    if (!['event', 'control'].includes(r.cls)) throw new Error(`${at}: cls must be event or control`);
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(r.t0) || r.t0.slice(0, 10) !== r.day) throw new Error(`${at}: t0 "${r.t0}" is not a time on ${r.day}`);
    const rain = need(num(r.rain_mm, 0, 2000, `${at} rain_mm`), `${at} rain_mm`);
    if (rain !== 0) throw new Error(`${at}: the kit uses rain-free windows only`);
    const litres = need(num(r.supply_l, 0, 1e9, `${at} supply_l`), `${at} supply_l`);
    if (r.cls === 'event' ? litres < 2000 : litres !== 0) throw new Error(`${at}: ${r.cls} with ${litres} L metered is outside the kit's selection`);
    const probes = PORTS.map(([label, depth]) => ({
      label, depth_cm: depth,
      rise: need(num(r[label], -1, 1, `${at} ${label}`), `${at} ${label}`),
      onset_h: num(r[`${label}_onset_h`], 0, 48, `${at} ${label}_onset_h`),
    }));
    return { day: r.day, kind: r.cls, t0: r.t0, rain_mm: rain, litres, probes };
  });
}

const PIVOT_HEADER = ['tenant', 'farm', 'zone', 'origin', 'day', 'optical_ok', 'ndvi', 'peer_ndvi', 'lst_c', 'peer_c', 'thermal_ok', 'rho25_ohmm',
  'calibration', 'electrical_ok', 'rho_min', 'rho_max', 'intercept', 'slope', 'litres', 'rain_mm', 'theta_pre', 'theta_post', 'probe_ok',
  'los_mm', 'sigma_mm', 'reference_ok', 'matched'];

/** fixture.csv → one simulated record per zone and day. Only the kit's own made-up file:
 *  every row must say origin "synthetic". NDVI columns are read past, never stored. */
export function readPivot(text) {
  const seen = new Set();
  return table(text, PIVOT_HEADER).map((r, i) => {
    const at = `fixture.csv line ${i + 2}`;
    if (r.origin !== 'synthetic') throw new Error(`${at}: only rows marked synthetic are loaded as a simulated example`);
    if (!r.zone || r.zone.length > 64) throw new Error(`${at}: zone is missing`);
    if (!validDay(r.day)) throw new Error(`${at}: day "${r.day}" is not an ISO date`);
    const key = `${r.zone}|${r.day}`;
    if (seen.has(key)) throw new Error(`${at}: a second row for ${r.zone} on ${r.day}`);
    seen.add(key);
    const one = (k) => r[k] === '1';
    return {
      farm: r.farm, zone: r.zone, day: r.day,
      lst_c: num(r.lst_c, -70, 90, `${at} lst_c`), peer_c: num(r.peer_c, -70, 90, `${at} peer_c`), thermal_ok: one('thermal_ok'),
      rho: num(r.rho25_ohmm, 0.001, 1e7, `${at} rho25_ohmm`), calibration: r.calibration || null, electrical_ok: one('electrical_ok'),
      rho_min: num(r.rho_min, 0.001, 1e7, `${at} rho_min`), rho_max: num(r.rho_max, 0.001, 1e7, `${at} rho_max`),
      intercept: num(r.intercept, -10, 10, `${at} intercept`), slope: num(r.slope, -10, 10, `${at} slope`),
      litres: num(r.litres, 0, 1e10, `${at} litres`), rain_mm: num(r.rain_mm, 0, 2000, `${at} rain_mm`),
      theta_pre: num(r.theta_pre, 0, 1, `${at} theta_pre`), theta_post: num(r.theta_post, 0, 1, `${at} theta_post`), probe_ok: one('probe_ok'),
      los_mm: num(r.los_mm, -1e5, 1e5, `${at} los_mm`), sigma_mm: num(r.sigma_mm, 0.0001, 1e4, `${at} sigma_mm`), reference_ok: one('reference_ok'),
      matched: one('matched'),
    };
  });
}

// The simulated example's own "experimenter" numbers, worked out exactly as the kit's
// farm.py `panel` does for its made-up file. This is a replay of a demonstration, not a
// model the app runs on any farm (decision D1): it is used for origin 'simulated' only.
export function pivotEstimates(r) {
  const out = {};
  out.thermal_contrast_k = r.thermal_ok && r.lst_c !== null && r.peer_c !== null
    ? { value: Math.round((r.lst_c - r.peer_c) * 1e6) / 1e6, uncertainty: null, null_reason: null }
    : { value: null, uncertainty: null, null_reason: r.thermal_ok ? 'NO_PEER' : 'THERMAL_NOT_ACCEPTED' };
  let theta = null; let why = 'NO_CALIBRATION';
  if (r.rho !== null && r.calibration && r.electrical_ok) {
    why = 'OUTSIDE_CALIBRATION_DOMAIN';
    if (r.rho_min !== null && r.rho_max !== null && r.rho_min <= r.rho && r.rho <= r.rho_max && r.intercept !== null && r.slope !== null) {
      const h = r.intercept + r.slope * Math.log(r.rho);
      if (h >= 0 && h <= 1) theta = Math.round(h * 1e6) / 1e6;
    }
  }
  out.moisture_theta = theta === null ? { value: null, uncertainty: null, null_reason: why } : { value: theta, uncertainty: null, null_reason: null };
  out.los_mm = r.reference_ok && r.los_mm !== null && r.sigma_mm !== null
    ? { value: r.los_mm, uncertainty: r.sigma_mm, null_reason: null }
    : { value: null, uncertainty: null, null_reason: 'REFERENCE_NOT_ACCEPTED' };
  return out;
}

// ---- loading --------------------------------------------------------------------------
const FARMS = Object.freeze({
  gallipoli: { name: 'Gallipoli orchard, Italy (public research data)', timezone: 'Europe/Rome', types: ['orchard'], origin: 'public_reference' },
  pivot: { name: 'Pivot 07 (simulated example)', timezone: 'America/Chicago', types: ['row-crop'], origin: 'simulated' },
});
// The simulated probe's depth: the kit's file gives "one fixed depth" without saying which.
// 30 cm is chosen for the made-up example and is labelled so in the notes.
export const PIVOT_PROBE_DEPTH_CM = 30;
// Made-up clock times for the made-up readings (UTC): before, metered, after.
const PIVOT_TIMES = Object.freeze({ pre: '12:00', meter: '15:00', post: '21:00' });
const PIVOT_OUTLINE = (k) => ({ type: 'Polygon', coordinates: [[[-98 + k * 0.01, 40], [-97.995 + k * 0.01, 40], [-97.995 + k * 0.01, 40.005], [-98 + k * 0.01, 40.005], [-98 + k * 0.01, 40]]] });

/**
 * Loads into one demo account. `c` is a pg Client or Pool connected to the target.
 * sources: { gallipoli?: { text }, pivot?: { text } }
 * → { gallipoli?: {...counts}, pivot?: {...counts} }
 */
export async function loadRf2Demo(c, { tenantId, sources, byTests = false, env = process.env, pinned = !byTests }) {
  const { client, done } = await session(c);
  try {
    const { rows: [{ db }] } = await client.query('SELECT current_database() AS db');
    rf2DemoGuard(env, db, { byTests });
    const { rows: demo } = await client.query('SELECT 1 FROM platform.demo_account WHERE tenant_id = $1', [tenantId]);
    if (!demo.length) throw new Error('refusing: that account is not a demo account (platform.demo_account).');
    const parsed = {};
    for (const key of ['gallipoli', 'pivot']) {
      if (!sources?.[key]) continue;
      const sha = sha256(Buffer.from(sources[key].text, 'utf8'));
      if (pinned && sha !== KIT_SHA256[key]) throw new Error(`refusing: ${key} file checksum ${sha} is not the RF2 kit's (${KIT_SHA256[key]}).`);
      parsed[key] = { sha, rows: key === 'gallipoli' ? readGallipoli(sources[key].text) : readPivot(sources[key].text) };
    }
    await client.query('BEGIN');
    await client.query(`SELECT set_config('rwr.tenant_id', $1, true)`, [tenantId]);
    const out = {};
    if (parsed.gallipoli) out.gallipoli = await loadGallipoli(client, tenantId, parsed.gallipoli);
    if (parsed.pivot) out.pivot = await loadPivot(client, tenantId, parsed.pivot);
    await client.query('COMMIT');
    return out;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { done(); }
}

/** Removes the RF2 demo farms (and, by cascade, everything in them) of one demo account. */
export async function removeRf2Demo(c, { tenantId, byTests = false, env = process.env }) {
  const { client, done } = await session(c);
  try {
    const { rows: [{ db }] } = await client.query('SELECT current_database() AS db');
    rf2DemoGuard(env, db, { byTests });
    const { rows: demo } = await client.query('SELECT 1 FROM platform.demo_account WHERE tenant_id = $1', [tenantId]);
    if (!demo.length) throw new Error('refusing: that account is not a demo account (platform.demo_account).');
    const { rowCount } = await client.query(
      `DELETE FROM farm.farm_profile WHERE tenant_id = $1 AND custom_context ? 'rf2_demo'`, [tenantId]);
    return { farms: rowCount };
  } finally { done(); }
}

async function session(c) {
  if (typeof c.totalCount === 'number' && typeof c.connect === 'function') {   // a Pool: one client for the transaction
    const client = await c.connect();
    return { client, done: () => client.release() };
  }
  return { client: c, done: () => {} };
}

async function ensureFarm(c, tenantId, key, sha, context) {
  const f = FARMS[key];
  const { rows: [have] } = await c.query(
    `SELECT id, custom_context->>'source_sha256' AS sha FROM farm.farm_profile WHERE tenant_id = $1 AND custom_context->>'rf2_demo' = $2`, [tenantId, key]);
  if (have) {
    if (have.sha !== sha) throw new Error(`refusing: the ${key} demo farm was loaded from another file (${have.sha}). Remove it first with --remove.`);
    return { id: have.id, fresh: false };
  }
  const { rows: [row] } = await c.query(
    `INSERT INTO farm.farm_profile (tenant_id, name, timezone, farm_types, custom_context, signal_source)
     VALUES ($1, $2, $3, $4, $5, 'local') RETURNING id`,
    [tenantId, f.name, f.timezone, f.types, JSON.stringify({ rf2_demo: key, origin: f.origin, source_sha256: sha, ...context })]);
  return { id: row.id, fresh: true };
}

async function loadGallipoli(c, tenantId, { sha, rows }) {
  const farm = await ensureFarm(c, tenantId, 'gallipoli', sha, {
    citation: GALLIPOLI_CITATION, licence: 'CC BY 4.0', licence_url: 'https://creativecommons.org/licenses/by/4.0/',
    credit_check: '2026-12-23', note: 'Selected rain-free windows, not a season total. No outline or coordinates are published, so the farm has no zones.',
  });
  let windows = 0; let probes = 0;
  for (const w of rows) {
    // The research record gives clock times without a zone; read here as Italian local time.
    // The kit warns of clock uncertainty up to two hours.
    const { rows: [ins] } = await c.query(
      `INSERT INTO farm.irrigation_window (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id, derived_from)
       VALUES ($1, $2, NULL, $3, ($4::timestamp AT TIME ZONE 'Europe/Rome'), $5::date, $6, $7, 'public_reference', $8, 'imported')
       ON CONFLICT (tenant_id, farm_id, source_id) DO NOTHING RETURNING id`,
      [tenantId, farm.id, w.kind, w.t0, w.day, w.rain_mm, w.litres, `gallipoli:qfe-201:${w.day}`]);
    if (!ins) continue;
    windows++;
    for (const p of w.probes) {
      const r = await c.query(
        `INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise, onset_h)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`, [ins.id, tenantId, p.label, p.depth_cm, p.rise, p.onset_h]);
      probes += r.rowCount;
    }
  }
  return { farm_id: farm.id, windows_added: windows, probes_added: probes, rows: rows.length };
}

const at = (day, hm) => `${day}T${hm}:00Z`;

async function loadPivot(c, tenantId, { sha, rows }) {
  const farm = await ensureFarm(c, tenantId, 'pivot', sha, {
    note: 'Made-up example from the RF2 kit (fixture.csv). Never a real farm. NDVI from the file is not loaded.',
    probe_depth_note: `The file gives one fixed probe depth without saying which; ${PIVOT_PROBE_DEPTH_CM} cm is chosen for the example.`,
  });
  const counts = { farm_id: farm.id, readings_added: 0, windows_added: 0, estimates_added: 0, pairs_added: 0, ndvi_skipped: rows.length };
  const zoneNames = [...new Set(rows.map((r) => r.zone))];
  const zones = new Map();
  for (const [k, name] of zoneNames.entries()) {
    const { rows: [z] } = await c.query('SELECT id FROM farm.zone WHERE tenant_id = $1 AND farm_id = $2 AND name = $3', [tenantId, farm.id, name]);
    const id = z?.id ?? (await c.query(
      `INSERT INTO farm.zone (tenant_id, farm_id, name, type, geom, tags) VALUES ($1, $2, $3, 'irrigation-zone', ST_GeomFromGeoJSON($4)::geography, '{simulated}') RETURNING id`,
      [tenantId, farm.id, name, JSON.stringify(PIVOT_OUTLINE(k))])).rows[0].id;
    zones.set(name, id);
  }
  // The made-up farm's outline is the box around its made-up zones, so its map shows the right spot.
  await c.query(
    `UPDATE farm.farm_profile p SET boundaries = ST_Multi(ST_Envelope(e.g))::geography,
            aoi_west = ST_XMin(e.g), aoi_south = ST_YMin(e.g), aoi_east = ST_XMax(e.g), aoi_north = ST_YMax(e.g)
       FROM (SELECT ST_SetSRID(ST_Extent(geom::geometry)::geometry, 4326) AS g FROM farm.zone WHERE tenant_id = $1 AND farm_id = $2) e
      WHERE p.id = $2 AND p.tenant_id = $1 AND p.boundaries IS NULL AND e.g IS NOT NULL`,
    [tenantId, farm.id]);
  const instrument = async (zoneId, label, kind, mode, depth) => {
    await c.query(
      `INSERT INTO farm.instrument (tenant_id, farm_id, zone_id, label, kind, meter_mode, depth_cm, origin)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'simulated') ON CONFLICT (tenant_id, farm_id, label) DO NOTHING`,
      [tenantId, farm.id, zoneId, label, kind, mode, depth]);
    return (await c.query('SELECT id FROM farm.instrument WHERE tenant_id = $1 AND farm_id = $2 AND label = $3', [tenantId, farm.id, label])).rows[0].id;
  };
  const reading = async (inst, zoneId, kind, depth, value, ok, when, day, src) => {
    const r = await c.query(
      `INSERT INTO farm.instrument_reading (tenant_id, farm_id, zone_id, instrument_id, kind, depth_cm, value, observed_at, local_day, quality_ok, origin, source_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'simulated', $11) ON CONFLICT (instrument_id, observed_at) DO NOTHING`,
      [tenantId, farm.id, zoneId, inst, kind, depth, value, when, day, ok && value !== null, src]);
    counts.readings_added += r.rowCount;
  };

  for (const name of zoneNames) {
    const zoneId = zones.get(name);
    const zr = rows.filter((r) => r.zone === name);
    const meter = await instrument(zoneId, `${name} meter`, 'meter_litres', 'interval', null);
    const gauge = await instrument(zoneId, `${name} rain gauge`, 'rain_mm', null, null);
    const probe = await instrument(zoneId, `${name} probe`, 'probe_theta', null, PIVOT_PROBE_DEPTH_CM);
    for (const r of zr) {
      const src = `rf2-demo:pivot07:${name}:${r.day}`;
      await reading(probe, zoneId, 'probe_theta', PIVOT_PROBE_DEPTH_CM, r.theta_pre, r.probe_ok, at(r.day, PIVOT_TIMES.pre), r.day, `${src}:pre`);
      await reading(meter, zoneId, 'meter_litres', null, r.litres, true, at(r.day, PIVOT_TIMES.meter), r.day, `${src}:meter`);
      await reading(probe, zoneId, 'probe_theta', PIVOT_PROBE_DEPTH_CM, r.theta_post, r.probe_ok, at(r.day, PIVOT_TIMES.post), r.day, `${src}:post`);
      await reading(gauge, zoneId, 'rain_mm', null, r.rain_mm, true, at(r.day, PIVOT_TIMES.post), r.day, `${src}:rain`);
      if (r.litres !== null && r.litres > 0) {
        const { rows: [w] } = await c.query(
          `INSERT INTO farm.irrigation_window (tenant_id, farm_id, zone_id, kind, starts_at, local_day, rain_mm, litres, origin, source_id, derived_from)
           VALUES ($1, $2, $3, 'event', $4, $5, $6, $7, 'simulated', $8, 'imported') ON CONFLICT (tenant_id, farm_id, source_id) DO NOTHING RETURNING id`,
          [tenantId, farm.id, zoneId, at(r.day, PIVOT_TIMES.meter), r.day, r.rain_mm, r.litres, src]);
        if (w) {
          counts.windows_added++;
          const diff = r.probe_ok && r.theta_pre !== null && r.theta_post !== null ? Math.round((r.theta_post - r.theta_pre) * 1e6) / 1e6 : null;
          await c.query(
            `INSERT INTO farm.irrigation_window_probe (window_id, tenant_id, probe_label, depth_cm, rise, onset_h, instrument_id, post_minus_pre)
             VALUES ($1, $2, $3, $4, NULL, NULL, $5, $6) ON CONFLICT DO NOTHING`, [w.id, tenantId, `${name} probe`, PIVOT_PROBE_DEPTH_CM, probe, diff]);
        }
      }
      // One simulated "science document" per zone and day, so each day keeps its own estimates.
      const digest = sha256(`${sha}:${name}:${r.day}`);
      await c.query(
        `INSERT INTO farm.science_import (tenant_id, farm_id, contract, contract_version, generated, source_digest, origin, zone_map, zone_count)
         VALUES ($1, $2, 'zone_science', '0.0.0', $3, $4, 'simulated', $5, 1) ON CONFLICT (tenant_id, farm_id, source_digest) DO NOTHING`,
        [tenantId, farm.id, r.day, digest, JSON.stringify({ [name]: zoneId })]);
      const est = pivotEstimates(r);
      for (const kind of ['thermal_contrast_k', 'moisture_theta', 'los_mm']) {
        const e = est[kind];
        // The made-up file says "matched": the estimate is for the time of the after reading.
        const observedAt = kind === 'moisture_theta' && r.matched ? at(r.day, PIVOT_TIMES.post) : null;
        const ins = await c.query(
          `INSERT INTO farm.science_estimate (tenant_id, farm_id, zone_id, kind, value, uncertainty, null_reason, observed_at, local_day, maturity, contract_version, source_digest, origin)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'QUALIFIED', '0.0.0', $10, 'simulated') ON CONFLICT DO NOTHING`,
          [tenantId, farm.id, zoneId, kind, e.value, e.uncertainty, e.null_reason, observedAt, r.day, digest]);
        counts.estimates_added += ins.rowCount;
      }
    }
    // The made-up file marks the electrical estimate and the probe as matched on every row.
    if (zr.length && zr.every((r) => r.matched)) {
      const p = await c.query(
        `INSERT INTO farm.sensor_pair (tenant_id, farm_id, zone_id, probe_id, estimate_depth_cm, support_note, origin)
         VALUES ($1, $2, $3, $4, $5, $6, 'simulated') ON CONFLICT DO NOTHING`,
        [tenantId, farm.id, zoneId, probe, PIVOT_PROBE_DEPTH_CM, 'Simulated example: the made-up file marks the estimate and this probe as matched for depth, support and time.']);
      counts.pairs_added += p.rowCount;
    }
  }
  // The example's data agreement, so its views can be shown in the demonstration. It must be
  // to the current words: the views count an agreement to older words as none (consentOf).
  // So an older one is withdrawn and the current one given, as the consent page does; one to
  // the current words is left as it is. Only this demo farm, in a demo account (checked above).
  const live = await liveAgreement(c, farm.id, tenantId);
  counts.consent = live?.version === CONSENT_VERSION ? 'kept' : live ? 'replaced' : 'given';
  if (counts.consent === 'replaced') {
    await c.query('UPDATE farm.farm_consent SET revoked_at = now() WHERE tenant_id = $1 AND farm_id = $2 AND revoked_at IS NULL', [tenantId, farm.id]);
  }
  if (counts.consent !== 'kept') {
    await c.query('INSERT INTO farm.farm_consent (tenant_id, farm_id, version) VALUES ($1, $2, $3)', [tenantId, farm.id, CONSENT_VERSION]);
  }
  return counts;
}

// ---- the command line -----------------------------------------------------------------
async function main() {
  const { values: a } = parseArgs({ options: {
    database: { type: 'string' }, kit: { type: 'string' }, account: { type: 'string', default: 'pro_160' },
    only: { type: 'string' }, remove: { type: 'boolean', default: false },
  } });
  const { demoTarget } = await import('./target.mjs');
  let cfg;
  try {
    cfg = demoTarget(process.env, { database: a.database });   // DEMO_PORTFOLIO, NODE_ENV=development, this computer
    rf2DemoGuard(process.env, cfg.database);                     // and only farm_demo_test
    if (a.only && !['gallipoli', 'pivot'].includes(a.only)) throw new Error('refusing: --only is gallipoli or pivot');
    if (!a.remove && !a.kit) throw new Error('refusing: give --kit <folder> holding gallipoli.csv and fixture.csv');
  } catch (e) { console.error(`[${NAME}] ${e.message}`); process.exit(2); }
  const pg = (await import('pg')).default;
  const c = new pg.Client(cfg);
  await c.connect();
  let code = 0;
  try {
    const { rows: [acct] } = await c.query('SELECT tenant_id FROM platform.demo_account WHERE scenario = $1', [a.account]);
    if (!acct) throw new Error(`refusing: no demo account "${a.account}". Load the demo portfolio first (scripts/demo/load-portfolio.mjs).`);
    if (a.remove) {
      const r = await removeRf2Demo(c, { tenantId: acct.tenant_id });
      console.log(`[${NAME}] removed ${r.farms} RF2 demo farm(s) from the ${a.account} demo account.`);
    } else {
      const sources = {};
      if (!a.only || a.only === 'gallipoli') sources.gallipoli = { text: await readFile(join(resolve(a.kit), 'gallipoli.csv'), 'utf8') };
      if (!a.only || a.only === 'pivot') sources.pivot = { text: await readFile(join(resolve(a.kit), 'fixture.csv'), 'utf8') };
      const out = await loadRf2Demo(c, { tenantId: acct.tenant_id, sources });
      console.log(`[${NAME}] ${JSON.stringify(out)}`);
    }
  } catch (e) {
    console.error(`[${NAME}] nothing was changed: ${e.message}`);
    code = 1;
  } finally { await c.end().catch(() => {}); }
  process.exit(code);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
