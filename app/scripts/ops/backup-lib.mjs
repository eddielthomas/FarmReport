// =============================================================================
// Backups: the parts that touch disk, Postgres tools and the off-box store.
// The decisions are in backup-rules.mjs. Notes: docs/core/backups.md.
// =============================================================================

import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { sslFor, isScratchOf, extensionsIn, lockState, looseMode } from './backup-rules.mjs';

// Files these scripts write hold customer data: readable by the backup user only.
export const FILE_MODE = 0o600;
export const DIR_MODE = 0o700;

// Called first by both scripts: everything they or the Postgres tools create is private,
// and an existing BACKUP_DIR that others can read is refused (POSIX; Windows uses ACLs).
export async function privateDir(dir) {
  process.umask(0o077);
  await mkdir(dir, { recursive: true, mode: DIR_MODE });
  if (process.platform === 'win32') return;
  const { mode } = await stat(dir);
  if (looseMode(mode)) throw new Error(`BACKUP_DIR ${dir} can be read by other users (mode ${(mode & 0o777).toString(8)}); run: chmod 700 ${dir}`);
}

// ---- encryption of off-box copies --------------------------------------------
// Layout: "RFB2" (4 bytes) | IV (12) | AES-256-GCM ciphertext | tag (16).
// `name` (the object's key, e.g. "farm/farm-20261220T031500Z.dump.enc") is bound in as
// associated data: a copy moved or renamed in the bucket, even by someone without the
// key, no longer decrypts. (RFB1 copies had no binding; none were ever deployed.)
const MAGIC = Buffer.from('RFB2');
const HEAD = 16; const TAG = 16;

export async function encryptFile(src, dst, key, name) {
  if (!name) throw new Error('encryptFile needs the name the copy is kept under');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(String(name), 'utf8'));
  const out = createWriteStream(dst, { mode: FILE_MODE });
  out.write(Buffer.concat([MAGIC, iv]));
  await pipeline(createReadStream(src), cipher, out, { end: false });
  await new Promise((resolve, reject) => out.end(cipher.getAuthTag(), (e) => (e ? reject(e) : resolve())));
}

// Throws (and leaves no output file) when the key is wrong, a byte was changed, or the
// copy was made under another name.
export async function decryptFile(src, dst, key, name) {
  if (!name) throw new Error('decryptFile needs the name the copy is kept under');
  const { size } = await stat(src);
  const fh = await open(src, 'r');
  const head = Buffer.alloc(HEAD); const tag = Buffer.alloc(TAG);
  try {
    if (size < HEAD + TAG) throw new Error('not a Report.Farm backup copy (too short)');
    await fh.read(head, 0, HEAD, 0);
    await fh.read(tag, 0, TAG, size - TAG);
  } finally { await fh.close(); }
  if (!head.subarray(0, 4).equals(MAGIC)) throw new Error('not a Report.Farm backup copy');
  const decipher = createDecipheriv('aes-256-gcm', key, head.subarray(4, HEAD));
  decipher.setAAD(Buffer.from(String(name), 'utf8'));
  decipher.setAuthTag(tag);
  try {
    const body = size - TAG - 1 >= HEAD ? createReadStream(src, { start: HEAD, end: size - TAG - 1 }) : [];
    await pipeline(body, decipher, createWriteStream(dst, { mode: FILE_MODE }));
  } catch (err) {
    await rm(dst, { force: true });
    throw new Error(`the copy could not be decrypted: wrong key, damaged file, or not the copy kept under this name (${err.message})`);
  }
}

export async function sha256File(file) {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
}

// ---- Postgres tools -----------------------------------------------------------

export const tool = (bin, name) => (bin ? join(bin, name) : name);

// The child's environment: connection settings only through PG* variables, so the
// password never appears on a command line or in a process list. The backup's own
// secrets (BACKUP_*: the encryption key, the store's keys, the Keycloak address) are not
// passed on: the Postgres tools have no use for them.
export function pgEnv(conn) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([k]) => !/^PG(HOST|PORT|USER|PASSWORD|DATABASE|SERVICE|PASSFILE)$/.test(k) && !/^BACKUP_/.test(k)));
  Object.assign(env, { PGHOST: conn.host, PGPORT: String(conn.port), PGUSER: conn.user, PGDATABASE: conn.database });
  if (conn.password !== undefined) env.PGPASSWORD = conn.password;
  if (conn.sslmode) env.PGSSLMODE = conn.sslmode;
  if (conn.sslrootcert) env.PGSSLROOTCERT = conn.sslrootcert;
  return env;
}

// A node-pg client for conn (optionally another database on the same server), with the
// same TLS settings the tools get. Without an sslmode of its own, node-pg follows PGSSLMODE.
export async function pgClient(conn, database = conn.database) {
  const { sslmode, sslrootcert, ...rest } = conn;
  // "system" is libpq's word for the public authorities: node-pg's default list.
  const ca = sslrootcert && sslrootcert !== 'system' ? await readFile(sslrootcert) : undefined;
  const ssl = sslFor(sslmode, ca);
  return new pg.Client({ ...rest, database, ...(ssl === undefined ? {} : { ssl }) });
}

// discardOut: throw standard output away (used to read a whole archive without keeping it).
export function run(cmd, args, env, { discardOut = false } = {}) {
  return new Promise((resolve, reject) => {
    let out = ''; let err = '';
    let child;
    try { child = spawn(cmd, args, { env, stdio: ['ignore', discardOut ? 'ignore' : 'pipe', 'pipe'], windowsHide: true }); } catch (e) { return reject(e); }
    child.stdout?.on('data', (d) => { out += d; if (out.length > 1e6) out = out.slice(-1e6); });
    child.stderr.on('data', (d) => { err += d; if (err.length > 1e5) err = err.slice(-1e5); });
    child.on('error', (e) => reject(new Error(`${cmd} could not start: ${e.message}`)));
    child.on('close', (code) => (code === 0 ? resolve({ out, err })
      : reject(new Error(`${cmd.split(/[\\/]/).pop()} failed (exit ${code}): ${err.trim().split('\n').slice(-5).join(' | ')}`))));
  });
}

// Reads a custom-format archive from start to end, data included, and throws if any part
// is missing or unreadable. `pg_restore --list` alone is not enough: the table of contents
// is at the start, so a dump cut short near its end still lists cleanly.
export async function verifyArchive(bin, file, env) {
  await run(tool(bin, 'pg_restore'), ['--file', '-', file], env, { discardOut: true });
}

// The extensions a dump creates (CREATE EXTENSION), from its table of contents.
export async function dumpExtensions(bin, file, env) {
  return extensionsIn((await run(tool(bin, 'pg_restore'), ['--list', file], env)).out);
}

// Drops the throwaway databases an earlier restore check of `source` left behind (a run
// that was killed cannot drop its own). Only names isScratchOf accepts are touched.
// admin: a connected client on the same server. -> the names dropped.
export async function dropLeftoverScratch(admin, source) {
  const { rows } = await admin.query('SELECT datname FROM pg_database');
  const left = rows.map((r) => r.datname).filter((n) => isScratchOf(n, source));
  for (const n of left) await admin.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(n)} WITH (FORCE)`);
  return left;
}

// Loads a dump into a database: pg_restore writes the SQL, psql runs it in one transaction
// and stops at the first error. Going through psql lets newer client tools restore into
// an older server: pg_restore 17+ always starts with "SET transaction_timeout", which a
// server before 17 refuses. That one line is left out for such a server, nothing else.
export function restoreInto(bin, file, conn, serverVersionNum) {
  const env = pgEnv(conn);
  return new Promise((resolve, reject) => {
    const state = {};   // who -> { code, err }
    const settle = () => {
      if (!state.psql?.done || !state['pg_restore']?.done) return;
      // psql's own error says what was wrong; pg_restore then only reports the broken pipe.
      const bad = ['psql', 'pg_restore'].find((w) => state[w].code !== 0);
      if (!bad) return resolve();
      reject(new Error(`${bad} failed (${state[bad].code}): ${state[bad].err.trim().split('\n').slice(-5).join(' | ')}`));
    };
    const opts = { env, windowsHide: true };
    const dump = spawn(tool(bin, 'pg_restore'), ['--no-owner', '--file', '-', file], { ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
    const psql = spawn(tool(bin, 'psql'), ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction', '--no-password', '-f', '-'], { ...opts, stdio: ['pipe', 'ignore', 'pipe'] });
    for (const [c, who] of [[dump, 'pg_restore'], [psql, 'psql']]) {
      const me = (state[who] = { code: null, err: '', done: false });
      const end = (code, why) => { if (me.done) return; me.done = true; me.code = code; if (why) me.err += why; settle(); };
      c.stderr?.on('data', (d) => { if (me.err.length < 1e5) me.err += d; });
      c.on('error', (e) => end(`could not start`, e.message));
      c.on('close', (code) => end(code === 0 ? 0 : `exit ${code}`));
    }
    pipeline(dump.stdout, serverVersionNum < 170000 ? withoutSetting('transaction_timeout') : new Transform({ transform: (b, _, cb) => cb(null, b) }), psql.stdin)
      .catch(() => { /* reported by the exit codes */ });
  });
}

// Drops "SET <name> = …;" from the session set-up at the top of a pg_restore script.
// Stops looking at the first statement that is not set-up, so data is never touched.
export function withoutSetting(name) {
  const drop = `SET ${name} = `;
  let head = true; let carry = Buffer.alloc(0);
  return new Transform({
    transform(chunk, _, cb) {
      if (!head) return cb(null, chunk);
      let buf = Buffer.concat([carry, chunk]); const out = [];
      let nl;
      while (head && (nl = buf.indexOf(10)) >= 0) {
        const line = buf.subarray(0, nl + 1); buf = buf.subarray(nl + 1);
        const text = line.toString('utf8');
        if (!/^(--|SET |SELECT pg_catalog\.set_config|\\restrict|\s*$)/.test(text)) head = false;
        if (!text.startsWith(drop)) out.push(line);
      }
      if (head) { carry = buf; } else { out.push(buf); carry = Buffer.alloc(0); }
      cb(null, Buffer.concat(out));
    },
    flush(cb) { cb(null, carry); },
  });
}

// Rows in every table, read inside the caller's transaction. Row security is off for that
// transaction, so a role that cannot see every row fails loudly instead of counting less.
export async function tableCounts(c) {
  const { rows } = await c.query(
    `SELECT schemaname AS s, tablename AS t FROM pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND schemaname NOT LIKE 'pg\\_%'
      ORDER BY 1, 2`);
  const out = {};
  for (const { s, t } of rows) {
    const { rows: [r] } = await c.query(`SELECT count(*)::bigint AS n FROM ${c.escapeIdentifier(s)}.${c.escapeIdentifier(t)}`);
    out[`${s}.${t}`] = Number(r.n);
  }
  return out;
}

// Which migrations a database has applied: the app's ledger (public._migrations), or
// Keycloak's Liquibase ledger (databasechangelog). -> { table, ids }
export async function migrationState(c) {
  const { rows } = await c.query(
    `SELECT table_schema AS s, table_name AS t FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_name IN ('_migrations', 'databasechangelog')
      ORDER BY (table_name = '_migrations') DESC, table_schema`);
  if (!rows.length) return { table: null, ids: [] };
  const { s, t } = rows[0];
  const col = t === '_migrations' ? 'filename' : `id || ':' || author || ':' || filename`;
  const { rows: ids } = await c.query(`SELECT ${col} AS id FROM ${c.escapeIdentifier(s)}.${c.escapeIdentifier(t)}`);
  return { table: `${s}.${t}`, ids: ids.map((r) => r.id).sort() };
}

// ---- the off-box store (any S3-compatible service, through the minio client) -------------

export async function offboxStore(o) {
  const { Client } = await import('minio');
  const mc = new Client({ endPoint: o.endPoint, port: o.port, useSSL: o.useSSL, accessKey: o.accessKey, secretKey: o.secretKey, region: o.region });
  return {
    put: (key, file) => mc.fPutObject(o.bucket, key, file, { 'Content-Type': 'application/octet-stream' }),
    get: (key, file) => mc.fGetObject(o.bucket, key, file),
    remove: (key) => mc.removeObject(o.bucket, key),
    list: (prefix) => new Promise((resolve, reject) => {
      const names = [];
      const s = mc.listObjectsV2(o.bucket, prefix, true, '');
      s.on('data', (x) => { if (x.name) names.push(x.name); });
      s.on('end', () => resolve(names));
      s.on('error', reject);
    }),
  };
}

// ---- one run at a time ------------------------------------------------------------------
// A folder is made atomically; owner.json inside says who holds it ({ pid, host,
// started_at }). A lock is taken over when its process is gone, or when it is older than
// LOCK_STALE_HOURS whatever its process id says (lockState in backup-rules.mjs).
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (k) { return k.code === 'EPERM'; } };

export async function takeLock(dir, now = new Date()) {
  const p = join(dir, '.backup.lock');
  try { await mkdir(p, { mode: DIR_MODE }); } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const owner = await readFile(join(p, 'owner.json'), 'utf8').then(JSON.parse).catch(() => null);
    const dirTime = (await stat(p).catch(() => ({ mtime: now }))).mtime;
    if (lockState(owner, dirTime, now, hostname(), isAlive) === 'held') return null;
    log('lock_taken_over', { held_by: owner ? `${owner.pid}@${owner.host} since ${owner.started_at}` : 'unknown' });
    await rm(p, { recursive: true, force: true });
    try { await mkdir(p, { mode: DIR_MODE }); } catch (e2) { if (e2.code === 'EEXIST') return null; throw e2; }
  }
  await writeFile(join(p, 'owner.json'), JSON.stringify({ pid: process.pid, host: hostname(), started_at: now.toISOString() }), { mode: FILE_MODE });
  return () => rm(p, { recursive: true, force: true });
}

// One line per event on stderr, key=value, never a secret.
export function log(event, fields = {}) {
  const parts = [`ts=${new Date().toISOString()}`, `event=${event}`];
  for (const [k, v] of Object.entries(fields)) parts.push(`${k}=${JSON.stringify(String(v))}`);
  process.stderr.write(`${parts.join(' ')}\n`);
}

export async function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: FILE_MODE });
  await rename(tmp, file);
}
