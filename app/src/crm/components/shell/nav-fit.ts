// Which top-bar links stay in the bar and which go into the "More" menu (TopNav.tsx).
// Pure, no imports: tests/unit/nav-fit.test.mjs loads this file on its own.
//
// Rules:
//   - Everything fits: every link stays, no menu.
//   - Otherwise links stay in their own order while they fit beside the More button,
//     and the rest go into the menu in the same order.
//   - The link for the page you are on always stays (room is kept for it first).
//   - A link that is not drawn (its nav.When hid it) is not passed in, so it never
//     leaves an empty menu item, and the menu only exists when something is in it.

export interface FitLink { key: string; width: number }
export interface FitPlan { shown: string[]; menu: string[] }

/**
 * @param links     the links that are drawn, in bar order, with their measured widths (px)
 * @param available the room the links have (px)
 * @param gap       the space between two items (px)
 * @param more      the width of the More button (px)
 * @param active    the key of the link for this page, if there is one
 */
export function fitNav(links: FitLink[], available: number, gap: number, more: number, active?: string | null): FitPlan {
  const keys = links.map((l) => l.key);
  const total = links.reduce((sum, l, i) => sum + l.width + (i ? gap : 0), 0);
  if (!links.length || !(available > 0) || total <= available) return { shown: keys, menu: [] };

  const here = links.find((l) => l.key === active);
  // Each link kept costs its width and the gap after it; the More button comes last.
  let room = available - more;
  const keep = new Set<string>();
  if (here) { keep.add(here.key); room -= here.width + gap; }
  for (const l of links) {
    if (keep.has(l.key)) continue;
    if (l.width + gap > room) break; // keep the order: no later, shorter link jumps ahead
    keep.add(l.key);
    room -= l.width + gap;
  }
  const shown = keys.filter((k) => keep.has(k));
  const menu = keys.filter((k) => !keep.has(k));
  return menu.length ? { shown, menu } : { shown: keys, menu: [] };
}
