// Canal and grade watch: canal and ditch sections in the order we suggest surveying them.
// Labelled "Needs checking before use" everywhere: the order has not been checked against
// real surveys. The server decides and words every reason (api/v1/farm/features/canal-watch);
// this only shows it and never adds a claim of its own.
import * as React from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, Waves } from 'lucide-react';
import { ApiError, apiDel, apiGet } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { EmptyNote } from '@crm/components/farm/Panel';
import { ResearchDataCredit } from '@crm/components/farm/Credits';
import { showsResearchData } from '@crm/components/farm/credit-words';
import { ShowAllZones, useEditing, useListLimit } from '@crm/components/farm/ZoneListLimit';
import type { FeatureUi } from '../registry';
import { AddSection, Saved } from './forms';
import { Remove, SectionRow } from './SectionRow';
import { length, pageKey, type Label, type Page, type Structure } from './shared';

export function NeedsChecking({ label }: { label: Label }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <span className="inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-full)] border border-[var(--border-strong)] px-2 py-0.5 text-[12px] font-semibold text-[var(--fg)]">
        <CircleAlert aria-hidden="true" className="size-3.5" />{label.text}
      </span>
      <p className="min-w-[14rem] flex-1 text-[12px] leading-relaxed text-[var(--fg-muted)]">{label.why}</p>
    </div>
  );
}

function CanalPanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: pageKey(farmId),
    queryFn: () => apiGet<Page>(`/farm/farms/${farmId}/canal-watch`),
    retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
  });
  const manages = useHasRole('farm:onboard');
  const usable = useCapability('canal-watch').usable;
  const canEdit = manages && usable;
  const [said, setSaid] = React.useState('');
  const done = React.useCallback(async (words: string) => { setSaid(words); await qc.invalidateQueries({ queryKey: pageKey(farmId) }); }, [qc, farmId]);
  // A section with a form open stays shown after "Show fewer"; one just saved stays shown if it moved.
  const { editing, mark } = useEditing();
  const top = useListLimit(q.data?.sections ?? [], undefined, { key: (s) => s.id, editing });

  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.error instanceof ApiError && q.error.status === 404) return <EmptyNote>Canal and grade watch is not available for this farm yet.</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load your canal and ditch sections. Reload the page to try again.</p>;
  const p = q.data;
  const origins = p.sections.flatMap((s) => s.zones.map((z) => z.ground?.origin ?? null));
  return (
    <div className="space-y-4">
      <NeedsChecking label={p.label} />
      <Saved said={said} />
      {!p.consent && (
        <EmptyNote>This farm has not given its data agreement, so its elevations and water balances are not used and no order is suggested. An account owner can give it under Data agreement. The sections below are kept either way.</EmptyNote>
      )}
      {p.consent && p.sections.length > 0 && <p className="text-[13px] text-[var(--fg)]">{p.note}</p>}
      {p.consent && p.ground === 'not_in_plan' && <p className="text-[12px] text-[var(--fg-muted)]">Ground movement isn't part of your plan, so it isn't used here. Elevations and water balances still are.</p>}
      {p.demo && <p className="text-[12px] font-medium text-[var(--fg)]">This is a demonstration account: examples that are not a real farm's records are labelled where they appear.</p>}

      {p.sections.length === 0 ? (
        <EmptyNote>No canal or ditch sections yet. {canEdit ? 'Add one below: a stretch between two structures works well.' : 'A manager or owner can add them.'}</EmptyNote>
      ) : (
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-[var(--fg)]">{p.consent ? 'Suggested survey order' : 'Your sections'}</h3>
          <ol id={top.listId} className="space-y-0">{top.shown.map((s) => (
            <SectionRow key={s.id} s={s} farmId={farmId} canEdit={canEdit} consent={p.consent} mark={mark} done={(w) => { top.pin(s.id); return done(w); }} />
          ))}</ol>
          <ShowAllZones limit={top} noun="sections" order={p.consent ? 'in the suggested order' : undefined} />
        </div>
      )}

      {canEdit && <AddSection farmId={farmId} done={done} />}
      {p.structures_off_section.length > 0 && <OffSection list={p.structures_off_section} farmId={farmId} canEdit={canEdit} done={done} />}

      <p className="max-w-[75ch] text-[12px] leading-relaxed text-[var(--fg-muted)]">{p.caveat}</p>
      <ResearchDataCredit farmId={farmId} shown={showsResearchData(origins)} />
    </div>
  );
}

function OffSection({ list, farmId, canEdit, done }: { list: Structure[]; farmId: string; canEdit: boolean; done: (w: string) => Promise<unknown> }) {
  return (
    <details className="text-[12px]">
      <summary className="cursor-pointer text-[var(--fg)]">Structures on no section ({list.length})</summary>
      <ul className="mt-1 space-y-1 pl-4 text-[13px]">
        {list.map((t) => (
          <li key={t.id} className="flex flex-wrap items-center gap-2">
            <span>{t.name} <span className="text-[12px] text-[var(--fg-muted)]">({t.kind_words}{t.station_ft !== null ? `, was ${length(Math.round(t.station_ft))} along its section` : ''})</span></span>
            {canEdit && <Remove what={t.name} ask="Remove this structure?" run={() => apiDel(`/farm/farms/${farmId}/canal-watch/structures/${t.id}`)} done={done} />}
          </li>
        ))}
      </ul>
    </details>
  );
}

const ui: FeatureUi = {
  name: 'canal-watch',
  farmPanels: [{ id: 'canal-watch', tab: 'water', order: 350, title: 'Canal and grade watch', icon: Waves, capability: 'canal-watch', reading: true, wide: true, Panel: CanalPanel }],
};
export default ui;
