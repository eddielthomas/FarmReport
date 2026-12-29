// Map credits stay clear of a bar laid over the map (src/engines/map-insets.js).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { bottomClearance, bottomInsetCss, keepCreditsAbove, liftMapLibreBottomControls, MAP_BOTTOM_INSET_VAR, MAP_RIGHT_INSET_VAR, rightInsetCss, stackedBottomClearance } from '../../src/engines/map-insets.js';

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

describe('rightInsetCss', () => {
  test('falls back to the map edge when the page sets no right inset', () => {
    assert.equal(rightInsetCss(), `var(${MAP_RIGHT_INSET_VAR}, 0px)`);
    assert.equal(rightInsetCss(4), `calc(var(${MAP_RIGHT_INSET_VAR}, 0px) + 4px)`);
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
    assert.equal(right.style.right, rightInsetCss());
    assert.equal(right.style.maxWidth, `calc(100% - 140px - var(${MAP_RIGHT_INSET_VAR}, 0px))`);
  });
  test('no scale corner: the credit may use the full width left of the right inset', () => {
    const right = corner();
    liftMapLibreBottomControls({ querySelector: (sel) => (sel.endsWith('bottom-right') ? right : null) });
    assert.equal(right.style.maxWidth, `calc(100% - var(${MAP_RIGHT_INSET_VAR}, 0px))`);
  });
  test('tolerates a missing container', () => {
    assert.doesNotThrow(() => liftMapLibreBottomControls(null));
  });
});

describe('stackedBottomClearance', () => {
  test('clears the highest of several bars', () => {
    // Dashboard 1280x800: viewport bottom 750, sun bar top 714, coordinates box top 705.
    assert.equal(stackedBottomClearance({ bottom: 750 }, [{ top: 714, height: 28 }, { top: 670, height: 39 }]), 84);
  });
  test('ignores hidden or missing bars', () => {
    assert.equal(stackedBottomClearance({ bottom: 750 }, [{ top: 714, height: 28 }, { top: 0, height: 0 }, null]), 40);
    assert.equal(stackedBottomClearance({ bottom: 750 }, []), 0);
    assert.equal(stackedBottomClearance({ bottom: 750 }, null), 0);
  });
});

describe('keepCreditsAbove', () => {
  const el = (rect) => {
    const props = new Map();
    return { rect, getBoundingClientRect: () => rect, style: { setProperty: (k, v) => props.set(k, v), removeProperty: (k) => props.delete(k) }, props };
  };
  test('sets the inset for the highest bar on every target, and clears it on stop', () => {
    const host = el({ bottom: 750 });
    const bar = el({ top: 714, height: 28 });
    const boxes = el({ top: 670, height: 39 });
    const a = el({}); const b = el({});
    const stop = keepCreditsAbove({ host, bars: [bar, boxes, null], targets: [a, null, b] });
    assert.equal(a.props.get(MAP_BOTTOM_INSET_VAR), '84px');
    assert.equal(b.props.get(MAP_BOTTOM_INSET_VAR), '84px');
    stop();
    assert.equal(a.props.has(MAP_BOTTOM_INSET_VAR), false);
  });
  test('falls back to the sun bar when the boxes are hidden', () => {
    const t = el({});
    const stop = keepCreditsAbove({ host: el({ bottom: 750 }), bars: [el({ top: 714, height: 28 }), el({ top: 0, height: 0 })], targets: [t] });
    assert.equal(t.props.get(MAP_BOTTOM_INSET_VAR), '40px');
    stop();
  });
});
