// /operations.html?view=features: everything the platform does or will do.
import { ChevronRight } from 'lucide-react';
import { InterestButton, StatusPill } from '@crm/components/farm/FeatureGate';
import { creditPrice, useCatalogue, type Item } from '@crm/lib/catalogue';

function Row({ item }: { item: Item }) {
  const price = creditPrice(item);
  return (
    <li className="flex flex-col gap-2 border-t border-[var(--border)] py-4 first:border-t-0 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-semibold text-[var(--fg)]">{item.name}</span>
          <StatusPill item={item} />
        </div>
        <p className="mt-1 max-w-[65ch] text-[13px] text-[var(--fg-muted)]">{item.summary}</p>
        {item.limits && <p className="mt-1 max-w-[65ch] text-[12px] text-[var(--fg-subtle)]">{item.limits}</p>}
        {price && item.status === 'available' && <p className="mt-1 text-[12px] tabular-nums text-[var(--fg-muted)]">{price}</p>}
      </div>
      <div className="shrink-0"><InterestButton item={item} /></div>
    </li>
  );
}

const GROUPS: [Item['kind'], string][] = [['feature', 'Features'], ['scan', 'Scans'], ['report', 'Reports']];

export function FeaturesPage() {
  const q = useCatalogue();
  const ready = (q.data ?? []).filter((i) => i.status !== 'coming_soon');
  const soon = (q.data ?? []).filter((i) => i.status === 'coming_soon');
  const group = (items: Item[]) => GROUPS.map(([kind, label]) => ({ label, items: items.filter((i) => i.kind === kind) })).filter((g) => g.items.length);
  return (
    <div className="crm h-full overflow-y-auto bg-[var(--bg)] text-[var(--fg)]">
      <div className="mx-auto max-w-[960px] px-5 py-6 sm:px-8">
        <nav className="flex items-center gap-1.5 text-[11px] text-[var(--fg-subtle)]" aria-label="Breadcrumb">
          <a href="/operations.html" className="hover:text-[var(--accent)]">Portfolio</a><ChevronRight className="size-3" /><span>Features</span>
        </nav>
        <h1 className="mt-3 font-[var(--font-display)] text-[26px] font-semibold tracking-[var(--tracking-tight)]">Features</h1>
        <p className="mt-1 text-[13px] text-[var(--fg-muted)]">What you can use today, and what we're building.</p>
        {q.isLoading && <p className="mt-8 text-[13px] text-[var(--fg-muted)]">Loading…</p>}
        {q.isError && <p role="alert" className="mt-8 text-[13px] text-[var(--risk-high)]">Couldn't load the list. Reload the page to try again.</p>}
        {([['Working now', ready], ['Coming soon', soon]] as [string, Item[]][]).map(([title, items]) => items.length > 0 && (
          <section key={title} className="mt-8">
            <h2 className="text-[18px] font-semibold">{title}</h2>
            {group(items).map((g) => (
              <div key={g.label} className="mt-4 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] px-5 py-2">
                <h3 className="pt-3 text-[12px] font-medium text-[var(--fg-muted)]">{g.label}</h3>
                <ul>{g.items.map((i) => <Row key={i.id} item={i} />)}</ul>
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
