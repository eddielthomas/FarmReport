// The start-page panel: which farms need a look first, and why, with a link to each.
import * as React from 'react';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Button } from '@crm/components/ui/button';
import { CountBoxes, Failed, LevelTag, useAttention, type AttentionFarm } from './shared';

const FIRST = 6;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Farm({ f }: { f: AttentionFarm }) {
  return (
    <li className="border-t border-[var(--border)] py-2.5 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <a className="min-w-0 break-words text-[14px] font-semibold underline-offset-2 hover:underline" href={`/operations.html?farm=${f.id}`}>{f.name}</a>
        <LevelTag level={f.level} />
      </div>
      {f.supplier && <p className="text-[12px] text-[var(--fg-muted)]">{f.supplier}{f.region ? `, ${f.region}` : ''}</p>}
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] tabular-nums text-[var(--fg-muted)]">{f.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
    </li>
  );
}

export function AttentionPanel() {
  const q = useAttention();
  const [all, setAll] = React.useState(false);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <Failed />;
  const { farms, counts, missing, limits, as_of } = q.data;
  if (!farms.length) return <EmptyNote>No active farms yet. Add a farm and draw its fields; each farm shows here as soon as it is added.{missing.length > 0 && ` ${missing.join(' ')}`}</EmptyNote>;

  const pressing = farms.filter((f) => f.level !== 'steady');
  const shown = all ? farms : pressing.slice(0, FIRST);
  return (
    <div className="space-y-3 text-[13px]">
      <CountBoxes counts={counts} />
      {pressing.length === 0 && !all && (
        <EmptyNote>Nothing needs a look right now. {farms.length === 1 ? 'Your farm is steady.' : `All ${farms.length.toLocaleString()} farms are steady.`}</EmptyNote>
      )}
      {shown.length > 0 && <ul>{shown.map((f) => <Farm key={f.id} f={f} />)}</ul>}
      {(all || shown.length < farms.length) && (
        <Button size="sm" variant="outline" onClick={() => setAll(!all)}>
          {all ? 'Show only what needs a look' : `Show all ${farms.length.toLocaleString()} farms`}
        </Button>
      )}
      <div className="space-y-1 text-[12px] text-[var(--fg-muted)]">
        <p>
          Worked out at {when(as_of)} from open crop alerts, weather warnings and satellite greenness readings.
          {' '}No recent reading means no clear pass in {limits.stale_days} days, or only one, so there is nothing to compare.
          {' '}A level tells you where to look. It cannot say why greenness fell.
        </p>
        {missing.map((m, i) => <p key={i}>{m}</p>)}
      </div>
    </div>
  );
}
