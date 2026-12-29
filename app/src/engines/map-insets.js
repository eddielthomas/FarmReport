// =============================================================================
// engines/map-insets.js — keep map credits clear of bars laid over the map
// -----------------------------------------------------------------------------
// A page that lays a bar along the bottom of a map (the dashboard's sun bar)
// sets the CSS variable --map-bottom-inset on an element around the map. Each
// engine lifts its credit and scale by that much, so the credit stays fully
// visible whatever the bar's height. Without the variable nothing moves.
// =============================================================================

/** The CSS variable a page sets (in px) to lift map credits off the bottom. */
export const MAP_BOTTOM_INSET_VAR = '--map-bottom-inset';

/** CSS `bottom` value: the page's inset plus `extraPx`. */
export const bottomInsetCss = (extraPx = 0) =>
  extraPx ? `calc(var(${MAP_BOTTOM_INSET_VAR}, 0px) + ${extraPx}px)` : `var(${MAP_BOTTOM_INSET_VAR}, 0px)`;

/**
 * How far up from the host's bottom edge the map credits must sit to clear a
 * bar: the distance from the bar's top to the host's bottom, plus a gap.
 * A hidden bar (no height) or one above the host needs no room.
 * @param {{ bottom:number }} hostRect
 * @param {{ top:number, height:number }} barRect
 * @param {number} [gap=4]
 */
export function bottomClearance(hostRect, barRect, gap = 4) {
  if (!hostRect || !barRect || !(barRect.height > 0)) return 0;
  const room = hostRect.bottom - barRect.top;
  if (!Number.isFinite(room) || room <= 0) return 0;
  return Math.ceil(room + gap);
}

/**
 * Lift MapLibre's bottom control corners by the page's inset, and keep the
 * credit (bottom-right) from running under the scale (bottom-left): the credit
 * wraps instead.
 * @param {HTMLElement} container map.getContainer()
 */
export function liftMapLibreBottomControls(container) {
  const left  = container?.querySelector?.('.maplibregl-ctrl-bottom-left');
  const right = container?.querySelector?.('.maplibregl-ctrl-bottom-right');
  if (left)  left.style.bottom  = bottomInsetCss();
  if (right) {
    right.style.bottom = bottomInsetCss();
    // Room for the scale (maxWidth 120 + its 10px margin) and a small gap.
    right.style.maxWidth = left ? 'calc(100% - 140px)' : '100%';
  }
}
