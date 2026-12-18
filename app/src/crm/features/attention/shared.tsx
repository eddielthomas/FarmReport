// What the attention screens share: the shapes the server sends, the words for each
// level, and the requests. Nothing is worked out in the browser: the levels and their
// reasons come from api/v1/farm/features/attention.
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, CloudOff, Eye, TriangleAlert, type LucideIcon } from 'lucide-react';
import { apiGet } from '@crm/lib/api';

export type Level = 'needs_attention' | 'watch' | 'no_recent_reading' | 'steady';
export type Counts = Record<Level, number>;
/** What to look at first. */
export const LEVELS: Level[] = ['needs_attention', 'watch', 'no_recent_reading', 'steady'];
export const WORDS: Record<Level, string> = { needs_attention: 'Needs attention', watch: 'Watch', no_recent_reading: 'No recent reading', steady: 'Steady' };
const ICON: Record<Level, LucideIcon> = { needs_attention: TriangleAlert, watch: Eye, no_recent_reading: CloudOff, steady: CircleCheck };

export interface AttentionFarm {
  id: string; name: string; supplier_id: string | null; supplier: string | null; region_id: string | null; region: string | null;
  level: Level; reasons: string[];
  /** How far greenness fell, when that can be told. */
  drop: number | null;
  fields: number;
}
export interface AttentionList {
  as_of: string; counts: Counts; farms: AttentionFarm[];
  /** What could not be taken into account, in words. */
  missing: string[];
  limits: { watch_drop: number; big_drop: number; back_days: number; stale_days: number };
}
/** Farms at each level in one supplier or sourcing region. No id: the farms that are in none. */
export interface Group {
  id: string | null; name: string | null; farms: number; counts: Counts;
  /** Farms in the group that are not active, and so not counted. */
  inactive: number;
}
export interface SupplierGroup extends Group { region_id: string | null; region: string | null }
export interface RegionGroup extends Group { suppliers: number }

// The keys start like the alert list's, so closing an alert there refreshes these too:
// a closed alert must not go on saying "needs attention" beside it.
const KEY = ['farm', 'alerts', 'attention'];
export const useAttention = () => useQuery({ queryKey: KEY, queryFn: () => apiGet<AttentionList>('/farm/attention') });
export const useSuppliers = () => useQuery({ queryKey: [...KEY, 'suppliers'], queryFn: () => apiGet<{ suppliers: SupplierGroup[]; missing: string[] }>('/farm/attention/suppliers') });
export const useRegions = () => useQuery({ queryKey: [...KEY, 'regions'], queryFn: () => apiGet<{ regions: RegionGroup[]; missing: string[] }>('/farm/attention/regions') });

export const Failed = () => <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;

/** A level in words, with a mark beside it. Never color alone. */
export function LevelTag({ level }: { level: Level }) {
  const Icon = ICON[level] ?? CircleCheck;
  const tone = level === 'needs_attention' ? 'border-[var(--risk-high)] text-[var(--risk-high)]'
    : level === 'watch' ? 'border-[var(--border-strong)] text-[var(--fg)]' : 'border-[var(--border)] text-[var(--fg-muted)]';
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-[var(--radius-full)] border px-2 py-0.5 text-[12px] font-medium ${tone}`}>
      <Icon className="size-3.5" aria-hidden />{WORDS[level] ?? level}
    </span>
  );
}

/** How many at each level, each with its words. */
export function CountBoxes({ counts }: { counts: Counts }) {
  return (
    <ul className="grid grid-cols-2 gap-2 sm:grid-cols-4 print:grid-cols-4">
      {LEVELS.map((l) => {
        const Icon = ICON[l];
        return (
          <li key={l} className="break-inside-avoid rounded-[var(--radius-lg)] border border-[var(--border)] px-3 py-2">
            <span className={`block text-[22px] font-semibold leading-tight tabular-nums ${l === 'needs_attention' && counts[l] > 0 ? 'text-[var(--risk-high)]' : 'text-[var(--fg)]'}`}>{typeof counts[l] === 'number' ? counts[l].toLocaleString() : '–'}</span>
            <span className="flex items-center gap-1 text-[12px] text-[var(--fg-muted)]"><Icon className="size-3.5 shrink-0" aria-hidden />{WORDS[l]}</span>
          </li>
        );
      })}
    </ul>
  );
}
