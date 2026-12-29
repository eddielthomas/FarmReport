#!/usr/bin/env node
// The yearly refresh of FEMA's USA Structures in platform.fema_structure. FEMA says the data
// is "checked annually for updates"; run this once a year (notes: docs/features/structures.md,
// "Loading FEMA's files").
//
//   PGDATABASE=farm_demo_test node --env-file=.env.local scripts/data/fema-refresh.mjs
//       plan for every loaded state: loaded edition, FEMA's newest file, its size
//   ... --state IA --state NE --download
//       also prints the commands (download, convert, load, delete) for states with a newer file
//   ... --state IA --download --yes --dir D:/data/fema-structures/tmp
//       runs them for the named states, one state at a time, stopping at the first failure
//   node scripts/data/fema-refresh.mjs --state IA --no-db          plan without a database
//
// Without --download --yes it reads the loaded editions (read only), FEMA's bucket listing
// (a small XML page) and sends one HEAD request per state. It downloads no zip.
import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat, statfs } from 'node:fs/promises';
import { freemem } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { orExit } from '../lib/safety.mjs';
import {
  BUCKET, PREFIX, REFRESH_USAGE, refreshArgs, loaderTarget, parseListing, refreshPlan, planTable, wantsRefresh,
  refreshSteps, shellLine, editionFromName, mb,
} from './fema-structures.mjs';

const NAME = 'fema-refresh';
const AGENT = 'ReportFarm';
const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MIN_RAM = 2e9;        // stop below 2 GB of free memory
const say = (...m) => console.log(`[${NAME}]`, ...m);

const a = orExit(NAME, () => refreshArgs(process.argv.slice(2)));
if (a.help) { console.log(REFRESH_USAGE); process.exit(0); }
const python = a.python ?? 'python';

async function listBucket() {
  const items = []; let token = null;
  for (let page = 0; page < 20; page++) {
    const u = new URL(`${BUCKET}/`);
    u.searchParams.set('list-type', '2'); u.searchParams.set('prefix', PREFIX);
    if (token) u.searchParams.set('continuation-token', token);
    const r = await fetch(u, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(60_000) });
    if (!r.ok) throw new Error(`FEMA's bucket listing answered ${r.status}`);
    const got = parseListing(await r.text());
    items.push(...got.items);
    if (!got.truncated || !got.next) return items;
    token = got.next;
  }
  throw new Error("FEMA's bucket listing did not end");
}

async function head(url) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(30_000) });
    const len = r.headers.get('content-length');
    return { ok: r.ok, status: r.status, size: len === null ? null : Number(len), modified: r.headers.get('last-modified') };
  } catch (e) {
    return { ok: false, status: e?.name === 'TimeoutError' ? 'no answer in 30 s' : String(e?.message ?? e), size: null, modified: null };
  }
}

function run(cmd) {
  return new Promise((ok, fail) => {
    say(`$ ${shellLine(cmd)}`);
    const child = spawn(cmd[0], cmd.slice(1), { cwd: APP, stdio: 'inherit', env: process.env });
    child.on('error', fail);
    child.on('close', (code) => (code === 0 ? ok() : fail(new Error(`${cmd[0]} stopped with code ${code}`))));
  });
}

async function download(url, to, size) {
  const have = await stat(to).catch(() => null);
  if (have?.size === size) { say(`${to}: already downloaded`); return; }
  say(`downloading ${mb(size)} to ${to}`);
  const r = await fetch(url, { headers: { 'user-agent': AGENT } });
  if (!r.ok || !r.body) throw new Error(`${url}: FEMA's bucket answered ${r.status}`);
  const part = `${to}.part`;
  await pipeline(Readable.fromWeb(r.body), createWriteStream(part));
  const got = (await stat(part)).size;
  if (got !== size) { await rm(part, { force: true }); throw new Error(`${to}: got ${got} bytes, expected ${size}`); }
  await rename(part, to);
}

// Free memory, and room in --dir for the zip and a converted file about three times its size.
async function roomFor(dir, size) {
  const ram = freemem();
  if (ram < MIN_RAM) throw new Error(`refusing: ${mb(ram)} of memory free, under ${mb(MIN_RAM)}`);
  const fs = await statfs(dir);
  const free = fs.bavail * fs.bsize;
  const need = size * 4 + 2e9;
  if (free < need) throw new Error(`refusing: ${mb(free)} free in ${dir}; the zip and its conversion need about ${mb(need)}`);
}

async function refresh(row) {
  const steps = refreshSteps(row, { dir: a.dir, python });
  if (!editionFromName(row.newest)) throw new Error(`refusing: ${row.newest} does not say its edition; run the steps by hand with --edition`);
  await mkdir(a.dir, { recursive: true });
  await roomFor(a.dir, row.size);
  const [dl, convert, load, del] = steps;
  try {
    await download(row.url, dl.zip, row.size);
    await run(convert.cmd);
    await run([process.execPath, ...load.cmd.slice(1), ...(a.allowDevDb ? ['--allow-dev-db'] : [])]);
  } finally {
    await rm(del.file, { force: true });
    say(`${row.state}: deleted ${del.file}; the zip stays at ${dl.zip}`);
  }
}

let client = null;
try {
  let loaded = {};
  let states = a.states;
  if (!a.noDb) {
    const cfg = orExit(NAME, () => loaderTarget(process.env, { allowDevDb: a.allowDevDb }));
    client = new pg.Client(cfg);
    await client.connect();
    const { rows } = await client.query(
      `SELECT state, to_char(edition, 'YYYY-MM-DD') AS edition, file_name, source_url FROM platform.fema_structure_edition ORDER BY state`);
    loaded = Object.fromEntries(rows.map((r) => [r.state, r]));
    await client.end(); client = null;
    if (!states.length) states = Object.keys(loaded);
    say(`${cfg.database} on ${cfg.host}:${cfg.port}: ${rows.length} state(s) loaded`);
    if (!states.length) throw new Error('refusing: no state is loaded yet; name one with --state');
  }
  const items = await listBucket();
  const first = refreshPlan({ states, loaded, items });
  const heads = {};
  for (const r of first) if (r.url) heads[r.url] = await head(r.url);
  const plan = refreshPlan({ states, loaded, items, heads });
  console.log(planTable(plan));
  const todo = plan.filter(wantsRefresh);
  if (!todo.length) { say('nothing to refresh'); }
  else if (!a.download) {
    say(`${todo.length} state(s) to refresh, ${mb(todo.reduce((n, r) => n + (r.size ?? 0), 0))} to download. Add --download to see the commands.`);
  } else if (!a.yes) {
    const dir = a.dir ?? '<folder>';
    say(`commands, run from app/ with the database in PG* (e.g. PGDATABASE=farm_demo_test node --env-file=.env.local ...). Nothing was downloaded.`);
    for (const r of todo) {
      console.log(`\n# ${r.state}: ${r.current ?? 'not loaded'} -> ${r.edition ?? '?'} (${mb(r.size ?? 0)})`);
      for (const s of refreshSteps(r, { dir, python })) console.log(shellLine(s.cmd));
    }
    say('or add --yes --dir <folder> to run them for the named states.');
  } else {
    for (const r of todo) { say(`${r.state}: refreshing ${r.current ?? 'not loaded'} -> ${r.edition}`); await refresh(r); }
    say('done');
  }
} catch (e) {
  console.error(`[${NAME}] ${e?.message ?? e}`);
  process.exitCode = /^refusing:/.test(String(e?.message)) ? 2 : 1;
} finally {
  await client?.end().catch(() => {});
}
