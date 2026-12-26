// Database connection settings, shared by the pool, the server and the migrator.
// There is no default target on purpose: the old fallback was another product's
// database on this machine, and the server migrates whatever it connects to.
import { readFileSync } from 'node:fs';

export function dbConfig(env = process.env) {
  const missing = ['PGPORT', 'PGUSER', 'PGDATABASE'].filter((k) => !env[k]);
  if (missing.length) {
    throw new Error(`database settings missing: ${missing.join(', ')}. Start with "node --env-file=.env.local …" or set them in the environment.`);
  }
  const cfg = {
    host: env.PGHOST ?? 'localhost',
    port: Number(env.PGPORT),
    user: env.PGUSER,
    password: env.PGPASSWORD,
    database: env.PGDATABASE,
  };
  const ssl = sslOption(env, (path) => readFileSync(path, 'utf8'));
  if (ssl !== undefined) cfg.ssl = ssl;
  return cfg;
}

// TLS to the database, from PGSSLMODE (and PGSSLROOTCERT, a CA file for a managed
// Postgres whose certificate is not signed by a public authority). node-pg's `ssl`:
//   unset        undefined: not set here (a plain connection, as before)
//   disable      false
//   require      the certificate and the host name are checked. Stricter than psql,
//   verify-full  where require checks nothing: an unchecked certificate lets anyone in
//                the middle read every customer's data.
//   verify-ca    the certificate is checked, the host name is not
// PGSSLROOTCERT=system (libpq's word for "the trusted public authorities") reads no file:
// Node's own list is used, and only with require or verify-full, as libpq insists.
// Anything else (prefer, allow, no-verify, a typo) is refused, so a setting never
// quietly means "maybe encrypted". Notes: docs/core/join-data.md.
const SSLMODES = new Set(['disable', 'require', 'verify-ca', 'verify-full']);
export function sslOption(env, readCa) {
  const mode = env.PGSSLMODE;
  if (mode === undefined || mode === '') return undefined;
  if (!SSLMODES.has(mode)) {
    throw new Error(`PGSSLMODE "${mode}" is not supported: use verify-full (or require, which checks the same here), verify-ca or disable.`);
  }
  if (mode === 'disable') return false;
  const ssl = { rejectUnauthorized: true };
  if (env.PGSSLROOTCERT === 'system') {
    if (mode === 'verify-ca') throw new Error('PGSSLROOTCERT=system needs PGSSLMODE=verify-full (or require): any public certificate would pass verify-ca.');
  } else if (env.PGSSLROOTCERT) ssl.ca = readCa(env.PGSSLROOTCERT);
  if (mode === 'verify-ca') ssl.checkServerIdentity = () => undefined;
  return ssl;
}
