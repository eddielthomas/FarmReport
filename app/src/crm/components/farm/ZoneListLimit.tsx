// "Show all N zones": a long zone list shows its first 10 (already ordered by need) and
// keeps the rest behind one real button. Lists of 10 or fewer are shown whole, with no button.
//
//   const top = useZoneLimit(byNeed(zones, (z) => [z.flag ? 0 : 1], (z) => z.name));
//   <ul id={top.listId}>{top.shown.map(...)}</ul>
//   <ShowAllZones limit={top} order="those that need attention first" />
//
// Lists whose items hold a form (action cards, alerts) pass `editing`: the ids of items with
// something unsaved. "Show fewer" keeps those shown until the list is opened again, so a
// half-written note is never thrown away by collapsing. useEditing() keeps that set.
import * as React from 'react';
import { NO_KEEP, ZONE_LIMIT, isKept, keepOnToggle, keepPinned, limitNote, limitZones, toggleWords, type KeepState, type Limited } from './zone-limit';

export { ZONE_LIMIT, LIST_LIMIT, byNeed, type NeedKey } from './zone-limit';

export interface ZoneLimit<T> extends Limited<T> {
  open: boolean; setOpen: (open: boolean) => void; listId: string;
  /** Keep this item (by `keep.key`) shown after a save moved it, until the list is next opened or cut short. */
  pin: (id: string) => void;
}

export interface KeepEditing<T> { key: (t: T) => string; editing: ReadonlySet<string> }

const NONE: ReadonlySet<string> = new Set();

export function useZoneLimit<T>(items: readonly T[], limit = ZONE_LIMIT, keep?: KeepEditing<T>): ZoneLimit<T> {
  const [open, setOpenState] = React.useState(false);
  // What was being edited when the list was cut short, and what was just saved: shown past the limit.
  const [held, setHeld] = React.useState<KeepState>(NO_KEEP);
  const listId = React.useId();
  const setOpen = (next: boolean) => { setHeld(keep ? keepOnToggle(next, keep.editing) : NO_KEEP); setOpenState(next); };
  const pin = React.useCallback((id: string) => setHeld((s) => keepPinned(s, id)), []);
  const any = held.kept.size > 0 || held.pinned.size > 0;
  const keepFn = keep && any ? (t: T) => isKept(held, keep.key(t)) : undefined;
  return { ...limitZones(items, open, limit, keepFn), open, setOpen, listId, pin };
}

/** The same hook, named for lists that are not zones. */
export const useListLimit = useZoneLimit;

/** Which items of a list have something unsaved. `mark(id, true)` when a form opens, `false` when it is done. */
export function useEditing() {
  const [editing, setEditing] = React.useState<ReadonlySet<string>>(NONE);
  const mark = React.useCallback((id: string, on: boolean) => setEditing((s) => {
    if (s.has(id) === on) return s;
    const n = new Set(s); if (on) n.add(id); else n.delete(id); return n;
  }), []);
  return { editing, mark };
}

/** Report `on` to `mark` for this id while it holds, and stop when the item goes away. */
export function useMarkEditing(mark: ((id: string, on: boolean) => void) | undefined, id: string, on: boolean) {
  React.useEffect(() => { mark?.(id, on); }, [mark, id, on]);
  React.useEffect(() => () => mark?.(id, false), [mark, id]);
}

/**
 * The button under a cut-short list. Focus stays on it either way; after "Show fewer" it is
 * scrolled back into view, since the list it sat under has just shrunk.
 */
export function ShowAllZones({ limit, noun = 'zones', order }: { limit: ZoneLimit<unknown>; noun?: string; order?: string }) {
  const ref = React.useRef<HTMLButtonElement>(null);
  const closed = React.useRef(false);
  React.useEffect(() => {
    if (closed.current) { closed.current = false; ref.current?.scrollIntoView({ block: 'center' }); }
  }, [limit.open]);
  if (!limit.limited) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      {!limit.open && <p className="text-[12px] text-[var(--fg-muted)]">{limitNote(limit.shown.length, limit.total, noun, order)}</p>}
      <button
        ref={ref} type="button" aria-expanded={limit.open} aria-controls={limit.listId}
        onClick={() => { closed.current = limit.open; limit.setOpen(!limit.open); }}
        className="inline-flex h-8 items-center rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-sunken)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {toggleWords(limit.total, limit.open, noun)}
      </button>
    </div>
  );
}
