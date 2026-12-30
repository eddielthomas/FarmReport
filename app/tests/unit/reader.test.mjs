// The contract between the app and the programs that read maps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { runReader } from '../../api/v1/farm/scans/adapters.mjs';

const run = async (code) => { const rows = []; await runReader(process.execPath, ['-e', code], {}, (r) => { rows.push(r); }); return rows; };
const DONE = `console.log('{"type":"x"}'); console.log('{"type":"done"}');`;

test('a reader that finishes is heard', async () => assert.deepEqual(await run(DONE), [{ type: 'x' }]));
test('one that says it is done but never leaves does not hold us up', { timeout: 15_000 }, async () => {
  const t = Date.now();
  assert.deepEqual(await run(`${DONE} setInterval(() => {}, 1000);`), [{ type: 'x' }]);
  assert.ok(Date.now() - t < 10_000);
});
test('one that stops early, or fails after saying it is done, is a failure', async () => {
  await assert.rejects(run(`console.log('{"type":"x"}');`), /reader_failed/);
  await assert.rejects(run(`${DONE} process.exitCode = 3;`), /reader_failed \(3\)/);
});
