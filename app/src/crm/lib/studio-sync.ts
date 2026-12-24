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
// then lost.
// =============================================================================

import { api } from './api';
import { useAuthStore } from './auth-store';
import { currentStudioKey, onScopeChange } from './studio-scope';
import type { StudioKind } from './studio-storage';
import { uploadBrowserCopy, uploadNotice, isRefusal, type UploadResult } from './studio-upload';

export type SyncPhase = 'signed-out' | 'loading' | 'ready' | 'failed';

export interface SyncView<T> {
  phase: SyncPhase;
  items: T[];
  /** Why the list did not load (phase 'failed'). */
  loadError: string | null;
  /** Why the last change was not saved, or was not made. */
  saveError: string | null;
  /** Changes made on this page that the server does not have yet. */
  unsaved: number;
  /** What happened to what the browser kept from before, once. */
  notice: string | null;
}

export interface SyncedList<T> {
  subscribe(cb: () => void): () => void;
  snapshot(): SyncView<T>;
  /** Replace the list with `next` and send the difference. False (with saveError set) when refused. */
  apply(next: T[]): boolean;
  /** Send what is waiting now. Resolves true when the server has everything. */
  flush(): Promise<boolean>;
  /** Load again after a failure. */
  reload(): void;
  /** Resolves once the list has loaded (true) or failed to (false). */
  ready(): Promise<boolean>;
  dismissNotice(): void;
}

export const LOAD_FAILED_TEXT = "Couldn't load these from the server, so nothing here can be changed yet. Check your connection and try again.";
export const SAVE_FAILED_TEXT = "Your last change isn't saved: the server couldn't be reached. It is kept on this page only, so don't close it. Try again, or wait: we retry on our own.";
export const VIEWER_TEXT = 'Only owners and managers can change these. Ask one of them to make the change.';
export const LOADING_TEXT = 'Still loading from the server. Try again in a moment.';
export const SIGNED_OUT_TEXT = 'You are signed out in this browser. Sign in again to make changes.';

const RETRY_MS = 15_000;

/** Whether the person signed in may change studio twins and builds (the server's "setup"). */
export function canEditStudio(): boolean {
  const roles = useAuthStore.getState().user?.roles ?? [];
  return roles.includes('platform:admin') || roles.includes('farm:onboard');
}

function refusedText(err: unknown): string {
  const s = isRefusal(err);
  if (s === 403) return VIEWER_TEXT;
  if (s === 402) return "This change wasn't saved: it isn't part of your plan right now.";
  if (s === 404) return "This change wasn't saved: the farm or item is no longer there. Reload the page.";
  if (s === 413) return "This change wasn't saved: it is too large. Remove some documents or log entries and try again.";
  return "This change wasn't saved: the server did not accept it. Reload the page and try again.";
}

export function createSyncedList<T extends { id: string }, W extends { id: string }>(cfg: {
  kind: StudioKind;
  /** '/farm/twins' or '/farm/twin-scans'. */
  base: string;
  /** The list's name in the server's answers and uploads: 'twins' or 'jobs'. */
  field: string;
  noun: 'twin' | 'build';
  toWire(item: T): W | null;
  fromWire(row: unknown): T | null;
  /** 'create': new items are POSTed and changes PUT; 'upsert': everything is PUT. */
  writes: 'create' | 'upsert';
  saveDelayMs: number;
}): SyncedList<T> {
  const empty = (phase: SyncPhase): SyncView<T> => ({ phase, items: [], loadError: null, saveError: null, unsaved: 0, notice: null });
  let view: SyncView<T> = empty('signed-out');
  let scope: string | null | undefined;
  let gen = 0;
  const listeners = new Set<() => void>();
  // id → the latest change waiting to be sent for it
  const queue = new Map<string, { op: 'save'; item: T } | { op: 'delete' }>();
  const onServer = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let flushing: Promise<boolean> | null = null;
  let waiters: ((ok: boolean) => void)[] = [];

  const emit = (patch: Partial<SyncView<T>>) => {
    view = { ...view, ...patch };
    for (const l of [...listeners]) l();
    if (view.phase === 'ready' || view.phase === 'failed') {
      const w = waiters; waiters = [];
      for (const r of w) r(view.phase === 'ready');
    }
  };

  const url = (id: string) => `${cfg.base}/${encodeURIComponent(id)}`;

  async function load(g: number, key: string) {
    try {
      const outcome = await uploadBrowserCopy<T, W>(window.localStorage, key, cfg.toWire,
        (items) => api<UploadResult>(`${cfg.base}/import`, { method: 'POST', body: { [cfg.field]: items } as unknown as BodyInit }));
      if (g !== gen) return;
      const r = await api<Record<string, unknown>>(cfg.base);
      if (g !== gen) return;
      const rows = Array.isArray(r?.[cfg.field]) ? (r[cfg.field] as unknown[]) : [];
      const items = rows.map((x) => cfg.fromWire(x)).filter((x): x is T => x !== null);
      onServer.clear();
      for (const t of items) onServer.add(t.id);
      // What the server would not take stays in this browser; show it too, so nothing seems lost.
      let kept: T[] = [];
      if (outcome.kind !== 'nothing' && outcome.kept) {
        try {
          const raw = window.localStorage.getItem(key);
          const list = raw ? (JSON.parse(raw) as unknown) : [];
          kept = Array.isArray(list) ? (list as T[]).filter((t) => t && typeof t.id === 'string' && !onServer.has(t.id)) : [];
        } catch { kept = []; }
      }
      emit({ phase: 'ready', items: [...items, ...kept], loadError: null, notice: uploadNotice(cfg.noun, outcome) });
    } catch {
      if (g !== gen) return;
      emit({ phase: 'failed', loadError: LOAD_FAILED_TEXT });
    }
  }

  function ensureScope() {
    if (typeof window === 'undefined') return;
    const key = currentStudioKey(cfg.kind);
    if (key === scope) return;
    scope = key;
    gen++;
    queue.clear();
    onServer.clear();
    if (timer) { clearTimeout(timer); timer = null; }
    if (!key) { view = empty('signed-out'); emit({}); return; }
    view = empty('loading');
    emit({});
    void load(gen, key);
  }

  function editRefusal(): string | null {
    if (view.phase === 'loading') return LOADING_TEXT;
    if (view.phase === 'failed') return LOAD_FAILED_TEXT;
    if (view.phase === 'signed-out') return SIGNED_OUT_TEXT;
    if (!canEditStudio()) return VIEWER_TEXT;
    return null;
  }

  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void flush(); }, ms);
  }

  async function sendOne(id: string, entry: { op: 'save'; item: T } | { op: 'delete' }, keepalive = false) {
    const opts = keepalive ? { keepalive: true } : {};
    if (entry.op === 'delete') {
      try { await api(url(id), { method: 'DELETE', ...opts }); } catch (err) { if (isRefusal(err) !== 404) throw err; }
      onServer.delete(id);
      return;
    }
    const w = cfg.toWire(entry.item);
    if (!w) throw Object.assign(new Error('cannot_send'), { status: 400 });
    const body = w as unknown as BodyInit;
    if (cfg.writes === 'upsert') {
      await api(url(w.id), { method: 'PUT', body, ...opts });
    } else if (onServer.has(id)) {
      try { await api(url(w.id), { method: 'PUT', body, ...opts }); } catch (err) {
        if (isRefusal(err) !== 404) throw err;
        await api(cfg.base, { method: 'POST', body, ...opts });
      }
    } else {
      try { await api(cfg.base, { method: 'POST', body, ...opts }); } catch (err) {
        if (isRefusal(err) !== 409) throw err;
        await api(url(w.id), { method: 'PUT', body, ...opts });
      }
    }
    onServer.add(id);
  }

  function flush(): Promise<boolean> {
    if (timer) { clearTimeout(timer); timer = null; }
    if (flushing) return flushing.then(() => (queue.size ? flush() : true));
    const g = gen;
    flushing = (async () => {
      let unreachable = false;
      let refusal: string | null = null;
      for (const [id, entry] of [...queue]) {
        try {
          await sendOne(id, entry);
          if (g !== gen) return false;
          if (queue.get(id) === entry) queue.delete(id);
        } catch (err) {
          if (g !== gen) return false;
          if (isRefusal(err) !== null) {
            // A clear "no" will not change by trying again: say so and stop trying this one.
            refusal = refusedText(err);
            if (queue.get(id) === entry) queue.delete(id);
          } else { unreachable = true; break; }
        }
      }
      emit({ unsaved: queue.size, saveError: unreachable ? SAVE_FAILED_TEXT : refusal });
      if (unreachable) schedule(RETRY_MS);
      return queue.size === 0 && !refusal;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  // Leaving with changes not yet sent: send them on the way out, and ask first.
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', (e) => {
      if (!queue.size) return;
      e.preventDefault();
      e.returnValue = '';
    });
    window.addEventListener('pagehide', () => {
      for (const [id, entry] of [...queue]) void sendOne(id, entry, true).catch(() => undefined);
    });
  }

  return {
    subscribe(cb) {
      if (typeof window === 'undefined') return () => undefined;
      const onChange = () => { ensureScope(); cb(); };
      listeners.add(cb);
      window.addEventListener('storage', onChange);   // signed out in another tab
      const off = onScopeChange(onChange);
      ensureScope();
      return () => { listeners.delete(cb); window.removeEventListener('storage', onChange); off(); };
    },
    snapshot: () => view,
    apply(next) {
      const why = editRefusal();
      if (why) { emit({ saveError: why }); return false; }
      const prev = new Map(view.items.map((t) => [t.id, t]));
      const ids = new Set<string>();
      for (const t of next) {
        ids.add(t.id);
        if (prev.get(t.id) !== t) queue.set(t.id, { op: 'save', item: t });
      }
      for (const id of prev.keys()) if (!ids.has(id)) queue.set(id, { op: 'delete' });
      emit({ items: next, unsaved: queue.size, saveError: view.saveError === SAVE_FAILED_TEXT ? view.saveError : null });
      schedule(cfg.saveDelayMs);
      return true;
    },
    flush,
    reload() { scope = undefined; ensureScope(); },
    ready() {
      ensureScope();
      if (view.phase === 'ready') return Promise.resolve(true);
      if (view.phase === 'failed' || view.phase === 'signed-out') return Promise.resolve(false);
      return new Promise((r) => waiters.push(r));
    },
    dismissNotice() { emit({ notice: null }); },
  };
}
