// What the "it's ready" email says, and the order in which a person is marked and emailed.
// Who is due is the database's answer: tests/integration/notify-ready.test.mjs.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readyEmail, featuresLink, tellOne, tellAll } from '../../api/v1/farm/features/notify-ready/rules.mjs';

const BASE = 'https://app.example';
const maps = { id: 'made-up', name: 'Made-up maps', summary: 'Maps of things that are not there.', testing: false };
const scan = { id: 'made-up-scan', name: 'Made-up scan', summary: 'Looks for things that are not there.', testing: false };
const lines = (e) => e.blocks.map((b) => b.text);

describe('one thing is ready', () => {
  const e = readyEmail([maps], BASE);
  test('the subject and the title name it', () => assert.deepEqual([e.subject, e.title], ['Made-up maps is ready', 'Made-up maps is ready']));
  test('what it does is the catalogue\'s own line, unchanged', () => {
    assert.equal(lines(e)[0], maps.summary);
    assert.equal(e.preheader, maps.summary);
  });
  test('the button goes to the Features page and says so', () => {
    assert.deepEqual(e.cta, { label: 'Open your Features page', href: 'https://app.example/operations.html?view=features' });
  });
  test('it says why the person got it, and that it comes once', () => assert.match(e.footerNote, /once, because you pressed "Tell me when it's ready"/));
  test('nothing internal is shown', () => assert.ok(!JSON.stringify(e).includes('made-up')));
});

test('it says the account has it, and never promises the reader can act on it', () => {
  // Access is per account; a viewer who asked may only be able to look.
  for (const e of [readyEmail([maps], BASE), readyEmail([maps, scan], BASE), readyEmail([{ name: 'X' }], BASE)]) {
    const all = JSON.stringify(e);
    assert.ok(!/you can use/i.test(all), all);
    assert.match(all, /now on in your account/);
  }
});

describe('something still in testing', () => {
  const e = readyEmail([{ ...maps, testing: true }], BASE);
  test('is not called finished', () => {
    assert.equal(e.subject, 'Made-up maps is ready for you to try');
    assert.ok(lines(e).some((t) => /still being tested/.test(t) && /only some of your farms/.test(t)));
  });
  test('only a true flag counts', () => {
    for (const testing of [undefined, null, 'yes', 1]) assert.equal(readyEmail([{ ...maps, testing }], BASE).subject, 'Made-up maps is ready');
  });
});

describe('several things ready at once', () => {
  const e = readyEmail([maps, { ...scan, testing: true }], BASE);
  test('come in one email that names each with its own line', () => {
    assert.equal(e.subject, '2 things you asked about are ready');
    assert.deepEqual(e.blocks.slice(0, 2), [{ kind: 'heading', text: 'Made-up maps' }, { kind: 'paragraph', text: maps.summary }]);
    assert.deepEqual(e.blocks.slice(2, 4), [{ kind: 'heading', text: 'Made-up scan' }, { kind: 'paragraph', text: scan.summary }]);
    assert.equal(e.preheader, 'Made-up maps, Made-up scan');
  });
  test('the testing note sits with the one it is about', () => {
    assert.match(e.blocks[4].text, /still being tested/);
    assert.equal(e.blocks.filter((b) => /still being tested/.test(b.text)).length, 1);
  });
});

describe('missing data stays missing', () => {
  test('no summary: the line is left out and nothing is written in its place', () => {
    for (const summary of [undefined, null, '', '   ', 7]) {
      const e = readyEmail([{ name: 'Made-up maps', summary }], BASE);
      assert.deepEqual(lines(e), ['It is now on in your account. You will find it on your Features page, with everything else in your account.'], String(summary));
      assert.equal(e.preheader, 'It is now on in your account.');
    }
  });
  test('something with no name is not announced', () => {
    assert.equal(readyEmail([maps, { summary: 'No name.' }, null], BASE).subject, 'Made-up maps is ready');
  });
  test('nothing to name: no email at all', () => {
    for (const items of [undefined, null, [], 'x', {}, [{}], [{ name: '  ' }], [null]]) assert.equal(readyEmail(items, BASE), null, JSON.stringify(items));
  });
});

test('the link is the same page whatever the address ends with', () => {
  for (const base of ['https://app.example', 'https://app.example/', 'https://app.example//']) {
    assert.equal(featuresLink(base), 'https://app.example/operations.html?view=features');
  }
});

// --- the order of marking and emailing -----------------------------------------------
// A stand-in for the two places the worker writes: the requests (told or not) and the
// email queue. Every step gives way first, as a database call does, so two workers
// really do interleave.
const tick = () => new Promise((r) => { setImmediate(r); });
function standIn(requests) {
  const told = new Set(); const sent = []; const calls = [];
  const key = (p, id) => `${p.user_id}:${id}`;
  const steps = {
    mark: async (p, ids) => { await tick(); calls.push('mark'); const got = ids.filter((id) => !told.has(key(p, id))); got.forEach((id) => told.add(key(p, id))); return got; },
    queue: async (p, items) => {
      await tick(); calls.push('queue');
      if (p.breaks) throw new Error('queue down');
      if (p.left) return 0;
      sent.push(`${p.user_id}: ${items.map((i) => i.id).join('+')}`); return 1;
    },
    unmark: async (p, ids) => { await tick(); calls.push('unmark'); if (p.stuck) throw new Error('database down'); ids.forEach((id) => told.delete(key(p, id))); },
  };
  return { steps, sent, calls, told: () => [...told].sort(), people: () => requests.map((r) => ({ tenant_id: 't', ...r, items: r.items.map((id) => ({ id })) })) };
}

describe('telling one person', () => {
  test('marks first, then queues one email for everything that is ready', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps', 'scan'] }]);
    assert.equal(await tellOne(s.people()[0], s.steps), 1);
    assert.deepEqual([s.calls, s.sent, s.told()], [['mark', 'queue'], ['ann: maps+scan'], ['ann:maps', 'ann:scan']]);
  });
  test('looking again sends nothing', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'] }]);
    await tellAll(s.people(), s.steps);
    assert.equal(await tellAll(s.people(), s.steps), 0);
    assert.deepEqual([s.sent, s.calls], [['ann: maps'], ['mark', 'queue', 'mark']]);
  });
  test('two workers at the same moment send one email between them', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'] }, { user_id: 'bob', items: ['maps', 'scan'] }]);
    const counts = await Promise.all([tellAll(s.people(), s.steps), tellAll(s.people(), s.steps), tellAll(s.people(), s.steps)]);
    assert.equal(counts.reduce((a, b) => a + b), 2);
    assert.deepEqual(s.sent.sort(), ['ann: maps', 'bob: maps+scan']);
  });
  test('what another worker already marked is left out of the email', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'] }]);
    await tellAll(s.people(), s.steps);
    const again = { tenant_id: 't', user_id: 'ann', items: [{ id: 'maps' }, { id: 'scan' }] };
    assert.equal(await tellOne(again, s.steps), 1);
    assert.deepEqual(s.sent, ['ann: maps', 'ann: scan']);
  });
  test('someone who left a moment ago: no email, and not recorded as told', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'], left: true }]);
    assert.equal(await tellOne(s.people()[0], s.steps), 0);
    assert.deepEqual([s.calls, s.sent, s.told()], [['mark', 'queue', 'unmark'], [], []]);
  });
  test('a queue that fails: the mark is taken back, the others still go, and it works next time', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'], breaks: true }, { user_id: 'bob', items: ['maps'] }]);
    const warned = [];
    assert.equal(await tellAll(s.people(), s.steps, (e) => warned.push(e.message)), 1);
    assert.deepEqual([s.sent, s.told(), warned], [['bob: maps'], ['bob:maps'], ['queue down']]);
    const mended = s.people().map((p) => ({ ...p, breaks: false }));
    assert.equal(await tellAll(mended, s.steps), 1);
    assert.deepEqual(s.sent, ['bob: maps', 'ann: maps']);
  });
  test('a mark that cannot be taken back is reported, not hidden, and does not stop the rest', async () => {
    const s = standIn([{ user_id: 'ann', items: ['maps'], left: true, stuck: true }, { user_id: 'bob', items: ['maps'] }]);
    const warned = [];
    assert.equal(await tellAll(s.people(), s.steps, (e) => warned.push(e.message)), 1);
    assert.deepEqual([s.sent, warned], [['bob: maps'], ['database down']]);
  });
  test('nobody due: nothing happens', async () => {
    const s = standIn([]);
    assert.equal(await tellAll(s.people(), s.steps), 0);
    assert.deepEqual(s.calls, []);
  });
});
