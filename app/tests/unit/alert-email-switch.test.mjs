// raiseAlerts and alert email switches, against a made-up connection that records each query.
// The database side is in tests/integration/alert-email-switch.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';

// Loading the kit builds a database pool. Nothing here uses it: these settings point nowhere.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const { raiseAlerts, quietKinds } = await import('../../api/v1/farm/kit.mjs');

const T = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
const F = '4a2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6c';
// quiet: kinds whose switch is off. seen: dedup keys already used on the farm.
function conn({ quiet = [], seen = [] } = {}) {
  const log = [];
  return {
    log,
    async query(sql, p = []) {
      log.push({ sql, p });
      if (sql.includes('platform.alert_kind_email')) return { rows: p[0].filter((k) => quiet.includes(k)).map((kind) => ({ kind })) };
      if (sql.includes('INSERT INTO farm.alert')) return { rows: seen.includes(p[9]) ? [] : [{ id: 'a' }] };
      if (sql.includes('farm.farm_profile')) return { rows: [{ name: 'Made-up Farm' }] };
      if (sql.includes('email.outbox')) return { rows: [], rowCount: 1 };
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}
const alert = (category, dedupKey = `${category}-1`) => ({ category, title: `${category} title`, summary: 's', dedupKey });
const inserts = (c) => c.log.filter((x) => x.sql.includes('INSERT INTO farm.alert')).map((x) => [x.p[4], x.p[8]]);
const emailed = (c) => c.log.filter((x) => x.sql.includes('email.outbox')).map((x) => JSON.parse(x.p[1]).vars.changes.map((ch) => ch.title));

test('an ordinary kind is saved for email and emailed, as before', async () => {
  const c = conn();
  assert.equal(await raiseAlerts(c, { tenantId: T, farmId: F, note: 'n' }, [alert('livestock-heat')]), 1);
  assert.deepEqual(inserts(c), [['livestock-heat', ['email']]]);
  assert.deepEqual(emailed(c), [['livestock-heat title']]);
  assert.equal(JSON.parse(c.log.find((x) => x.sql.includes('email.outbox')).p[1]).vars.note, 'n');
});

test('email: false saves it for the screen only and emails nobody', async () => {
  const c = conn();
  assert.equal(await raiseAlerts(c, { tenantId: T, farmId: F, email: false }, [alert('livestock-heat')]), 1);
  assert.deepEqual(inserts(c), [['livestock-heat', []]]);
  assert.deepEqual(emailed(c), []);
  assert.ok(!c.log.some((x) => x.sql.includes('alert_kind_email')), 'no need to ask about switches');
});

test('a kind whose switch is off is saved and not emailed; others in the same call still are', async () => {
  const c = conn({ quiet: ['water-late'] });
  assert.equal(await raiseAlerts(c, { tenantId: T, farmId: F }, [alert('water-late'), alert('livestock-heat')]), 2);
  assert.deepEqual(inserts(c), [['water-late', []], ['livestock-heat', ['email']]]);
  assert.deepEqual(emailed(c), [['livestock-heat title']]);
});

test('a kind whose switch is on is emailed', async () => {
  const c = conn({ quiet: [] });
  await raiseAlerts(c, { tenantId: T, farmId: F }, [alert('water-late')]);
  assert.deepEqual(emailed(c), [['water-late title']]);
});

test('nothing new, nothing emailed; a bad alert is refused before anything is saved', async () => {
  const c = conn({ seen: ['livestock-heat-1'] });
  assert.equal(await raiseAlerts(c, { tenantId: T, farmId: F }, [alert('livestock-heat')]), 0);
  assert.deepEqual(emailed(c), []);
  const d = conn();
  await assert.rejects(raiseAlerts(d, { tenantId: T, farmId: F }, [alert('livestock-heat'), { category: 'x', title: 't' }]), /dedupKey/);
  assert.deepEqual(d.log, []);
});

test('quietKinds asks once, and not at all for no kinds', async () => {
  const c = conn({ quiet: ['water-late'] });
  assert.deepEqual([...await quietKinds(c, ['water-late', 'livestock-heat'])], ['water-late']);
  assert.deepEqual([...await quietKinds(c, [])], []);
  assert.equal(c.log.length, 1);
});
