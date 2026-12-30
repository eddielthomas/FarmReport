// What the panel, the report and the report's "make" form share: the shapes the server
// sends (api/v1/farm/features/stewardship), one way of writing a day, and the pass table.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';

export interface Pass { date: string; value: number; counted: boolean; green: boolean; held: 'unconfirmed' | 'rejected' | null }
export interface Looked { start: string; end: string; whole: boolean }
export type Verdict = 'green_cover' | 'no_green_cover' | 'not_enough';
export interface ZoneEvidence {
  zone_id: string; name: string; acres: number; cash_off: string; next_in: string; is_default: boolean;
  phase: 'ahead' | 'open' | 'over'; looked: Looked | null;
  verdict: Verdict | null; clear: number | null; green: number | null; says: string; passes: Pass[];
}
export interface Evidence { season: number; seasons: number[]; today: string; green_line: number; zones: ZoneEvidence[] }

/** '2026-12-18' → "Dec 18", or "Dec 18, 2026". */
export const day = (d: string, year = false) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });

/** A season is named by the year its cash crop came off. */
export const seasonLabel = (season: number) => `After the ${season} harvest`;

/** One farm's evidence for a season; with no season, the latest one that has begun. */
export function useEvidence(farmId: string | undefined, season: number | null) {
  return useQuery({
    queryKey: ['farm', 'stewardship', farmId, season ?? 'latest'], enabled: !!farmId, placeholderData: keepPreviousData,
    queryFn: () => apiGet<Evidence>(`/farm/farms/${farmId}/stewardship${season ? `?season=${season}` : ''}`),
  });
}

const shows = (p: Pass) => (p.held === 'rejected' ? 'Not counted: a sharp drop that the next pass did not back up, likely haze'
  : p.held ? 'Not counted: a sharp drop that no later pass has backed up'
  : p.green ? 'Green cover' : 'No green cover');

/** Every pass between the two crops, with its greenness and what it is taken to show. */
export function PassTable({ passes }: { passes: Pass[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px] tabular-nums">
        <thead><tr className="text-left text-[12px] text-[var(--fg-muted)]">
          {['Satellite pass', 'Greenness', 'What it shows'].map((h) => <th key={h} scope="col" className="pb-1 pr-3 font-medium">{h}</th>)}
        </tr></thead>
        <tbody>{passes.map((p, i) => (
          <tr key={`${p.date}-${i}`} className="break-inside-avoid border-t border-[var(--border)]">
            <th scope="row" className="whitespace-nowrap py-1 pr-3 text-left font-medium">{day(p.date, true)}</th>
            <td className="pr-3">{p.value.toFixed(2)}</td>
            <td className={p.green ? 'font-medium' : 'text-[var(--fg-muted)]'}>{shows(p)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
