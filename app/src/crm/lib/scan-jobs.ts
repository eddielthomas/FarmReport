// =============================================================================
// scan-jobs.ts — background HD-twin build jobs.
// -----------------------------------------------------------------------------
// An HD parcel twin takes 5+ minutes to compose on the AlphaGeo backend. The app
// must NOT block while it runs: launching a scan records a job here (kept on the
// server for the person who started it: features/twin-store, studio-sync.ts),
// returns immediately, and a runner (ScanJobsRunner) drives it to
// completion in the background — surviving navigation away from and back to the
// studio, since the gateway job outlives any one page.
//
// On completion the runner pulls the composed twin (GET /farm/gw/twins/:aoi) and
// materializes it into the twins store. The gateway twin schema is unconfirmed
// (spec ask B4), so extraction is deliberately defensive with a fallback to the
// refined boundary the user submitted.
// =============================================================================

import { useCallback, useSyncExternalStore } from 'react';
import { extractPolygonal } from '@crm/components/farm/BoundaryImport';
import {
  aoiFromGeom, runScan, streamJobEvents, fetchTwins,
  type Bbox, type ScanSignal, type CompositeTwin,
} from './gateway-signals';
import {
  CATALOG, makeTwinFromCatalog, upsertTwinExternal, getTwinById,
  type Twin,
} from './twins-store';
import { wireId } from './studio-upload';
import { buildReadings, mergeBuildReadings } from './studio-record';
import { createSyncedList, canEditStudio, type SyncView } from './studio-sync';

export type ScanJobStatus = 'running' | 'complete' | 'error';

export interface ScanJob {
  id: string;                       // local job id
  jobId: string;                    // gateway job id
  aoiId: string | null;             // gateway AOI id (for twins/:aoi)
  propertyId: string | null;
  twinId: string | null;            // twin being (re)built, if launched from one
  label: string;                    // display name (farm / field)
  signals: ScanSignal[];
  boundary: [number, number][] | null; // refined ring — fallback geometry
  status: ScanJobStatus;
  pct: number;                      // 0..100
  stage?: string;
  message?: string;
  startedAt: number;
  updatedAt: number;
  resultTwinId?: string;            // materialized twin id on complete
}

// ---- the store: on the server (features/twin-store), the starter's own ------------
// A build belongs to the person who started it, as it does on the scanning service, so
// only they follow it. studio-sync.ts does the loading, the one-time upload and saving.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JobWire = { id: string; farmId: string | null; data: Record<string, unknown> };

function jobToWire(j: ScanJob): JobWire | null {
  const id = wireId(j?.id);
  if (!id) return null;
  const { id: _id, propertyId, ...rest } = j;
  void _id;
  return {
    id,
    farmId: typeof propertyId === 'string' && UUID_RE.test(propertyId) ? propertyId.toLowerCase() : null,
    // The twins they point at are renamed the same way when uploaded (wireId).
    data: { ...rest, twinId: rest.twinId ? wireId(rest.twinId) : null, resultTwinId: rest.resultTwinId ? wireId(rest.resultTwinId) ?? undefined : undefined },
  };
}

function jobFromWire(row: unknown): ScanJob | null {
  const w = row as Partial<JobWire> | null;
  if (!w || typeof w.id !== 'string' || !w.data || typeof w.data !== 'object') return null;
  const d = w.data as Partial<ScanJob>;
  if (typeof d.jobId !== 'string') return null;
  return {
    aoiId: null, twinId: null, label: 'Satellite build', signals: [], boundary: null, status: 'error', pct: 0,
    startedAt: Date.now(), updatedAt: Date.now(),
    ...d,
    jobId: d.jobId,
    id: w.id,
    propertyId: w.farmId ?? null,
  };
}

const store = createSyncedList<ScanJob, JobWire>({
  kind: 'scanjobs', base: '/farm/twin-scans', field: 'jobs', noun: 'build',
  toWire: jobToWire, fromWire: jobFromWire, writes: 'upsert', saveDelayMs: 1500,
});

const serverSnapshot = (): SyncView<ScanJob> => ({
  phase: 'loading', items: [], loadError: null, loadRefusal: null, saveError: null, unsaved: 0, refused: [], conflicts: [], notice: null,
});
const loadJobs = (): ScanJob[] => store.snapshot().items;
const persist = (jobs: ScanJob[]) => store.apply(jobs);

/** Patch a job by id from anywhere (the runner lives outside the hook). */
export function patchJob(id: string, patch: Partial<ScanJob>) {
  persist(loadJobs().map((j) => (j.id === id ? { ...j, ...patch, updatedAt: Date.now() } : j)));
}

export function getJob(id: string): ScanJob | null {
  return loadJobs().find((j) => j.id === id) ?? null;
}

// ---- materialization: composed twin → studio Twin ---------------------------

function ringFromComposite(c: CompositeTwin): [number, number][] | null {
  const g = c.geometry ?? c.boundary ?? c.aoi?.geometry ?? c.aoi?.boundary;
  const poly = extractPolygonal(g);
  if (!poly) return null;
  const outer = poly.type === 'Polygon' ? poly.coordinates[0] : poly.coordinates[0]?.[0];
  return (outer as [number, number][]) ?? null;
}

function signalCount(c: CompositeTwin): number | null {
  const sigs = Array.isArray(c.signals) ? c.signals : (c.signals as { features?: unknown[] } | undefined)?.features;
  return Array.isArray(sigs) ? sigs.length : null;
}

// Notes an earlier version of the studio wrote on every build (internal names and ids).
const OLD_BUILD_NOTE = /^HD twin composed by AlphaGeo\b/;

/** Build (or refresh) a studio Twin from the backend-composed parcel twin. */
export function materializeParcelTwin(job: ScanJob, composite: CompositeTwin): Twin {
  const field = CATALOG.find((c) => c.kind === 'field') ?? CATALOG[0];
  const base = job.twinId ? getTwinById(job.twinId) : null;
  const id = base?.id ?? wireId(`t_gw_${job.aoiId ?? job.jobId}`) ?? `t_gw_${Date.now()}`;
  const ring = ringFromComposite(composite) ?? job.boundary;
  const seed = base ?? makeTwinFromCatalog(field, job.propertyId);
  const now = Date.now();
  return {
    ...seed,
    id,
    name: base?.name ?? `${job.label} · HD twin`,
    category: 'field',
    kind: base?.kind ?? 'field',
    geom: ring && ring.length >= 3 ? { type: 'polygon', ring } : seed.geom,
    // Readings typed in by hand stay; only what an earlier build added is replaced.
    status: { online: base?.status.online ?? false, readings: mergeBuildReadings(base?.status.readings, buildReadings(composite.indicators, signalCount(composite), now)) },
    // The person's own notes are kept. When it was built is kept apart, in plain words on screen.
    specs: { ...seed.specs, notes: OLD_BUILD_NOTE.test(seed.specs.notes ?? '') ? undefined : seed.specs.notes, builtAt: now },
    createdAt: base?.createdAt ?? now,
    updatedAt: now,
  };
}

// ---- what the customer is told -----------------------------------------------

// --- pure: no imports (tests/unit/join-screens.test.mjs loads this part) ---
/** An error as the API layer throws it (ApiError): a short code and the HTTP status. */
export interface ErrorLike { message?: unknown; status?: unknown }

export const SCAN_NOT_STARTED_TEXT = "The build didn't start. Try again in a few minutes.";
// The server could not tell whether the scan started (it may have), so "try again" would
// invite a second one. The server says "check your scans"; this page keeps no record of a
// build whose start was not confirmed, so it says what the person can do instead.
export const SCAN_UNKNOWN_TEXT = 'We could not confirm the build started. It may still be running, so wait about 10 minutes and reload this page before starting another.';
export const SCAN_FORGOTTEN_TEXT = 'We no longer have a record of this scan. Start a new one if you still need it.';
export const SCAN_NOT_CONNECTED_TEXT = 'Satellite builds are not connected.';
export const SCAN_FAILED_TEXT = "The build didn't finish. Try again in a few minutes.";
export const SCAN_NO_RESULT_TEXT = "The build finished, but we couldn't load what it made. Try building it again later.";
export const SCAN_READY_TEXT = 'Your detailed scan is ready.';
export const SCAN_TIMED_OUT_TEXT = 'No answer after 12 minutes. Try again later.';
/** How long the build button stays off after a start that could not be confirmed. */
export const SCAN_UNKNOWN_HOLD_MS = 10 * 60 * 1000;

/**
 * Whether a failed scan request (POST /farm/gw/scan) may still have started a scan.
 * Only a clear answer says it did not: a refusal (4xx), "not answering" (502, the scanning
 * service was not reached or answered with its own failure) or "not connected" (503).
 * No answer at all (the connection dropped after the request went out), the relay's
 * "could not confirm" (504 scan_status_unknown) or any other server failure (e.g. a bare
 * 504 from a proxy in front of the API) may have started one.
 */
export function scanMayHaveStarted(err: unknown): boolean {
  const e = (err ?? {}) as ErrorLike;
  if (e.message === 'scan_status_unknown') return true;
  const s = typeof e.status === 'number' ? e.status : null;
  if (s === null) return true;
  if (s < 500) return false;
  if (s === 502 && e.message === 'gateway_not_answering') return false;
  if (s === 503) return false;
  return true;
}

/** The error launchScanJob throws when the scan request itself failed. */
export function scanRequestError(err: unknown): Error {
  const e = (err ?? {}) as ErrorLike;
  const out = new Error(scanMayHaveStarted(err) ? 'scan_status_unknown' : 'scan_not_started');
  return Object.assign(out, { status: typeof e.status === 'number' ? e.status : undefined, cause: err });
}

/** Whether a start failure is one that may have started a build (the button then waits). */
export function scanStartUnknown(err: unknown): boolean {
  return ((err ?? {}) as ErrorLike).message === 'scan_status_unknown';
}

/** What to say when starting a build failed. */
export function scanStartFailureText(err: unknown): string {
  return scanStartUnknown(err) ? SCAN_UNKNOWN_TEXT : SCAN_NOT_STARTED_TEXT;
}

/**
 * When following a build's progress failed: the words that end the job, or null to try
 * again. A 404 means the server no longer knows the job (not this person's, or forgotten
 * after a restart): asking again for 12 minutes would never change that.
 */
export function streamFailureFinal(err: unknown): string | null {
  const e = (err ?? {}) as ErrorLike;
  if (String(e.message ?? '').includes('unconfigured')) return SCAN_NOT_CONNECTED_TEXT;
  if (e.status === 404) return SCAN_FORGOTTEN_TEXT;
  return null;
}

// The relay sends a gateway's refusal of a progress stream as a farm.error event
// (api/v1/farm/gateway/rules.mjs refusalFrame). For a 404 it says the service has no record.
const NO_RECORD = /no record of this scan/i;
const NO_RECORD_CODE = /(^|_)(404|not_found|no_such_job|unknown_job|job_not_found)$/i;

/** What one event of the progress stream means for the job. */
export type JobStep =
  | { kind: 'complete' }
  | { kind: 'error'; text: string }
  | { kind: 'progress'; pct?: number; stage?: string };

export function jobEventStep(ev: { event: string; data?: Record<string, unknown> | null }): JobStep {
  const d = ev.data ?? {};
  if (/complete|finished|done/i.test(ev.event)) return { kind: 'complete' };
  if (/error|failed/i.test(ev.event)) {
    // The scanning service's own words can carry internal detail: never shown as they are.
    const forgotten = d.status === 404 || NO_RECORD.test(String(d.message ?? '')) || NO_RECORD_CODE.test(String(d.error ?? ''));
    return { kind: 'error', text: forgotten ? SCAN_FORGOTTEN_TEXT : SCAN_FAILED_TEXT };
  }
  const v = d.pct ?? d.progress ?? d.percent;
  const n = typeof v === 'number' ? v : Number(v);
  const pct = v != null && v !== '' && Number.isFinite(n) ? Math.max(0, Math.min(100, n <= 1 ? n * 100 : n)) : undefined;
  const stage = String(d.stage ?? d.status ?? ev.event.replace(/^farm\./, '')) || undefined;
  return { kind: 'progress', pct, stage };
}
// --- end pure ---

// ---- job lifecycle: launch + drive ------------------------------------------

const POLL_MS = 5000;
const MAX_MS = 12 * 60 * 1000; // generous ceiling well past the ~5-min build

function closeRing(r: [number, number][]): [number, number][] {
  return (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) ? [...r, r[0]] : r;
}
function bboxRing(b: Bbox): [number, number][] {
  const [w, s, e, n] = b;
  return [[w, s], [e, s], [e, n], [w, n], [w, s]];
}

/**
 * Launch the full HD-twin build: register the REFINED polygon as an AOI
 * (/api/aoi/from-geom), then scan it. Awaits only the fast round-trips (from-geom
 * + 202 scan ack), then returns — the runner drives the 5-min build in the
 * background. Returns the job, or null when the gateway is unconfigured.
 */
export async function launchScanJob(args: {
  bbox: Bbox;
  signals: ScanSignal[];
  ring?: [number, number][] | null;
  propertyId: string | null;
  twinId?: string | null;
  label: string;
}): Promise<ScanJob | null> {
  // The build is recorded on the server: without the list loaded (or for a viewer) it
  // could not be, so it is not started at all rather than started and then lost.
  if (!(await store.ready()) || !canEditStudio()) throw Object.assign(new Error('scan_not_started'), { status: 400 });
  // AOI polygon: the operator's refined ring if present, else the property bbox.
  const ring = args.ring && args.ring.length >= 3 ? closeRing(args.ring) : bboxRing(args.bbox);
  const geom: GeoJSON.Polygon = { type: 'Polygon', coordinates: [ring] };
  // 1) Register the exact polygon → aoi_id.
  const aoi = await aoiFromGeom(geom, args.label);
  if (!aoi.configured) return null;
  // 2) Launch the scan over that AOI.
  // A failure here may have started a scan anyway (scanMayHaveStarted).
  let res: Awaited<ReturnType<typeof runScan>>;
  try { res = await runScan(aoi.aoiId, args.signals); }
  catch (err) { throw scanRequestError(err); }
  if (!res.configured) return null;
  const now = Date.now();
  const job: ScanJob = {
    id: wireId(`sj_${now}_${String(res.ack.jobId).slice(0, 10)}`) ?? `sj_${now}`,
    jobId: String(res.ack.jobId),
    aoiId: aoi.aoiId,
    propertyId: args.propertyId,
    twinId: args.twinId ?? null,
    label: args.label,
    signals: args.signals,
    boundary: args.ring ?? ring,
    status: 'running',
    pct: 0,
    stage: res.ack.status ?? 'launched',
    startedAt: now,
    updatedAt: now,
  };
  persist([...loadJobs(), job]);
  // Once the server has it, tell the page: the "Your data" link counts saved builds.
  void store.flush().then((saved) => {
    if (saved && typeof window !== 'undefined') window.dispatchEvent(new Event(BUILD_SAVED));
  });
  return job;
}

/** Sent on window when a newly started build has been saved on the server. */
export const BUILD_SAVED = 'farm:build-saved';

function twinLooksReady(t: CompositeTwin): boolean {
  const sig = Array.isArray(t.signals) ? t.signals : (t.signals as { features?: unknown[] } | undefined)?.features;
  return Boolean(t.geometry || t.aoi?.geometry || (Array.isArray(t.rasters) && t.rasters.length) || (Array.isArray(sig) && sig.length));
}

/** Pull the composed twin and materialize it. Returns true on success. */
async function completeFromTwin(localId: string): Promise<boolean> {
  const job = getJob(localId);
  if (!job?.aoiId) return false;
  const tw = await fetchTwins(job.aoiId);
  if (!tw.configured) return false;
  const twin = materializeParcelTwin(job, tw.twin);
  if (!(await upsertTwinExternal(twin))) return false;
  patchJob(localId, { status: 'complete', pct: 100, resultTwinId: twin.id, message: SCAN_READY_TEXT });
  return true;
}

/**
 * Drive one running job via the SSE progress stream (farm.progress →
 * farm.complete), then materialize the composed twin from twins/{aoi}. Aborts
 * cleanly on navigation (job stays 'running' → resumes on return). Reconnects on
 * stream drop and, on any clean stream-end, checks twins/{aoi} as the source of
 * truth so a build that finished while we were away still lands. `onDone` fires once.
 */
export async function driveJob(localId: string, signal: AbortSignal, onDone: () => void): Promise<void> {
  const job0 = getJob(localId);
  if (!job0 || job0.status !== 'running') { onDone(); return; }
  const deadline = Date.now() + MAX_MS;
  let settled = false;
  const settle = () => { if (!settled) { settled = true; onDone(); } };

  while (!signal.aborted && Date.now() < deadline) {
    let sawComplete = false, sawError = false;
    try {
      await streamJobEvents(job0.jobId, (ev) => {
        const step = jobEventStep(ev);
        if (step.kind === 'complete') sawComplete = true;
        else if (step.kind === 'error') { sawError = true; patchJob(localId, { status: 'error', message: step.text }); }
        else patchJob(localId, { pct: step.pct ?? getJob(localId)?.pct ?? 0, stage: step.stage });
      }, signal);
    } catch (err) {
      if (signal.aborted) return; // navigation — resume on remount
      const final = streamFailureFinal(err);
      if (final) { patchJob(localId, { status: 'error', message: final }); settle(); return; }
      // stream-level error → fall through to a twins check, then reconnect.
    }
    if (sawError) { settle(); return; }
    if (sawComplete) {
      try { if (!(await completeFromTwin(localId))) patchJob(localId, { status: 'complete', pct: 100, message: SCAN_NO_RESULT_TEXT }); }
      catch { patchJob(localId, { status: 'complete', pct: 100, message: SCAN_NO_RESULT_TEXT }); }
      settle(); return;
    }
    // Stream ended without a verdict — the build may have finished while away.
    try {
      const job = getJob(localId);
      if (job?.aoiId) {
        const tw = await fetchTwins(job.aoiId);
        if (tw.configured && twinLooksReady(tw.twin)) { await completeFromTwin(localId); settle(); return; }
      }
    } catch { /* keep retrying */ }
    await sleep(POLL_MS, signal); // brief backoff before reconnecting the stream
  }
  if (!signal.aborted) patchJob(localId, { status: 'error', message: SCAN_TIMED_OUT_TEXT });
  settle();
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

// ---- hook -------------------------------------------------------------------

export function useScanJobs() {
  const view = useSyncExternalStore(store.subscribe, store.snapshot, serverSnapshot);
  const remove = useCallback((id: string) => { persist(loadJobs().filter((j) => j.id !== id)); }, []);
  const clearFinished = useCallback(() => { persist(loadJobs().filter((j) => j.status === 'running')); }, []);
  return { jobs: view.items, remove, clearFinished, phase: view.phase, saveError: view.saveError, notice: view.notice, retry: store.flush, dismissNotice: store.dismissNotice };
}
