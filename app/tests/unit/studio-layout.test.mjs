// The Twin Studio property map on a phone and for viewers (studio-layout.ts, studio-roles.ts):
// which layout a width gets, and which map tools each person sees. Viewers never see a tool
// that changes twins; the store and the server refuse such a change as well.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  studioLayout, PHONE_MAX_WIDTH, PHONE_QUERY, studioTools, isEditTool, modeAllowed, phoneToolSplit, MAP_TOOLS,
  creditClearance, CREDIT_GAP_PX,
} from '../../src/crm/pages/farm/studio/studio-layout.ts';
import { rolesCanEditStudio } from '../../src/crm/lib/studio-roles.ts';

test('a phone up to 767 px, a desktop from 768', () => {
  assert.equal(studioLayout(390), 'phone');
  assert.equal(studioLayout(320), 'phone');
  assert.equal(studioLayout(PHONE_MAX_WIDTH), 'phone');
  assert.equal(studioLayout(768), 'desktop');
  assert.equal(studioLayout(1280), 'desktop');
  assert.equal(PHONE_QUERY, '(max-width: 767px)');
});

test('no width known: desktop, as before', () => {
  for (const w of [0, -1, NaN, Infinity]) assert.equal(studioLayout(w), 'desktop');
});

test('owners and managers change twins; viewers do not', () => {
  assert.equal(rolesCanEditStudio(['account:owner', 'farm:view', 'farm:onboard']), true);
  assert.equal(rolesCanEditStudio(['farm:view', 'farm:onboard']), true);
  assert.equal(rolesCanEditStudio(['platform:admin']), true);
  assert.equal(rolesCanEditStudio(['farm:view', 'farm.portfolio.view']), false);
  assert.equal(rolesCanEditStudio([]), false);
  assert.equal(rolesCanEditStudio(undefined), false);
  assert.equal(rolesCanEditStudio(null), false);
});

const CHANGES = ['edit', 'parcel', 'freehand', 'library', 'rect', 'circle', 'row', 'duplicate', 'delete', 'undo', 'redo'];
const LOOKS = ['select', 'measure', 'isolate', 'labels', 'health', 'reports'];

test('a viewer sees only the tools that change nothing', () => {
  assert.deepEqual(studioTools(false), LOOKS);
  for (const id of studioTools(false)) assert.equal(isEditTool(id), false, id);
});

test('an owner or manager sees every tool, in rail order', () => {
  assert.deepEqual(studioTools(true), MAP_TOOLS.map((t) => t.id));
  for (const id of CHANGES) assert.ok(studioTools(true).includes(id), id);
  for (const id of CHANGES) assert.equal(isEditTool(id), true, id);
});

test('a viewer can only select and measure on the map', () => {
  assert.equal(modeAllowed('select', false), true);
  assert.equal(modeAllowed('measure', false), true);
  for (const m of ['edit', 'parcel', 'place', 'rect', 'circle', 'row', 'freehand']) {
    assert.equal(modeAllowed(m, false), false, m);
    assert.equal(modeAllowed(m, true), true, m);
  }
});

test('on a phone: a short bar, the rest in More, nothing lost or shown twice', () => {
  for (const canEdit of [true, false]) {
    const { bar, more } = phoneToolSplit(canEdit);
    assert.ok(bar.length <= 4, `bar has ${bar.length}`);
    assert.ok(bar.includes('select'));
    assert.deepEqual([...bar, ...more].sort(), [...studioTools(canEdit)].sort());
    assert.equal(new Set([...bar, ...more]).size, bar.length + more.length);
  }
  assert.deepEqual(phoneToolSplit(true).bar, ['select', 'parcel', 'library', 'undo']);
  assert.deepEqual(phoneToolSplit(false).bar, ['select', 'measure', 'isolate']);
  for (const id of [...phoneToolSplit(false).bar, ...phoneToolSplit(false).more]) assert.equal(isEditTool(id), false, id);
});

test('the bottom stacks sit just above the map credit, however many lines it takes', () => {
  // One line on a wide map: credit top 20 px above the map's bottom edge.
  assert.equal(creditClearance(800, 780, 32), 20 + CREDIT_GAP_PX);
  // Three lines on a phone (measured 2026-12-29 at 390 x 844): 74 px.
  assert.equal(creditClearance(787, 713, 96), 74 + CREDIT_GAP_PX);
  // Fractional pixels round up, never into the credit.
  assert.equal(creditClearance(800.4, 780, 0), 21 + CREDIT_GAP_PX);
  // A credit below the edge (should not happen) clamps to the gap.
  assert.equal(creditClearance(800, 810, 0), CREDIT_GAP_PX);
});

test('not measured yet: the fallback', () => {
  assert.equal(creditClearance(800, null, 96), 96);
  assert.equal(creditClearance(800, undefined, 32), 32);
  assert.equal(creditClearance(NaN, 780, 32), 32);
});
