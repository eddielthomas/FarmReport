// The card every section of a farm page sits in, and the pieces that go with it.
import * as React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Guard, useFeatures, useMaySee } from '@crm/features/registry';

export function Panel({ title, icon: Icon, right, wide, children }: { title: string; icon: LucideIcon; right?: React.ReactNode; wide?: boolean; children: React.ReactNode }) {
  return (
    <section className={`min-w-0 rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)] ${wide ? 'xl:col-span-2' : ''}`}>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--fg)]"><Icon className="size-4 text-[var(--accent)]" aria-hidden />{title}</h2>
        {right}
      </div>
      <Guard>{children}</Guard>
    </section>
  );
}

/** A quiet box for "nothing here yet". */
export function EmptyNote({ children }: { children: React.ReactNode }) {
  return <p className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] px-4 py-5 text-center text-[13px] text-[var(--fg-muted)]">{children}</p>;
}

/** The panels features add to the start page. */
export function HomePanels() {
  const { homePanels } = useFeatures();
  const maySee = useMaySee();
  const shown = homePanels.filter(maySee);
  if (!shown.length) return null;
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      {shown.map((p) => <Panel key={p.id} title={p.title} icon={p.icon}><p.Panel /></Panel>)}
    </div>
  );
}
