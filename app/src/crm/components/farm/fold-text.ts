// Folding long per-item text on the crop tab (owner decision 2026-12-26: crop tabs on big
// farms were 17,000 to 22,000 px tall on a phone even with lists cut to ten). Nothing is
// taken away: details sit behind a button, and a sentence every item repeats word for
// word is said once for the whole list instead. This is the pure part, kept free of React
// so it can be tested on its own; the button is Fold.tsx.

/**
 * The text every item gives, when they all give the same one (ignoring items that give
 * none); otherwise null. Used to say a repeated sentence once above a list.
 * `min`: how many items must give it before it counts as shared (one item is not a pattern).
 * `every`: an item that gives none also stops it being shared, so a line said "for every zone" is true of every zone.
 */
export function shared<T>(items: readonly T[], text: (t: T) => string | null | undefined, min = 2, every = false): string | null {
  let found: string | null = null;
  let count = 0;
  for (const t of items) {
    const v = text(t)?.trim();
    if (!v) { if (every) return null; continue; }
    if (found === null) found = v;
    else if (v !== found) return null;
    count++;
  }
  return count >= min ? found : null;
}

/** The same for lists of sentences (e.g. "other things that can look like this"): equal when every entry is. */
export function sharedList<T>(items: readonly T[], list: (t: T) => readonly string[] | null | undefined, min = 2, every = false): string[] | null {
  const key = shared(items, (t) => { const l = list(t); return l?.length ? JSON.stringify(l) : null; }, min, every);
  return key === null ? null : (JSON.parse(key) as string[]);
}

/** The disclosure button's words. `what` names what is folded, e.g. "details" or "the readings". */
export function foldWords(open: boolean, what = 'details'): string {
  return `${open ? 'Hide' : 'Show'} ${what}`;
}
