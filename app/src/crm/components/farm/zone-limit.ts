// Long lists (zones, blocks, action cards, alerts): the items that need attention first,
// and the rest behind a button. Written for zone lists; the noun is a parameter.
// Big farms have hundreds of zones, and one block per zone made a tab hundreds of
// screens tall on a phone (owner decision 2026-12-26: about 10 first, then "Show all").
// This is the pure part (ordering and slicing), kept free of React so it can be tested
// on its own; the button is ZoneListLimit.tsx.

/** How many zones a list shows before "Show all". */
export const ZONE_LIMIT = 10;

/** A sort key: compared item by item, lower first. NaN counts as last. */
export type NeedKey = readonly number[];

const num = (v: number | undefined) => (v === undefined || Number.isNaN(v) ? Infinity : v);

function compareKeys(a: NeedKey, b: NeedKey): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = num(a[i]), y = num(b[i]);
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

/**
 * Worst first: by the list's own attention signal (`need`, lower = sooner), then by name.
 * Equal items keep the order they came in. The input is not changed.
 */
export function byNeed<T>(items: readonly T[], need: (t: T) => NeedKey, name: (t: T) => string | null | undefined): T[] {
  return items
    .map((t, i) => ({ t, i, k: need(t), n: name(t) ?? '' }))
    .sort((a, b) => compareKeys(a.k, b.k) || byName(a.n, b.n) || a.i - b.i)
    .map((x) => x.t);
}

export interface Limited<T> { shown: T[]; total: number; hidden: number; limited: boolean }

/**
 * The first `limit` items unless `open`. A list of `limit` or fewer is shown whole.
 * `keep`: items past the limit that stay shown anyway while it is cut short (one being
 * edited, so collapsing does not throw a half-written form away). They keep their place in order.
 */
export function limitZones<T>(items: readonly T[], open: boolean, limit = ZONE_LIMIT, keep?: (t: T) => boolean): Limited<T> {
  const limited = items.length > limit;
  const shown = limited && !open ? items.filter((t, i) => i < limit || (keep?.(t) ?? false)) : [...items];
  return { shown, total: items.length, hidden: items.length - shown.length, limited };
}

/**
 * Which items past the limit stay shown while the list is cut short.
 * `kept`: those being edited when "Show fewer" was pressed. `pinned`: those just saved, which
 * may have moved down the order; they stay until the list is next opened or cut short.
 */
export interface KeepState { kept: ReadonlySet<string>; pinned: ReadonlySet<string> }

export const NO_KEEP: KeepState = { kept: new Set(), pinned: new Set() };

/** The list is opened or cut short: start again, keeping only what is being edited when it is cut. */
export function keepOnToggle(nextOpen: boolean, editing: ReadonlySet<string>): KeepState {
  return { kept: nextOpen ? new Set() : new Set(editing), pinned: new Set() };
}

/** An item was just saved: keep it shown wherever the order now puts it. */
export function keepPinned(s: KeepState, id: string): KeepState {
  return s.pinned.has(id) ? s : { ...s, pinned: new Set([...s.pinned, id]) };
}

export const isKept = (s: KeepState, id: string) => s.kept.has(id) || s.pinned.has(id);

/** The same, for lists that are not zones. */
export const LIST_LIMIT = ZONE_LIMIT;
export const limitList = limitZones;

/** The button's words. */
export function toggleWords(total: number, open: boolean, noun = 'zones'): string {
  return open ? 'Show fewer' : `Show all ${total.toLocaleString('en-US')} ${noun}`;
}

/** The line beside the button while the list is cut short. `order` says how it is ordered, if it is. */
export function limitNote(shown: number, total: number, noun = 'zones', order?: string): string {
  const of = `${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${noun}`;
  return order ? `Showing ${of}, ${order}.` : `Showing the first ${of}.`;
}
