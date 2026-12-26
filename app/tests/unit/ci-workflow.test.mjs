// The CI workflow (.github/workflows/ci.yml) only runs once it is pushed, so a wrong path in
// it would first show up as a red run that costs minutes. These checks catch that here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ROOT = join(APP, '..');
const FILE = join(ROOT, '.github', 'workflows', 'ci.yml');
const text = readFileSync(FILE, 'utf8');
const code = text.replace(/^\s*#.*$/gm, '');
// Every run command: single-line ones and the lines of `run: |` blocks.
const runs = [];
{
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run: (.+)$/.exec(lines[i]);
    if (!m) continue;
    if (!/^[|>]-?$/.test(m[2].trim())) { runs.push(m[2].trim()); continue; }
    const indent = lines[i].search(/\S/);
    while (i + 1 < lines.length && (lines[i + 1].trim() === '' || lines[i + 1].search(/\S/) > indent)) {
      i++;
      if (lines[i].trim()) runs.push(lines[i].trim());
    }
  }
}

// The text of one job, from its `  name:` line to the next job.
function job(name) {
  const start = text.search(new RegExp(`^  ${name}:$`, 'm'));
  assert.ok(start >= 0, `no job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^  \w[\w-]*:$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

// A path with one * in the file name: true when at least one file matches.
function matches(rel) {
  const full = join(APP, rel);
  if (!rel.includes('*')) return existsSync(full);
  const dir = dirname(full);
  const re = new RegExp(`^${full.slice(dir.length + 1).replace(/\./g, '\\.').replace('*', '.+')}$`);
  return existsSync(dir) && readdirSync(dir).some((f) => re.test(f));
}

test('the workflow has the six jobs', () => {
  for (const job of ['unit', 'typecheck', 'integration', 'readers', 'build', 'image']) {
    assert.match(text, new RegExp(`^  ${job}:$`, 'm'), job);
  }
});

test('every file a node or python command names exists under app/', () => {
  const paths = [];
  for (const r of runs) {
    for (const m of r.matchAll(/(?:^|\s)((?:tests|scripts|services)\/[\w./*-]+)/g)) paths.push(m[1]);
  }
  assert.ok(paths.length >= 8, `found only ${paths.length} paths`);
  for (const p of paths) assert.ok(matches(p), `missing: app/${p}`);
});

test('every cache-dependency-path exists', () => {
  const block = [...text.matchAll(/cache-dependency-path: (?:\|\n((?:\s{12}.+\n)+)|([^,}\n]+))/g)];
  const files = block.flatMap((m) => (m[1] ? m[1].split('\n').map((l) => l.trim()) : [m[2].trim()])).filter(Boolean);
  assert.ok(files.length >= 3);
  for (const f of files) assert.ok(existsSync(join(ROOT, f)), `missing: ${f}`);
});

test('npm scripts it runs exist, and npm ci has a lockfile', () => {
  const pkg = JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8'));
  for (const r of runs) {
    const m = /^npm run (\S+)/.exec(r);
    if (m) assert.ok(pkg.scripts[m[1]], `no script ${m[1]}`);
  }
  assert.ok(existsSync(join(APP, 'package-lock.json')));
});

test('the build is the farm build', () => {
  assert.match(text, /RWR_VERTICAL: farm/);
});

test('integration tests use the database the harness expects', () => {
  const harness = readFileSync(join(APP, 'tests', 'integration', 'harness.mjs'), 'utf8');
  for (const v of ['TEST_PGHOST', 'TEST_PGPORT', 'TEST_PGUSER', 'TEST_PGPASSWORD']) {
    assert.match(harness, new RegExp(`process\\.env\\.${v}`), `harness no longer reads ${v}`);
    assert.match(text, new RegExp(`${v}: `), v);
  }
  assert.match(text, /image: postgis\/postgis:16-/);
});

test('TEST_PGPORT is the host side of the PostGIS port mapping', () => {
  const integration = job('integration');
  const port = /TEST_PGPORT: '?(\d+)'?/.exec(integration)?.[1];
  const mapped = /ports: \['(\d+):5432'\]/.exec(integration)?.[1];
  assert.ok(port, 'TEST_PGPORT not set in the integration job');
  assert.ok(mapped, 'no host:5432 port mapping on the postgis service');
  assert.equal(port, mapped);
  assert.match(integration, /TEST_PGHOST: 127\.0\.0\.1/);
});

test('every relative path is read from app/', () => {
  assert.match(text, /^defaults:\n  run:\n    working-directory: app$/m);
});

test('the image job builds the real Dockerfile and fails when it is missing', () => {
  const image = job('image');
  assert.match(image, /working-directory: \.\n/, 'image job must run from the repo root');
  const cmd = runs.find((r) => r.startsWith('docker build'));
  assert.ok(cmd, 'no docker build command');
  const file = /--file (\S+)/.exec(cmd)?.[1];
  const ctx = /--build-context config=(\S+)/.exec(cmd)?.[1];
  const dir = cmd.trim().split(/\s+/).at(-1);
  for (const p of [file, ctx, dir]) {
    assert.ok(p, `could not read a path from: ${cmd}`);
    assert.ok(existsSync(join(ROOT, p)), `missing at the repo root: ${p}`);
  }
  // The Dockerfile names the same command in its header.
  assert.match(readFileSync(join(ROOT, file), 'utf8'), /--build-context config=packages\/config app/);
  // No guard that passes the job without building anything.
  assert.doesNotMatch(image.replace(/^\s*#.*$/gm, ''), /exit 0|if \[ ! -f/);
});

test('pushes to main are never cancelled by a later push', () => {
  const block = /^concurrency:\n((?:  .+\n)+)/m.exec(text)?.[1] ?? '';
  const group = /group: (.+)/.exec(block)?.[1] ?? '';
  const cancel = /cancel-in-progress: (.+)/.exec(block)?.[1]?.trim() ?? '';
  // Either cancelling is limited to pull requests, or a push gets a group of its own.
  const prOnlyCancel = /github\.event_name == 'pull_request'/.test(cancel);
  const ownGroupOnPush = /github\.event_name == 'pull_request' && github\.ref \|\| github\.run_id/.test(group);
  assert.ok(cancel === 'false' || prOnlyCancel || ownGroupOnPush, `group: ${group}; cancel-in-progress: ${cancel}`);
});

test('the reader tests use the Python the image ships', () => {
  const dockerfile = readFileSync(join(APP, 'Dockerfile'), 'utf8');
  const version = /python-version: '([\d.]+)'/.exec(job('readers'))?.[1];
  // Debian bookworm's python3 is 3.11; if the image moves to another base, change both.
  assert.match(dockerfile, /bookworm-slim/);
  assert.equal(version, '3.11');
});

test('nothing is pushed, deployed or signed in to', () => {
  assert.doesNotMatch(code, /docker push|docker login|--push|push: true|registry/i);
  assert.doesNotMatch(text, /\$\{\{\s*secrets\./);
  assert.match(text, /permissions:\n  contents: read/);
});

test('no secret-looking strings and no tabs', () => {
  assert.doesNotMatch(text, /\t/);
  assert.doesNotMatch(text, /(sk|pk|rk)_(live|test)_|ghp_|gho_|github_pat_|AKIA[0-9A-Z]{12}|-----BEGIN/);
  assert.doesNotMatch(text, /[A-Za-z0-9+=_-]{32,}/);
});
