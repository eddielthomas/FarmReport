#!/usr/bin/env node
// Runs test files on a throwaway database and ports of their own, so several runs can
// go at once without touching each other or the development database.
//
//   node scripts/dev/test.mjs tests/integration/weather.test.mjs
//   node scripts/dev/test.mjs --features action-cards tests/integration/action-cards.test.mjs
//
// --features a,b loads only those features and their migrations (NNN_feat_<name>.sql),
// so a test of one feature does not depend on another that is half written.
// Unit tests need none of this: node --test tests/unit/x.test.mjs
import { spawn } from 'node:child_process';
import { take } from './lock.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--features');
const features = at >= 0 ? args.splice(at, 2)[1] : null;
if (!args.length || (at >= 0 && !features)) { console.error('usage: node scripts/dev/test.mjs [--features a,b] <test files>'); process.exit(2); }

const { place } = await take('test', Number(process.env.DEV_TEST_PLACES ?? 4));
const env = { ...process.env, TEST_PGDATABASE: `farm_s${place}_test`, TEST_API_PORT: String(5300 + place), TEST_PORT_BASE: String(5400 + place * 20) };
if (features) env.FARM_FEATURES_ONLY = features;
const child = spawn(process.execPath, ['--test', '--test-concurrency=1', ...args], { stdio: 'inherit', env });
child.on('exit', (code) => process.exit(code ?? 1));
