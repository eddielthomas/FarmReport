// Database connection settings, shared by the pool, the server and the migrator.
// There is no default target on purpose: the old fallback was another product's
// database on this machine, and the server migrates whatever it connects to.
export function dbConfig(env = process.env) {
  const missing = ['PGPORT', 'PGUSER', 'PGDATABASE'].filter((k) => !env[k]);
  if (missing.length) {
    throw new Error(`database settings missing: ${missing.join(', ')}. Start with "node --env-file=.env.local …" or set them in the environment.`);
  }
  return {
    host: env.PGHOST ?? 'localhost',
    port: Number(env.PGPORT),
    user: env.PGUSER,
    password: env.PGPASSWORD,
    database: env.PGDATABASE,
  };
}
