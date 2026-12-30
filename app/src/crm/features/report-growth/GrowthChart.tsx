// The season growth curve for one zone: a shaded band from the lowest to the highest of the
// zone's own earlier seasons on each date, and this year's clear passes as a line. Every
// number was worked out on the server (api/v1/farm/features/report-growth/curve.mjs); this
// only draws it. The band is drawn only where at least two earlier seasons can be read.
import { reportDay } from '@crm/components/farm/ReportDoc';

export interface Point { date: string; value: number }
// joined: the server says a line may be drawn from the pass before (they are close enough).
export interface Pass extends Point { joined?: boolean }
export interface BandPoint { date: string; low: number | null; high: number | null }
export type Position = 'above' | 'within' | 'below';
export interface Season { year: number; date: string; value: number | null; passes: number; counted: boolean; crop: string | null; differs: boolean | null }
export interface Growth {
  name: string; acres?: number | null;
  now: Point | null; pending: Point | null;
  seasons: Season[]; held: number; counted: number; enough: boolean;
  band: { low: number; high: number } | null; position: Position | null; by: number | null;
  fromLow: number | null; toHigh: number | null;
  crop: { name: string; from: 'map' } | null; listed?: string | null;
  curve: BandPoint[]; series: Pass[];
  headline: string; notes: string[];
}

export const POSITION: Record<Position, string> = { above: 'Above earlier seasons', within: 'Within earlier seasons', below: 'Below earlier seasons' };

const W = 300, H = 110, L = 22, R = 6, T = 6, B = 16;

export function GrowthChart({ g }: { g: Growth }) {
  if (!g.curve.length || !g.now) return null;
  const t0 = Date.parse(g.curve[0].date), t1 = Date.parse(g.curve[g.curve.length - 1].date);
  const x = (d: string) => L + ((Date.parse(d) - t0) / Math.max(1, t1 - t0)) * (W - L - R);
  // 0 to 1, reaching lower when a value is below 0 (water or bare ground), so nothing is drawn off its value.
  const lowest = Math.min(0, ...g.series.map((p) => p.value), ...g.curve.map((p) => p.low ?? 0), g.now.value);
  const y0 = lowest < 0 ? Math.floor(lowest * 10) / 10 : 0;
  const y = (v: number) => T + (1 - (Math.min(1, v) - y0) / (1 - y0)) * (H - T - B);
  const ticks = y0 < 0 ? [y0, 0, 0.5, 1] : [0, 0.5, 1];

  // This year's line in runs: no line across a gap the server would not read across.
  const runs: Pass[][] = [];
  for (const p of g.series) { if (p.joined && runs.length) runs[runs.length - 1].push(p); else runs.push([p]); }

  // The band in pieces: a gap wherever it cannot be read.
  const pieces: { date: string; low: number; high: number }[][] = [];
  let run: { date: string; low: number; high: number }[] = [];
  for (const p of g.curve) {
    if (p.low !== null && p.high !== null) run.push({ date: p.date, low: p.low, high: p.high });
    else if (run.length) { pieces.push(run); run = []; }
  }
  if (run.length) pieces.push(run);
  const shape = (ps: typeof run) => (ps.length === 1
    ? `${x(ps[0].date) - 1.5},${y(ps[0].high)} ${x(ps[0].date) + 1.5},${y(ps[0].high)} ${x(ps[0].date) + 1.5},${y(ps[0].low)} ${x(ps[0].date) - 1.5},${y(ps[0].low)}`
    : [...ps.map((p) => `${x(p.date)},${y(p.high)}`), ...[...ps].reverse().map((p) => `${x(p.date)},${y(p.low)}`)].join(' '));

  const label = `Greenness for ${g.name}: this year from ${reportDay(g.series[0]?.date ?? g.now.date)} to ${reportDay(g.now.date)}, with the range of earlier seasons shaded. ${g.headline}`;
  return (
    <figure className="mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={label}>
        {ticks.map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize="8" fill="var(--fg-muted)">{v}</text>
          </g>
        ))}
        {pieces.map((ps) => <polygon key={ps[0].date} points={shape(ps)} fill="var(--surface-sunken)" stroke="var(--border-strong)" strokeWidth="0.75" />)}
        <line x1={x(g.now.date)} x2={x(g.now.date)} y1={T} y2={H - B} stroke="var(--border-strong)" strokeWidth="1" strokeDasharray="2 2" />
        {runs.filter((ps) => ps.length > 1).map((ps) => <polyline key={ps[0].date} points={ps.map((p) => `${x(p.date)},${y(p.value)}`).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeLinejoin="round" />)}
        {g.series.map((p) => <circle key={p.date} cx={x(p.date)} cy={y(p.value)} r="2" fill="var(--accent)" stroke="var(--surface)" strokeWidth="0.5" />)}
        <text x={L} y={H - 4} fontSize="8" fill="var(--fg-muted)">{reportDay(g.curve[0].date)}</text>
        <text x={x(g.now.date)} y={H - 4} textAnchor="middle" fontSize="8" fill="var(--fg-muted)">{reportDay(g.now.date)}</text>
        <text x={W - R} y={H - 4} textAnchor="end" fontSize="8" fill="var(--fg-muted)">{reportDay(g.curve[g.curve.length - 1].date)}</text>
      </svg>
      <figcaption className="text-[12px] text-[var(--fg-muted)]">Shaded: lowest to highest of earlier seasons on each date. Dots: this year&rsquo;s clear passes, joined where they are close enough to read between. Dashed: the latest one.</figcaption>
    </figure>
  );
}
