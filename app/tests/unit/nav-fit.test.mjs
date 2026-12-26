// Which top-bar links stay in the bar on a narrow screen and which go into "More"
// (src/crm/components/shell/nav-fit.ts, owner decision 2026-12-26: on a phone the links
// sat off screen in a strip that scrolled sideways with no hint).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const src = readFileSync(new URL('../../src/crm/components/shell/nav-fit.ts', import.meta.url), 'utf8');
assert.doesNotMatch(src, /^\s*import\s/m, 'nav-fit.ts stays free of imports');
const { fitNav } = await import(`data:text/javascript;base64,${Buffer.from(stripTypeScriptTypes(src)).toString('base64')}`);

const L = (...ws) => ws.map((w, i) => ({ key: `k${i}`, width: w }));
const GAP = 4, MORE = 70;

describe('fitNav', () => {
  test('everything fits: all links stay and there is no menu', () => {
    assert.deepEqual(fitNav(L(40, 40, 40), 128, GAP, MORE, 'k0'), { shown: ['k0', 'k1', 'k2'], menu: [] });
  });
  test('nothing drawn (every link hidden by its nav.When): no menu', () => {
    assert.deepEqual(fitNav([], 10, GAP, MORE, null), { shown: [], menu: [] });
  });
  test('not measured yet (no room reported): everything stays', () => {
    assert.deepEqual(fitNav(L(40, 40), 0, GAP, MORE, null), { shown: ['k0', 'k1'], menu: [] });
  });
  test('too many: the first ones stay in order, the rest go into the menu in order', () => {
    // room 200: More 70 leaves 130; each link costs 44 -> two stay (88), a third would need 132.
    assert.deepEqual(fitNav(L(40, 40, 40, 40, 40), 200, GAP, MORE, 'k0'), { shown: ['k0', 'k1'], menu: ['k2', 'k3', 'k4'] });
  });
  test('the page you are on always stays, even when it comes last', () => {
    const r = fitNav(L(40, 40, 40, 40, 90), 220, GAP, MORE, 'k4');
    assert.ok(r.shown.includes('k4'));
    assert.ok(!r.menu.includes('k4'));
    assert.deepEqual(r, { shown: ['k0', 'k4'], menu: ['k1', 'k2', 'k3'] }, 'room is kept for it first, then the bar fills in order');
  });
  test('the page you are on stays even when it alone does not fit beside More', () => {
    assert.deepEqual(fitNav(L(40, 200, 40), 150, GAP, MORE, 'k1'), { shown: ['k1'], menu: ['k0', 'k2'] });
  });
  test('a later, shorter link does not jump ahead of a longer one that did not fit', () => {
    assert.deepEqual(fitNav(L(40, 100, 20), 160, GAP, MORE, 'k0'), { shown: ['k0'], menu: ['k1', 'k2'] });
  });
  test('an unknown active key is ignored', () => {
    assert.deepEqual(fitNav(L(40, 40, 40), 120, GAP, MORE, 'nope'), { shown: ['k0'], menu: ['k1', 'k2'] });
  });
  test('the kept links and More never take more than the room', () => {
    for (let room = 60; room < 600; room += 7) {
      const links = L(38, 90, 38, 38, 38, 38, 38, 38, 38, 38);
      const r = fitNav(links, room, GAP, MORE, 'k1');
      if (!r.menu.length) continue;
      const used = r.shown.reduce((s, k) => s + links.find((l) => l.key === k).width + GAP, 0) + MORE;
      if (r.shown.length > 1) assert.ok(used <= room, `room ${room}: used ${used}`);
      assert.deepEqual([...r.shown, ...r.menu].sort(), links.map((l) => l.key).sort(), 'every link is reachable');
    }
  });
});

test('TopNav measures each link inside its nav.When, so a hidden link leaves no empty menu item', () => {
  const nav = readFileSync(new URL('../../src/crm/components/shell/TopNav.tsx', import.meta.url), 'utf8');
  assert.match(nav, /links\.map\(\(l\) => wrapWhen\(l, <Pill l=\{l\} isActive=\{l\.key === active\} measure \/>\)\)/);
  assert.match(nav, /menu\.length > 0 && <MoreMenu/);
  assert.match(nav, /aria-haspopup="menu"/);
  assert.match(nav, /aria-expanded=\{open\}/);
  assert.match(nav, /aria-controls=\{menuId\}/);
});
