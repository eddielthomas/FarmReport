import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { HEADER_LINES, isDemoSeed, seedDemoWanted } from '../../api/v1/db/demo-seed.mjs';

const SQL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'api', 'v1', 'db', 'sql');

test('demo data only when the database is made for development', () => {
  assert.equal(seedDemoWanted({ NODE_ENV: 'development' }), true);
  for (const NODE_ENV of ['production', 'staging', 'test', 'Development', '', undefined]) {
    assert.equal(seedDemoWanted({ NODE_ENV }), false, String(NODE_ENV));
  }
  assert.equal(seedDemoWanted({}), false);
});

test('a migration is demo data only when a line starts with the mark', () => {
  assert.equal(isDemoSeed('-- demo-seed\nINSERT INTO x VALUES (1);'), true);
  assert.equal(isDemoSeed('-- ====\r\n--  demo-seed: demo tenants\r\nINSERT 1;'), true);
  assert.equal(isDemoSeed('CREATE TABLE x (id int);'), false);
  assert.equal(isDemoSeed("SELECT '-- demo-seed';"), false);
  assert.equal(isDemoSeed('-- demo-seeded elsewhere'), false);
  assert.equal(isDemoSeed(''), false);
  assert.equal(isDemoSeed(null), false);
});

test('the mark counts only in the header, not further down a file', () => {
  const pad = '-- x\n'.repeat(HEADER_LINES);
  assert.equal(isDemoSeed(`${'-- x\n'.repeat(HEADER_LINES - 1)}-- demo-seed\nINSERT 1;`), true);
  assert.equal(isDemoSeed(`${pad}-- demo-seed\nCREATE TABLE x (id int);`), false);
  assert.equal(isDemoSeed(`CREATE TABLE x (id int);\n${pad}-- demo-seed: oops`), false);
});

test('a marked migration holds only demo rows, never a schema change', () => {
  // Outside development a marked file is skipped for good, so a schema change in one would
  // silently never reach production.
  const schema = /\b(CREATE|ALTER|DROP|GRANT|REVOKE|TRUNCATE|COMMENT\s+ON)\b/i;
  for (const f of readdirSync(SQL).filter((f) => f.endsWith('.sql'))) {
    const sql = readFileSync(join(SQL, f), 'utf8');
    if (!isDemoSeed(sql)) continue;
    const code = sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, '')).join('\n');
    assert.doesNotMatch(code, schema, f);
  }
});

test('the migrations that add demo customers, people or codes carry the mark', () => {
  const marked = readdirSync(SQL).filter((f) => f.endsWith('.sql') && isDemoSeed(readFileSync(join(SQL, f), 'utf8'))).sort();
  assert.deepEqual(marked, [
    '099_seed_demo.sql', '100_demo_accounts.sql', '148_access_code_seed.sql', '149_access_code_stardate.sql',
    '299_farm_seed_demo.sql', '300_farm_demo_accounts.sql', '301_farm_demo_tenants.sql',
  ]);
});

test('no file in the repository holds a pilot code in plain text', () => {
  // The seeds keep the codes' hashes. Any word in the working tree whose hash is one of them
  // would be the code itself.
  const hashes = new Set();
  for (const f of ['148_access_code_seed.sql', '149_access_code_stardate.sql']) {
    for (const h of readFileSync(join(SQL, f), 'utf8').match(/\b[0-9a-f]{64}\b/g) ?? []) hashes.add(h);
  }
  assert.ok(hashes.size >= 4);
  const ROOT = join(SQL, '..', '..', '..', '..', '..');
  const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.vite']);
  const TEXT = /\.(sql|mjs|cjs|js|jsx|ts|tsx|html|css|md|txt|json|ya?ml|toml|sh|ps1|py|env|example)$|^\.env/i;
  const seen = [];
  let files = 0;
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(p); continue; }
      if (!e.isFile() || !TEXT.test(e.name) || statSync(p).size > 20e6) continue;
      files += 1;
      for (const w of new Set(readFileSync(p, 'utf8').match(/[A-Za-z0-9-]{6,40}/g) ?? [])) {
        if (hashes.has(createHash('sha256').update(w).digest('hex'))) seen.push(p);
      }
    }
  };
  walk(ROOT);
  assert.ok(files > 100, `only ${files} files scanned`);
  assert.deepEqual(seen, []);
});
