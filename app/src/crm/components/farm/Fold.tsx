// One real button that shows or hides what is under it (aria-expanded, aria-controls).
// What is folded is only drawn once opened, so a chart or a table per zone costs nothing
// until someone asks for it. Words come from fold-text.ts.
//
//   <Fold what="details" about={zone.name}>…the long text…</Fold>
//   <Fold what="how this works" className="mt-2">…the method paragraph…</Fold>
import * as React from 'react';
import { foldWords } from './fold-text';

export { shared, sharedList, foldWords } from './fold-text';

export function Fold({ what = 'details', about, className = '', children }: {
  /** What is folded, in the button's words: "Show details" / "Hide details". */
  what?: string;
  /** Who or what it is about, for screen readers when many such buttons sit in a list. */
  about?: string;
  className?: string;
  children: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <div className={className}>
      <button
        type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
        className="inline-flex min-h-6 items-center rounded-[var(--radius-sm)] text-left text-[12px] text-[var(--accent)] underline underline-offset-2 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ring)]"
      >
        {foldWords(open, what)}{about && <span className="sr-only">: {about}</span>}
      </button>
      <div id={id} hidden={!open} className="mt-1">{open && children}</div>
    </div>
  );
}
