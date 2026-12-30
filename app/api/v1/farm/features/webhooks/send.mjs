// =============================================================================
// webhooks/send.mjs: the one place that connects to an address a customer typed.
// -----------------------------------------------------------------------------
// The address is checked again at every try, not only when it was saved:
//
//   1. checkUrl        https, port 443, a name (rules.mjs), and not one of our own
//   2. resolveName     look the name up once; every answer must be a public address
//   3. post            connect to the answers that were checked, and to nothing else.
//                      The connection is never allowed to look the name up again, so
//                      a name that changes after the check cannot move the connection.
//
// A redirect is a failure and is never followed. Only the first line of the reply is
// read: the body is dropped unread. One deadline covers the whole try.
//
// In development only, names ending in ".test" go to the tests' stand-in on this
// machine instead (rules.mjs, testReceiver). `lookup` and `env` are for tests.
// =============================================================================

import http from 'node:http';
import https from 'node:https';
import { lookup as dnsLookup } from 'node:dns/promises';
import { LIMITS, checkAddresses, checkUrl, isOurHost, outcome, standIn } from './rules.mjs';

const fail = (error) => ({ ok: false, status: null, error });

// A lookup that only ever gives the addresses that were checked.
export const pinned = (addresses) => (_host, options, done) => {
  const cb = typeof options === 'function' ? options : done;
  if (options?.all) return cb(null, addresses.map(({ address, family }) => ({ address, family })));
  const one = addresses.find((a) => a.family === 4) ?? addresses[0];
  return cb(null, one.address, one.family);
};

const transportError = (e) => (/CERT|TLS|SSL|SELF_SIGNED|ALTNAME|ISSUER|LEAF_SIGNATURE/i.test(String(e?.code ?? '')) ? 'certificate' : 'connection_failed');

// One POST to addresses that are already checked. → { ok, status, error }; never throws.
// `ca` is for the tests' own certificate. deliver() below never passes it.
export function post({ secure, host, port, path, addresses, headers, body, timeoutMs = LIMITS.timeoutMs, ca }) {
  return new Promise((resolve) => {
    let req; let timer; let over = false;
    const finish = (result) => {
      if (over) return;
      over = true; clearTimeout(timer); resolve(result);
      req?.destroy();
    };
    timer = setTimeout(() => finish(fail('timeout')), timeoutMs);
    try {
      req = (secure ? https : http).request({
        host, port, path, method: 'POST',
        agent: false,                       // a connection of its own, never one kept from before
        lookup: pinned(addresses),
        headers: { ...headers, 'content-length': Buffer.byteLength(body), connection: 'close' },
        ...(secure ? { servername: host, rejectUnauthorized: true, minVersion: 'TLSv1.2', ca } : {}),
      });
      // The status is all we take. The reply's body is never read.
      req.on('response', (res) => { res.on('error', () => {}); finish(outcome(res.statusCode)); res.destroy(); });
      req.on('error', (e) => finish(fail(transportError(e))));
      req.end(body);
    } catch { finish(fail('connection_failed')); }
  });
}

// Looks a name up once, with a deadline. → { addresses } that may be connected to, or { error }.
export async function resolveName(host, lookup = dnsLookup) {
  let timer;
  try {
    const found = await Promise.race([
      lookup(host, { all: true, verbatim: true }),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('lookup timed out')), LIMITS.lookupMs); }),
    ]);
    return checkAddresses(found);
  } catch { return { error: 'name_not_found' }; } finally { clearTimeout(timer); }
}

// Before an address is saved: is it one we would send to right now?
// → { url, host } or { error }.
export async function checkTarget(input, { lookup = dnsLookup, env = process.env } = {}) {
  const checked = checkUrl(input);
  if (checked.error) return checked;
  if (isOurHost(checked.host, env)) return { error: 'our_own_address' };
  if (standIn(checked.host, env)) return checked;
  const found = await resolveName(checked.host, lookup);
  return found.error ? { error: found.error } : checked;
}

// Sends one message. → { ok, status, error }; never throws.
export async function deliver(url, { headers, body, timeoutMs = LIMITS.timeoutMs, lookup = dnsLookup, env = process.env } = {}) {
  try {
    const checked = checkUrl(url);
    if (checked.error) return fail(checked.error);
    if (isOurHost(checked.host, env)) return fail('our_own_address');
    if (typeof body !== 'string' || Buffer.byteLength(body) > LIMITS.body) return fail('message_too_large');
    const u = new URL(checked.url);
    const path = `${u.pathname}${u.search}`;
    const receiver = standIn(checked.host, env);
    if (receiver) return await post({ secure: false, host: checked.host, port: receiver.port, path, addresses: [receiver], headers, body, timeoutMs });
    const found = await resolveName(checked.host, lookup);
    if (found.error) return fail(found.error);
    return await post({ secure: true, host: checked.host, port: 443, path, addresses: found.addresses, headers, body, timeoutMs });
  } catch { return fail('connection_failed'); }
}
