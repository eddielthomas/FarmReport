// The start-page panel that counts farms at each level by supplier and by sourcing region.
import { EmptyNote } from '@crm/components/farm/Panel';
import { Failed, LEVELS, WORDS, useRegions, useSuppliers, type Group } from './shared';

function Table<T extends Group>({ title, first, none, rows, under }: {
  title: string; first: string;
  /** What to call the farms that are in no group. */
  none: string;
  rows: T[];
  /** A small line under the name. */
  under?: (g: T) => string | null;
}) {
  return (
    <section>
      <h3 className="text-[14px] font-semibold">{title}</h3>
      {/* A wide table scrolls inside its own box, not the page. */}
      <div className="mt-1 overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13px]">
          <thead>
            <tr className="text-left text-[12px] text-[var(--fg-muted)]">
              <th scope="col" className="py-1.5 pr-3 font-medium">{first}</th>
              <th scope="col" className="py-1.5 pr-3 text-right font-medium">Farms</th>
              {LEVELS.map((l) => <th key={l} scope="col" className="py-1.5 pl-3 text-right font-medium">{WORDS[l]}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((g) => {
              const sub = [under?.(g) ?? null, g.inactive > 0 ? `${g.inactive.toLocaleString()} not active, not counted` : null].filter(Boolean).join('. ') || null;
              return (
              <tr key={g.id ?? 'none'} className="border-t border-[var(--border)] align-top">
                <th scope="row" className="py-2 pr-3 text-left font-medium">
                  {g.name ?? none}
                  {sub && <span className="block text-[12px] font-normal text-[var(--fg-muted)]">{sub}</span>}
                </th>
                <td className="py-2 pr-3 text-right tabular-nums">{g.farms.toLocaleString()}</td>
                {LEVELS.map((l) => (
                  <td key={l} className={`py-2 pl-3 text-right tabular-nums ${g.counts[l] > 0 ? (l === 'needs_attention' ? 'font-semibold text-[var(--risk-high)]' : 'text-[var(--fg)]') : 'text-[var(--fg-muted)]'}`}>
                    {g.farms === 0 ? '–' : g.counts[l].toLocaleString()}
                  </td>
                ))}
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export function GroupsPanel() {
  const s = useSuppliers(); const r = useRegions();
  if (s.isLoading || r.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (s.isError || r.isError || !s.data || !r.data) return <Failed />;
  const { suppliers } = s.data; const { regions } = r.data;
  if (!suppliers.length && !regions.length) {
    return <EmptyNote>No suppliers or sourcing regions yet. Once your farms belong to a supplier, they are counted here.</EmptyNote>;
  }
  return (
    <div className="space-y-5">
      {suppliers.length > 0 && <Table title="By supplier" first="Supplier" none="Farms with no supplier" rows={suppliers} under={(g) => g.region} />}
      {regions.length > 0 && (
        <Table title="By sourcing region" first="Region" none="Farms in no region" rows={regions}
          under={(g) => (g.id === null ? null : `${g.suppliers.toLocaleString()} ${g.suppliers === 1 ? 'supplier' : 'suppliers'}`)} />
      )}
      <p className="text-[12px] text-[var(--fg-muted)]">Each number is how many farms are at that level today. A dash means the group has no active farms. Farms that are paused or archived are not counted.</p>
    </div>
  );
}
