// =============================================================================
// studio-storage.ts — where the Twin Studio keeps things in this browser.
// -----------------------------------------------------------------------------
// Since 2026-12-24 twins and scan jobs are kept on the server (features/twin-store).
// The browser keys below are only read once more: what they still hold is uploaded
// and then cleared (studio-upload.ts). They belong to one customer and one person:
// the key carries both, so someone else signing in on the same computer, or staff
// looking at another customer, never uploads another's twins. Everything under the
// prefix is removed on sign-out.
//
// Keys used before 2026-12-20 had neither ('rf.studio.twins.v1'). What they hold does
// not say which customer it was made for, so it cannot be saved to the right one: it is
// removed, unread and never uploaded, the first time the studio loads (dropLegacy), and
// the page says how many were removed.
//
// Pure: no imports, so the unit tests can load it directly.
// =============================================================================

export type StudioKind = 'twins' | 'scanjobs';

/** The part of `Storage` used here (window.localStorage, or a stand-in in tests). */
export interface KeyValueStore {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const STUDIO_PREFIX = 'rf.studio.';
export const LEGACY_KEYS: Record<StudioKind, string> = {
  twins: 'rf.studio.twins.v1',
  scanjobs: 'rf.studio.scanjobs.v1',
};
/** Other browser-kept things that belong to the person and go on sign-out. */
export const ALSO_CLEARED = ['rwr.customer.active-project'];

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

/** The key for one customer and one person, or null when either is unknown or odd. */
export function studioKey(kind: StudioKind, tenantId: unknown, userId: unknown): string | null {
  if (!Object.hasOwn(LEGACY_KEYS, kind)) return null;
  if (typeof tenantId !== 'string' || typeof userId !== 'string') return null;
  if (!ID_RE.test(tenantId) || !ID_RE.test(userId)) return null;
  return `${STUDIO_PREFIX}${kind}.v2:${tenantId}:${userId}`;
}

/**
 * Counts what an old unscoped key (LEGACY_KEYS) holds, without moving or removing it:
 * nothing in it says which customer it was made for, so it is never uploaded, and it is
 * left as it is (owner's preference: keep data rather than delete it). Sign-out removes it,
 * as before. → how many items it holds (0 when missing, empty or damaged). Never throws.
 */
export function countLegacy(store: KeyValueStore, legacyKey: string): number {
  let raw: string | null;
  try { raw = store.getItem(legacyKey); } catch { return 0; }
  return raw === null ? 0 : readList(raw).length;
}

/** On sign-out: removes every studio key (any customer, any person) and the others listed. */
export function clearStudioStorage(store: KeyValueStore): number {
  const doomed: string[] = [];
  for (let i = 0; i < store.length; i++) {
    const k = store.key(i);
    if (k !== null && (k.startsWith(STUDIO_PREFIX) || ALSO_CLEARED.includes(k))) doomed.push(k);
  }
  for (const k of doomed) store.removeItem(k);
  return doomed.length;
}

/** Where the sign-in is kept in this browser (auth-store.ts, zustand persist). */
export const AUTH_KEY = 'rwr.auth';

/**
 * The person the browser's saved sign-in names, or null when nobody is signed in there.
 * Another tab signing out empties it; a studio still open in this tab must then stop
 * writing under the old person's key (studio-scope.ts compares the two).
 */
export function persistedUserId(raw: string | null): string | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as { state?: { user?: { id?: unknown } | null } } | null;
    const id = v?.state?.user?.id;
    return typeof id === 'string' ? id : null;
  } catch {
    return null;
  }
}

/** A list read back from storage: an array, or empty when missing or damaged. */
export function readList<T>(raw: string | null): T[] {
  if (raw === null) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}
