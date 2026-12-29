// What the forecast screens and reports share: the shapes the server sends, ranges in words,
// and the "not yet qualified" label. Every figure is a range: there is no way here to show
// a single forecast number, on purpose (docs/features/scan-forecast.md).
import * as React from 'react';

export interface Certainty { qualified: boolean; tier: string | null; label: 'not_yet_qualified' | null; words: string }
export interface Common { issued_at?: string; model_version?: string; origin?: 'observed' | 'public_reference' | 'simulated'; certainty?: Certainty; seasons?: number | null; basis?: { inputs: string[]; method: string | null } }
export type Shown<T> = { state: 'shown' } & Common & T;
export type Abstain = { state: 'abstain'; reason: string; words: string } & Common;
export type Withheld = { state: 'withheld'; reason: string; words: string };
export type Greenness = Shown<{ horizon: { from: string; to: string }; steps: { date: string; low: number; high: number }[] }> | Abstain | Withheld;
export type Harvest = Shown<{ crop: string; from: string; to: string }> | Abstain | Withheld;
export type Yield = Shown<{ crop: string; unit: string; season: number; low: number; high: number }> | Abstain | Withheld;

export const UNIT_WORDS: Record<string, string> = { 'bu/ac': 'bushels an acre', 'ton/ac': 'tons an acre', 'cwt/ac': 'hundredweight an acre', 't/ha': 'tonnes a hectare', bu: 'bushels', ton: 'tons', cwt: 'hundredweight' };
/** "corn" → "Corn". */
export const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
export const day = (d: string, year = false) => new Date(`${d.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
const n = (x: number, places = 0) => x.toLocaleString('en-US', { maximumFractionDigits: places });
const places = (x: number) => (Math.abs(x) >= 20 ? 0 : Math.abs(x) >= 1 ? 1 : 2);

/** "150 to 185 bushels an acre". Always both ends. */
export function rangeWords(low: number, high: number, unit?: string) {
  return `${n(low, places(low))} to ${n(high, places(high))}${unit ? ` ${UNIT_WORDS[unit] ?? unit}` : ''}`;
}

export const ORIGIN_WORDS: Record<string, string> = {
  public_reference: 'Example only: worked out on a public reference farm, not yours.',
  simulated: 'Example only: a simulated forecast, shown because this is a demonstration account.',
};

/** The label every unqualified forecast carries, and the tier words for a qualified one. */
export function CertaintyNote({ c }: { c?: Certainty }) {
  if (!c) return null;
  return c.qualified
    ? <p className="text-[12px] text-[var(--fg-muted)]">{c.words}</p>
    : (
      <p className="text-[12px] text-[var(--fg)]">
        <span className="mr-1.5 inline-block rounded-[var(--radius-md)] border border-dashed border-[var(--border-strong)] px-1.5 py-px text-[12px] font-medium">Not yet qualified</span>
        <span className="text-[var(--fg-muted)]">{c.words.replace(/^Not yet qualified: /, '')}</span>
      </p>
    );
}

export function OriginNote({ origin }: { origin?: string }) {
  if (!origin || origin === 'observed' || !Object.hasOwn(ORIGIN_WORDS, origin)) return null;
  return <p className="text-[12px] font-medium text-[var(--fg)]">{ORIGIN_WORDS[origin]}</p>;
}

/** The likely band for greenness over the weeks ahead, as a small shaded chart. */
export function GreennessBand({ steps, label }: { steps: { date: string; low: number; high: number }[]; label: string }) {
  const W = 280; const H = 72; const pad = 4;
  const t = steps.map((s) => Date.parse(`${s.date}T00:00:00Z`));
  const t0 = Math.min(...t); const t1 = Math.max(...t, t0 + 1);
  const lo = Math.max(-1, Math.min(...steps.map((s) => s.low)) - 0.05); const hi = Math.min(1, Math.max(...steps.map((s) => s.high)) + 0.05);
  const x = (i: number) => pad + ((t[i] - t0) / (t1 - t0)) * (W - 2 * pad);
  const y = (v: number) => H - pad - ((v - lo) / Math.max(hi - lo, 0.01)) * (H - 2 * pad);
  const top = steps.map((s, i) => `${x(i)},${y(s.high)}`);
  const bottom = steps.map((s, i) => `${x(i)},${y(s.low)}`).reverse();
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${H}`} className="h-[72px] w-full max-w-[320px]">
      <rect x="0" y="0" width={W} height={H} fill="var(--surface-sunken)" rx="4" />
      {steps.length === 1
        ? <line x1={W / 2} x2={W / 2} y1={y(steps[0].high)} y2={y(steps[0].low)} stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" opacity="0.5" />
        : <polygon points={[...top, ...bottom].join(' ')} fill="var(--accent)" opacity="0.35" stroke="var(--accent)" strokeWidth="1" />}
    </svg>
  );
}
