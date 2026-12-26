// Rules that keep this repository's scripts pointed at Report.Farm and nothing else.
// The app was cloned from another product, and its scripts used to fall back to that
// product's vertical, database and production host. Each rule here refuses instead.
// Notes: docs/core/scripts-safety.md.
import { dbConfig } from '../../api/v1/db/config.mjs';

export const FARM_VERTICAL = 'farm';

// The solution pack the build may generate. Unset means farm; anything else is refused,
// so a build can never write another product's role pack into this app.
export function farmVertical(env = process.env) {
  const asked = env.RWR_VERTICAL || env.OPERATIONSOS_VERTICAL || '';
  if (asked && asked !== FARM_VERTICAL) {
    throw new Error(`refusing: the active vertical is "${asked}". This repository builds Report.Farm only: set RWR_VERTICAL=farm or leave it unset.`);
  }
  return FARM_VERTICAL;
}

// Database settings for a script. There are no defaults (dbConfig throws when one is
// missing), and three rules:
//   - the database is a Report.Farm one: "farm", "farm_test" or "farm_<x>_test";
//   - the port is never 5434, the other product's database on this machine;
//   - the host is this machine, unless FARM_SCRIPT_ALLOW_REMOTE_DB=1 says otherwise
//     (for example a deliberate run on the production server's own database).
const FARM_DATABASE = /^farm(?:_(?:[a-z0-9_]+_)?test)?$/;
const OTHER_PRODUCT_DB_PORT = 5434;
const LOOPBACK_DB_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
export function farmDbConfig(env = process.env) {
  const cfg = dbConfig(env);
  if (!FARM_DATABASE.test(cfg.database)) {
    throw new Error(`refusing: database "${cfg.database}" is not a Report.Farm database (expected "farm", "farm_test" or "farm_<name>_test"). Check PGDATABASE.`);
  }
  if (cfg.port === OTHER_PRODUCT_DB_PORT) {
    throw new Error(`refusing: port ${OTHER_PRODUCT_DB_PORT} is the other product's database on this machine. Check PGPORT.`);
  }
  if (!LOOPBACK_DB_HOSTS.has(String(cfg.host).toLowerCase()) && env.FARM_SCRIPT_ALLOW_REMOTE_DB !== '1') {
    throw new Error(`refusing: database host "${cfg.host}" is not this machine. Set FARM_SCRIPT_ALLOW_REMOTE_DB=1 to run against it on purpose.`);
  }
  return cfg;
}

// An address a script may send requests to: this machine only.
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export function localUrl(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new Error(`refusing: "${raw}" is not an address.`); }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !LOOPBACK.has(u.hostname)) {
    throw new Error(`refusing: ${u.protocol}//${u.host} is not on this machine. These scripts run against a local server only.`);
  }
  return String(raw);
}

// The other product's local servers use the same ports as Report.Farm's (API 5180,
// Vite 5275), so "on this machine" is not enough for a script that writes. Ask the
// server which product it is: GET <api>/api/v1/vertical must answer id "farm".
// `apiV1` is the address ending in /api/v1 (directly, or through the Vite proxy).
export async function assertFarmServer(apiV1, { timeoutMs = 5000, fetchImpl = fetch } = {}) {
  const base = localUrl(apiV1).replace(/\/+$/, '');
  const where = `${base}/vertical`;
  let body;
  try {
    const r = await fetchImpl(where, { signal: AbortSignal.timeout(timeoutMs) });
    body = await r.json().catch(() => null);
    if (!r.ok && !body) throw new Error(`HTTP ${r.status}`);
  } catch (err) {
    throw new Error(`refusing: could not confirm that ${base} is Report.Farm (${err?.message ?? err}). Start the Report.Farm API with RWR_VERTICAL=farm.`);
  }
  const id = body?.data?.id;
  if (id !== FARM_VERTICAL) {
    throw new Error(`refusing: the server at ${base} answers as "${id ?? 'unknown'}", not Report.Farm. Another product may be using this port, or the API was started without RWR_VERTICAL=farm.`);
  }
  return true;
}

// Runs a check and turns a refusal into a one-line message and exit code 2, instead
// of a stack trace. Works for plain and async checks.
export function orExit(name, check) {
  const fail = (err) => {
    console.error(`[${name}] ${err?.message ?? err}`);
    process.exit(2);
  };
  try {
    const out = check();
    return out && typeof out.then === 'function' ? out.catch(fail) : out;
  } catch (err) {
    return fail(err);
  }
}
