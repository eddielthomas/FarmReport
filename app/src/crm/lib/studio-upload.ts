// =============================================================================
// studio-upload.ts — the one-time move of studio twins and builds from this browser to
// the server (features/twin-store).
// -----------------------------------------------------------------------------
// Before 2026-12-24 twins and scan jobs lived only in the browser, under a key for one
// customer and one person (studio-storage.ts). The first time the studio opens after
// that, what the key holds is sent to the server once. What the server took (or already
// had) is removed from the browser; what it refused stays there, and so does everything
// when the server could not be reached or refused the whole upload (a viewer, or the
// feature not in the plan). Nothing is lost by trying.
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
  refused: { id: string | null; reason: string }[];
}

export type UploadOutcome =
  | { kind: 'nothing' }
  | { kind: 'saved'; added: number; already: number; kept: number }
  | { kind: 'refused'; status: number; kept: number }
  | { kind: 'unreachable'; kept: number };

/** Whether a failed request was a clear "no" from the server (trying again will not help). */
export function isRefusal(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' && s >= 400 && s < 500 && s !== 408 && s !== 429 ? s : null;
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
      return status !== null ? { kind: 'refused', status, kept: local.length } : { kind: 'unreachable', kept: local.length };
    }
  }
  const refused = new Set((Array.isArray(result?.refused) ? result.refused : []).map((r) => r?.id));
  const keep = pairs.filter((p) => !p.w || refused.has(p.w.id)).map((p) => p.item);
  try {
    if (keep.length) store.setItem(key, JSON.stringify(keep));
    else store.removeItem(key);
  } catch { /* blocked: the server has them now either way */ }
  return { kind: 'saved', added: Number(result?.added) || 0, already: Number(result?.already) || 0, kept: keep.length };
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
      if (o.kept) parts.push(`${things(o.kept)} could not be saved. ${stay(o.kept)}`);
      return parts.length ? parts.join(' ') : null;
    }
    case 'refused':
      return o.status === 403
        ? `${things(o.kept)} kept in this browser from before could not be saved: only owners and managers can save ${noun}s for your team. ${stay(o.kept)}`
        : `${things(o.kept)} kept in this browser from before could not be saved. ${stay(o.kept)}`;
    case 'unreachable':
      return `${things(o.kept)} kept in this browser could not be saved yet: the server could not be reached. ${o.kept === 1 ? 'It stays' : 'They stay'} in this browser; reload the page to try again.`;
  }
}
