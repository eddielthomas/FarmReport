// =============================================================================
// farm/features.mjs: where features plug in.
// -----------------------------------------------------------------------------
// A feature is a folder, api/v1/farm/features/<name>/, with a feature.mjs whose
// default export says what it adds: routes, workers, emails, alert kinds, event
// handlers and report kinds. Nothing else in the API is edited to add one.
// The contract, the rules and a worked example: docs/14_BUILDING_FEATURES.md.
//
// Every route is checked here before its handler runs: the capability (is it
// switched on, and in this customer's plan?) and then the caller's role. A route
// that does not say what it needs is refused at load. A route with no capability
// is for owners, staff, or (portability) a person's own data only.
//
// A feature that fails to load is left out and logged. Its routes answer 404 and
// the rest of the API runs.
// =============================================================================

import { readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { forbid } from '../http.mjs';
import { isOperator, requireCapability } from '../platform/catalogue.mjs';
import { farmGate, UUID_RE } from './gate.mjs';
import { repeat } from '../ops/lifecycle.mjs';

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'features');

// What a caller must be allowed to do. The three team roles are in iam/team.mjs.
const NEEDS = {
  view: ['farm.profile.read', 'farm:view'],                  // everyone in the account
  alerts: ['farm.alert.manage', 'alert:manage'],             // managers and owners
  setup: ['farm.zone.write', 'farm:onboard'],
  reports: ['farm.report.generate', 'report:generate'],
  owner: null,                                               // account owners
  operator: null,                                            // Report.Farm staff
};
const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE']);
const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const SLUG = '([a-z0-9][a-z0-9._-]{0,63})';

function allowed(req, res, needs) {
  if (needs === 'operator') { if (isOperator(req)) return true; forbid(res, 'operator_required'); return false; }
  if (needs === 'owner') {
    if (isOperator(req) || (req.user?.roles ?? []).includes('account:owner')) return true;
    forbid(res, 'account_owner_required'); return false;
  }
  return farmGate(req, res, ...NEEDS[needs]);
}

// '/farm/farms/:farmId/cards/:slug(slug)' → a pattern and the names of its parts.
function compile(path) {
  const names = [];
  const source = path.split('/').map((part) => {
    const m = /^:([a-zA-Z]+)(\(slug\))?$/.exec(part);
    if (!m) { if (!/^[a-z0-9._-]*$/.test(part)) throw new Error(`bad path part "${part}"`); return part.replace(/\./g, '\\.'); }
    names.push(m[1]);
    return m[2] ? SLUG : UUID;
  }).join('/');
  return { re: new RegExp(`^${source}$`, 'i'), names };
}

// `portability: true`: a person takes away their OWN data, whatever is switched on or in
// the plan (data portability is not something a plan sells). So it cannot become a way
// round a paid capability, such a route may only read, names no capability, and lives at
// /farm/<its feature>/mine or under it, with nothing in the address to choose (no :id):
// whose data it is comes only from the sign-in. `run` refuses it without a signed-in person.
// The handler must still read only that person's rows (row rule and its own filter).
const MINE = (name) => new RegExp(`^/farm/${name.replace(/[.]/g, '\\.')}/mine(/[a-z0-9._-]+)*$`);
function portable(name, r) {
  if (r.portability !== true) throw new Error(`route ${r.path}: portability must be true or left out`);
  if (r.method !== 'GET' || r.reading !== true) throw new Error(`route ${r.path}: a portability route only reads (GET, reading: true)`);
  if (r.capability) throw new Error(`route ${r.path}: a portability route names no capability`);
  if (r.needs === 'operator') throw new Error(`route ${r.path}: a portability route is for people in the account`);
  if (typeof r.path !== 'string' || !MINE(name).test(r.path)) throw new Error(`route ${r.path}: a portability route is /farm/${name}/mine or under it, with nothing to choose`);
}

// Exported for tests (tests/unit/features-loader.test.mjs).
export function check(name, f) {
  if (f?.name !== name) throw new Error(`its name must be "${name}"`);
  const routes = (f.routes ?? []).map((r) => {
    if (!METHODS.has(r.method)) throw new Error(`route method ${r.method}`);
    if (typeof r.path !== 'string' || !r.path.startsWith('/farm/')) throw new Error(`route ${r.path} must start with /farm/`);
    if (!Object.hasOwn(NEEDS, r.needs ?? '')) throw new Error(`route ${r.path} must say what it needs: ${Object.keys(NEEDS).join(', ')}`);
    if (r.portability) portable(name, r);
    // Only account owners and staff may use something no plan sells, and anyone their own data.
    if (!r.capability && !r.portability && r.needs !== 'owner' && r.needs !== 'operator') throw new Error(`route ${r.path} needs a capability`);
    if (typeof r.handler !== 'function') throw new Error(`route ${r.path} has no handler`);
    return { ...r, ...compile(r.path), capability: r.capability ?? null, reading: !!r.reading, portability: !!r.portability };
  });
  for (const [kind, r] of Object.entries(f.reports ?? {})) {
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(kind) || !r.capability || typeof r.build !== 'function' || !['farm', 'account'].includes(r.scope)) throw new Error(`report ${kind} is incomplete`);
  }
  for (const w of f.workers ?? []) if (!w.name || typeof w.run !== 'function' || !(w.everyMs >= 60_000)) throw new Error('a worker needs a name, run() and everyMs of a minute or more');
  for (const [type, h] of Object.entries(f.on ?? {})) if (typeof h !== 'function') throw new Error(`event ${type} has no handler`);
  return { ...f, routes };
}

let loading = null;
// Names of the features that failed to load, for the operator's readiness detail (ops/health.mjs).
export const leftOut = new Set();
// → the features that loaded. FARM_FEATURES_ONLY=a,b loads only those (tests of one
// feature should not depend on another that is half written).
export function load() {
  loading ??= (async () => {
    const only = process.env.FARM_FEATURES_ONLY?.split(',').map((s) => s.trim()).filter(Boolean) ?? null;
    const dirs = [];
    for (const e of await readdir(DIR, { withFileTypes: true }).catch(() => [])) if (e.isDirectory() && !e.name.startsWith('_')) dirs.push(join(DIR, e.name));
    // Features kept outside this folder (tests): a comma-separated list of folders.
    for (const d of (process.env.FARM_FEATURES_EXTRA ?? '').split(',').map((s) => s.trim()).filter(Boolean)) dirs.push(d);
    const out = [];
    for (const dir of dirs.sort()) {
      const name = dir.split(/[\\/]/).at(-1);
      if (only && !only.includes(name)) continue;
      try { out.push(check(name, (await import(pathToFileURL(join(dir, 'feature.mjs')).href)).default)); }
      catch (e) { leftOut.add(name); console.error(`[features] ${name} was left out:`, e?.message ?? e); }
    }
    const seen = new Map();
    for (const f of out) for (const kind of Object.keys(f.reports ?? {})) {
      if (seen.has(kind)) { console.error(`[features] report "${kind}" is in both ${seen.get(kind)} and ${f.name}; the second is ignored`); delete f.reports[kind]; } else seen.set(kind, f.name);
    }
    return out;
  })();
  return loading;
}

// → the route a feature has for this request, or null.
export async function find(method, path) {
  for (const f of await load()) for (const route of f.routes) {
    if (route.method !== method) continue;
    const m = route.re.exec(path);
    if (m) return { route, params: Object.fromEntries(route.names.map((n, i) => [n, m[i + 1].toLowerCase()])) };
  }
  return null;
}

export async function run(req, res, { route, params }) {
  if (route.capability && !(await requireCapability(req, res, route.capability, { farmId: params.farmId ?? null, reading: route.reading }))) return;
  if (!allowed(req, res, route.needs)) return;
  if (route.portability && !UUID_RE.test(String(req.user?.sub ?? ''))) { forbid(res, 'signed_in_person_required'); return; }
  await route.handler(req, res, params);
}

// capability → the alert categories it creates
export async function alertKinds() {
  const out = {};
  for (const f of await load()) for (const [cap, kinds] of Object.entries(f.alertKinds ?? {})) out[cap] = [...(out[cap] ?? []), ...kinds];
  return out;
}

export async function emailTemplate(key) {
  for (const f of await load()) if (Object.hasOwn(f.emails ?? {}, key)) return f.emails[key];
  return null;
}

// kind → { capability, scope, build }
export async function reportKinds() {
  const out = {};
  for (const f of await load()) Object.assign(out, f.reports ?? {});
  return out;
}

// → [{ subscriber, type, handler }] for the event dispatcher (platform/events.mjs)
export async function subscribers() {
  const out = [];
  for (const f of await load()) for (const [type, handler] of Object.entries(f.on ?? {})) out.push({ subscriber: `${f.name}:${type}`, type, handler });
  return out;
}

export async function startWorkers() {
  if (process.env.SCAN_WORKER !== '1') return;   // the same switch as the scans
  for (const f of await load()) for (const w of f.workers ?? []) {
    let busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      try { await w.run(); } catch (e) { console.warn(`[features] ${f.name}/${w.name} failed:`, e?.message ?? e); } finally { busy = false; }
    };
    repeat(`feature:${f.name}/${w.name}`, go, w.everyMs);
  }
}
