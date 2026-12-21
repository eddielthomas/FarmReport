// =============================================================================
// Backups: the rules that decide something. Pure functions, no disk, no network.
// -----------------------------------------------------------------------------
// Used by scripts/ops/backup.mjs and scripts/ops/restore-check.mjs.
// Tested by tests/unit/backups.test.mjs. Notes: docs/core/backups.md.
// =============================================================================

import { createHash } from 'node:crypto';
import { farmDbConfig } from '../lib/safety.mjs';

// How long dumps are kept when BACKUP_KEEP_DAYS is not set. A cautious starting point,
// not an owner decision: see "Retention and the 30-day erase promise" in docs/core/backups.md.
export const DEFAULT_KEEP_DAYS = 35;

const DAY = 86_400_000;
const HOUR = 3_600_000;
// How far ahead of this machine's clock a dump may be dated and still count (clock drift).
export const CLOCK_SKEW_HOURS = 1;
// The databases these scripts know. Pruning covers every one of them that has dumps,
// whether or not it is set up today, so removing a setting never freezes old copies.
export const KNOWN_LABELS = ['farm', 'keycloak'];
const LABEL = /^[a-z][a-z0-9]{0,30}$/;          // farm, keycloak
const DBNAME = /^[a-z_][a-z0-9_]{0,62}$/;        // a plain Postgres identifier
const STAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;
const DUMP = /^([a-z][a-z0-9]{0,30})-(\d{8}T\d{6}Z)\.dump$/;

// 2026-12-20T03:15:00.123Z -> 20261220T031500Z
export function stampOf(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function dumpName(label, date) {
  if (!LABEL.test(label)) throw new Error(`bad backup label: ${label}`);
  return `${label}-${stampOf(date)}.dump`;
}

// "farm-20261220T031500Z.dump" -> { label, at, name }; anything else -> null.
export function parseDumpName(name) {
  const m = DUMP.exec(String(name));
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = STAMP.exec(m[2]).map(Number);
  const at = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (stampOf(at) !== m[2]) return null;        // 20261340T... is not a date
  return { label: m[1], at, name };
}

// One database's dumps among names, newest first. A name dated in the future (beyond the
// clock-drift allowance) is left out: it cannot be a dump this machine made, and must not
// count as "the newest" and so shield itself or stale data.
function datedDumps(names, label, now) {
  const limit = now.getTime() + CLOCK_SKEW_HOURS * HOUR;
  return names.map(parseDumpName).filter((p) => p && p.label === label && p.at.getTime() <= limit)
    .sort((a, b) => b.at - a.at);
}

// Which of `names` to delete for one database. A dump older than keepDays goes, except
// the newest dump of that database, which is always kept: if dumps stop working, the
// last good one is never pruned away (so while dumps fail, that one copy outlives
// keepDays). Names that are not this database's dumps, or are dated in the future, are
// never returned.
export function toPrune(names, label, now, keepDays) {
  const cutoff = now.getTime() - keepDays * DAY;
  return datedDumps(names, label, now).slice(1).filter((p) => p.at.getTime() < cutoff).map((p) => p.name);
}

// The labels that have dumps among names (local file names), known ones only.
export const labelsIn = (names) => KNOWN_LABELS.filter((l) => names.some((n) => parseDumpName(n)?.label === l));

export function parseKeepDays(v) {
  if (v === undefined || v === '') return DEFAULT_KEEP_DAYS;
  if (!/^\d{1,4}$/.test(String(v)) || Number(v) < 1 || Number(v) > 3650) {
    throw new Error('BACKUP_KEEP_DAYS must be a whole number of days from 1 to 3650');
  }
  return Number(v);
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SSLMODES = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full']);

// postgres://user:pass@host:5432/dbname[?sslmode=…&sslrootcert=…] -> connection settings.
// The password never goes on a command line: the scripts hand it to pg_dump through
// PGPASSWORD. sslmode and sslrootcert are kept (libpq meanings) and given to both the
// Postgres tools and the node client; any other query parameter is refused rather than
// silently dropped.
export function parseDbUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('the database address is not a valid URL'); }
  if (!['postgres:', 'postgresql:'].includes(u.protocol)) throw new Error('the database address must start with postgres://');
  const database = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (!DBNAME.test(database)) throw new Error('the database address must name one database (letters, digits and _)');
  if (!u.username) throw new Error('the database address must include a user');
  const extra = [...u.searchParams.keys()].filter((k) => k !== 'sslmode' && k !== 'sslrootcert');
  if (extra.length) throw new Error(`the database address has settings these scripts do not use: ${extra.join(', ')}`);
  const sslmode = u.searchParams.get('sslmode') || undefined;
  if (sslmode !== undefined && !SSLMODES.has(sslmode)) throw new Error(`sslmode must be one of ${[...SSLMODES].join(', ')}`);
  const out = {
    host: u.hostname || 'localhost',
    port: Number(u.port || 5432),
    user: decodeURIComponent(u.username),
    password: u.password ? decodeURIComponent(u.password) : undefined,
    database,
  };
  if (sslmode) out.sslmode = sslmode;
  if (u.searchParams.get('sslrootcert')) out.sslrootcert = u.searchParams.get('sslrootcert');
  return out;
}

const isLoopback = (h) => LOOPBACK.has(h) || /^127\./.test(h);

// node-pg's `ssl` option for a libpq sslmode, with the CA file's contents when one is set.
// undefined means "not set here": node-pg then follows PGSSLMODE like the tools do.
export function sslFor(sslmode, ca) {
  if (!sslmode) return undefined;
  if (sslmode === 'disable' || sslmode === 'allow') return false;
  if (sslmode === 'prefer' || sslmode === 'require') return ca ? { ca, checkServerIdentity: () => undefined } : { rejectUnauthorized: false };
  if (sslmode === 'verify-ca') return { ...(ca ? { ca } : {}), checkServerIdentity: () => undefined };
  return ca ? { ca } : {};   // verify-full: the CA and the host name are checked
}

// 64 hex characters, or base64 of 32 bytes.
export function parseKey(v) {
  const s = String(v ?? '').trim();
  const buf = /^[0-9a-f]{64}$/i.test(s) ? Buffer.from(s, 'hex') : Buffer.from(s, 'base64');
  if (buf.length !== 32 || (!/^[0-9a-f]{64}$/i.test(s) && buf.toString('base64') !== s)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be 32 random bytes, as 64 hex characters or base64');
  }
  return buf;
}


// The off-box target, or null when none is set. Half a setting is an error, not "off":
// a typo must not quietly stop copies leaving the machine.
export function offboxFrom(env) {
  const names = ['BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY', 'BACKUP_S3_SECRET_KEY', 'BACKUP_ENCRYPTION_KEY'];
  const set = names.filter((k) => env[k]);
  if (!set.length) return null;
  const missing = names.filter((k) => !env[k]);
  if (missing.length) throw new Error(`off-box copy is half set up; also set ${missing.join(', ')}`);
  let u;
  try { u = new URL(env.BACKUP_S3_ENDPOINT); } catch { throw new Error('BACKUP_S3_ENDPOINT must be an address like https://s3.example.com'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopback(u.hostname))) {
    throw new Error('BACKUP_S3_ENDPOINT must use https (plain http only to this machine, for tests)');
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.BACKUP_S3_BUCKET)) throw new Error('BACKUP_S3_BUCKET is not a valid bucket name');
  return {
    endPoint: u.hostname,
    port: u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80),
    useSSL: u.protocol === 'https:',
    bucket: env.BACKUP_S3_BUCKET,
    accessKey: env.BACKUP_S3_ACCESS_KEY,
    secretKey: env.BACKUP_S3_SECRET_KEY,
    region: env.BACKUP_S3_REGION || 'us-east-1',
    key: parseKey(env.BACKUP_ENCRYPTION_KEY),
  };
}

// PGSSLMODE (and PGSSLROOTCERT) from the environment mean here what they mean to the API
// (api/v1/db/config.mjs): require checks the certificate and the host name. libpq's
// require checks nothing, so the tools and the restore check are given verify-full: the
// same setting must not leave the API checked and full-database dumps unchecked. With
// verify-full libpq needs a CA: PGSSLROOTCERT=<file>, or =system (libpq 16 or later) for a
// certificate from a public authority; without one the tools stop rather than go
// unchecked. Unset: nothing is added (libpq's defaults, as before).
export function envTls(env) {
  const mode = env.PGSSLMODE;
  if (!mode) return {};
  return { sslmode: mode === 'require' ? 'verify-full' : mode, ...(env.PGSSLROOTCERT ? { sslrootcert: env.PGSSLROOTCERT } : {}) };
}

// Everything the scripts read from the environment.
// -> { dir, keepDays, pgBin, targets: [{ label, conn }], offbox, warnings: [], notices: [] }
// Throws when a setting is wrong. Missing Keycloak or off-box settings are warnings: the
// farm dump is still made, and the run ends with exit code 3 so a scheduler notices.
// Notices are logged only: they do not make the run incomplete.
export function settingsFrom(env) {
  if (!env.BACKUP_DIR) throw new Error('BACKUP_DIR is not set: the folder where dumps are kept');
  const missing = ['PGPORT', 'PGUSER', 'PGDATABASE'].filter((k) => !env[k]);
  if (missing.length) throw new Error(`farm database settings missing: ${missing.join(', ')}`);
  if (!DBNAME.test(env.PGDATABASE)) throw new Error('PGDATABASE must be a plain database name');
  // The same check as every other script (scripts/lib/safety.mjs): a Report.Farm database,
  // never port 5434 (the other product's), and this machine unless
  // FARM_SCRIPT_ALLOW_REMOTE_DB=1 (as on the production server, where it is "postgres").
  // PGSSLMODE is checked too (prefer, allow and typos refused, as by the API); the CA file
  // is read by the tools themselves, so it is left out of this check.
  try {
    farmDbConfig({ ...env, PGSSLROOTCERT: undefined });
  } catch (e) {
    if (/is not this machine/.test(e.message)) {
      e.message += ' On the production server put FARM_SCRIPT_ALLOW_REMOTE_DB=1 in the backup settings file (docs/core/join-data.md).';
    }
    throw e;
  }
  const warnings = [];
  const tls = envTls(env);
  const targets = [{
    label: 'farm',
    conn: { host: env.PGHOST || 'localhost', port: Number(env.PGPORT), user: env.PGUSER, password: env.PGPASSWORD, database: env.PGDATABASE, ...tls },
  }];
  const notices = [];
  if (env.BACKUP_KEYCLOAK_DATABASE_URL) {
    const parsed = parseDbUrl(env.BACKUP_KEYCLOAK_DATABASE_URL);
    // Its own ?sslmode= keeps libpq's meaning; without one it follows PGSSLMODE as above.
    const conn = parsed.sslmode ? parsed : { ...parsed, ...tls, ...(parsed.sslrootcert ? { sslrootcert: parsed.sslrootcert } : {}) };
    if (!conn.sslmode && !env.PGSSLMODE && !isLoopback(conn.host)) {
      notices.push(`the Keycloak database at ${conn.host} is reached without TLS: add ?sslmode=verify-full (or require) to BACKUP_KEYCLOAK_DATABASE_URL unless it is on a private network`);
    }
    targets.push({ label: 'keycloak', conn });
  } else warnings.push('BACKUP_KEYCLOAK_DATABASE_URL is not set: the sign-in database was not backed up');
  const offbox = offboxFrom(env);
  if (!offbox) warnings.push('BACKUP_S3_* is not set: no copy left this machine');
  return { dir: env.BACKUP_DIR, keepDays: parseKeepDays(env.BACKUP_KEEP_DAYS), pgBin: env.BACKUP_PG_BIN || '', targets, offbox, warnings, notices };
}

// The throwaway database a restore check loads into. It always contains "_restore_",
// so the check can only ever drop a database it made.
export function scratchName(source, now) {
  const name = `${source}_restore_${stampOf(now).toLowerCase()}`;
  if (!DBNAME.test(source) || !isScratchName(name) || name === source) throw new Error(`cannot make a scratch name from "${source}"`);
  return name;
}

export const isScratchName = (name) => DBNAME.test(name) && /_restore_\d{8}t\d{6}z$/.test(name);

// A throwaway database made by a restore check of `source` (and nothing else): used to
// clear what a killed run left behind.
export const isScratchOf = (name, source) => isScratchName(name)
  && name.startsWith(`${source}_restore_`) && /^\d{8}t\d{6}z$/.test(name.slice(source.length + 9));

// Extensions a custom-format dump creates, from `pg_restore --list` output.
export const extensionsIn = (list) => [...String(list).matchAll(/^\d+; \d+ \d+ EXTENSION - (\S+)/gm)].map((m) => m[1]).sort();

// Rows per table, as recorded at dump time, against what the restored copy holds.
// Both come from the same moment (the dump's own snapshot), so they must match exactly.
export function compareCounts(expected, actual) {
  const lines = [];
  for (const t of Object.keys(expected).sort()) {
    if (!Object.hasOwn(actual, t)) lines.push({ ok: false, text: `${t}: missing after restore` });
    else if (actual[t] !== expected[t]) lines.push({ ok: false, text: `${t}: ${expected[t]} rows backed up, ${actual[t]} restored` });
  }
  for (const t of Object.keys(actual).sort()) {
    if (!Object.hasOwn(expected, t)) lines.push({ ok: false, text: `${t}: in the restored copy but not in the backup record` });
  }
  const tables = Object.keys(expected).length;
  const rows = Object.values(expected).reduce((a, b) => a + b, 0);
  return { ok: lines.length === 0 && tables > 0, tables, rows, problems: lines.map((l) => l.text) };
}

// Applied migrations (file names for the farm database, Liquibase change ids for Keycloak).
export function compareMigrations(expected, actual) {
  const a = new Set(actual); const e = new Set(expected);
  const lost = expected.filter((x) => !a.has(x));
  const extra = actual.filter((x) => !e.has(x));
  return { ok: !lost.length && !extra.length && expected.length > 0, applied: expected.length, lost, extra };
}

// Migration files in this code that the backup has not applied. Not a failure: an older
// backup is expected to lag, and the server applies them when it starts.
export const pendingFiles = (applied, files) => {
  const a = new Set(applied);
  return files.filter((f) => f.endsWith('.sql') && !a.has(f)).sort();
};

export const digest = (list) => createHash('sha256').update([...list].sort().join('\n')).digest('hex');

// Where a dump and its record live off the box. Both are encrypted: the record holds table
// names and row counts, which say how many customers there are.
export function offboxKeys(name) {
  const p = parseDumpName(name);
  if (!p) throw new Error(`not a dump name: ${name}`);
  return { data: `${p.label}/${name}.enc`, meta: `${p.label}/${name}.json.enc` };
}

// The labels that have objects off the box ("farm/…", "keycloak/…"), known ones only.
export const offboxLabels = (keys) => KNOWN_LABELS.filter((l) => keys.some((k) => k.startsWith(`${l}/`)));

// The off-box names that are dumps, as dump names ("farm/farm-2026….dump.enc" -> "farm-2026….dump").
export const offboxDumps = (keys, label) => keys
  .map((k) => (k.startsWith(`${label}/`) && k.endsWith('.dump.enc') ? k.slice(label.length + 1, -4) : null))
  .filter((n) => n && parseDumpName(n)?.label === label);

// The manifest: one entry per dump still on this machine, newest first.
export function updateManifest(old, { add = [], present, keepDays, now }) {
  const byFile = new Map((old?.dumps ?? []).map((d) => [d.file, d]));
  for (const d of add) byFile.set(d.file, d);
  const dumps = [...byFile.values()].filter((d) => present.has(d.file))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  return { updated_at: now.toISOString(), keep_days: keepDays, dumps };
}

// Restore checks fail on a dump older than this: a drill that passes on a stale backup
// would hide that the nightly run has stopped. A cautious starting point.
export const MAX_AGE_HOURS = 48;
export const ageHours = (at, now) => Math.round(((now.getTime() - at.getTime()) / HOUR) * 10) / 10;
// A dump dated ahead of this machine's clock is as suspect as a stale one.
export const ageOk = (hours) => hours >= -CLOCK_SKEW_HOURS && hours <= MAX_AGE_HOURS;

// The newest dump of a database among names, or null. Names dated in the future are not
// candidates (see datedDumps).
export function newest(names, label, now = new Date()) {
  return datedDumps(names, label, now)[0]?.name ?? null;
}

// ---- the run lock ---------------------------------------------------------------------
// A lock older than this is stale whatever its process id says: after a crash or a reboot
// the id may belong to an unrelated process, and backups must not stop silently.
export const LOCK_STALE_HOURS = 12;

// owner: { pid, host, started_at } read from the lock (null if unreadable); dirTime: when
// the lock folder was made; alive(pid): is that process running on this machine.
// -> 'held' or 'stale'.
export function lockState(owner, dirTime, now, host, alive) {
  const since = owner && Number.isFinite(Date.parse(owner.started_at)) ? new Date(owner.started_at) : dirTime;
  const age = now.getTime() - since.getTime();
  if (age > LOCK_STALE_HOURS * HOUR) return 'stale';
  if (!owner || !Number.isInteger(owner.pid) || owner.pid <= 0) return age > 60_000 ? 'stale' : 'held';   // being written
  if (owner.host !== host) return 'held';    // cannot ask another machine about its process
  return alive(owner.pid) ? 'held' : 'stale';
}

// Group or other users may read or enter a folder with this mode (POSIX).
export const looseMode = (mode) => (mode & 0o077) !== 0;
