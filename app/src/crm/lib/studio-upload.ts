// =============================================================================
// studio-upload.ts — the one-time move of studio twins and builds from this browser to
// the server (features/twin-store).
// -----------------------------------------------------------------------------
// Before 2026-12-24 twins and scan jobs lived only in the browser, under a key for one
// customer and one person (studio-storage.ts). The first time the studio opens after
// that, what the key holds is sent to the server once. What the server took is removed
// from the browser; what it refused stays there, and so does everything when the server
// could not be reached or refused the whole upload (a viewer, or the feature not in the
// plan). What the server already had is removed only where the browser's copy is the same
// as the saved one (settleAlready); a different browser copy stays. Nothing is lost by trying.
//
// Pure: no imports (a type only), so the unit tests load it directly.
// =============================================================================

import type { KeyValueStore } from './studio-storage';

/** A list read back from storage: an array, or empty when missing or damaged (as studio-storage readList). */
function readList<T>(raw: string | null): T[] {
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

// The server's id rule (api/v1/farm/features/twin-store/rules.mjs ID_RE): the router
// lowercases ids in the address, so only these can be changed and deleted again.
const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

function hash8(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/**
 * The id the server keeps for an id made in a browser. Ids the studio makes already fit
 * and are kept as they are. Others (older or odd ones) get the same new id every time, so
 * links between twins and from builds to twins still point at the right one.
 */
export function wireId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 200) return null;
  if (SLUG_RE.test(raw)) return raw;
  const base = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 55);
  return `${base || 'x'}-${hash8(raw)}`;
}

/** What the server answers to an upload. */
export interface UploadResult {
  added: number;
  already: number;
  /** The ids the server already had (it changed none of them). */
  alreadyIds?: string[];
  refused: { id: string | null; reason: string }[];
}

export type UploadOutcome =
  | { kind: 'nothing' }
  /** `kept`: refused or unsendable, left in the browser. `differs`: already saved, but the
   *  browser's copy is not the same, so it is left in the browser too (settleAlready). */
  | { kind: 'saved'; added: number; already: number; kept: number; alreadyIds?: string[]; differs?: number }
  | { kind: 'refused'; status: number; error?: string | null; kept: number }
  | { kind: 'unreachable'; kept: number };

/** Whether a failed request was a clear "no" from the server (trying again will not help). */
export function isRefusal(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' && s >= 400 && s < 500 && s !== 408 && s !== 429 ? s : null;
}

/** The server's reason for a refusal ('feature_not_available', 'whole_account_only'…), or null. */
export function refusalCode(err: unknown): string | null {
  const e = err as { error?: unknown; message?: unknown } | null;
  const v = typeof e?.error === 'string' ? e.error : typeof e?.message === 'string' ? e.message : null;
  return v && /^[a-z0-9_:.-]{1,80}$/i.test(v) ? v : null;
}

/**
 * Why the server said no, in words, after "…could not be saved" or "This change wasn't
 * saved". Tells apart a person who may not change these (a viewer), the feature switched
 * off or not in the plan, a person limited to one supplier's farms, and the most an
 * account may keep.
 */
export function refusalWords(noun: 'twin' | 'build', status: number, code: string | null): string {
  const things = `${noun}s`;
  if (code === 'whole_account_only') return `you can only keep ${things} on the farms you look after. Put it on one of those farms first.`;
  if (code === 'feature_not_available') return `saving ${things} is switched off for your account just now. Try again later.`;
  if (code === 'feature_not_in_plan') return `saving ${things} isn't part of your plan.`;
  if (code === 'card_check_required') return 'your card needs to be checked first.';
  if (code === 'account_read_only') return 'your account can only look at things right now, not change them.';
  if (status === 422 && code && /^at_most_\d+_/.test(code)) {
    return `you already keep the most ${things} one ${noun === 'twin' ? 'account' : 'person'} can (${code.replace(/\D+/g, '')}). Delete some first.`;
  }
  if (status === 403) return `only owners and managers can save ${things} for your team.`;
  if (status === 402) return `saving ${things} isn't part of your plan right now.`;
  if (status === 404) return 'the farm or item is no longer there. Reload the page.';
  if (status === 413) return 'it is too large. Remove some documents or log entries and try again.';
  return 'the server did not accept it. Reload the page and try again.';
}

/**
 * Sends what this browser keeps under `key` to the server, once. `toWire` turns one kept
 * item into what the server takes (null: it cannot be sent, and stays). `send` posts the
 * list. On success the browser keeps only what the server refused; on any failure it keeps
 * everything. Never throws.
 */
export async function uploadBrowserCopy<L, W extends { id: string }>(
  store: KeyValueStore,
  key: string,
  toWire: (item: L) => W | null,
  send: (items: W[]) => Promise<UploadResult>,
): Promise<UploadOutcome> {
  let raw: string | null;
  try { raw = store.getItem(key); } catch { return { kind: 'nothing' }; }
  const local = readList<L>(raw);
  if (!local.length) {
    if (raw !== null) { try { store.removeItem(key); } catch { /* blocked */ } }   // damaged or empty: nothing to keep
    return { kind: 'nothing' };
  }
  const pairs = local.map((item) => {
    let w: W | null = null;
    try { w = toWire(item); } catch { w = null; }
    return { item, w };
  });
  const wires = pairs.flatMap((p) => (p.w ? [p.w] : []));
  let result: UploadResult = { added: 0, already: 0, refused: [] };
  if (wires.length) {
    try {
      result = await send(wires);
    } catch (err) {
      const status = isRefusal(err);
      return status !== null ? { kind: 'refused', status, error: refusalCode(err), kept: local.length } : { kind: 'unreachable', kept: local.length };
    }
  }
  const refused = new Set((Array.isArray(result?.refused) ? result.refused : []).map((r) => r?.id));
  const alreadyIds = (Array.isArray(result?.alreadyIds) ? result.alreadyIds : []).filter((x): x is string => typeof x === 'string');
  const already = new Set(alreadyIds);
  const kept = pairs.filter((p) => !p.w || refused.has(p.w.id));
  // What the server already had stays here until it is compared with the saved copy.
  const keep = pairs.filter((p) => !p.w || refused.has(p.w.id) || already.has(p.w.id)).map((p) => p.item);
  try {
    if (keep.length) store.setItem(key, JSON.stringify(keep));
    else store.removeItem(key);
  } catch { /* blocked: the server has them now either way */ }
  return { kind: 'saved', added: Number(result?.added) || 0, already: Number(result?.already) || 0, kept: kept.length, ...(alreadyIds.length ? { alreadyIds } : {}) };
}

/** JSON with object keys in order (the server keeps details as jsonb, which reorders them). */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>).sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** Whether what the browser would send is what the server keeps (every field it sends). */
export function sameAsSaved(w: Record<string, unknown>, row: unknown): boolean {
  if (!row || typeof row !== 'object') return false;
  const r = row as Record<string, unknown>;
  return Object.keys(w).every((k) => stable(w[k]) === stable(r[k]));
}

/**
 * After the upload and the list are read: of the browser items the server already had,
 * removes those whose copy is the same as the saved one and keeps the rest (a different
 * copy, or one this person cannot see). `saved`: the server's rows by id. → how many stay
 * because they differ. Never throws.
 */
export function settleAlready<L, W extends { id: string }>(
  store: KeyValueStore,
  key: string,
  toWire: (item: L) => W | null,
  alreadyIds: string[] | undefined,
  saved: Map<string, unknown>,
): number {
  if (!alreadyIds?.length) return 0;
  const already = new Set(alreadyIds);
  let local: L[];
  try { local = readList<L>(store.getItem(key)); } catch { return 0; }
  let differs = 0;
  const keep = local.filter((item) => {
    let w: W | null = null;
    try { w = toWire(item); } catch { w = null; }
    if (!w || !already.has(w.id)) return true;
    if (sameAsSaved(w as unknown as Record<string, unknown>, saved.get(w.id))) return false;
    differs++;
    return true;
  });
  if (keep.length === local.length) return differs;
  try {
    if (keep.length) store.setItem(key, JSON.stringify(keep));
    else store.removeItem(key);
  } catch { /* blocked */ }
  return differs;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What to tell the person after the upload, or null when there is nothing to say. */
export function uploadNotice(noun: 'twin' | 'build', o: UploadOutcome): string | null {
  const things = (n: number) => plural(n, noun, `${noun}s`);
  const stay = (n: number) => `${n === 1 ? 'It stays' : 'They stay'} in this browser until you sign out.`;
  switch (o.kind) {
    case 'nothing':
      return null;
    case 'saved': {
      const parts: string[] = [];
      if (o.added) parts.push(`${things(o.added)} kept in this browser ${o.added === 1 ? 'was' : 'were'} saved for your team.`);
      if (o.already) {
        parts.push(`${things(o.already)} kept in this browser ${o.already === 1 ? 'was' : 'were'} already saved for your team, so the saved ${o.already === 1 ? 'copy was' : 'copies were'} left as ${o.already === 1 ? 'it was' : 'they were'}.`);
        if (o.differs) {
          const one = o.differs === 1;
          parts.push(`${things(o.differs)} in this browser ${one ? 'is' : 'are'} different from the saved ${one ? 'copy' : 'copies'}, so this browser's ${one ? 'copy is' : 'copies are'} kept too. ${stay(o.differs)}`);
        }
      }
      if (o.kept) parts.push(`${things(o.kept)} could not be saved. ${stay(o.kept)}`);
      return parts.length ? parts.join(' ') : null;
    }
    case 'refused':
      return `${things(o.kept)} kept in this browser from before could not be saved: ${refusalWords(noun, o.status, o.error ?? null)} ${stay(o.kept)}`;
    case 'unreachable':
      return `${things(o.kept)} kept in this browser could not be saved yet: the server could not be reached. ${o.kept === 1 ? 'It stays' : 'They stay'} in this browser; reload the page to try again.`;
  }
}
