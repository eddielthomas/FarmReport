// Checks a lender report against its own fingerprint, in the reader's browser. The same
// canonical JSON as api/v1/farm/features/report-lender/rules.mjs (RFC 8785 for data like
// ours: keys sorted by UTF-16 code unit, no spaces, values as JSON writes them).
export function canonical(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined || typeof x === 'function' ? 'null' : canonical(x))).join(',')}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined && typeof o[k] !== 'function').sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
}

/** The exact text the fingerprint is taken over: the stored content without its seal, as
 * canonical JSON. Saved as a file (UTF-8, nothing added), any SHA-256 tool gives the fingerprint. */
export function sealedText(sections: Record<string, unknown>): string {
  const rest: Record<string, unknown> = { ...sections };
  delete rest.seal;
  return canonical(rest);
}

/** 'match' | 'differs' | 'cannot' (no fingerprint, or this browser cannot hash here). */
export async function check(sections: Record<string, unknown>): Promise<'match' | 'differs' | 'cannot'> {
  const { seal } = sections as { seal?: { sha256?: unknown } };
  if (typeof seal?.sha256 !== 'string' || !globalThis.crypto?.subtle) return 'cannot';
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(sealedText(sections)));
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    return hex === seal.sha256 ? 'match' : 'differs';
  } catch {
    return 'cannot';
  }
}
