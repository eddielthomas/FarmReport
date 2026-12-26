// "Show all N zones": a long zone list shows its first 10 (already ordered by need) and
// keeps the rest behind one real button. Lists of 10 or fewer are shown whole, with no button.
//
//   const top = useZoneLimit(byNeed(zones, (z) => [z.flag ? 0 : 1], (z) => z.name));
//   <ul id={top.listId}>{top.shown.map(...)}</ul>
//   <ShowAllZones limit={top} order="those that need attention first" />
import * as React from 'react';
import { ZONE_LIMIT, limitNote, limitZones, toggleWords, type Limited } from './zone-limit';

export { ZONE_LIMIT, byNeed, type NeedKey } from './zone-limit';

export interface ZoneLimit<T> extends Limited<T> { open: boolean; setOpen: (open: boolean) => void; listId: string }

export function useZoneLimit<T>(items: readonly T[], limit = ZONE_LIMIT): ZoneLimit<T> {
  const [open, setOpen] = React.useState(false);
  const listId = React.useId();
  return { ...limitZones(items, open, limit), open, setOpen, listId };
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
