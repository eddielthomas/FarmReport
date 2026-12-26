// The farm's data agreement (farm-consent): where it stands, what "I agree" must carry,
// the words being the same in code and in the notes, and FARM_RF2 off meaning no routes.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

delete process.env.FARM_RF2;
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGPASSWORD: 'none', PGDATABASE: 'nothing_test' });
const { standing, readGive } = await import('../../api/v1/farm/features/farm-consent/rules.mjs');
const { AGREEMENT } = await import('../../api/v1/farm/features/farm-consent/agreement.mjs');
const { CONSENT_VERSION } = await import('../../api/v1/farm/features/_rf2/shared.mjs');
const feature = await import('../../api/v1/farm/features/farm-consent/feature.mjs');

describe('where the agreement stands', () => {
  const row = (id, version, given_at, revoked_at = null) => ({ id, version, given_at, revoked_at, given_by: 'Olive', revoked_by: revoked_at ? 'Olive' : null });
  test('never given', () => {
    assert.deepEqual(standing(null, [], 'v1'), { state: 'not_given', current_version: 'v1', live: null, history: [] });
  });
  test('given to the current words', () => {
    const h = [row('k1', 'v1', '2026-12-20T10:00:00Z')];
    const s = standing({ id: 'k1', version: 'v1', givenAt: '2026-12-20T10:00:00Z' }, h, 'v1');
    assert.deepEqual([s.state, s.live], ['given', { version: 'v1', given_at: '2026-12-20T10:00:00.000Z', given_by: 'Olive' }]);
    assert.deepEqual(s.history, [{ version: 'v1', given_at: '2026-12-20T10:00:00.000Z', given_by: 'Olive', revoked_at: null, revoked_by: null }]);
  });
  test('given to older words is not the same as given', () => {
    const s = standing({ id: 'k0', version: 'v0', givenAt: '2026-01-01T00:00:00Z' }, [row('k0', 'v0', '2026-01-01T00:00:00Z')], 'v1');
    assert.equal(s.state, 'outdated');
  });
  test('withdrawn: not given, and the history keeps both', () => {
    const s = standing(null, [row('k1', 'v1', '2026-12-20T10:00:00Z', '2026-12-21T10:00:00Z')], 'v1');
    assert.equal(s.state, 'not_given');
    assert.deepEqual(s.history[0].revoked_at, '2026-12-21T10:00:00.000Z');
  });
  test('someone no longer in the account stays unnamed, not blank text', () => {
    const s = standing({ id: 'k1', version: 'v1', givenAt: '2026-12-20T10:00:00Z' }, [{ ...row('k1', 'v1', '2026-12-20T10:00:00Z'), given_by: null }], 'v1');
    assert.equal(s.live.given_by, null);
  });
});

describe('"I agree" must name the words that were shown', () => {
  test('the current version only', () => {
    assert.deepEqual(readGive({ version: 'v1' }, 'v1'), {});
    assert.deepEqual(readGive({ version: 'v0' }, 'v1'), { error: 'not_the_current_version' });
    assert.deepEqual(readGive({ version: 'V1' }, 'v1'), { error: 'not_the_current_version' });
    for (const b of [{}, { version: 1 }, { version: 'x'.repeat(33) }]) assert.equal(readGive(b, 'v1').error, 'version_must_be_text');
    for (const b of [null, undefined, [], 'v1', Buffer.from('v1')]) assert.equal(readGive(b, 'v1').error, 'invalid_body');
  });
});

describe('the words', () => {
  test('are version v1, approved as final, and cover all four uses in one agreement', () => {
    assert.equal(AGREEMENT.version, CONSENT_VERSION);
    assert.equal(CONSENT_VERSION, 'v1');
    assert.equal(AGREEMENT.draft, false, 'the owner approved the wording on 2026-12-26');
    const all = AGREEMENT.paragraphs.join(' ');
    for (const use of [/measure your farm/, /keep the results/, /test and improve the methods and models/, /totals for a whole region/, /withdraw/]) assert.match(all, use);
    assert.ok(Object.isFrozen(AGREEMENT) && Object.isFrozen(AGREEMENT.paragraphs));
  });
  test('are the same in the notes the owner reviews', () => {
    const doc = readFileSync(new URL('../../../docs/features/farm-consent.md', import.meta.url), 'utf8');
    assert.match(doc, /approved by the owner as final on 2026-12-26/); assert.doesNotMatch(doc, /DRAFT/);
    for (const p of AGREEMENT.paragraphs) assert.ok(doc.includes(p), `missing from docs/features/farm-consent.md: ${p.slice(0, 60)}…`);
  });
  test('make no promise of savings, yield or safety', () => {
    assert.doesNotMatch(AGREEMENT.paragraphs.join(' '), /sav(e|ing)|yield|safe|guarantee/i);
  });
});

describe('FARM_RF2 off', () => {
  test('no routes; with it on there are three, and withdrawing needs no switch', () => {
    assert.deepEqual([feature.default.name, feature.default.routes.length, feature.routes.length], ['farm-consent', 0, 3]);
    const by = Object.fromEntries(feature.routes.map((r) => [r.method, [r.capability ?? null, r.needs]]));
    assert.deepEqual(by, { GET: ['farm-consent', 'view'], POST: ['farm-consent', 'owner'], DELETE: [null, 'owner'] });
  });
  test('every handler answers 404 without touching the database', async () => {
    const req = { url: '/x', headers: {}, tenant: { get id() { throw new Error('the database was asked'); } } };
    for (const r of feature.routes) {
      const res = { status: null, writeHead(s) { this.status = s; return this; }, setHeader() {}, write() {}, end() {} };
      await r.handler(req, res, { farmId: '00000000-0000-4000-8000-000000000001' });
      assert.equal(res.status, 404, r.method);
    }
  });
});
