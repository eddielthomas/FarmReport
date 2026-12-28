// =============================================================================
// studio-sync.ts — a list the Twin Studio keeps on the server (features/twin-store).
// -----------------------------------------------------------------------------
// Used for twins (twins-store.ts) and satellite builds (scan-jobs.ts). The list is read
// from the server for the customer being looked at and the person signed in. The first
// time, whatever the browser still keeps from before is uploaded once and then cleared
// (studio-upload.ts).
//
// A change shows at once and is sent shortly after (several quick edits to one item go
// as one). If it cannot be sent, the page says so in words and keeps the change on the
// page, with Try again; leaving the page with unsaved changes asks first. Nothing is
// written back to the browser any more. While the list has not loaded, or for people who
// cannot change it (viewers), changes are refused with a reason instead of being made and
// then lost. A change is only ever sent to the customer it was made for: after a switch
// it is dropped (studio-sync-core.ts, which does the work; this file connects it to the page).
// Twins kept under the old browser keys, which record no customer, are removed unread.
// =============================================================================

import { api } from './api';
import { useAuthStore } from './auth-store';
import { currentStudioScope, onScopeChange } from './studio-scope';
import { LEGACY_KEYS, type StudioKind } from './studio-storage';
import { createSyncCore, type SyncConfig, type SyncDeps, type SyncedList } from './studio-sync-core';
import { rolesCanEditStudio } from './studio-roles';

export {
  LOAD_FAILED_TEXT, SAVE_FAILED_TEXT, VIEWER_TEXT, LOADING_TEXT, SIGNED_OUT_TEXT, CHANGED_ELSEWHERE_TEXT,
  blockedText, heldText, conflictText,
  type SyncPhase, type SyncView, type SyncedList, type SyncConflict,
} from './studio-sync-core';

/**
 * Every studio request, for the customer the change was made for: `tenant` goes out as
 * X-Tenant-Id whatever customer the page shows by then (tests/unit/studio-request.test.mjs).
 */
export const studioRequest: SyncDeps['request'] = (path, opts, tenant) =>
  api(path, { ...opts, body: opts.body as BodyInit | undefined, tenantId: tenant });

/** Whether the person signed in may change studio twins and builds (the server's "setup"). */
export function canEditStudio(): boolean {
  return rolesCanEditStudio(useAuthStore.getState().user?.roles);
}

/** The same rule for the page: every studio edit tool is shown only when this is true. */
export function useCanEditStudio(): boolean {
  return useAuthStore((s) => rolesCanEditStudio(s.user?.roles));
}

export function createSyncedList<T extends { id: string }, W extends { id: string }>(
  cfg: Omit<SyncConfig<T, W>, 'legacyKey'> & { kind: StudioKind },
): SyncedList<T> {
  const browser = typeof window !== 'undefined';
  return createSyncCore<T, W>({ ...cfg, legacyKey: LEGACY_KEYS[cfg.kind] }, {
    request: studioRequest,
    scope: () => (browser ? currentStudioScope(cfg.kind) : null),
    watch(cb) {
      if (!browser) return () => undefined;
      window.addEventListener('storage', cb);   // signed out in another tab
      const off = onScopeChange(cb);
      return () => { window.removeEventListener('storage', cb); off(); };
    },
    canEdit: canEditStudio,
    storage: () => { try { return browser ? window.localStorage : null; } catch { return null; } },
    window: browser ? window : null,
  });
}
