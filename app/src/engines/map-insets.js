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

/** The CSS variable a page sets (in px) to keep the bottom-right credit clear of a
 *  toolbar it runs down the map's right edge (the dashboard's map toolbar). */
export const MAP_RIGHT_INSET_VAR = '--map-right-inset';

/** CSS `right` value: the page's right inset plus `extraPx`. */
export const rightInsetCss = (extraPx = 0) =>
  extraPx ? `calc(var(${MAP_RIGHT_INSET_VAR}, 0px) + ${extraPx}px)` : `var(${MAP_RIGHT_INSET_VAR}, 0px)`;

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
    right.style.right  = rightInsetCss();
    // Room for the scale (maxWidth 120 + its 10px margin), a small gap and the page's right inset.
    right.style.maxWidth = left ? `calc(100% - 140px - ${rightInsetCss()})` : `calc(100% - ${rightInsetCss()})`;
  }
}

/**
 * Room needed to clear several bars at once: the largest bottomClearance of
 * any of them. Hidden bars (no height) count for nothing.
 * @param {{ bottom:number }} hostRect
 * @param {Array<{ top:number, height:number }|null|undefined>} barRects
 * @param {number} [gap=4]
 */
export function stackedBottomClearance(hostRect, barRects, gap = 4) {
  let px = 0;
  for (const r of barRects || []) px = Math.max(px, bottomClearance(hostRect, r, gap));
  return px;
}

/**
 * Keep map credits above every bar laid over the bottom of a map, when the
 * page stacks more than one there (the dashboard puts its coordinates and
 * telemetry boxes just above the sun bar). Sets the inset variable on each
 * target, so the engines inside lift their credit and scale over the
 * highest bar. Re-measures when a bar or the host changes size, when the
 * host's own inset changes (the sun bar sets it inline) and on resize.
 * @param {{ host:HTMLElement, bars:Array<HTMLElement|null>, targets:Array<HTMLElement|null>, gap?:number }} opts
 * @returns {() => void} stop watching and clear the targets' inset
 */
export function keepCreditsAbove({ host, bars, targets, gap = 4 }) {
  const live = (list) => (list || []).filter(Boolean);
  const update = () => {
    if (!host) return;
    const rects = live(bars).map((b) => b.getBoundingClientRect());
    const px = stackedBottomClearance(host.getBoundingClientRect(), rects, gap);
    for (const t of live(targets)) t.style.setProperty(MAP_BOTTOM_INSET_VAR, `${px}px`);
  };
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
  const mo = typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
  if (host) { ro?.observe(host); mo?.observe(host, { attributes: true, attributeFilter: ['style', 'class'] }); }
  for (const b of live(bars)) ro?.observe(b);
  if (typeof window !== 'undefined') window.addEventListener('resize', update);
  update();
  return () => {
    ro?.disconnect(); mo?.disconnect();
    if (typeof window !== 'undefined') window.removeEventListener('resize', update);
    for (const t of live(targets)) t.style.removeProperty(MAP_BOTTOM_INSET_VAR);
  };
}
