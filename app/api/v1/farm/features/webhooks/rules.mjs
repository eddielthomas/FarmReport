// =============================================================================
// webhooks/rules.mjs: every decision the webhooks feature makes. Nothing here
// touches the network or the database, so each rule is tested on its own
// (tests/unit/webhooks.test.mjs).
// -----------------------------------------------------------------------------
//   checkUrl            what an owner may type as an address
//   isOurHost           our own names, which are never an address
//   shortUrl, urlFacts  an address without its path, for staff, the audit log and email
//   isPublicAddress     which network addresses we will connect to
//   checkAddresses      what a name's lookup must give before we connect
//   testReceiver        the tests' stand-in receiver: development only
//   newSecret, headersFor, signature, verify      signing
//   seal, open, sealKey                            keeping the secret at rest
//   messageFor, testMessage                        what a message says
//   nextWait, shouldSwitchOff, outcome             retries and giving up
//
// The numbers in LIMITS and WAITS are starting points chosen here, not measured.
// docs/features/webhooks.md says where each came from.
// =============================================================================

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';

export const LIMITS = Object.freeze({
  endpoints: 5,        // addresses per account
  perMinute: 60,       // messages tried per account in any minute, tests included
  url: 500,            // characters in an address
  body: 16 * 1024,     // bytes in a message; ours are far smaller
  timeoutMs: 8000,     // one try, from connecting to the first line of the reply
  lookupMs: 3000,      // finding the name
  offAfter: 3,         // messages in a row given up on before an address is switched off
  expireHours: 48,     // a message still waiting after this is not sent
  keepDays: 30,        // how long the log is kept
  log: 100,            // newest messages shown for an address
  title: 200, summary: 500, name: 120,
});
// Seconds to wait after the 1st, 2nd … failed try. One more try than waits.
export const WAITS = Object.freeze([60, 300, 1800, 7200, 21600]);
export const TRIES = WAITS.length + 1;

export const EVENTS = Object.freeze(['alert.created.v1', 'alert.updated.v1', 'report.created.v1']);
export const TEST_EVENT = 'webhook.test.v1';

// --- the address an owner types -----------------------------------------------------
// A name with at least one dot whose last part starts with a letter. That leaves out
// single words such as "localhost" and every way of writing a number as a host.
const NAME = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

// → { url, host } with the address as it will be stored and sent to, or { error }.
export function checkUrl(input) {
  if (typeof input !== 'string') return { error: 'invalid_address' };
  const text = input.trim();
  // No spaces, control characters or backslashes: the parser would quietly repair them.
  if (!text || text.length > LIMITS.url || /[\s\\\u0000-\u001f\u007f]/.test(text)) return { error: 'invalid_address' };
  let u;
  try { u = new URL(text); } catch { return { error: 'invalid_address' }; }
  if (u.protocol !== 'https:') return { error: 'https_only' };
  if (!/^https:\/\//i.test(text) || u.hash) return { error: 'invalid_address' };
  if (u.username || u.password) return { error: 'no_sign_in_in_address' };
  if (u.port !== '') return { error: 'port_443_only' };          // the parser has already dropped ":443"
  const host = u.hostname;
  // The parser turns 2130706433, 0x7f.1 and 017700000001 into 127.0.0.1, so this sees them all.
  if (host.startsWith('[') || isIP(host)) return { error: 'name_not_number' };
  if (!NAME.test(host)) return { error: 'invalid_address' };
  if (u.href.length > LIMITS.url) return { error: 'invalid_address' };
  return { url: u.href, host };
}

// --- our own names ------------------------------------------------------------------------
// An owner must not make the product post to itself or to its own other services: those
// are public names with valid certificates, so the address checks alone would let them
// through. Refused: report.farm, the hosts of APP_ORIGIN and PUBLIC_BASE_URL, the names
// in WEBHOOKS_DENY_HOSTS (comma separated), and every name under any of them.
export function ourHosts(env = process.env) {
  const hosts = new Set(['report.farm']);
  for (const v of [env?.APP_ORIGIN, env?.PUBLIC_BASE_URL]) {
    try { if (v) hosts.add(new URL(String(v)).hostname.toLowerCase()); } catch { /* not an address */ }
  }
  for (const h of String(env?.WEBHOOKS_DENY_HOSTS ?? '').split(',')) {
    const name = h.trim().toLowerCase().replace(/\.$/, '');
    if (name) hosts.add(name);
  }
  hosts.delete('');
  return [...hosts];
}
export function isOurHost(host, env = process.env) {
  if (typeof host !== 'string') return false;
  const h = host.toLowerCase().replace(/\.$/, '');
  return ourHosts(env).some((o) => h === o || h.endsWith(`.${o}`));
}

// Many addresses carry the customer's own token in their path or query (chat and
// automation services do this). Outside the owner's own page only this short form is
// shown or kept: "https://hooks.example.com/…".
export function shortUrl(url) {
  try {
    const u = new URL(String(url));
    return `${u.protocol}//${u.host}${u.pathname === '/' && !u.search ? '/' : '/…'}`;
  } catch { return null; }
}
// For the audit log: the short form and a hash, so two records can be matched without
// keeping the address itself.
export const urlFacts = (url) => ({ address: shortUrl(url), address_sha256: createHash('sha256').update(String(url)).digest('hex') });

// --- which network addresses we connect to --------------------------------------------
// IPv4: everything that is not on the public internet (IANA special-purpose registry).
const V4_NOT_PUBLIC = [
  ['0.0.0.0', 8],        // "this network"
  ['10.0.0.0', 8],       // private
  ['100.64.0.0', 10],    // carrier-grade NAT; also Alibaba's metadata service
  ['127.0.0.0', 8],      // loopback
  ['169.254.0.0', 16],   // link-local; the cloud metadata services of AWS, Azure and Google
  ['172.16.0.0', 12],    // private
  ['192.0.0.0', 24],     // protocol assignments; also Oracle's metadata service
  ['192.0.2.0', 24],     // documentation
  ['192.88.99.0', 24],   // old 6to4 relays
  ['192.168.0.0', 16],   // private
  ['198.18.0.0', 15],    // benchmarking
  ['198.51.100.0', 24],  // documentation
  ['203.0.113.0', 24],   // documentation
  ['224.0.0.0', 4],      // multicast
  ['240.0.0.0', 4],      // reserved, and broadcast
];
// IPv6 the other way round: only global unicast (2000::/3) is public, and inside it
// these are not. Everything else is refused without being listed: loopback (::1),
// unique local (fc00::/7, where AWS and Google keep their IPv6 metadata services),
// link-local (fe80::/10), multicast, and every form that carries an IPv4 address
// inside it (::ffff:a.b.c.d, 64:ff9b::/96).
const V6_NOT_PUBLIC = [
  ['2001::', 23],        // protocol assignments, Teredo among them
  ['2001:db8::', 32],    // documentation
  ['2002::', 16],        // 6to4: carries an IPv4 address inside it
  ['3fff::', 20],        // documentation
];
const v4Refused = new BlockList();
for (const [net, bits] of V4_NOT_PUBLIC) v4Refused.addSubnet(net, bits, 'ipv4');
const v6Global = new BlockList();
v6Global.addSubnet('2000::', 3, 'ipv6');
const v6Refused = new BlockList();
for (const [net, bits] of V6_NOT_PUBLIC) v6Refused.addSubnet(net, bits, 'ipv6');

// Anything that is not plainly a public address is not one.
export function isPublicAddress(address) {
  if (typeof address !== 'string' || address.includes('%')) return false;
  try {
    const kind = isIP(address);
    if (kind === 4) return !v4Refused.check(address, 'ipv4');
    if (kind === 6) return v6Global.check(address, 'ipv6') && !v6Refused.check(address, 'ipv6');
  } catch { /* not an address we understand */ }
  return false;
}

// What a lookup gave: [{ address, family }]. Every answer must be public, because one
// private answer among public ones is how a name is used to reach inside a network.
// → { addresses } to connect to, or { error }.
export function checkAddresses(found) {
  const list = (Array.isArray(found) ? found : []).filter((a) => typeof a?.address === 'string');
  if (!list.length) return { error: 'name_not_found' };
  if (!list.every((a) => isPublicAddress(a.address))) return { error: 'address_refused' };
  return { addresses: list.slice(0, 8).map((a) => ({ address: a.address, family: isIP(a.address) })) };
}

// --- the tests' stand-in receiver -------------------------------------------------------
// Tests cannot use the network, so in development WEBHOOKS_TEST_RECEIVER=127.0.0.1:<port>
// sends names ending in ".test" (a top-level name that never exists on the internet) to
// a stand-in on this machine over plain http. Outside development the setting does
// nothing at all, and it can never name another machine.
export function testReceiver(env = process.env) {
  if (env?.NODE_ENV !== 'development') return null;
  const m = /^127\.0\.0\.1:(\d{4,5})$/.exec(String(env.WEBHOOKS_TEST_RECEIVER ?? ''));
  const port = m ? Number(m[1]) : 0;
  return port >= 1024 && port <= 65535 ? { address: '127.0.0.1', family: 4, port } : null;
}
// → where a checked name goes instead of the internet, or null: look it up, use TLS on 443.
export function standIn(host, env = process.env) {
  const receiver = testReceiver(env);
  return receiver && typeof host === 'string' && host.endsWith('.test') ? receiver : null;
}

// --- signing ----------------------------------------------------------------------------
export const newSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

// HMAC-SHA256 over "<timestamp>.<body>", keyed with the whole secret as text, in hex.
export const signature = (secret, timestamp, body) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

// The headers of one try. The timestamp is the moment of this try, so a retry is as
// fresh to the receiver as a first try.
export function headersFor({ secret, id, type, body, now = Date.now() }) {
  const timestamp = Math.floor(now / 1000);
  return {
    'content-type': 'application/json',
    'user-agent': 'ReportFarm-Webhooks/1',
    'x-reportfarm-event': type,
    'x-reportfarm-delivery': id,
    'x-reportfarm-timestamp': String(timestamp),
    'x-reportfarm-signature': `v1=${signature(secret, timestamp, body)}`,
  };
}

// What a receiver should do with those headers. The tests use it, and the customer
// notes (docs/features/webhooks.md) describe exactly this.
export function verify({ secret, timestamp, signature: given, body, now = Date.now(), toleranceSec = 300 }) {
  const t = Number(timestamp);
  if (!secret || !Number.isInteger(t) || Math.abs(Math.floor(now / 1000) - t) > toleranceSec) return false;
  const want = Buffer.from(`v1=${signature(secret, t, body)}`);
  const got = Buffer.from(String(given ?? ''));
  return got.length === want.length && timingSafeEqual(got, want);
}

// --- keeping the secret ---------------------------------------------------------------
// We need the secret in the clear to sign, so it cannot be stored as a hash. It is stored
// encrypted (AES-256-GCM) under a key that is not in the database.
// → the key, or null when none is set outside development: then no address can be added.
export function sealKey(env = process.env) {
  const given = String(env?.WEBHOOKS_SECRET_KEY ?? '');
  if (given.length >= 32) return createHash('sha256').update(given).digest();
  return env?.NODE_ENV === 'development' ? createHash('sha256').update('report-farm webhooks, development only').digest() : null;
}
const b64 = (buf) => buf.toString('base64url');
export function seal(secret, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const text = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return `v1.${b64(iv)}.${b64(cipher.getAuthTag())}.${b64(text)}`;
}
// → the secret, or null when it cannot be read (another key, or a changed row).
export function open(sealed, key) {
  try {
    const [version, iv, tag, text] = String(sealed).split('.');
    if (version !== 'v1' || !key) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(text, 'base64url')), decipher.final()]).toString('utf8') || null;
  } catch { return null; }
}

// --- what a message says ----------------------------------------------------------------
const clip = (s, n) => (typeof s === 'string' && s.trim() ? (s.length > n ? `${s.slice(0, n - 1)}…` : s) : null);
const iso = (d) => { if (d === null || d === undefined) return null; const t = new Date(d); return Number.isNaN(t.getTime()) ? null : t.toISOString(); };
const text = (v) => clip(v, 60);

// event: { type, created_at, payload } as the platform recorded it (348_events.sql).
// row: the customer's own alert or report as it is stored now, with farm and zone names.
// The state of an alert comes from the event, so a message says what happened then even
// when it is sent later. People's names and notes are never included.
// → the JSON text, or null when the row is gone or the type is not one we send.
export function messageFor(event, row, id) {
  if (!row || !EVENTS.includes(event?.type)) return null;
  const p = event.payload ?? {};
  let data;
  if (event.type === 'report.created.v1') {
    data = {
      report_id: row.id, farm_id: row.farm_id ?? null, farm: clip(row.farm, LIMITS.name),
      kind: text(p.kind), made: text(p.trigger), title: clip(row.title, LIMITS.title),
      period_start: iso(row.period_start), period_end: iso(row.period_end),
    };
  } else {
    data = {
      alert_id: row.id, farm_id: row.farm_id ?? null, farm: clip(row.farm, LIMITS.name),
      zone_id: row.zone_id ?? null, zone: clip(row.zone, LIMITS.name),
      category: text(p.category ?? row.category), severity: text(p.severity ?? row.severity), status: text(p.status ?? row.status),
      title: clip(row.title, LIMITS.title), summary: clip(row.summary, LIMITS.summary), raised_at: iso(row.created_at),
    };
    if (event.type === 'alert.updated.v1') { data.previous_status = text(p.was); data.close_reason = text(p.close_reason); }
  }
  return JSON.stringify({ id, type: event.type, created_at: iso(event.created_at), data });
}

export const testMessage = (id, now = new Date()) => JSON.stringify({
  id, type: TEST_EVENT, created_at: iso(now),
  data: { message: 'This is a test message from Report.Farm. Nothing happened on your farms.' },
});

// --- retries ----------------------------------------------------------------------------
// → seconds to wait after the nth failed try, or null: that was the last one.
export const nextWait = (tries) => (Number.isInteger(tries) && tries >= 1 && tries <= WAITS.length ? WAITS[tries - 1] : null);

// `givenUp` counts messages in a row that used every try with no delivery in between.
export const shouldSwitchOff = (givenUp) => Number.isInteger(givenUp) && givenUp >= LIMITS.offAfter;

// What a reply means. Only 2xx is a delivery; a redirect is never followed.
export function outcome(status) {
  if (Number.isInteger(status) && status >= 200 && status < 300) return { ok: true, status, error: null };
  if (Number.isInteger(status) && status >= 300 && status < 400) return { ok: false, status, error: 'redirect' };
  return { ok: false, status: Number.isInteger(status) ? status : null, error: Number.isInteger(status) ? `http_${status}` : 'connection_failed' };
}
