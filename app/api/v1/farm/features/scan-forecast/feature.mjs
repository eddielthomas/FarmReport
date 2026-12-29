// =============================================================================
// scan-forecast: forecasts, the yield report and the contract-risk report.
// -----------------------------------------------------------------------------
//   GET    /farm/farms/:farmId/forecast                     each field's newest forecasts, as they may be shown
//   POST   /farm/farms/:farmId/forecast/refresh             ask the gateway now (owners and managers)
//   GET    /farm/scan-forecast/contracts                    contracted volumes, and the suppliers to choose from
//   PUT    /farm/scan-forecast/contracts                    { supplier_id, crop, season, volume, unit }
//   DELETE /farm/scan-forecast/contracts/:contractId
//   report 'yield'     about one farm, capability report.yield
//   report 'contract'  about the account, capability report.contract, input { season? }
//   worker 'refresh'   every 6 hours, farms that may use scan.forecast
//
// All three capabilities are built and 'planned' (689, 690): every route refuses until
// the owner switches them on, and the gateway does not serve forecasts yet. While it
// does not, the adapter calls nothing and the page says forecasts are not available yet.
//
// The forecast document is a DRAFT (contract.mjs, docs/features/scan-forecast.md). What
// may be shown is decided by contract.present(): ranges only, nothing below tier T1
// without the gateway's "not yet qualified" label, plain abstention on thin history,
// missing kept missing, simulated never on a customer's farm.
//
// Contracted volumes are the buyer's: people limited to one supplier are refused all of
// it (and the table's own policy shows them nothing).
// =============================================================================

import { pathToFileURL } from 'node:url';
import { readBody, ok, badReq, notFound, send, withTenantConn, recordAudit, access, farmOf, farmsWith, scopeOf, actor, UUID_RE } from '../../kit.mjs';
import gatewayAdapter from './adapter.mjs';
import { present, DRAFT_NOTE, MIN_SEASONS } from './contract.mjs';
import { composeYield, composeContract, readContract, LIMITS, CONTRACT_UNITS } from './rules.mjs';
import * as store from './store.mjs';

// A stand-in for tests only (tests/fixtures/scan-forecast-adapter.mjs), never in production.
let adapterPromise = null;
function adapter() {
  adapterPromise ??= (async () => {
    const file = process.env.FARM_FORECAST_ADAPTER;
    if (!file || process.env.NODE_ENV === 'production') return gatewayAdapter;
    const { default: a } = await import(pathToFileURL(file).href);
    if (a?.id !== 'scan.forecast' || typeof a.fetchIssue !== 'function') throw new Error('not a forecast adapter');
    return a;
  })();
  return adapterPromise;
}

const refuse = (res, status, error, extra = {}) => send(res, status, { success: false, error, ...extra });
const NOT_YET = 'Forecasts are not available yet: the forecast service has not been connected.';

// Asks the gateway for one farm's forecasts and keeps them. → { state, fresh? }
//   not_available_yet | no_zones | failed (reason) | stored
async function refreshFarm(req, farmId) {
  const a = await adapter();
  if (!a.available()) return { state: 'not_available_yet' };
  const zones = await withTenantConn(req, (c) => store.zonesWithShape(c, req.tenant.id, farmId));
  if (!zones.length) return { state: 'no_zones' };
  // No connection is held while the gateway works.
  const got = await a.fetchIssue({ zones: zones.map(({ id, geometry }) => ({ id, geometry })) });
  if (got.unavailable) return { state: 'not_available_yet' };
  if (got.failed) return { state: 'failed', reason: got.failed };
  const fresh = await withTenantConn(req, (c) => store.save(c, req.tenant.id, farmId, got.checked, got.zoneOf));
  return { state: 'stored', fresh };
}

// --- the farm's forecasts ------------------------------------------------------------
async function show(req, res, { farmId }) {
  const tenantId = req.tenant.id;
  const data = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const [zones, rows, demo] = [await store.zonesWithShape(c, tenantId, farmId), await store.latest(c, tenantId, farmId), await store.isDemo(c, tenantId)];
    const by = new Map(rows.map((r) => [`${r.zone_id}|${r.variable}`, r]));
    return {
      demo,
      fields: zones.map((z) => ({
        id: z.id, name: z.name, acres: z.acres,
        greenness: present(by.get(`${z.id}|greenness`) ?? null, { demo }),
        harvest_window: present(by.get(`${z.id}|harvest_window`) ?? null, { demo }),
        yield: present(by.get(`${z.id}|yield`) ?? null, { demo }),
      })),
      any: rows.length > 0,
    };
  });
  if (!data) return notFound(res);
  const available = (await adapter()).available();
  ok(res, { available, note: available ? null : NOT_YET, draft: DRAFT_NOTE, min_seasons: MIN_SEASONS, ...data });
}

async function refresh(req, res, { farmId }) {
  const farm = await withTenantConn(req, (c) => farmOf(c, farmId, req.tenant.id));
  if (!farm) return notFound(res);
  const r = await refreshFarm(req, farmId);
  if (r.state === 'not_available_yet') return refuse(res, 503, 'not_available_yet', { detail: NOT_YET });
  if (r.state === 'no_zones') return refuse(res, 409, 'no_zones', { detail: 'Draw a field first: forecasts are made for fields.' });
  if (r.state === 'failed') return refuse(res, 502, 'forecast_not_answering', { detail: 'The forecast service did not give a usable answer. Try again later.' });
  recordAudit({ req, action: 'farm.forecast.refresh', resource: 'farm.farm_profile', resourceId: farmId, payload: { fresh: r.fresh } });
  ok(res, { fresh: r.fresh });
}

// --- contracted volumes ----------------------------------------------------------------
// The buyer's terms: not for someone who sees one supplier's farms.
const wholeAccount = (step) => (req, res, params) => (scopeOf(req) ? refuse(res, 403, 'whole_account_only') : step(req, res, params));

async function listContracts(req, res) {
  const qs = new URL(req.url, 'http://x').searchParams;
  for (const k of qs.keys()) if (k !== 'season') return badReq(res, 'unknown_parameter');
  const s = qs.get('season');
  if (s !== null && !/^20[0-9]{2}$|^2100$/.test(s)) return badReq(res, 'invalid_season');
  const data = await withTenantConn(req, async (c) => ({
    contracts: await store.contracts(c, req.tenant.id, { season: s === null ? null : Number(s) }),
    suppliers: await store.suppliers(c, req.tenant.id),
  }));
  ok(res, { ...data, units: CONTRACT_UNITS });
}

async function putContract(req, res) {
  let body;
  try { body = await readBody(req, { limit: LIMITS.body }); } catch { return badReq(res, 'invalid_body'); }
  const v = readContract(body, UUID_RE);
  if (v.error) return badReq(res, v.error);
  const r = await withTenantConn(req, async (c) => {
    if (!(await store.supplierOf(c, req.tenant.id, v.value.supplier_id))) return null;   // not this account's: 404
    return store.upsertContract(c, req.tenant.id, v.value, actor(req));
  });
  if (!r) return notFound(res);
  if (r.changed) recordAudit({ req, action: 'farm.supply_contract.set', resource: 'farm.supply_contract', resourceId: r.id, payload: { crop: v.value.crop, season: v.value.season } });
  ok(res, { id: r.id, changed: r.changed });
}

async function deleteContract(req, res, { contractId }) {
  const gone = await withTenantConn(req, (c) => store.deleteContract(c, req.tenant.id, contractId));
  if (!gone) return notFound(res);
  recordAudit({ req, action: 'farm.supply_contract.delete', resource: 'farm.supply_contract', resourceId: contractId, payload: {} });
  ok(res, { deleted: true });
}

// --- reports ---------------------------------------------------------------------------
async function buildYield(req, { farmId }) {
  const tenantId = req.tenant.id;
  const g = await withTenantConn(req, async (c) => {
    const farm = await farmOf(c, farmId, tenantId);
    if (!farm) return null;
    const zones = await store.zonesWithShape(c, tenantId, farmId);
    const rows = await store.latest(c, tenantId, farmId);
    const demo = await store.isDemo(c, tenantId);
    const by = new Map(rows.map((r) => [`${r.zone_id}|${r.variable}`, r]));
    return { farm, zones: zones.map((z) => ({ name: z.name, acres: z.acres,
      yield: present(by.get(`${z.id}|yield`) ?? null, { demo }), harvest: present(by.get(`${z.id}|harvest_window`) ?? null, { demo }) })) };
  });
  if (!g) return null;
  const body = composeYield({ ...g, madeAt: new Date().toISOString() });
  if (!body) return { empty: true };
  return { title: `Yield estimate: ${g.farm.name}`.slice(0, 200), summary: body.highlights.join(' '), body };
}

async function buildContract(req, { input }) {
  const tenantId = req.tenant.id;
  const season = input?.season ?? null;
  if (season !== null && !(Number.isInteger(season) && season >= 2000 && season <= 2100)) return { empty: true };
  // The forecasts are read as the customer may see them: a scan they cannot use adds nothing.
  if ((await access({ tenant: req.tenant }, 'report.yield', { reading: true })) !== 'ok') return { empty: true };
  const rows = await withTenantConn(req, async (c) => {
    const demo = await store.isDemo(c, tenantId);
    const out = [];
    for (const k of await store.contracts(c, tenantId, { season })) {
      const farms = await store.contractFarms(c, tenantId, { supplierId: k.supplier_id, crop: k.crop, season: k.season });
      out.push({ supplier: k.supplier, crop: k.crop, season: k.season, volume: k.volume, unit: k.unit,
        farms: farms.map((f) => ({ name: f.name, fields: f.fields.filter((z) => z.row).map((z) => ({ acres: z.acres, yield: present(z.row, { demo }) })) })) });
    }
    return out;
  });
  const body = composeContract({ rows, madeAt: new Date().toISOString(), season });
  if (!body) return { empty: true };
  return { title: `Contract and quota risk${season ? `: ${season}` : ''}`, summary: body.highlights.join(' '), body };
}

// --- the worker ------------------------------------------------------------------------
// Every farm that may use forecasts, one at a time; one failing farm does not stop the rest.
// While the gateway is not set up it does nothing at all.
async function refreshAll() {
  if (!(await adapter()).available()) return;
  for (const { farmId, tenantId } of await farmsWith('scan.forecast', 500)) {
    try { await refreshFarm({ tenant: { id: tenantId } }, farmId); } catch (e) { console.warn('[scan-forecast] farm', farmId, e?.message ?? e); }
  }
}

export default {
  name: 'scan-forecast',
  routes: [
    { method: 'GET', path: '/farm/farms/:farmId/forecast', capability: 'scan.forecast', reading: true, needs: 'view', handler: show },
    { method: 'POST', path: '/farm/farms/:farmId/forecast/refresh', capability: 'scan.forecast', needs: 'setup', handler: refresh },
    { method: 'GET', path: '/farm/scan-forecast/contracts', capability: 'report.contract', reading: true, needs: 'view', handler: wholeAccount(listContracts) },
    { method: 'PUT', path: '/farm/scan-forecast/contracts', capability: 'report.contract', needs: 'setup', handler: wholeAccount(putContract) },
    { method: 'DELETE', path: '/farm/scan-forecast/contracts/:contractId', capability: 'report.contract', needs: 'setup', handler: wholeAccount(deleteContract) },
  ],
  workers: [{ name: 'refresh', everyMs: 6 * 3_600_000, run: refreshAll }],
  reports: {
    yield: { capability: 'report.yield', scope: 'farm', build: buildYield },
    contract: { capability: 'report.contract', scope: 'account', build: buildContract },
  },
};

