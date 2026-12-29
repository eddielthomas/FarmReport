// One section in the suggested survey order, and its records when opened.
import * as React from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiDel, apiGet } from '@crm/lib/api';
import { Button } from '@crm/components/ui/button';
import { useMarkEditing } from '@crm/components/farm/ZoneListLimit';
import { AddBalance, AddStructure, AddSurvey, ChangeLine, PlanSurvey } from './forms';
import {
  MEASURED_WORDS, ORIGIN, STATUS, acreFeet, ago, day, feet, length, plainIn, recordsKey, refusal, signedIn,
  type Balance, type Records, type Section, type Structure, type Survey,
} from './shared';

type Done = (words: string) => Promise<unknown>;
type Track = Record<'line' | 'plan' | 'structure' | 'survey' | 'balance', (on: boolean) => void>;
const NONE: ReadonlySet<string> = new Set();
const FAMILY_WORDS: Record<string, string> = { ground: 'Ground movement', survey: 'Survey elevations', delivery: 'Water balances' };

// "Remove", then a question on the page, then the change.
export function Remove({ what, ask, run, done }: { what: string; ask: string; run: () => Promise<unknown>; done: Done }) {
  const [asking, setAsking] = React.useState(false);
  const go = useMutation({ mutationFn: run, onSuccess: async () => { setAsking(false); await done(`Removed ${what}.`); } });
  if (!asking) return <Button size="sm" variant="ghost" aria-label={`Remove ${what}`} onClick={() => { go.reset(); setAsking(true); }}>Remove</Button>;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="text-[12px] text-[var(--fg)]">{ask}</span>
      <Button size="sm" variant="outline" disabled={go.isPending} onClick={() => go.mutate()}>{go.isPending ? 'Removing…' : 'Yes, remove'}</Button>
      <Button size="sm" variant="ghost" autoFocus disabled={go.isPending} onClick={() => setAsking(false)}>Keep it</Button>
      {go.isError && <span role="alert" className="text-[12px] text-[var(--risk-high)]">{refusal(go.error, "That wasn't removed. Reload the page and try again.")}</span>}
    </span>
  );
}

export function SectionRow({ s, farmId, canEdit, consent, done, mark }: {
  s: Section; farmId: string; canEdit: boolean; consent: boolean; done: Done; mark?: (id: string, on: boolean) => void;
}) {
  const [open, setOpen] = React.useState(false);
  // Which of this section's forms are open. While any is, the cut-short list keeps the section shown.
  const [busy, setBusy] = React.useState<ReadonlySet<string>>(NONE);
  const track = React.useMemo<Track>(() => {
    const make = (key: string) => (on: boolean) => setBusy((b) => {
      if (b.has(key) === on) return b;
      const n = new Set(b); if (on) n.add(key); else n.delete(key); return n;
    });
    return { line: make('line'), plan: make('plan'), structure: make('structure'), survey: make('survey'), balance: make('balance') };
  }, []);
  useMarkEditing(mark, s.id, busy.size > 0);
  const v = s.verdict;
  const detailsId = React.useId();
  const looked = (['ground', 'survey', 'delivery'] as const).filter((f) => v[f] && !v.families.includes(f));
  return (
    <li className="break-words border-b border-[var(--border)] py-3 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="flex items-baseline gap-2 text-[14px] font-medium text-[var(--fg)]">
          <span aria-hidden="true" className="inline-flex min-w-6 justify-center rounded-[var(--radius-sm)] border border-[var(--border-strong)] px-1 text-[12px] tabular-nums">{s.rank ?? '–'}</span>
          <span>{s.rank ? <span className="sr-only">Number {s.rank}: </span> : null}{s.name}</span>
        </h3>
        <span className="text-[12px] font-medium text-[var(--fg)]">{STATUS[v.state]}</span>
      </div>
      <p className="mt-0.5 text-[12px] text-[var(--fg-muted)]">
        {s.kind_words}, lining {s.lining_words.toLowerCase()}{s.length_ft !== null ? `, ${length(s.length_ft)}` : ', no line yet'}
        {s.path_from === 'studio' && s.from_twin_name ? `. Line copied from the Studio line "${s.from_twin_name}"` : ''}.
      </p>

      {v.state === 'ranked' ? (
        <div className="mt-2 space-y-1.5 text-[13px] text-[var(--fg)]">
          {v.families.map((f) => <p key={f}><span className="font-medium">{FAMILY_WORDS[f]}:</span> {v[f as 'ground' | 'survey' | 'delivery']?.observation}</p>)}
          {v.inference && <p>{v.inference}</p>}
          {v.nextCheck && <p><span className="font-medium">Next check:</span> {v.nextCheck}</p>}
          <p className="text-[12px] text-[var(--fg-muted)]">{v.observedAt ? `Newest record ${day(v.observedAt)}${ago(v.ageDays)}. ` : ''}{v.support}</p>
          {!!v.alternatives?.length && (
            <details className="text-[12px] text-[var(--fg-muted)]">
              <summary className="cursor-pointer">What else could explain it</summary>
              <ul className="mt-1 list-disc pl-5">{v.alternatives.map((a) => <li key={a}>{a}</li>)}</ul>
            </details>
          )}
        </div>
      ) : (
        <p className="mt-2 text-[13px] text-[var(--fg-muted)]">{v.state === 'unavailable' ? 'This farm has not given its data agreement, so its records are not used here.' : v.note}</p>
      )}
      {looked.length > 0 && (
        <details className="mt-1 text-[12px] text-[var(--fg-muted)]">
          <summary className="cursor-pointer">{v.state === 'ranked' ? 'What else was looked at' : 'What was looked at'}</summary>
          <ul className="mt-1 space-y-0.5 pl-4">{looked.map((f) => <li key={f}><span className="font-medium text-[var(--fg)]">{FAMILY_WORDS[f]}:</span> {v[f]?.observation}</li>)}</ul>
        </details>
      )}

      <Zones s={s} />
      <PlanLine s={s} farmId={farmId} canEdit={canEdit} done={done} track={track} />

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button size="md" variant="ghost" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen(!open)}>
          {open ? 'Hide records and structures' : `Records and structures${s.records ? ` (${s.records.surveys} elevation${s.records.surveys === 1 ? '' : 's'}, ${s.records.balances} balance${s.records.balances === 1 ? '' : 's'})` : ''}`}
        </Button>
        {canEdit && <ChangeLine farmId={farmId} sectionId={s.id} hasPath={s.has_path} done={done} editing={track.line} />}
        {canEdit && (
          <Remove what={s.name} ask="Remove this section with its elevations, water balances and survey plan? Its structures stay, on no section."
            run={() => apiDel(`/farm/farms/${farmId}/canal-watch/sections/${s.id}`)} done={done} />
        )}
      </div>
      <div id={detailsId}>{open && <SectionRecords farmId={farmId} sectionId={s.id} canEdit={canEdit} consent={consent} done={done} track={track} />}</div>
    </li>
  );
}

function Zones({ s }: { s: Section }) {
  if (!s.has_path) return null;
  if (!s.zones.length) return <p className="mt-1 text-[12px] text-[var(--fg-muted)]">Runs through none of your zones.</p>;
  return (
    <p className="mt-1 text-[12px] text-[var(--fg-muted)]">
      Runs through{' '}
      {s.zones.map((z, i) => (
        <span key={z.zone_id} className="tabular-nums">
          {i > 0 ? '; ' : ''}{z.zone_name} ({length(z.length_ft)}
          {z.ground?.state === 'checked' && z.ground.los_mm !== undefined && z.ground.sigma_mm !== undefined ? `, ground ${signedIn(z.ground.los_mm)} ± ${plainIn(z.ground.sigma_mm)}${z.ground.beyond ? ', at or beyond the mark' : ''}` : ''})
          {z.ground?.origin && Object.hasOwn(ORIGIN, z.ground.origin) ? ` ${ORIGIN[z.ground.origin]}` : ''}
        </span>
      ))}.
    </p>
  );
}

function PlanLine({ s, farmId, canEdit, done, track }: { s: Section; farmId: string; canEdit: boolean; done: Done; track: Track }) {
  const p = s.plan;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
      {p && (
        <span className="text-[var(--fg)]">
          Survey planned{p.due_day ? `, by ${day(p.due_day)}` : ''} (planned {day(p.planned_on)}).
          {p.surveyed_since ? ` A survey was recorded on ${day(p.surveyed_since)} since then.` : ''}
        </span>
      )}
      {canEdit && <PlanSurvey farmId={farmId} sectionId={s.id} planned={!!p} done={done} editing={track.plan} />}
      {canEdit && p && (
        <Remove what="the survey plan" ask="Take this section off the survey plan?" run={() => apiDel(`/farm/farms/${farmId}/canal-watch/sections/${s.id}/survey-plan`)} done={done} />
      )}
    </div>
  );
}

function SectionRecords({ farmId, sectionId, canEdit, consent, done, track }: { farmId: string; sectionId: string; canEdit: boolean; consent: boolean; done: Done; track: Track }) {
  const q = useQuery({ queryKey: recordsKey(farmId, sectionId), queryFn: () => apiGet<Records>(`/farm/farms/${farmId}/canal-watch/sections/${sectionId}`) });
  if (q.isLoading) return <p className="mt-2 text-[12px] text-[var(--fg-muted)]">Loading…</p>;
  if (q.isError || !q.data) return <p role="alert" className="mt-2 text-[12px] text-[var(--risk-high)]">Couldn't load this section's records. Reload the page to try again.</p>;
  const r = q.data;
  const canRecord = canEdit && consent && r.consent;
  return (
    <div className="mt-2 space-y-4 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)] p-3">
      <Structures list={r.structures} farmId={farmId} sectionId={sectionId} canEdit={canEdit} done={done} editing={track.structure} />
      {!r.consent ? (
        <p className="text-[12px] text-[var(--fg-muted)]">Elevations and water balances are this farm's own records. They are shown and used only with the farm's data agreement, which an account owner can give under Data agreement.</p>
      ) : (
        <>
          <Surveys list={r.surveys ?? []} total={r.survey_count ?? 0} farmId={farmId} canEdit={canEdit} done={done} />
          {canRecord && <AddSurvey farmId={farmId} sectionId={sectionId} done={done} editing={track.survey} />}
          <Balances list={r.balances ?? []} total={r.balance_count ?? 0} farmId={farmId} canEdit={canEdit} done={done} />
          {canRecord && <AddBalance farmId={farmId} sectionId={sectionId} structures={r.structures} done={done} editing={track.balance} />}
        </>
      )}
    </div>
  );
}

function Structures({ list, farmId, sectionId, canEdit, done, editing }: { list: Structure[]; farmId: string; sectionId: string; canEdit: boolean; done: Done; editing: (on: boolean) => void }) {
  return (
    <section aria-label="Structures" className="space-y-1">
      <h4 className="text-[13px] font-semibold text-[var(--fg)]">Structures</h4>
      {list.length === 0 ? <p className="text-[12px] text-[var(--fg-muted)]">No structures recorded on this section.</p> : (
        <ul className="space-y-1 text-[13px]">
          {list.map((t) => (
            <li key={t.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>{t.name} <span className="text-[12px] text-[var(--fg-muted)]">({t.kind_words}{t.station_ft !== null ? `, ${length(Math.round(t.station_ft))} from the start` : ''})</span></span>
              {canEdit && <Remove what={t.name} ask="Remove this structure?" run={() => apiDel(`/farm/farms/${farmId}/canal-watch/structures/${t.id}`)} done={done} />}
            </li>
          ))}
        </ul>
      )}
      {canEdit && <AddStructure farmId={farmId} sectionId={sectionId} done={done} editing={editing} />}
    </section>
  );
}

function Surveys({ list, total, farmId, canEdit, done }: { list: Survey[]; total: number; farmId: string; canEdit: boolean; done: Done }) {
  return (
    <section aria-label="Elevations" className="space-y-1">
      <h4 className="text-[13px] font-semibold text-[var(--fg)]">Elevations</h4>
      {list.length === 0 ? <p className="text-[12px] text-[var(--fg-muted)]">No elevations recorded yet. Survey points, or points from a design drawing, go here.</p> : (
        <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full min-w-[620px] text-left text-[13px]">
            <caption className="sr-only">Recorded elevations, newest first</caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr>
              <th className="px-2 py-1.5 font-medium">Point</th><th className="px-2 py-1.5 font-medium">What</th>
              <th className="px-2 py-1.5 text-right font-medium">Elevation</th><th className="px-2 py-1.5 text-right font-medium">Accuracy</th>
              <th className="px-2 py-1.5 font-medium">Datum</th><th className="px-2 py-1.5 font-medium">Date</th><th className="px-2 py-1.5 font-medium">From</th>
              {canEdit && <th className="px-2 py-1.5"><span className="sr-only">Remove</span></th>}
            </tr></thead>
            <tbody>{list.map((p) => (
              <tr key={p.id} className="border-t border-[var(--border)] tabular-nums">
                <td className="px-2 py-1.5">{p.point_label}{Object.hasOwn(ORIGIN, p.origin) && <span className="block text-[12px] text-[var(--fg-muted)]">{ORIGIN[p.origin]}</span>}</td>
                <td className="px-2 py-1.5">{MEASURED_WORDS[p.measured] ?? p.measured}</td>
                <td className="px-2 py-1.5 text-right">{feet(p.elevation_ft)}</td>
                <td className="px-2 py-1.5 text-right">{p.accuracy_ft !== null ? `± ${feet(p.accuracy_ft)}` : 'Not stated'}</td>
                <td className="px-2 py-1.5">{p.datum}</td>
                <td className="px-2 py-1.5">{day(p.surveyed_on)}</td>
                <td className="px-2 py-1.5">{p.source === 'design' ? 'Drawing' : 'Survey'}</td>
                {canEdit && <td className="px-2 py-1.5 text-right"><Remove what={`the elevation of ${p.point_label}`} ask="Remove?" run={() => apiDel(`/farm/farms/${farmId}/canal-watch/surveys/${p.id}`)} done={done} /></td>}
              </tr>
            ))}</tbody>
          </table>
          {total > list.length && <p className="px-2 py-1 text-[12px] text-[var(--fg-muted)]">The newest {list.length} of {total.toLocaleString('en-US')} are listed.</p>}
        </div>
      )}
    </section>
  );
}

const BALANCE_STATE: Record<Balance['state'], string> = {
  loss_beyond: 'Not accounted for, beyond the accuracy',
  gain_beyond: 'More out than in, beyond the accuracy: check the measuring points',
  within: 'Within the accuracy',
  not_judged: 'Cannot be judged',
};
const WHY: Record<string, string> = { taken_out_not_recorded: 'the water taken out between is not recorded', accuracy_not_recorded: 'an accuracy is not recorded' };

function Balances({ list, total, farmId, canEdit, done }: { list: Balance[]; total: number; farmId: string; canEdit: boolean; done: Done }) {
  return (
    <section aria-label="Water balances" className="space-y-1">
      <h4 className="text-[13px] font-semibold text-[var(--fg)]">Water balances</h4>
      {list.length === 0 ? <p className="text-[12px] text-[var(--fg-muted)]">No water balances recorded yet: water in at the top, water out at the bottom, and water taken out between, for one period.</p> : (
        <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface)]">
          <table className="w-full min-w-[640px] text-left text-[13px]">
            <caption className="sr-only">Recorded water balances, newest first</caption>
            <thead className="bg-[var(--surface-sunken)] text-[12px] text-[var(--fg-muted)]"><tr>
              <th className="px-2 py-1.5 font-medium">Period</th><th className="px-2 py-1.5 text-right font-medium">In</th>
              <th className="px-2 py-1.5 text-right font-medium">Out</th><th className="px-2 py-1.5 text-right font-medium">Taken out</th>
              <th className="px-2 py-1.5 text-right font-medium">Not accounted for</th><th className="px-2 py-1.5 font-medium">Judged</th>
              {canEdit && <th className="px-2 py-1.5"><span className="sr-only">Remove</span></th>}
            </tr></thead>
            <tbody>{list.map((b) => (
              <tr key={b.id} className="border-t border-[var(--border)] align-top tabular-nums">
                <td className="px-2 py-1.5">{day(b.from_day)} to {day(b.to_day)}{Object.hasOwn(ORIGIN, b.origin) && <span className="block text-[12px] text-[var(--fg-muted)]">{ORIGIN[b.origin]}</span>}</td>
                <td className="px-2 py-1.5 text-right">{acreFeet(b.inflow_af)}{b.in_accuracy_pct !== null && <span className="block text-[12px] text-[var(--fg-muted)]">± {b.in_accuracy_pct}%{b.in_at ? `, at ${b.in_at}` : ''}</span>}</td>
                <td className="px-2 py-1.5 text-right">{acreFeet(b.outflow_af)}{b.out_accuracy_pct !== null && <span className="block text-[12px] text-[var(--fg-muted)]">± {b.out_accuracy_pct}%{b.out_at ? `, at ${b.out_at}` : ''}</span>}</td>
                <td className="px-2 py-1.5 text-right">{b.taken_out_af === null ? 'Not recorded' : acreFeet(b.taken_out_af)}</td>
                <td className="px-2 py-1.5 text-right">{b.unexplained_af === null ? 'Not known' : acreFeet(b.unexplained_af)}{b.band_af !== null && <span className="block text-[12px] text-[var(--fg-muted)]">accuracy allows {acreFeet(b.band_af)}</span>}</td>
                <td className="px-2 py-1.5">{BALANCE_STATE[b.state]}{b.why && Object.hasOwn(WHY, b.why) ? `: ${WHY[b.why]}` : ''}</td>
                {canEdit && <td className="px-2 py-1.5 text-right"><Remove what={`the balance of ${day(b.from_day)}`} ask="Remove?" run={() => apiDel(`/farm/farms/${farmId}/canal-watch/balances/${b.id}`)} done={done} /></td>}
              </tr>
            ))}</tbody>
          </table>
          {total > list.length && <p className="px-2 py-1 text-[12px] text-[var(--fg-muted)]">The newest {list.length} of {total.toLocaleString('en-US')} are listed.</p>}
        </div>
      )}
    </section>
  );
}
