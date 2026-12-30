// The banner of a public reference farm: a real, public property shown in the sales
// demonstration, not a customer (docs/core/demo-portfolio.md). The farm page, every report
// and every shared link draw it from what the server sends; the words are made on the
// server (platform/demo-portfolio.mjs), so the page, the report and its email say the same.
// Every other farm has no public_reference, and nothing is drawn.
import { Landmark } from 'lucide-react';

export interface PublicReference {
  label: string;
  /** "Public reference property, not a customer. Outlines: estimated from …" */
  line: string;
  outline_confidence: 'verified' | 'estimated';
  outline_sources: string[];
}

// --- pure: what is drawn, tested in tests/unit/demo-portfolio.test.mjs ---
/** Reads the banner from an answer that may carry one (a farm, a report, a shared report). */
export const referenceOf = (x: unknown): PublicReference | null => {
  const pr = (x as { public_reference?: PublicReference | null } | null | undefined)?.public_reference;
  return pr && typeof pr.line === 'string' && pr.line ? pr : null;
};
/** The banners a list of farms draws: one per distinct line, none when no farm is a reference. */
export const distinctReferences = (items: readonly unknown[] | null | undefined): PublicReference[] =>
  [...new Map((items ?? []).map(referenceOf).filter((r): r is PublicReference => !!r).map((r) => [r.line, r] as const)).values()];
/** The single banner of one thing: its line, or null when nothing is drawn. */
export const bannerLine = (reference: PublicReference | null | undefined): string | null => (reference?.line ? reference.line : null);
// --- end pure ---

export function PublicReferenceBanner({ reference }: { reference: PublicReference | null | undefined }) {
  if (!reference || !bannerLine(reference)) return null;
  return (
    <p role="note" data-public-reference=""
      className="flex break-inside-avoid items-start gap-2 rounded-[var(--radius-md)] border-2 border-[var(--fg)] bg-[var(--surface-sunken)] px-3 py-2 text-[13px] font-medium leading-snug text-[var(--fg)]">
      <Landmark className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{reference.line}</span>
    </p>
  );
}

/** The banners of a list of farms (home list, buyer portfolio): one per distinct line, so a
 *  page that names public reference farms says so once at the top. Nothing for other farms. */
export function PublicReferenceBanners({ items }: { items: readonly unknown[] | null | undefined }) {
  const lines = distinctReferences(items);
  if (!lines.length) return null;
  return <div className="space-y-2">{lines.map((r) => <PublicReferenceBanner key={r.line} reference={r} />)}</div>;
}

/** The short form beside one farm's name in a list. Nothing for other farms. */
export function PublicReferenceTag({ reference }: { reference: PublicReference | null | undefined }) {
  if (!reference || !bannerLine(reference)) return null;
  return (
    <span data-public-reference="" title={reference.line}
      className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--fg)]">
      <Landmark className="size-3 shrink-0" aria-hidden />{reference.label}
    </span>
  );
}
