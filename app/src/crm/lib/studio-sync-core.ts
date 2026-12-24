// =============================================================================
// studio-sync-core.ts — the working part of studio-sync.ts, with everything it needs from
// the page passed in (the request, whose studio is open, the browser's storage, timers),
// so the unit tests can run it on their own (tests/unit/studio-sync.test.mjs).
// -----------------------------------------------------------------------------
// Every change waiting to be sent remembers whose studio it was made in: the browser key
// (one customer and one person) and the customer (tenant id). Each request names that
// customer itself, and before each request, the second try of a change included, the
// studio open now is compared with it: after a switch to another customer or person the
// change is dropped, never sent to the other one. A timer that fires after a switch, with
// nothing on the page listening, checks the same way before it sends anything.
//
// A change the server clearly refused (4xx) is not tried again on its own, but it is not
// forgotten either: the item stays marked as not saved (`refused`) until it is changed
// again, Try again is pressed, or the studio is switched.
// =============================================================================

import {
  uploadBrowserCopy, uploadNotice, settleAlready, isRefusal, refusalCode, refusalWords,
  type UploadResult, type UploadOutcome,
} from './studio-upload.ts';
import type { KeyValueStore } from './studio-storage';

export type SyncPhase = 'signed-out' | 'loading' | 'ready' | 'failed';

export interface SyncView<T> {
  phase: SyncPhase;
  items: T[];
  /** Why the list did not load (phase 'failed'). */
  loadError: string | null;
  /** Why the last change was not saved, or was not made. */
  saveError: string | null;
  /** Changes made on this page that the server does not have (waiting, or refused). */
  unsaved: number;
  /** Ids of items whose last change the server refused: shown as not saved. */
  refused: string[];
  /** What happened to what the browser kept from before, once. */
  notice: string | null;
}

export interface SyncedList<T> {
  subscribe(cb: () => void): () => void;
  snapshot(): SyncView<T>;
  /** Replace the list with `next` and send the difference. False (with saveError set) when refused. */
  apply(next: T[]): boolean;
  /** Send what is waiting now, refused changes again too. Resolves true when the server has everything. */
  flush(): Promise<boolean>;
  /** Load again after a failure. */
  reload(): void;
  /** Resolves once the list has loaded (true) or failed to (false). */
  ready(): Promise<boolean>;
  dismissNotice(): void;
}

export interface SyncConfig<T, W> {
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
  retryMs?: number;
}

export interface StudioScope { key: string; tenant: string }

export interface SyncDeps {
  /** One request to the API, sent for `tenant` (as X-Tenant-Id) whatever is open now. */
  request<R = unknown>(path: string, opts: { method?: string; body?: unknown; keepalive?: boolean }, tenant: string): Promise<R>;
  /** Whose studio is open now, or null when nobody is signed in. */
  scope(): StudioScope | null;
  /** Calls back when the person or customer may have changed. → stop listening. */
  watch(cb: () => void): () => void;
  /** Whether the person signed in may change these. */
  canEdit(): boolean;
  /** The browser's storage (for the one-time upload), or null. */
  storage(): KeyValueStore | null;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  /** For the warning when leaving with changes not sent, and the last try on the way out. */
  window?: Pick<Window, 'addEventListener'> | null;
}

export const LOAD_FAILED_TEXT = "Couldn't load these from the server, so nothing here can be changed yet. Check your connection and try again.";
export const SAVE_FAILED_TEXT = "Your last change isn't saved: the server couldn't be reached. It is kept on this page only, so don't close it. Try again, or wait: we retry on our own.";
export const VIEWER_TEXT = 'Only owners and managers can change these. Ask one of them to make the change.';
export const LOADING_TEXT = 'Still loading from the server. Try again in a moment.';
export const SIGNED_OUT_TEXT = 'You are signed out in this browser. Sign in again to make changes.';

const RETRY_MS = 15_000;

/** The words for a change the server refused. */
export function refusedText(noun: 'twin' | 'build', err: unknown): string {
  const status = isRefusal(err) ?? 400;
  const code = refusalCode(err);
  if (status === 403 && (!code || code.startsWith('missing_permission'))) return VIEWER_TEXT;
  return `This change wasn't saved: ${refusalWords(noun, status, code)}`;
}

type Entry<T> = ({ op: 'save'; item: T } | { op: 'delete' }) & StudioScope;

/** Thrown in place of a request for a studio that is no longer open. */
const DROPPED = Object.freeze({ dropped: true });

export function createSyncCore<T extends { id: string }, W extends { id: string }>(cfg: SyncConfig<T, W>, deps: SyncDeps): SyncedList<T> {
  const empty = (phase: SyncPhase): SyncView<T> => ({ phase, items: [], loadError: null, saveError: null, unsaved: 0, refused: [], notice: null });
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const retryMs = cfg.retryMs ?? RETRY_MS;

  let view: SyncView<T> = empty('signed-out');
  let scope: StudioScope | null | undefined;   // undefined: not looked at yet
  let gen = 0;
  const listeners = new Set<() => void>();
  // id → the latest change waiting to be sent for it
  const queue = new Map<string, Entry<T>>();
  // id → a change the server refused, and why
  const refused = new Map<string, { entry: Entry<T>; reason: string }>();
  const onServer = new Set<string>();
  let timer: unknown = null;
  let flushing: Promise<boolean> | null = null;
  let waiters: ((ok: boolean) => void)[] = [];

  const counts = () => ({ unsaved: queue.size + refused.size, refused: [...refused.keys()] });

  const emit = (patch: Partial<SyncView<T>>) => {
    view = { ...view, ...patch };
    for (const l of [...listeners]) l();
    if (view.phase === 'ready' || view.phase === 'failed') {
      const w = waiters; waiters = [];
      for (const r of w) r(view.phase === 'ready');
    }
  };

  const url = (id: string) => `${cfg.base}/${encodeURIComponent(id)}`;
  const same = (a: StudioScope | null | undefined, b: StudioScope | null | undefined) =>
    !!a && !!b && a.key === b.key && a.tenant === b.tenant;
  /** Whether the studio `s` is still the one open, both on this page and in the browser. */
  const live = (s: StudioScope) => same(s, deps.scope()) && same(s, scope);

  function stopTimer() {
    if (timer !== null) { clearTimer(timer); timer = null; }
  }

  async function load(g: number, s: StudioScope) {
    const call = <R>(path: string, opts: { method?: string; body?: unknown } = {}) => {
      if (g !== gen || !live(s)) return Promise.reject(DROPPED);
      return deps.request<R>(path, opts, s.tenant);
    };
    try {
      const store = deps.storage();
      const outcome: UploadOutcome = store
        ? await uploadBrowserCopy<T, W>(store, s.key, cfg.toWire,
          (items) => call<UploadResult>(`${cfg.base}/import`, { method: 'POST', body: { [cfg.field]: items } }))
        : { kind: 'nothing' };
      if (g !== gen) return;
      const r = await call<Record<string, unknown>>(cfg.base);
      if (g !== gen) return;
      const rows = Array.isArray(r?.[cfg.field]) ? (r[cfg.field] as unknown[]) : [];
      const items = rows.map((x) => cfg.fromWire(x)).filter((x): x is T => x !== null);
      onServer.clear();
      for (const t of items) onServer.add(t.id);
      let shown = outcome;
      if (store && outcome.kind === 'saved' && outcome.alreadyIds?.length) {
        const saved = new Map<string, unknown>();
        for (const row of rows) {
          const id = (row as { id?: unknown } | null)?.id;
          if (typeof id === 'string') saved.set(id, row);
        }
        shown = { ...outcome, differs: settleAlready<T, W>(store, s.key, cfg.toWire, outcome.alreadyIds, saved) };
      }
      // What the server would not take stays in this browser; show it too, so nothing seems lost.
      let kept: T[] = [];
      if (store && outcome.kind !== 'nothing' && outcome.kept) {
        try {
          const raw = store.getItem(s.key);
          const list = raw ? (JSON.parse(raw) as unknown) : [];
          kept = Array.isArray(list) ? (list as T[]).filter((t) => t && typeof t.id === 'string' && !onServer.has(t.id)) : [];
        } catch { kept = []; }
      }
      emit({ phase: 'ready', items: [...items, ...kept], loadError: null, notice: uploadNotice(cfg.noun, shown) });
    } catch (err) {
      if (g !== gen) return;
      if (err === DROPPED) { ensureScope(); return; }   // switched while loading: load the new one instead
      emit({ phase: 'failed', loadError: LOAD_FAILED_TEXT });
    }
  }

  /** Looks at whose studio is open; after a switch, drops everything of the one before. */
  function ensureScope() {
    const s = deps.scope();
    if (scope !== undefined && (s === scope || same(s, scope) || (!s && !scope))) return;
    scope = s;
    gen++;
    queue.clear();
    refused.clear();
    onServer.clear();
    stopTimer();
    if (!s) { view = empty('signed-out'); emit({}); return; }
    view = empty('loading');
    emit({});
    void load(gen, s);
  }

  function editRefusal(): string | null {
    if (view.phase === 'loading') return LOADING_TEXT;
    if (view.phase === 'failed') return LOAD_FAILED_TEXT;
    if (view.phase === 'signed-out') return SIGNED_OUT_TEXT;
    if (!deps.canEdit()) return VIEWER_TEXT;
    return null;
  }

  function schedule(ms: number) {
    stopTimer();
    timer = setTimer(() => { timer = null; void run(); }, ms);
  }

  async function sendOne(id: string, entry: Entry<T>, keepalive = false) {
    // Every request, the second try included, is for the studio the change was made in.
    const call = (path: string, opts: { method: string; body?: unknown }) => {
      if (!live(entry)) return Promise.reject(DROPPED);
      return deps.request(path, keepalive ? { ...opts, keepalive: true } : opts, entry.tenant);
    };
    if (entry.op === 'delete') {
      try { await call(url(id), { method: 'DELETE' }); } catch (err) { if (isRefusal(err) !== 404) throw err; }
      onServer.delete(id);
      return;
    }
    const w = cfg.toWire(entry.item);
    if (!w) throw Object.assign(new Error('cannot_send'), { status: 400 });
    const body = w as unknown;
    if (cfg.writes === 'upsert') {
      await call(url(w.id), { method: 'PUT', body });
    } else if (onServer.has(id)) {
      try { await call(url(w.id), { method: 'PUT', body }); } catch (err) {
        if (isRefusal(err) !== 404) throw err;
        await call(cfg.base, { method: 'POST', body });
      }
    } else {
      try { await call(cfg.base, { method: 'POST', body }); } catch (err) {
        if (isRefusal(err) !== 409) throw err;
        await call(url(w.id), { method: 'PUT', body });
      }
    }
    onServer.add(id);
  }

  function run(): Promise<boolean> {
    stopTimer();
    ensureScope();   // a switch with nothing listening still drops the old studio's changes
    if (flushing) return flushing.then(() => (queue.size ? run() : refused.size === 0));
    const g = gen;
    flushing = (async () => {
      let unreachable = false;
      let refusal: string | null = null;
      for (const [id, entry] of [...queue]) {
        if (g !== gen) return false;
        try {
          await sendOne(id, entry);
          if (g !== gen) return false;
          if (queue.get(id) === entry) queue.delete(id);
        } catch (err) {
          if (err === DROPPED || g !== gen) { ensureScope(); return false; }
          if (isRefusal(err) !== null) {
            // A clear "no" will not change by trying again on our own: say so, and keep the
            // item marked as not saved.
            refusal = refusedText(cfg.noun, err);
            if (queue.get(id) === entry) { queue.delete(id); refused.set(id, { entry, reason: refusal }); }
          } else { unreachable = true; break; }
        }
      }
      const still = [...refused.values()].pop()?.reason ?? null;
      emit({ ...counts(), saveError: unreachable ? SAVE_FAILED_TEXT : refusal ?? still });
      if (unreachable) schedule(retryMs);
      return queue.size === 0 && refused.size === 0;
    })().finally(() => { flushing = null; });
    return flushing;
  }

  // Leaving with changes not yet sent: send them on the way out, and ask first.
  if (deps.window) {
    deps.window.addEventListener('beforeunload', (e: Event) => {
      if (!queue.size && !refused.size) return;
      e.preventDefault();
      (e as BeforeUnloadEvent).returnValue = '';
    });
    deps.window.addEventListener('pagehide', () => {
      for (const [id, entry] of [...queue]) void sendOne(id, entry, true).catch(() => undefined);
    });
  }

  return {
    subscribe(cb) {
      const onChange = () => { ensureScope(); cb(); };
      listeners.add(cb);
      const off = deps.watch(onChange);
      ensureScope();
      return () => { listeners.delete(cb); off(); };
    },
    snapshot: () => view,
    apply(next) {
      ensureScope();
      const why = editRefusal();
      if (why) { emit({ saveError: why }); return false; }
      const s = scope as StudioScope;
      const prev = new Map(view.items.map((t) => [t.id, t]));
      const ids = new Set<string>();
      for (const t of next) {
        ids.add(t.id);
        if (prev.get(t.id) !== t) { queue.set(t.id, { op: 'save', item: t, key: s.key, tenant: s.tenant }); refused.delete(t.id); }
      }
      for (const id of prev.keys()) {
        if (!ids.has(id)) { queue.set(id, { op: 'delete', key: s.key, tenant: s.tenant }); refused.delete(id); }
      }
      const keepError = view.saveError === SAVE_FAILED_TEXT || (refused.size > 0 && view.saveError);
      emit({ items: next, ...counts(), saveError: keepError ? view.saveError : null });
      schedule(cfg.saveDelayMs);
      return true;
    },
    flush() {
      ensureScope();
      // Try again: what was refused is sent once more too (a plan or a switch may have changed).
      for (const [id, r] of refused) if (!queue.has(id)) queue.set(id, r.entry);
      refused.clear();
      return run();
    },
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
