#!/usr/bin/env node
// Type-checks the front end, one run at a time (it is heavy), and leaves out the
// errors that were already there (tsc-baseline.txt).
//
//   node scripts/dev/typecheck.mjs                         every new error
//   node scripts/dev/typecheck.mjs src/crm/features/x      only errors under these paths
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { take } from './lock.mjs';

const only = process.argv.slice(2).map((p) => p.replace(/\\/g, '/'));
const known = new Set(readFileSync(new URL('./tsc-baseline.txt', import.meta.url), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean));
const { release } = await take('typecheck', Number(process.env.DEV_TYPECHECK_PLACES ?? 3));
const r = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--pretty', 'false'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
release();
const errors = (r.stdout ?? '').split('\n').filter((l) => /error TS\d+/.test(l)).filter((l) => {
  const m = /^(.+?)\(\d+,\d+\): error (TS\d+)/.exec(l);
  if (!m) return true;
  const file = m[1].replace(/\\/g, '/');
  return !known.has(`${file} ${m[2]}`) && (!only.length || only.some((p) => file.startsWith(p)));
});
for (const e of errors) console.log(e);
console.log(errors.length ? `${errors.length} type error(s)` : 'no new type errors');
process.exit(errors.length ? 1 : 0);
