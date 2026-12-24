// =============================================================================
// studio-scope.ts — whose studio is open: the browser key for the customer being
// looked at and the person signed in (rules in studio-storage.ts).
// =============================================================================

import { useAuthStore } from './auth-store';
import { useTenantStore } from './tenant-store';
import { studioKey, migrateLegacy, persistedUserId, AUTH_KEY, type StudioKind } from './studio-storage';

const migrated = new Set<string>();

/** The key for this customer and person, or null when nobody is known. Moves old data once. */
export function currentStudioKey(kind: StudioKind): string | null {
  return currentStudioScope(kind)?.key ?? null;
}

/** The key and the customer (tenant id) whose studio is open, or null when nobody is known. */
export function currentStudioScope(kind: StudioKind): { key: string; tenant: string } | null {
  if (typeof window === 'undefined') return null;
  const user = useAuthStore.getState().user;
  // Signed out in another tab: this tab still remembers the person, but the browser does
  // not. Keep edits on this page only rather than writing them back after the clear-out.
  let saved: string | null = null;
  try { saved = persistedUserId(window.localStorage.getItem(AUTH_KEY)); } catch { /* storage blocked */ }
  if (!user || saved !== user.id) return null;
  const tenantId = useTenantStore.getState().currentTenantId ?? user?.tenant_id;
  const key = studioKey(kind, tenantId, user.id);
  if (key && !migrated.has(key)) {
    migrated.add(key);
    try { migrateLegacy(window.localStorage, kind, tenantId, user.id); } catch { /* storage blocked */ }
  }
  return key && tenantId ? { key, tenant: tenantId } : null;
}

/** Calls back when the person or the customer changes, so the studio reads the right key.
 *  (A sign-out in another tab arrives as a 'storage' event, which the stores also listen to.) */
export function onScopeChange(cb: () => void): () => void {
  const a = useAuthStore.subscribe(cb);
  const b = useTenantStore.subscribe(cb);
  return () => { a(); b(); };
}
