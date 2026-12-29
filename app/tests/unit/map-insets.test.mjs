// Map credits stay clear of a bar laid over the map (src/engines/map-insets.js).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { bottomClearance, bottomInsetCss, liftMapLibreBottomControls, MAP_BOTTOM_INSET_VAR } from '../../src/engines/map-insets.js';

describe('bottomClearance', () => {
  test('room from the bar top to the host bottom, plus the gap', () => {
    // Dashboard: viewport bottom 750, a 28px bar 8px off the bottom (top 714).
    assert.equal(bottomClearance({ bottom: 750 }, { top: 714, height: 28 }), 40);
    assert.equal(bottomClearance({ bottom: 750 }, { top: 714, height: 28 }, 0), 36);
  });
  test('follows a taller bar', () => {
    assert.equal(bottomClearance({ bottom: 750 }, { top: 680, height: 62 }), 74);
  });
  test('rounds up so the credit never shares a pixel row with the bar', () => {
    assert.equal(bottomClearance({ bottom: 750.5 }, { top: 714.2, height: 28 }, 0), 37);
  });
  test('a hidden or missing bar needs no room', () => {
    assert.equal(bottomClearance({ bottom: 750 }, { top: 0, height: 0 }), 0);
    assert.equal(bottomClearance({ bottom: 750 }, null), 0);
    assert.equal(bottomClearance(null, { top: 714, height: 28 }), 0);
  });
  test('a bar above the host bottom edge region needs no room', () => {
    assert.equal(bottomClearance({ bottom: 750 }, { top: 760, height: 28 }), 0);
  });
});

describe('bottomInsetCss', () => {
  test('falls back to no lift when the page sets no inset', () => {
    assert.equal(bottomInsetCss(), `var(${MAP_BOTTOM_INSET_VAR}, 0px)`);
    assert.equal(bottomInsetCss(10), `calc(var(${MAP_BOTTOM_INSET_VAR}, 0px) + 10px)`);
  });
});

describe('liftMapLibreBottomControls', () => {
  const corner = () => ({ style: {} });
  test('lifts both bottom corners and keeps the credit off the scale', () => {
    const left = corner(); const right = corner();
    const container = { querySelector: (sel) => (sel.endsWith('bottom-left') ? left : sel.endsWith('bottom-right') ? right : null) };
    liftMapLibreBottomControls(container);
    assert.equal(left.style.bottom, bottomInsetCss());
    assert.equal(right.style.bottom, bottomInsetCss());
    assert.equal(right.style.maxWidth, 'calc(100% - 140px)');
  });
  test('no scale corner: the credit may use the full width', () => {
    const right = corner();
    liftMapLibreBottomControls({ querySelector: (sel) => (sel.endsWith('bottom-right') ? right : null) });
    assert.equal(right.style.maxWidth, '100%');
  });
  test('tolerates a missing container', () => {
    assert.doesNotThrow(() => liftMapLibreBottomControls(null));
  });
});
