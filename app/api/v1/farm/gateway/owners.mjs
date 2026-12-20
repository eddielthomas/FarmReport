// =============================================================================
// farm/gateway/owners.mjs — whose AOI or job id it is.
//
// The gateway does not scope twins, jobs or job events by customer, so the relay
// records, after the gateway says yes, which customer registered an AOI or started a
// job, and refuses (404) any other customer who names that id. See docs/core/relay.md.
//
// Two places hold the record:
//   * farm.gateway_ref (proposed migration: gateway/gateway_ref.sql), when it exists;
//   * this process's memory, always, for 24 hours (so the relay is safe, and works,
//     before that table exists; the memory is lost on restart).
// Both answer "no" for an id nobody recorded: the relay fails closed.
// Each database call is its own short transaction, never open across a gateway call.
// =============================================================================

import { withTenantConn } from '../../db/pool.mjs';
import { scopeOf } from '../supplier-scope.mjs';
import { validId } from './rules.mjs';

export const MEMORY = { ttlMs: 24 * 60 * 60 * 1000, max: 20_000 };
const mem = new Map(); // key → { supplier, at }   (insertion order = age)
const keyOf = (tenant, kind, ref) => `${tenant}\u0000${kind}\u0000${ref}`;
const KINDS = new Set(['aoi', 'job']);

let warnedMissing = false;
function tableMissing() {
  if (warnedMissing) return;
  warnedMissing = true;
  console.warn('[farm/gw] farm.gateway_ref does not exist yet: AOI and job owners are kept in memory only (lost on restart)');
}

function memRemember(key, supplier, now) {
  mem.delete(key);
  mem.set(key, { supplier, at: now });
  for (const [k, v] of mem) { // oldest first: drop the expired, and the oldest when full
    if (mem.size <= MEMORY.max && now - v.at <= MEMORY.ttlMs) break;
    mem.delete(k);
  }
}

// A person limited to one supplier sees only what someone limited to that same
// supplier started; everyone else in the account sees all of the account's.
const visible = (supplier, scope) => !scope || supplier === scope;

// Record that the asking customer owns this AOI or job id. Never throws.
export async function remember(req, kind, ref) {
  if (!KINDS.has(kind) || !validId(ref)) return false;
  const tenant = String(req.tenant.id);
  const supplier = scopeOf(req);
  memRemember(keyOf(tenant, kind, ref), supplier, Date.now());
  try {
    await withTenantConn(req, (c) => c.query(
      `INSERT INTO farm.gateway_ref (tenant_id, kind, ref, supplier_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, kind, ref) DO NOTHING`,
      [tenant, kind, ref, supplier],
    ));
  } catch (err) {
    if (err?.code === '42P01') tableMissing();
    else console.warn(`[farm/gw] could not record a ${kind} owner (${err?.code ?? err?.name ?? 'error'}); kept in memory`);
  }
  return true;
}

// Does the asking customer (and, if limited, their supplier) own this id?
export async function owns(req, kind, ref) {
  if (!KINDS.has(kind) || !validId(ref)) return false;
  const tenant = String(req.tenant.id);
  const scope = scopeOf(req);
  const hit = mem.get(keyOf(tenant, kind, ref));
  if (hit && Date.now() - hit.at <= MEMORY.ttlMs && visible(hit.supplier, scope)) return true;
  try {
    const { rows } = await withTenantConn(req, (c) => c.query(
      `SELECT 1 FROM farm.gateway_ref
        WHERE tenant_id = $1 AND kind = $2 AND ref = $3 AND ($4::uuid IS NULL OR supplier_id = $4::uuid)
        LIMIT 1`,
      [tenant, kind, ref, scope],
    ));
    return rows.length > 0;
  } catch (err) {
    if (err?.code === '42P01') { tableMissing(); return false; }
    throw err;
  }
}
