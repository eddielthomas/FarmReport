// Scripts safety against the real Report.Farm API and a throwaway farm test database:
// the checks that refuse other products must still let Report.Farm itself through.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { start, stop, PORT } from './harness.mjs';
import { assertFarmServer, farmDbConfig } from '../../scripts/lib/safety.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

before(start);
after(stop);

test('the Report.Farm API answers as farm, so the smoke scripts accept it', async () => {
  assert.equal(await assertFarmServer(`http://127.0.0.1:${PORT}/api/v1`), true);
});

test('the test database passes the database rules', () => {
  const cfg = farmDbConfig(process.env);
  assert.match(cfg.database, /^farm_(s\d+_)?test$/);
});

test('email-drain-once runs against the farm test database with mock email', async () => {
  const env = { ...process.env, EMAIL_RESEND_DISABLED: '1' };
  delete env.RESEND_API_KEY;
  const r = await new Promise((done) => {
    execFile(process.execPath, ['scripts/email-drain-once.mjs'], { cwd: APP, env, timeout: 60000 }, (err, stdout, stderr) => {
      done({ code: err ? err.code : 0, stdout, stderr });
    });
  });
  assert.equal(r.code, 0, r.stderr + r.stdout);
  assert.match(r.stdout, /drain-once {2}reclaimed=\d+/);
  assert.doesNotMatch(r.stderr, /refusing/);
});
