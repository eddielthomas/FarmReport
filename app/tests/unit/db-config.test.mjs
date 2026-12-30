import test from 'node:test';
import assert from 'node:assert/strict';
import { dbConfig } from '../../api/v1/db/config.mjs';

// The server migrates whatever it connects to, so a missing setting must never
// fall back to some other database on the machine.
const full = { PGHOST: 'h', PGPORT: '5444', PGUSER: 'farm', PGPASSWORD: 'p', PGDATABASE: 'farm' };

test('complete settings are used as given', () => {
  assert.deepEqual(dbConfig(full), { host: 'h', port: 5444, user: 'farm', password: 'p', database: 'farm' });
});
for (const key of ['PGPORT', 'PGUSER', 'PGDATABASE']) {
  test(`refuses without ${key}`, () => assert.throws(() => dbConfig({ ...full, [key]: undefined }), new RegExp(key)));
}
test('refuses with nothing set', () => assert.throws(() => dbConfig({}), /PGPORT, PGUSER, PGDATABASE/));
