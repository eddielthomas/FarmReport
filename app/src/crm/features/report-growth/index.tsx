// The season growth curve: is each zone's greenness tracking its own earlier seasons?
// A report (kind 'growth') and a small panel on the crop tab that shows the same as of now.
// Everything shown was worked out on the server (api/v1/farm/features/report-growth);
// nothing is calculated here.
import * as React from 'react';
import { TrendingUp } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import { Fold } from '@crm/components/farm/Fold';
import { ShowAllZones, byNeed, useZoneLimit } from '@crm/components/farm/ZoneListLimit';
import { ReportDoc, ReportSection, reportDay } from '@crm/components/farm/ReportDoc';
import type { FeatureUi, StoredReport } from '../registry';
import { GrowthChart, POSITION, type Growth } from './GrowthChart';

interface Body {
  farm: { name: string; crops: string[]; acres: number | null };
  asOf: string; highlights: string[]; zones: Growth[]; method: string[]; missing: string[]; sources: string[];
}

const n = (v: number) => v.toFixed(2);
const status = (z: Growth) => (z.position ? POSITION[z.position] : z.now ? 'Not enough history yet' : 'No recent clear pass');

function Seasons({ z }: { z: Growth }) {
  if (!z.seasons.length) return null;
  return (
    <div className="mt-2 overflow-x-auto">
      <table className="w-full text-[13px] tabular-nums">
        <caption className="sr-only">Earlier seasons of {z.name} on the same date</caption>
        <thead>
          <tr className="text-left text-[12px] text-[var(--fg-muted)]">
            <th scope="col" className="pr-3 font-medium">Season</th><th scope="col" className="pr-3 font-medium">Greenness</th>
            <th scope="col" className="pr-3 font-medium">Clear passes near</th><th scope="col" className="pr-3 font-medium">Crop</th><th scope="col" className="font-medium">Counted</th>
          </tr>
        </thead>
        <tbody>
          {z.seasons.map((s) => (
            <tr key={s.year} className="border-t border-[var(--border)]">
              <td className="py-1 pr-3">{reportDay(s.date, true)}</td>
              <td className="pr-3">{s.value === null ? <span className="text-[var(--fg-muted)]">cannot be read</span> : n(s.value)}</td>
              <td className="pr-3">{s.passes}</td>
              <td className="pr-3">{s.crop ?? <span className="text-[var(--fg-muted)]">not known</span>}{s.differs ? ' (different crop)' : ''}</td>
              <td>{s.counted ? 'Yes' : s.value === null ? 'No, cannot be read on the date' : 'No, too few passes'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ZoneBlock({ z }: { z: Growth }) {
  return (
    <section aria-label={z.name} className="mt-5 grid items-start gap-x-5 gap-y-2 break-inside-avoid border-t border-[var(--border-strong)] pt-4 sm:grid-cols-[1fr_300px] print:grid-cols-[1fr_300px]">
      <div className="min-w-0">
        <h3 className="font-semibold">{z.name}{z.acres != null && <span className="text-[13px] font-normal text-[var(--fg-muted)]"> {z.acres.toLocaleString()} acres</span>}</h3>
        <p className="mt-0.5 text-[13px] font-medium">{status(z)}</p>
        <p className="mt-1">{z.headline}</p>
        {z.notes.length > 0 && <ul className="mt-1.5 list-disc space-y-1 pl-5 text-[13px]">{z.notes.map((x) => <li key={x}>{x}</li>)}</ul>}
        <Seasons z={z} />
      </div>
      <div className="min-w-0"><GrowthChart g={z} /></div>
    </section>
  );
}

function GrowthReport({ r }: { r: StoredReport }) {
  const b = r.sections as unknown as Body;
  return (
    <ReportDoc
      r={r} heading={b.farm.name} kind="Season growth curve"
      facts={[b.farm.acres !== null && `${b.farm.acres.toLocaleString()} acres`, b.farm.crops.length > 0 && b.farm.crops.join(', ')]}
      missing={b.missing} sources={b.sources}
    >
      <ReportSection title="In short">
        <p className="text-[13px] text-[var(--fg-muted)]">Each zone is compared with its own earlier seasons on the same date, as of {reportDay(b.asOf, true)}. That past may itself have had good or bad years.</p>
        {b.highlights.length > 0
          ? <ul className="mt-2 list-disc space-y-1.5 pl-5">{b.highlights.map((h) => <li key={h}>{h}</li>)}</ul>
          : <p className="mt-2">Not enough history yet to compare any zone.</p>}
      </ReportSection>
      <ReportSection title="Zone by zone">
        {b.zones.map((z, i) => <ZoneBlock key={i} z={z} />)}
      </ReportSection>
      <ReportSection title="How to read this">
        <ul className="list-disc space-y-1 pl-5 text-[13px]">{b.method.map((m) => <li key={m}>{m}</li>)}</ul>
      </ReportSection>
    </ReportDoc>
  );
}

// The crop tab: the same comparison as of now, in small. Zones that could be compared come
// first, worst first, each with its curve behind a button; zones that could not be compared
// yet (no history, no recent pass) are counted in a line and listed behind one more button.
// It used to draw 20 zones in full, which ran to 3,000 px on a phone.
const NEED: Record<string, number> = { below: 0, within: 1, above: 2 };

function GrowthRow({ z }: { z: Growth }) {
  const chart = z.curve.length > 0 && !!z.now;
  return (
    <li className="border-t border-[var(--border)] py-2 first:border-t-0 first:pt-0">
      <p><span className="font-semibold">{z.name}</span> <span className="text-[var(--fg-muted)]">· {status(z)}</span></p>
      <p className="mt-0.5">{z.headline}</p>
      {(chart || z.notes.length > 0) && (
        <Fold what={chart ? 'the curve' : 'notes'} about={z.name}>
          {z.notes.length > 0 && <ul className="list-disc pl-5 text-[12px] text-[var(--fg-muted)]">{z.notes.map((x) => <li key={x}>{x}</li>)}</ul>}
          <GrowthChart g={z} />
        </Fold>
      )}
    </li>
  );
}

function GrowthPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'report-growth', farmId], queryFn: () => apiGet<Body>(`/farm/farms/${farmId}/report-growth`) });
  const all = q.data?.zones;
  const compared = React.useMemo(() => byNeed((all ?? []).filter((z) => z.position), (z) => [NEED[z.position!] ?? 3, z.by ?? Infinity], (z) => z.name), [all]);
  // Not compared: a recent pass but too little history first, then no recent pass.
  const waiting = React.useMemo(() => byNeed((all ?? []).filter((z) => !z.position), (z) => [z.now ? 0 : 1], (z) => z.name), [all]);
  const top = useZoneLimit(compared);
  const rest = useZoneLimit(waiting);
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn&rsquo;t load the season comparison. Reload the page to try again.</p>;
  const zones = q.data.zones;
  if (!zones.length) {
    return q.data.missing.length > 0
      ? <EmptyNote>{q.data.missing.join(' ')}</EmptyNote>
      : <EmptyNote>No greenness readings yet. Once your zones have clear satellite passes, this compares them with their own earlier seasons.</EmptyNote>;
  }
  const noHistory = waiting.filter((z) => z.now).length;
  const noPass = waiting.length - noHistory;
  return (
    <div className="text-[13px]">
      <p className="text-[12px] text-[var(--fg-muted)]">Each zone against its own earlier seasons on the same date. That past may itself have had good or bad years.</p>
      {compared.length > 0 ? (
        <>
          <ul id={top.listId} className="mt-2">{top.shown.map((z, i) => <GrowthRow key={`${z.name}-${i}`} z={z} />)}</ul>
          <ShowAllZones limit={top} order="those below their earlier seasons first" />
        </>
      ) : <p className="mt-2">No zone can be compared with its earlier seasons yet.</p>}
      {waiting.length > 0 && (
        <div className="mt-3">
          <p className="text-[12px] text-[var(--fg-muted)]">
            Not compared yet: {[noHistory > 0 && `${noHistory.toLocaleString('en-US')} ${noHistory === 1 ? 'zone has' : 'zones have'} too little history`, noPass > 0 && `${noPass.toLocaleString('en-US')} had no recent clear pass`].filter(Boolean).join(', ')}.
          </p>
          <Fold what={`the ${waiting.length.toLocaleString('en-US')} ${waiting.length === 1 ? 'zone' : 'zones'} not compared yet`}>
            <ul id={rest.listId}>{rest.shown.map((z, i) => <GrowthRow key={`${z.name}-${i}`} z={z} />)}</ul>
            <ShowAllZones limit={rest} order="those with a recent pass first" />
          </Fold>
        </div>
      )}
      {q.data.missing.length > 0 && (
        <Fold what="what is missing" className="mt-3">
          <ul className="list-disc pl-5 text-[12px] text-[var(--fg-muted)]">{q.data.missing.map((m) => <li key={m}>{m}</li>)}</ul>
        </Fold>
      )}
    </div>
  );
}

const ui: FeatureUi = {
  name: 'report-growth',
  farmPanels: [{ id: 'report-growth', tab: 'crop', order: 110, title: 'This season against earlier ones', icon: TrendingUp, capability: 'report.growth', reading: true, wide: true, Panel: GrowthPanel }],
  reports: [{
    kind: 'growth', label: 'Season growth curve', scope: 'farm', capability: 'report.growth',
    about: "Whether each zone's greenness is above, within or below its own earlier seasons on the same date.",
    Report: GrowthReport,
  }],
};
export default ui;
