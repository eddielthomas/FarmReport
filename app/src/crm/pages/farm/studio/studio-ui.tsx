// =============================================================================
// studio-ui.tsx — shared primitives for the Twin Studio, in Report.Farm tokens.
// Ported from the concept prototype's inline helpers, re-skinned to our palette
// (cobalt accent / warm-neutral surfaces / risk ramp) instead of clay/ember/moss.
// =============================================================================

import * as React from 'react';
import { useTwinSync, type Twin } from '@crm/lib/twins-store';
import { blockedText, heldText, useCanEditStudio, type SyncConflict } from '@crm/lib/studio-sync';
import { useCapability } from '@crm/lib/catalogue';
import { PHONE_QUERY, studioLayout, type StudioLayout } from './studio-layout';

/** Phone or desktop, kept up to date as the window is resized or the phone turned. */
export function useStudioLayout(): StudioLayout {
  const get = () => (typeof window === 'undefined' ? 'desktop'
    : window.matchMedia ? (window.matchMedia(PHONE_QUERY).matches ? 'phone' : 'desktop') : studioLayout(window.innerWidth));
  const [layout, setLayout] = React.useState<StudioLayout>(get);
  React.useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setLayout(mq.matches ? 'phone' : 'desktop');
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return layout;
}

export function StudioHeader({ crumbs, right }: { crumbs: React.ReactNode; right?: React.ReactNode }) {
  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border)] bg-[color-mix(in_oklch,var(--surface)_80%,transparent)] px-4 py-3 backdrop-blur-xl sm:px-6">
      {/* Wraps onto a second line on a phone instead of pushing the page sideways. */}
      <div className="flex min-w-0 items-center gap-4">
        <a href="/operations.html" className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-semibold text-[var(--fg)] hover:border-[var(--accent)]">
          <span className="grid size-5 place-items-center rounded-md bg-[var(--accent)] text-[10px] font-bold text-[var(--fg-on-accent)]">R</span>
          Report.Farm
        </a>
        <nav className="text-xs text-[var(--fg-muted)]">{crumbs}</nav>
      </div>
      <div className="flex flex-wrap items-center gap-2">{right}</div>
    </header>
  );
}

export function Card({ title, action, children, className = '' }: { title?: string; action?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-[var(--radius-2xl)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow-card)] ${className}`}>
      {(title || action) && (
        <div className="mb-4 flex items-center justify-between">
          {title && <div className="text-[11px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-muted)]">{title}</div>}
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-xs">
      <span className="text-[10px] uppercase tracking-[var(--tracking-wide)] text-[var(--fg-subtle)]">{label}</span>
      {children}
    </label>
  );
}

export function Input(props: React.InputHTMLAttributes<HTMLInputElement>) {
  const { className = '', ...rest } = props;
  return (
    <input
      {...rest}
      className={`rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 text-sm text-[var(--fg)] outline-none transition focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--ring)] ${className}`}
    />
  );
}

export function Textarea(props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const { className = '', ...rest } = props;
  return (
    <textarea
      {...rest}
      className={`min-h-24 w-full resize-y rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 text-sm text-[var(--fg)] outline-none transition focus:border-[var(--accent)] ${className}`}
    />
  );
}

export function Select(props: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const { className = '', children, ...rest } = props;
  return (
    <select
      {...rest}
      className={`rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)] px-3 py-2 text-sm text-[var(--fg)] outline-none transition focus:border-[var(--accent)] ${className}`}
    >
      {children}
    </select>
  );
}

export function PrimaryBtn({ children, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={`inline-flex items-center gap-1.5 rounded-[var(--radius-md)] bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-[var(--fg-on-accent)] shadow-[var(--shadow-accent)] transition hover:brightness-110 disabled:opacity-50 ${className}`}
    >
      {children}
    </button>
  );
}

export function GhostBtn({ children, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs text-[var(--fg)] transition hover:border-[var(--accent)] ${className}`}
    >
      {children}
    </button>
  );
}

// Whether the person marked it in service. Set by hand, not read from any device, so it
// does not pulse like a live signal.
export function StatusPill({ online, onToggle }: { online: boolean; onToggle?: (v: boolean) => void }) {
  const base = 'flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px]';
  const on = 'border-[var(--border-strong)] bg-[var(--surface)] text-[var(--fg)]';
  const off = 'border-[var(--border)] bg-[var(--surface-sunken)] text-[var(--fg-muted)]';
  const content = (
    <>
      <span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-[var(--accent)]' : 'bg-[var(--fg-subtle)]'}`} />
      {online ? 'In service' : 'Not in service'}
    </>
  );
  if (!onToggle) return <span className={`${base} ${online ? on : off}`}>{content}</span>;
  return <button type="button" aria-pressed={online} title="You set this by hand" onClick={() => onToggle(!online)} className={`${base} ${online ? on : off}`}>{content}</button>;
}

/**
 * Said wherever twins are edited: where they are kept now (features/twin-store). Twins are
 * on the server for the whole account; owners and managers change them. The note also says
 * when they are loading, when they did not load, when a change has not reached the server,
 * and when someone else changed a twin at the same time, so an edit is never lost without
 * a word.
 */
export const SAVED_TEXT = 'Saved for your team: everyone in your account sees these twins, and owners and managers can change them.';
export const SAVED_READ_ONLY_TEXT = 'Saved for your team: everyone in your account sees these twins. Only owners and managers can change them.';
/** Where a customer sees what each plan includes. */
export const PLANS_LINK = '/operations.html?view=features';

/**
 * Why twins cannot be used here, or null. Twins (`twin-objects`) and the farm map
 * (`twin-layers`) are separate in the plans: the Buyer plan has the map without twins. The
 * map keeps working; only the twin parts say this instead. Decided by the server's answer
 * to the list, or before it comes, by the catalogue. Once the list has loaded (staff, or the
 * plan changed), twins are shown whatever the catalogue said.
 */
export function useTwinsBlocked(): string | null {
  const s = useTwinSync();
  const { item } = useCapability('twin-objects');
  if (s.phase === 'ready' || s.phase === 'signed-out') return null;
  const fromCatalogue = item?.status === 'upgrade' ? 'feature_not_in_plan' : item?.status === 'coming_soon' ? 'feature_not_available' : null;
  return blockedText('twin', s.loadRefusal ?? fromCatalogue);
}

export function TwinSaveNote({ className = '' }: { className?: string }) {
  const s = useTwinSync();
  const blocked = useTwinsBlocked();
  const canEdit = useCanEditStudio();
  const small = `text-[12px] ${className}`;
  if (blocked) {
    return (
      <div role="status" className={`${small} text-[var(--fg-muted)]`}>
        <p>{blocked} The farm map, its fields and crop health still work.</p>
        <a href={PLANS_LINK} className="mt-1 inline-block text-[var(--accent)] hover:underline">See what each plan includes</a>
      </div>
    );
  }
  if (s.phase === 'loading') return <p className={`${small} text-[var(--fg-muted)]`}>Loading your team's twins…</p>;
  if (s.phase === 'signed-out') {
    const held = heldText(s.unsaved);
    return (
      <div role="alert" className={`${small} text-[var(--risk-high)]`}>
        <p>You are signed out in this browser. Sign in again to see and change twins.</p>
        {held && <p className="mt-1">{held}</p>}
      </div>
    );
  }
  if (s.phase === 'failed') {
    return (
      <div role="alert" className={`${small} text-[var(--risk-high)]`}>
        <p>{s.loadError}</p>
        <button type="button" onClick={s.reload} className="mt-1 text-[var(--accent)] hover:underline">Try again</button>
      </div>
    );
  }
  // Try again sends what is waiting or was refused; a conflict waits for the person's choice.
  const retryable = s.unsaved - s.conflicts.length;
  return (
    <div className={small}>
      {s.saveError
        ? (
          <div role="alert" className="text-[var(--risk-high)]">
            <p>{s.saveError}</p>
            {retryable > 0 && <button type="button" onClick={() => { void s.retry(); }} className="mt-1 text-[var(--accent)] hover:underline">Try again</button>}
          </div>
        )
        : <p className="text-[var(--fg-muted)]">{canEdit ? SAVED_TEXT : SAVED_READ_ONLY_TEXT}{s.unsaved > 0 ? ' Saving…' : ''}</p>}
      {s.conflicts.length > 0 && (
        <ul className="mt-2 space-y-2">
          {s.conflicts.map((c) => <ConflictChoice key={c.id} conflict={c} mine={s.items.find((t) => t.id === c.id) ?? null} onResolve={s.resolve} />)}
        </ul>
      )}
      {s.notice && (
        <p role="status" className="mt-1 text-[var(--fg)]">
          {s.notice}{' '}
          <button type="button" onClick={s.dismissNotice} className="text-[var(--accent)] hover:underline">OK</button>
        </p>
      )}
    </div>
  );
}

/** One twin changed here and by someone else at once: their version, or keep mine. */
function ConflictChoice({ conflict, mine, onResolve }: {
  conflict: SyncConflict<Twin>; mine: Twin | null; onResolve: (id: string, choice: 'theirs' | 'mine') => void;
}) {
  const name = mine?.name ?? conflict.theirs?.name ?? 'A twin';
  const btn = 'inline-flex h-7 items-center rounded-[var(--radius-md)] border border-[var(--border-strong)] px-2.5 text-[12px] text-[var(--fg)] hover:border-[var(--accent)]';
  return (
    <li role="group" aria-label={`Changed by someone else: ${name}`} className="rounded-[var(--radius-md)] border border-[var(--risk-high)] bg-[var(--surface)] p-2.5 text-[var(--fg)]">
      <p>
        {conflict.theirs
          ? `Someone else changed "${name}" after this page loaded it, so your change is not saved yet. Use their version to drop yours, or keep yours to save it over theirs.`
          : `"${name}" is no longer there: someone else deleted it, or moved it where you can't see it. Your change is not saved. Remove it here too, or keep yours to add it again.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={() => onResolve(conflict.id, 'theirs')} className={btn}>{conflict.theirs ? 'Use their version' : 'Remove it here'}</button>
        <button type="button" onClick={() => onResolve(conflict.id, 'mine')} className={btn}>Keep mine</button>
      </div>
    </li>
  );
}

export function MetricRing({ label, value, color }: { label: string; value: number; color: string }) {
  const c = 2 * Math.PI * 22;
  const off = c - (value / 100) * c;
  return (
    <div className="relative flex h-20 w-20 items-center justify-center rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-sunken)]">
      <svg width="60" height="60" viewBox="0 0 60 60" className="-rotate-90">
        <circle cx="30" cy="30" r="22" fill="none" stroke="var(--border)" strokeWidth="4" />
        <circle cx="30" cy="30" r="22" fill="none" stroke={color} strokeWidth="4" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={off} style={{ transition: 'stroke-dashoffset 500ms ease' }} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="text-sm font-semibold text-[var(--fg)]">{value}</div>
        <div className="text-[8px] uppercase tracking-wider text-[var(--fg-subtle)]">{label}</div>
      </div>
    </div>
  );
}

export function MetricStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-sunken)] px-4 py-2 text-center">
      <div className="text-lg font-semibold text-[var(--fg)] tabular-nums">{value}</div>
      <div className="text-[9px] uppercase tracking-wider text-[var(--fg-subtle)]">{label}</div>
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-[var(--radius-lg)] border border-dashed border-[var(--border-strong)] bg-[var(--surface-sunken)]/40 p-8 text-center text-xs text-[var(--fg-muted)]">
      {children}
    </div>
  );
}

export function timeAgo(ts: number): string {
  const d = Date.now() - ts;
  const m = Math.floor(d / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}
