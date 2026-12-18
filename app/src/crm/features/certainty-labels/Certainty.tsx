// A level and its reasons: how fresh a number is and how much stands behind it.
// Small and self-contained so any panel can show one beside its numbers:
//
//   import { Certainty, CertaintyNote } from '@crm/features/certainty-labels/Certainty';
//   <Certainty name="North field" label={{ level: 'fair', reasons: ['…'] }} />
//
// The level and the reasons come from the server (certainty-labels/rules.mjs). A level is
// never a measured accuracy, and nothing here may make it look like one: no percentages,
// no scores, and the words always sit beside the bars.
import * as React from 'react';

export type Level = 'strong' | 'fair' | 'thin';
export interface CertaintyLabel {
  /** null: there is no number to label, and the reasons say why. */
  level: Level | null;
  reasons: string[];
}

export const LEVELS: Record<Level, { words: string; means: string; bars: number }> = {
  strong: { words: 'Well supported', means: 'Recent, with several clear satellite passes in the last month.', bars: 3 },
  fair: { words: 'Partly supported', means: 'It rests on few passes, a public map or a forecast, or it is getting old.', bars: 2 },
  thin: { words: 'Thinly supported', means: 'Old, partial, or waiting for a second look. Check before you rely on it.', bars: 1 },
};
const NOTHING = { words: 'Nothing to label yet', means: 'There is no number here yet.', bars: 0 };

/** The level alone, as words with three small bars. */
export function CertaintyLevel({ level }: { level: Level | null }) {
  const l = level ? LEVELS[level] : NOTHING;
  return (
    <span title={l.means} className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-medium text-[var(--fg)]">
      <span aria-hidden className="flex items-end gap-0.5">
        {[1, 2, 3].map((n) => (
          <span key={n} className="w-1 rounded-sm" style={{ height: 3 + n * 3, background: n <= l.bars ? 'var(--accent)' : 'var(--border-strong)' }} />
        ))}
      </span>
      {l.words}
    </span>
  );
}

/** A level with its reasons. `name` says what it is about: a zone, "Soil", and so on. */
export function Certainty({ label, name }: { label: CertaintyLabel; name?: string }) {
  return (
    <section aria-label={name ? `How sure: ${name}` : 'How sure'} className="min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        {name && <h3 className="min-w-0 break-words text-[13px] font-semibold text-[var(--fg)]">{name}</h3>}
        <CertaintyLevel level={label.level} />
      </div>
      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[13px] leading-relaxed text-[var(--fg-muted)]">
        {label.reasons.map((r) => <li key={r}>{r}</li>)}
      </ul>
    </section>
  );
}

/** What the levels mean and what they are not. Show it once wherever labels are shown. */
export function CertaintyNote() {
  return (
    <div className="max-w-[80ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">
      <p>A level says how fresh a number is and how much evidence stands behind it. It is not a measured accuracy: nothing here has been checked against your fields.</p>
      <details className="mt-1">
        <summary className="cursor-pointer">What the levels mean</summary>
        <dl className="mt-1.5 space-y-1">
          {(Object.keys(LEVELS) as Level[]).map((k) => (
            <div key={k}><dt className="inline font-medium text-[var(--fg)]">{LEVELS[k].words}: </dt><dd className="inline">{LEVELS[k].means}</dd></div>
          ))}
        </dl>
      </details>
    </div>
  );
}
