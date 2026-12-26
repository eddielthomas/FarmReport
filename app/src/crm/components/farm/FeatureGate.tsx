// What to show where a feature cannot be used: coming soon, paused, or in another plan.
// The server refuses these too; this only explains why.
import * as React from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, BellRing } from 'lucide-react';
import { api } from '@crm/lib/api';
import { CATALOGUE_KEY, useCapability, type Item } from '@crm/lib/catalogue';

export function StatusPill({ item }: { item: Item }) {
  const label = item.status === 'available' ? (item.testing ? 'In testing' : null)
    : item.status === 'coming_soon' ? 'Coming soon'
    : item.status === 'paused' ? 'Paused'
    : item.status === 'read_only' ? 'Read-only'
    : item.status === 'upgrade' ? (item.from_plan ? `In ${item.from_plan}` : 'Not in your plan')
    : 'Unavailable';
  if (!label) return null;
  return (
    <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--border-strong)] px-2 py-0.5 text-[11px] font-medium text-[var(--fg-muted)]">{label}</span>
  );
}

export function InterestButton({ item }: { item: Item }) {
  const qc = useQueryClient();
  const m = useMutation({
    mutationFn: () => api(`/farm/catalogue/${item.id}/interest`, { method: item.interested ? 'DELETE' : 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: CATALOGUE_KEY }),
  });
  if (item.status !== 'coming_soon') return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button" onClick={() => m.mutate()} disabled={m.isPending} aria-pressed={item.interested}
        className="inline-flex h-8 items-center gap-1.5 rounded-[var(--radius-md)] border border-[var(--border-strong)] px-3 text-[12px] font-medium text-[var(--fg)] hover:bg-[var(--surface-sunken)] disabled:opacity-50"
      >
        {item.interested ? <BellRing className="size-3.5 text-[var(--accent)]" /> : <Bell className="size-3.5" />}
        {item.interested ? "We'll tell you" : "Tell me when it's ready"}
      </button>
      {m.isError && <span role="alert" className="text-[12px] text-[var(--risk-high)]">That didn't save. Try again.</span>}
    </span>
  );
}

export function FeatureNotice({ item }: { item: Item }) {
  const line = item.status === 'paused' ? 'Paused for now. What you already have stays here.'
    : item.status === 'read_only' ? 'Your account is read-only, so nothing new can be made. What you already have stays here.'
    : item.status === 'upgrade' ? (item.from_plan ? `Included from the ${item.from_plan} plan.` : 'Not included in your plan.')
    : item.status === 'unavailable' ? "We couldn't check this just now. Reload the page to try again."
    : item.summary;
  return (
    <div className="flex flex-col items-center gap-3 rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--surface-sunken)]/40 px-4 py-6 text-center">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <span className="text-[13px] font-semibold text-[var(--fg)]">{item.name}</span>
        <StatusPill item={item} />
      </div>
      <p className="max-w-[46ch] text-[13px] text-[var(--fg-muted)]">{line}</p>
      <InterestButton item={item} />
    </div>
  );
}

// Children only when the feature can be used (or, with `reading`, when its history can).
export function FeatureGate({ feature, reading = false, children }: { feature: string; reading?: boolean; children: React.ReactNode }) {
  const { item, usable, readable, loading } = useCapability(feature);
  if (reading ? readable : usable) return <>{children}</>;
  if (loading) return <p className="py-6 text-center text-[13px] text-[var(--fg-muted)]">Loading…</p>;
  if (!item) return <p className="py-6 text-center text-[13px] text-[var(--fg-muted)]">We couldn't check this just now. Reload the page to try again.</p>;
  return <FeatureNotice item={item} />;
}
