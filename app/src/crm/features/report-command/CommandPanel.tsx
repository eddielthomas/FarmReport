// The start-page panel "This morning": the counts, then each list with what needs action
// first, each line linking to its farm. The full lists are in the report.
import * as React from 'react';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import { at, CountBoxes, Failed, liveLink, NOT_CHECKED, partsOf, shown, useCommand, zoneWords, type Part } from './shared';

const FIRST = 5;

function Lines({ lines, all }: { lines: React.ReactNode[]; all: boolean }) {
  if (!lines.length) return <p className="text-[var(--fg-muted)]">Nothing.</p>;
  return <ul>{all ? lines : lines.slice(0, FIRST)}</ul>;
}

function List({ part, all, atLeast }: { part: Part; all: boolean; atLeast: boolean }) {
  return (
    <section aria-label={part.title}>
      <h3 className="text-[13px] font-semibold">{part.title} <span className="font-normal tabular-nums text-[var(--fg-muted)]">({shown(part.count, atLeast)})</span></h3>
      {part.count === null ? <p className="text-[var(--fg-muted)]">{NOT_CHECKED}</p>
        : part.groups
        ? (part.count === 0 ? <p className="text-[var(--fg-muted)]">Nothing.</p>
          : part.groups.filter((g) => g.count > 0).map((g) => (
            <div key={g.title} className="mt-1">
              <h4 className="text-[12px] text-[var(--fg-muted)]">{g.title} ({g.count.toLocaleString('en-US')})</h4>
              <Lines lines={g.lines} all={all} />
            </div>)))
        : <Lines lines={part.lines} all={all} />}
    </section>
  );
}

export function CommandPanel() {
  const q = useCommand();
  const [all, setAll] = React.useState(false);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <Failed />;
  if ('empty' in q.data) return <EmptyNote>No active farms yet. Add a farm and draw its fields; this view fills in as soon as there is one.</EmptyNote>;
  const c = q.data;
  const parts = partsOf(c, liveLink);
  const longer = parts.some((p) => (p.groups ? p.groups.some((g) => g.lines.length > FIRST) : p.lines.length > FIRST));
  return (
    <div className="space-y-3 text-[13px]">
      <CountBoxes counts={c.counts} atLeast={!!c.alerts_capped} />
      {parts.map((p) => <List key={p.key} part={p} all={all} atLeast={!!c.alerts_capped && ['new', 'weather', 'open'].includes(p.key)} />)}
      {longer && (
        <Button size="sm" variant="outline" onClick={() => setAll(!all)}>{all ? 'Show only the first few of each' : 'Show every line'}</Button>
      )}
      <div className="space-y-1 text-[12px] text-[var(--fg-muted)]">
        <p>As of {at(c.as_of, c.tz)}. {zoneWords(c)} New means opened since {at(c.since, c.tz)}. No scores, risk figures or dollar amounts: only what happened and what was forecast.</p>
        {c.missing.map((m) => <p key={m}>{m}</p>)}
      </div>
    </div>
  );
}
