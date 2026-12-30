// Crop health per zone: the newest trusted reading, how it moved over a month, and
// the season so far. Every number comes from /farm/farms/:id/crop-health; a pass the
// server does not trust yet is drawn hollow and kept out of the headline.
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, RefreshCw } from 'lucide-react';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { ShowAllZones, byNeed, useZoneLimit } from './ZoneListLimit';
import { CopernicusCredit } from './Credits';
import { Fold } from './Fold';

export interface Reading {
  date: string; value: number; low: number | null; high: number | null;
  cloud_pct: number | null; status: 'ok' | 'unconfirmed' | 'rejected';
}
interface ZoneHealth {
  zone_id: string; name: string; readings: Reading[];
  latest: Reading | null; change: number | null; since: string | null; unconfirmed: boolean;
}
// How far back the readings go: past seasons are read in the background (farm/history.mjs).
interface History {
  read_from: number | null; read_to: number | null; some_from?: number | null; some_to?: number | null;
  in_progress: number | null; waiting: number; failed: number[];
  partial?: number[]; no_clear?: number[]; hidden_through: number | null;
}
interface CropHealth {
  last_run: { status: 'running' | 'complete' | 'failed' | 'skipped'; error: string | null; started_at: string } | null;
  zones: ZoneHealth[];
  history?: History | null;
}

export function historyLine(h: History): string {
  const parts: string[] = [];
  const span = (from: number, to: number) => (from === to ? `${to}` : `${from} to ${to}`);
  const someFrom = h.some_from ?? null; const someTo = h.some_to ?? null;
  if (h.read_from !== null && h.read_to !== null) {
    parts.push(`${span(h.read_from, h.read_to)} read`
      + (someFrom !== null && someFrom < h.read_from ? ` (back to ${someFrom} for some fields)` : ''));
  } else if (someFrom !== null && someTo !== null) parts.push(`${span(someFrom, someTo)} read for some fields`);
  if (h.in_progress !== null) parts.push(`${h.in_progress} in progress`);
  else if (h.waiting > 0) parts.push(`${h.waiting === 1 ? 'one season' : `${h.waiting} seasons`} waiting their turn`);
  if (h.failed.length) parts.push(`${h.failed.join(', ')} could not be read`);
  if (h.partial?.length) parts.push(`some passes in ${h.partial.join(', ')} could not be read`);
  if (h.no_clear?.length) parts.push(`no clear pass in ${h.no_clear.join(', ')}`);
  const hidden = h.hidden_through !== null ? ` ${h.hidden_through} and earlier are not in your plan.` : '';
  return parts.length ? `History: ${parts.join(', ')}.${hidden}` : hidden.trim();
}

const REFUSED: Record<string, string> = {
  already_running: 'A check is already running.',
  refreshed_recently: 'Checked within the last hour. New passes arrive every few days.',
  no_zones: 'Draw a zone first. Crop health is measured per zone.',
  not_enough_credits: 'Not enough credits to check new passes. See Billing for your balance.',
  feature_not_available: 'Crop health is paused. Your past readings stay here.',
};
const STATUS: Record<Reading['status'], string> = {
  ok: '', unconfirmed: 'sharp drop, waiting for a second pass', rejected: 'ignored, likely haze',
};
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

export function CropHealthPanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const key = ['farm', 'crop-health', farmId];
  const live = useCapability('crop-health').usable;
  const canRefresh = useHasRole('farm:onboard') && live;
  const q = useQuery({
    queryKey: key,
    queryFn: () => apiGet<CropHealth>(`/farm/farms/${farmId}/crop-health`),
    // Fast while a check runs; every two minutes while past seasons are still being read.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (d?.last_run?.status === 'running') return 4000;
      return d?.history && (d.history.in_progress !== null || d.history.waiting > 0) ? 120_000 : false;
    },
  });
  const refresh = useMutation({
    mutationFn: () => apiPost(`/farm/farms/${farmId}/crop-health/refresh`, {}),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  const run = q.data?.last_run ?? null;
  const running = run?.status === 'running' || refresh.isPending;
  const zones = q.data?.zones ?? [];
  const measured = zones.some((z) => z.readings.length > 0);
  // Worst first: a sharp drop waiting for a second pass, then the biggest fall over the month (as the field report orders them).
  const top = useZoneLimit(React.useMemo(() => byNeed(zones, (z) => [z.unconfirmed ? 0 : 1, z.change ?? Infinity], (z) => z.name), [zones]));

  return (
    <div className="space-y-4">
      {q.isLoading ? <Note>Loading crop health…</Note>
        : q.isError ? <Note>Couldn't load crop health. Reload the page to try again.</Note>
        : zones.length === 0 ? <Note>{REFUSED.no_zones}</Note>
        : !measured ? (
          <Note>
            {running ? 'Reading satellite passes for the last four months. This takes a few minutes.'
              : run ? 'No clear satellite pass over these zones yet.'
              : 'No satellite readings yet.'}
          </Note>
        ) : <div id={top.listId}>{top.shown.map((z) => <ZoneRow key={z.zone_id} zone={z} />)}</div>}
      {measured && <ShowAllZones limit={top} order="sharp drops and the biggest falls first" />}

      {run?.status === 'failed' && !running && (
        <p role="alert" className="text-[12px] text-[var(--risk-high)]">
          {run.error === 'interrupted'
            ? `The last check on ${day(run.started_at)} was stopped when our service restarted, so newer passes may be missing. Nothing was charged for it.`
            : `The last check on ${day(run.started_at)} didn't finish, so newer passes may be missing.`}
        </p>
      )}
      {run?.status === 'skipped' && !running && (
        <p role="alert" className="text-[12px] text-[var(--risk-high)]">New passes aren't being checked: not enough credits.</p>
      )}
      {measured && q.data?.history && historyLine(q.data.history) && (
        <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">{historyLine(q.data.history)}</p>
      )}
      {!live && <p className="text-[12px] text-[var(--fg-muted)]">{REFUSED.feature_not_available}</p>}
      {canRefresh && zones.length > 0 && (
        <button
          type="button"
          onClick={() => refresh.mutate()}
          disabled={running}
          className="inline-flex items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 h-8 text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-sunken)] transition-colors duration-[var(--duration-fast)] disabled:opacity-50"
        >
          {running ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          {running ? 'Checking passes…' : 'Check for new passes'}
        </button>
      )}
      {refresh.isError && (
        <p role="status" className="text-[12px] text-[var(--fg-muted)]">
          {REFUSED[(refresh.error as ApiError).message] ?? 'The check could not start. Try again.'}
        </p>
      )}
      {measured && (
        <p className="text-[11px] leading-relaxed text-[var(--fg-subtle)]">
          NDVI is a greenness index from free Sentinel-2 images, averaged over each zone; higher means more green cover.
          It has not been checked against field measurements here.
        </p>
      )}
      {measured && <CopernicusCredit dates={zones.flatMap((z) => z.readings.map((r) => r.date))} />}
    </div>
  );
}

function Note({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--surface-sunken)]/40 px-4 py-6 text-center text-[13px] text-[var(--fg-muted)]">
      {children}
    </div>
  );
}

function ZoneRow({ zone }: { zone: ZoneHealth }) {
  const { latest, change, since } = zone;
  return (
    <section aria-label={`Crop health for ${zone.name}`} className="border-t border-[var(--border)] py-2.5 first:border-t-0 first:pt-0">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="min-w-0 truncate text-[12px] font-semibold text-[var(--fg)]">{zone.name}</h3>
        <span className="shrink-0 text-[18px] font-semibold tabular-nums font-[var(--font-display)] text-[var(--fg)]">
          {latest ? latest.value.toFixed(2) : '—'}
        </span>
      </div>
      <p className="mt-0.5 text-[11px] tabular-nums text-[var(--fg-muted)]">
        {latest ? `NDVI on ${day(latest.date)}` : 'No clear pass yet'}
        {latest && change !== null && since
          ? `, ${change === 0 ? 'unchanged' : `${change > 0 ? 'up' : 'down'} ${Math.abs(change).toFixed(2)}`} since ${day(since)}` : ''}
      </p>
      {zone.unconfirmed && (
        <p className="mt-1.5 text-[12px] text-[var(--fg)]">The newest pass shows a sharp drop. It will count once a second clear pass agrees.</p>
      )}
      {/* The season chart and every reading behind one button: ten charts made this panel 2,500 px tall on a phone. */}
      {zone.readings.length > 0 && (
        <Fold what={zone.readings.length > 1 ? `the season and all ${zone.readings.length} readings` : 'the reading'} about={zone.name} className="mt-1 text-[11px] text-[var(--fg-muted)]">
          {zone.readings.length > 1 && <Season readings={zone.readings} name={zone.name} />}
          <div className="mt-1.5 max-h-48 overflow-y-auto">
            <table className="w-full tabular-nums">
              <thead><tr className="text-left"><th className="font-medium">Date</th><th className="font-medium">NDVI</th><th className="font-medium">Note</th></tr></thead>
              <tbody>
                {[...zone.readings].reverse().map((r) => (
                  <tr key={r.date}><td className="pr-3">{day(r.date)}</td><td className="pr-3">{r.value.toFixed(2)}</td><td>{STATUS[r.status]}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </Fold>
      )}
    </section>
  );
}

const W = 280, H = 84, L = 22, B = 14, T = 5, R = 5;

export function Season({ readings, name }: { readings: Reading[]; name: string }) {
  const [at, setAt] = React.useState<number | null>(null);
  const t0 = Date.parse(readings[0].date), t1 = Date.parse(readings[readings.length - 1].date);
  const x = (r: Reading) => L + ((Date.parse(r.date) - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - Math.min(1, Math.max(0, v))) * (H - T - B);
  const trusted = readings.filter((r) => r.status === 'ok');
  const hover = at === null ? null : readings[at];

  const move = (e: React.PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    readings.forEach((r, i) => { if (Math.abs(x(r) - px) < Math.abs(x(readings[best]) - px)) best = i; });
    setAt(best);
  };

  return (
    <figure className="mt-2">
      <svg
        viewBox={`0 0 ${W} ${H}`} className="w-full h-auto touch-pan-y" role="img"
        aria-label={`NDVI for ${name}, ${day(readings[0].date)} to ${day(readings[readings.length - 1].date)}. The table below lists every reading.`}
        onPointerMove={move} onPointerDown={move} onPointerLeave={() => setAt(null)}
      >
        {[0, 0.5, 1].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize="8" fill="var(--fg-subtle)">{v}</text>
          </g>
        ))}
        <text x={L} y={H - 3} fontSize="8" fill="var(--fg-subtle)">{day(readings[0].date)}</text>
        <text x={W - R} y={H - 3} textAnchor="end" fontSize="8" fill="var(--fg-subtle)">{day(readings[readings.length - 1].date)}</text>
        {hover && <line x1={x(hover)} x2={x(hover)} y1={T} y2={H - B} stroke="var(--border-strong)" strokeWidth="1" />}
        <polyline points={trusted.map((r) => `${x(r)},${y(r.value)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" />
        {readings.map((r) => (
          <circle
            key={r.date} cx={x(r)} cy={y(r.value)} r={r === hover ? 3.2 : 2}
            fill={r.status === 'ok' ? 'var(--accent)' : 'var(--surface)'} stroke={r.status === 'ok' ? 'var(--surface)' : 'var(--fg-subtle)'} strokeWidth={r.status === 'ok' ? 0.5 : 1}
          />
        ))}
      </svg>
      <figcaption className="h-4 text-[11px] tabular-nums text-[var(--fg-muted)]" aria-hidden>
        {hover ? `${day(hover.date)}: ${hover.value.toFixed(2)}${STATUS[hover.status] ? ` (${STATUS[hover.status]})` : ''}` : ''}
      </figcaption>
    </figure>
  );
}
