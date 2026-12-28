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
//
// Two people changing one twin (`versioned`): each change names the version of the item
// this page last had from the server. If someone else changed (or deleted) it since, the
// server keeps theirs and answers with it. The change stays on this page, marked, and is
// not sent again on its own: the person chooses to see their version, or to keep their own
// (`resolve`). A change the server already has (sent twice) is simply taken.
//
// Signed out in another tab: changes not yet saved are held on this page, for the same
// person and customer only. They are sent when that same person is signed in again (the
// list is read again first), and only to the customer they were made in. If this tab sees
// another person or customer it drops them; a change made in another tab is not seen here,
// so they simply wait in memory (docs/features/twin-store.md).
//
// One request per item at a time: the last try on the way out (pagehide) skips an item
// already on its way, and a flush skips one the way out already sent. Only small changes
// go on the way out at all: browsers refuse keepalive requests over about 64 KB in all,
// without a word, so larger ones rely on the question before leaving the page.
// =============================================================================

import {
  uploadBrowserCopy, uploadNotice, settleAlready, isRefusal, refusalCode, refusalWords,
  type UploadResult, type UploadOutcome,
} from './studio-upload.ts';
import { countLegacy } from './studio-storage.ts';
import type { KeyValueStore } from './studio-storage';

export type SyncPhase = 'signed-out' | 'loading' | 'ready' | 'failed';

/** An item someone else changed (or deleted) after this page had it, while it was changed here too. */
export interface SyncConflict<T> {
  id: string;
  /** The item as the server has it now; null when someone else deleted it. */
  theirs: T | null;
}

export interface SyncView<T> {
  phase: SyncPhase;
  items: T[];
  /** Why the list did not load (phase 'failed'). */
  loadError: string | null;
  /** The server's reason when it refused the list itself ('feature_not_in_plan'…), or null. */
  loadRefusal: string | null;
  /** Why the last change was not saved, or was not made. */
  saveError: string | null;
  /** Changes made on this page that the server does not have (waiting, refused, in conflict, or held while signed out). */
  unsaved: number;
  /** Ids of items whose last change the server refused: shown as not saved. */
  refused: string[];
  /** Items changed here and elsewhere at once: the person chooses which to keep. */
  conflicts: SyncConflict<T>[];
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
  /** Load again, only after the list failed to load (changes are never thrown away by it). */
  reload(): void;
  /** Resolves once the list has loaded (true) or failed to (false). */
  ready(): Promise<boolean>;
  /** A conflict: 'theirs' shows the saved version and drops the change here; 'mine' saves this page's over it. */
  resolve(id: string, choice: 'theirs' | 'mine'): void;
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
  /** Each change names the version it was made on; one changed elsewhere since is not overwritten (twins). */
  versioned?: boolean;
  /** An old browser key whose items record no customer: left in place, never uploaded (countLegacy). */
  legacyKey?: string;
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
export const CHANGED_ELSEWHERE_TEXT = 'Someone else changed a twin since you opened it, so your change is not saved yet. It is kept on this page: choose below whether to load their version or keep yours.';

/** The question shown for one twin changed (or removed) elsewhere, and its two buttons. */
export function conflictText(name: string | null | undefined, theirsThere: boolean): { text: string; theirs: string; mine: string } {
  const n = name?.trim() ? `"${name.trim()}"` : 'This twin';
  return theirsThere
    ? {
        text: `Someone else changed ${n} since you opened it, so your change is not saved yet. Load their version to drop yours, or keep yours to save it over theirs.`,
        theirs: 'Load their version', mine: 'Keep mine',
      }
    : {
        text: `${n} is no longer there: someone else deleted it, or moved it where you can't see it, since you opened it. Your change is not saved yet. Remove it here too, or keep yours to add it again.`,
        theirs: 'Remove it here', mine: 'Keep mine',
      };
}

/** What may go on the way out with keepalive, in all (browsers allow about 64 KB). */
export const KEEPALIVE_BUDGET = 60_000;
// Browsers cap every keepalive body in flight together, not per list, so the twins and the
// builds lists share one budget for each way out: the first list to hear a pagehide event
// starts it, and the next list hearing the same event uses what is left.
const wayOut: { event: unknown; room: number } = { event: null, room: KEEPALIVE_BUDGET };
const RETRY_MS = 15_000;

/** The words for a change the server refused. */
export function refusedText(noun: 'twin' | 'build', err: unknown): string {
  const status = isRefusal(err) ?? 400;
  const code = refusalCode(err);
  if (status === 403 && (!code || code.startsWith('missing_permission'))) return VIEWER_TEXT;
  return `This change wasn't saved: ${refusalWords(noun, status, code)}`;
}

/** When the server refused the list because the plan does not have it (or not yet): the words, else null. */
export function blockedText(noun: 'twin' | 'build', code: string | null): string | null {
  const things = noun === 'twin' ? 'Twins (buildings, equipment and notes on the farm map)' : 'Satellite builds';
  if (code === 'feature_not_in_plan') return `${things} aren't part of your plan, so none are kept or shown here.`;
  if (code === 'feature_not_available') return `${things} aren't available for your account yet, so none are kept or shown here.`;
  return null;
}

/** Said when an old browser key that records no customer is found (it is left in place). */
export function legacyNotice(noun: 'twin' | 'build', n: number): string | null {
  if (!n) return null;
  const one = n === 1;
  return `${n} ${noun}${one ? '' : 's'} kept in this browser by an older version of the studio ${one ? 'was' : 'were'} not saved: that version did not record which customer ${one ? 'it was' : 'they were'} made for. ${one ? 'It stays' : 'They stay'} in this browser until you sign out.`;
}

/** Said while signed out with changes held on this page. */
export function heldText(n: number): string | null {
  if (!n) return null;
  const one = n === 1;
  return `${n} change${one ? '' : 's'} made on this page ${one ? 'is' : 'are'} not saved yet. Sign in again as the same person in another tab and ${one ? 'it is' : 'they are'} sent from here. If you close this page first, ${one ? 'it is' : 'they are'} lost.`;
}

type Entry<T> = ({ op: 'save'; item: T } | { op: 'delete' }) & StudioScope;
interface Conflict<T> { entry: Entry<T>; theirs: T | null; version: string | null }
/** What was not saved when the person was signed out, for that same person and customer only. */
interface Held<T> {
  scope: StudioScope;
  queue: Map<string, Entry<T>>;
  refused: Map<string, { entry: Entry<T>; reason: string }>;
  conflicts: Map<string, Conflict<T>>;
  /** The version each was made on (absent: not on the server then). */
  versions: Map<string, string | null>;
}

/** Thrown in place of a request for a studio that is no longer open. */
const DROPPED = Object.freeze({ dropped: true });
/** Thrown when an item this page had from the server is no longer there (deleted elsewhere). */
const GONE = Object.freeze({ gone: true });

/** The version of a row as the server sent it (updatedAt), or null. */
const versionOf = (row: unknown): string | null => {
  const v = (row as { updatedAt?: unknown } | null)?.updatedAt;
  return typeof v === 'string' ? v : null;
};

export function createSyncCore<T extends { id: string }, W extends { id: string }>(cfg: SyncConfig<T, W>, deps: SyncDeps): SyncedList<T> {
  const empty = (phase: SyncPhase): SyncView<T> => ({
    phase, items: [], loadError: null, loadRefusal: null, saveError: null, unsaved: 0, refused: [], conflicts: [], notice: null,
  });
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const retryMs = cfg.retryMs ?? RETRY_MS;
  const versioned = !!cfg.versioned;

  let view: SyncView<T> = empty('signed-out');
  let scope: StudioScope | null | undefined;   // undefined: not looked at yet
  let gen = 0;
  const listeners = new Set<() => void>();
  // id → the latest change waiting to be sent for it
  const queue = new Map<string, Entry<T>>();
  // id → a change the server refused, and why
  const refused = new Map<string, { entry: Entry<T>; reason: string }>();
  // id → a change made here while someone else changed it there: waits for the person
  const conflicts = new Map<string, Conflict<T>>();
  // id → the version of it this page last had from the server (absent: not on the server)
  const onServer = new Map<string, string | null>();
  // id → the change on its way now: never a second request for one item at once
  const inFlight = new Map<string, Entry<T>>();
  let held: Held<T> | null = null;
  let timer: unknown = null;
  let flushing: Promise<boolean> | null = null;
  let waiters: ((ok: boolean) => void)[] = [];

  const heldCount = () => (held ? held.queue.size + held.refused.size + held.conflicts.size : 0);
  const counts = () => (scope
    ? {
      unsaved: queue.size + refused.size + conflicts.size,
      refused: [...refused.keys()],
      conflicts: [...conflicts].map(([id, c]) => ({ id, theirs: c.theirs })),
    }
    : { unsaved: heldCount(), refused: [], conflicts: [] });
  const allSaved = () => view.phase === 'ready' && queue.size === 0 && refused.size === 0 && conflicts.size === 0;
  /** What is still not saved, in words, once nothing new went wrong. */
  const standing = () => (conflicts.size ? CHANGED_ELSEWHERE_TEXT : [...refused.values()].pop()?.reason ?? null);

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

  /** `list` with item `id` replaced by `item` (added when missing), or taken out (null). */
  function withItem(list: T[], id: string, item: T | null): T[] {
    if (!item) return list.filter((t) => t.id !== id);
    return list.some((t) => t.id === id) ? list.map((t) => (t.id === id ? item : t)) : [...list, item];
  }
  const withEntry = (list: T[], id: string, e: Entry<T>) => withItem(list, id, e.op === 'save' ? e.item : null);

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
      onServer.clear();
      const items: T[] = [];
      for (const row of rows) {
        const t = cfg.fromWire(row);
        if (t) { items.push(t); onServer.set(t.id, versionOf(row)); }
      }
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
      // An old key that records no customer is left as it is and never uploaded to this one.
      const dropped = store && cfg.legacyKey ? countLegacy(store, cfg.legacyKey) : 0;
      let list = [...items, ...kept];
      // Signed out in another tab, and back as the same person for the same customer: what
      // was not saved is put back on the page, each on the version it was made on.
      if (held && same(held.scope, s)) {
        const back = held;
        held = null;
        for (const [id, e] of back.queue) { queue.set(id, e); list = withEntry(list, id, e); }
        for (const [id, x] of back.refused) { refused.set(id, x); list = withEntry(list, id, x.entry); }
        for (const [id, c] of back.conflicts) { conflicts.set(id, c); list = withEntry(list, id, c.entry); }
        for (const id of [...back.queue.keys(), ...back.refused.keys(), ...back.conflicts.keys()]) {
          if (back.versions.has(id)) onServer.set(id, back.versions.get(id) ?? null); else onServer.delete(id);
        }
      }
      const notice = [legacyNotice(cfg.noun, dropped), uploadNotice(cfg.noun, shown)].filter(Boolean).join(' ') || null;
      emit({ phase: 'ready', items: list, loadError: null, loadRefusal: null, notice, ...counts(), saveError: standing() });
      if (queue.size) schedule(cfg.saveDelayMs);
    } catch (err) {
      if (g !== gen) return;
      if (err === DROPPED) { ensureScope(); return; }   // switched while loading: load the new one instead
      const code = isRefusal(err) !== null ? refusalCode(err) : null;
      emit({ phase: 'failed', loadError: blockedText(cfg.noun, code) ?? LOAD_FAILED_TEXT, loadRefusal: code });
    }
  }

  /** Looks at whose studio is open; after a switch, drops everything of the one before. */
  function ensureScope() {
    const s = deps.scope();
    if (scope !== undefined && (s === scope || same(s, scope) || (!s && !scope))) return;
    if (!s && scope && (queue.size || refused.size || conflicts.size)) {
      // Signed out: held on this page for this same person and customer, nobody else.
      const versions = new Map<string, string | null>();
      for (const id of [...queue.keys(), ...refused.keys(), ...conflicts.keys()]) {
        if (onServer.has(id)) versions.set(id, onServer.get(id) ?? null);
      }
      held = { scope, queue: new Map(queue), refused: new Map(refused), conflicts: new Map(conflicts), versions };
    } else if (s && held && !same(s, held.scope)) {
      held = null;   // another person, or another customer: never theirs to send
    }
    scope = s;
    gen++;
    queue.clear();
    refused.clear();
    conflicts.clear();
    onServer.clear();
    inFlight.clear();
    stopTimer();
    if (!s) { view = { ...empty('signed-out'), ...counts() }; emit({}); return; }
    view = empty('loading');
    emit({});
    void load(gen, s);
  }

  function editRefusal(): string | null {
    if (view.phase === 'loading') return LOADING_TEXT;
    if (view.phase === 'failed') return view.loadError ?? LOAD_FAILED_TEXT;
    if (view.phase === 'signed-out') return SIGNED_OUT_TEXT;
    if (!deps.canEdit()) return VIEWER_TEXT;
    return null;
  }

  function schedule(ms: number) {
    stopTimer();
    timer = setTimer(() => { timer = null; void run(); }, ms);
  }

  /** What one change sends: the item, and (versioned) the version it was made on. */
  function bodyOf(w: W, version: string | null): unknown {
    return versioned ? { ...w, updatedAt: version } : w;
  }

  async function sendOne(id: string, entry: Entry<T>, keepalive = false) {
    // Every request, the second try included, is for the studio the change was made in.
    const call = (path: string, opts: { method: string; body?: unknown }) => {
      if (!live(entry)) return Promise.reject(DROPPED);
      return deps.request(path, keepalive ? { ...opts, keepalive: true } : opts, entry.tenant);
    };
    if (entry.op === 'delete') {
      const v = onServer.get(id);
      const seen = versioned && typeof v === 'string' ? `?updatedAt=${encodeURIComponent(v)}` : '';
      try { await call(url(id) + seen, { method: 'DELETE' }); } catch (err) { if (isRefusal(err) !== 404) throw err; }
      onServer.delete(id);
      return;
    }
    const w = cfg.toWire(entry.item);
    if (!w) throw Object.assign(new Error('cannot_send'), { status: 400 });
    let r: unknown;
    if (cfg.writes === 'upsert') {
      r = await call(url(w.id), { method: 'PUT', body: w });
    } else if (onServer.has(id)) {
      try { r = await call(url(w.id), { method: 'PUT', body: bodyOf(w, onServer.get(id) ?? null) }); } catch (err) {
        if (isRefusal(err) !== 404) throw err;
        // The twin is gone (deleted elsewhere, or moved where this person cannot see it): the
        // person chooses. A farm that is gone is a plain refusal.
        if (versioned) throw refusalCode(err) === 'farm_not_found' ? err : GONE;
        r = await call(cfg.base, { method: 'POST', body: w });
      }
    } else {
      try { r = await call(cfg.base, { method: 'POST', body: w }); } catch (err) {
        if (isRefusal(err) !== 409) throw err;
        // Already there: sent before, or made elsewhere with this id. Versioned, it is saved
        // only if it is the same; otherwise the server answers with theirs (a conflict).
        r = await call(url(w.id), { method: 'PUT', body: bodyOf(w, null) });
      }
    }
    onServer.set(id, versionOf(r));
  }

  /** A refusal that is a conflict (changed or deleted elsewhere): theirs, else null. */
  function conflictOf(err: unknown): { theirs: T | null; version: string | null } | null {
    if (err === GONE) return { theirs: null, version: null };
    if (!versioned || isRefusal(err) !== 409 || refusalCode(err) !== 'changed_elsewhere') return null;
    const now = (err as { body?: { current?: unknown } } | null)?.body?.current;
    const theirs = now ? cfg.fromWire(now) : null;
    return theirs ? { theirs, version: versionOf(now) } : null;
  }

  function run(): Promise<boolean> {
    stopTimer();
    ensureScope();   // a switch with nothing listening still drops the old studio's changes
    if (flushing) return flushing.then(() => (queue.size ? run() : allSaved()));
    const g = gen;
    flushing = (async () => {
      let unreachable = false;
      let refusal: string | null = null;
      let waiting = false;
      for (const [id, entry] of [...queue]) {
        if (g !== gen) return false;
        if (queue.get(id) !== entry) continue;               // changed again, or sent on the way out, meanwhile
        if (inFlight.has(id)) { waiting = true; continue; }  // already on its way: never two at once
        inFlight.set(id, entry);
        try {
          await sendOne(id, entry);
          if (g !== gen) return false;
          if (queue.get(id) === entry) queue.delete(id);
        } catch (err) {
          if (err === DROPPED || g !== gen) { ensureScope(); return false; }
          const cf = conflictOf(err);
          if (cf) {
            // Theirs is kept on the server; this page's change waits for the person to choose.
            // (A newer change made meanwhile goes next, on the same version, and meets the same.)
            if (queue.get(id) === entry) { queue.delete(id); conflicts.set(id, { entry, ...cf }); refusal = CHANGED_ELSEWHERE_TEXT; }
          } else if (isRefusal(err) !== null) {
            // A clear "no" will not change by trying again on our own: say so, and keep the
            // item marked as not saved.
            refusal = refusedText(cfg.noun, err);
            if (queue.get(id) === entry) { queue.delete(id); refused.set(id, { entry, reason: refusal }); }
          } else { unreachable = true; break; }
        } finally {
          if (inFlight.get(id) === entry) inFlight.delete(id);
        }
      }
      emit({ ...counts(), saveError: unreachable ? SAVE_FAILED_TEXT : refusal ?? standing() });
      if (unreachable) schedule(retryMs);
      else if (waiting) schedule(cfg.saveDelayMs);
      return allSaved();
    })().finally(() => { flushing = null; });
    return flushing;
  }

  const encoder = new TextEncoder();
  /** About how much one change would send on the way out. */
  function wayOutBytes(id: string, entry: Entry<T>): number {
    if (entry.op === 'delete') return 200;
    let w: W | null = null;
    try { w = cfg.toWire(entry.item); } catch { w = null; }
    if (!w) return 0;   // nothing would be sent: sendOne refuses it at once
    return encoder.encode(JSON.stringify(bodyOf(w, onServer.get(id) ?? null))).length + 200;
  }

  // Leaving with changes not yet sent: send the small ones on the way out, and ask first.
  if (deps.window) {
    deps.window.addEventListener('beforeunload', (e: Event) => {
      if (!queue.size && !refused.size && !conflicts.size && !heldCount()) return;
      e.preventDefault();
      (e as BeforeUnloadEvent).returnValue = '';
    });
    deps.window.addEventListener('pagehide', (e: Event) => {
      if (wayOut.event !== e) { wayOut.event = e; wayOut.room = KEEPALIVE_BUDGET; }
      for (const [id, entry] of [...queue]) {
        if (inFlight.has(id)) continue;      // already on its way (a flush is running): not sent twice
        const size = wayOutBytes(id, entry);
        if (size > wayOut.room) continue;    // too large for the way out: the question before leaving covers it
        wayOut.room -= size;
        inFlight.set(id, entry);
        const g = gen;
        void sendOne(id, entry, true)
          .then(() => { if (g === gen && queue.get(id) === entry) { queue.delete(id); emit(counts()); } })
          .catch(() => undefined)
          .finally(() => { if (inFlight.get(id) === entry) inFlight.delete(id); });
      }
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
      const change = (id: string, e: Entry<T>) => {
        const cf = conflicts.get(id);
        // Changed elsewhere too: kept here with the conflict until the person chooses.
        if (cf) { conflicts.set(id, { ...cf, entry: e }); return; }
        queue.set(id, e);
        refused.delete(id);
      };
      for (const t of next) {
        ids.add(t.id);
        if (prev.get(t.id) !== t) change(t.id, { op: 'save', item: t, key: s.key, tenant: s.tenant });
      }
      for (const id of prev.keys()) {
        if (!ids.has(id)) change(id, { op: 'delete', key: s.key, tenant: s.tenant });
      }
      const keepError = view.saveError === SAVE_FAILED_TEXT || ((refused.size > 0 || conflicts.size > 0) && view.saveError);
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
    reload() {
      // Only after a failed load: while the list is loaded, waiting and refused changes stay.
      if (view.phase !== 'failed') return;
      scope = undefined;
      ensureScope();
    },
    ready() {
      ensureScope();
      if (view.phase === 'ready') return Promise.resolve(true);
      if (view.phase === 'failed' || view.phase === 'signed-out') return Promise.resolve(false);
      return new Promise((r) => waiters.push(r));
    },
    resolve(id, choice) {
      ensureScope();
      const cf = conflicts.get(id);
      if (!cf || view.phase !== 'ready') return;
      conflicts.delete(id);
      // From now on this page is on their version (or knows it is gone).
      if (cf.theirs) onServer.set(id, cf.version); else onServer.delete(id);
      if (choice === 'theirs') {
        queue.delete(id);
        refused.delete(id);
        emit({ items: withItem(view.items, id, cf.theirs), ...counts(), saveError: standing() });
        return;
      }
      // Mine: sent again over the version saved now (theirs is replaced; if deleted, it is added again).
      queue.set(id, cf.entry);
      emit({ ...counts(), saveError: standing() });
      void run();
    },
    dismissNotice() { emit({ notice: null }); },
  };
}
