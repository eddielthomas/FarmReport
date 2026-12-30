// =============================================================================
// ops/lifecycle.mjs: one registry of everything that must stop when the API stops.
// -----------------------------------------------------------------------------
// Background loops start with repeat(name, fn, everyMs): a timer that never keeps the
// process alive, never runs a tick while the last is still going, and stops with the
// rest. Anything else that must be tidied away (scans this process is running, reader
// programs, socket.io) registers onStop(name, fn).
//
// shutdown() is what SIGTERM does (api/server.mjs):
//   1. stop taking connections; /readyz says 503 from now on (isStopping)
//   2. run every stop: timers are cleared, ticks under way are awaited, scans this
//      process was running are marked interrupted and their credits given back
//   3. let requests under way finish, until the grace period is over
//   4. close what is left (the database pools), then the caller exits
// =============================================================================

// Docker gives a container 10 seconds between SIGTERM and SIGKILL unless told otherwise;
// this leaves two of them for closing the pools and exiting.
export const GRACE_MS = 8_000;
const CLOSE_MS = 2_000;

const stops = new Map();
let stopping = false;

export const isStopping = () => stopping;

// fn may return a promise; shutdown waits for it, up to the grace period. A second
// registration under the same name replaces the first.
export function onStop(name, fn) { stops.set(name, fn); }

// Runs fn every everyMs, first after firstInMs (null: only after the first interval).
// → { run, stop }: run starts a tick now (skipped while one is under way); stop ends
// the loop alone, after the tick under way.
export function repeat(name, fn, everyMs, { firstInMs = 0 } = {}) {
  let current = null;
  const run = () => {
    if (stopping || current) return current;
    current = Promise.resolve().then(fn)
      .catch((e) => console.warn(`[${name}] tick failed`, e?.message ?? e))
      .finally(() => { current = null; });
    return current;
  };
  const first = firstInMs === null ? null : setTimeout(run, firstInMs);
  first?.unref?.();
  const every = setInterval(run, everyMs);
  every.unref?.();
  const stop = async () => { clearTimeout(first); clearInterval(every); await current; };
  onStop(name, stop);
  return { run, stop };
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); });

// server: the http.Server, or null. closers: run last, in order (pool.end …).
// → { timedOut, waiting: [names of stops that had not finished] }
let running = null;
export function shutdown({ server = null, closers = [], graceMs = GRACE_MS } = {}) {
  running ??= (async () => {
    stopping = true;
    const closed = server?.listening ? new Promise((r) => { server.once('close', r); }) : Promise.resolve();
    server?.close();
    // Kept-alive connections with no request on them would hold the server open.
    const idle = server ? setInterval(() => server.closeIdleConnections?.(), 200) : null;
    server?.closeIdleConnections?.();

    const waiting = new Set(stops.keys());
    const stopped = Promise.all([...stops].map(async ([name, fn]) => {
      try { await fn(); } catch (e) { console.error(`[shutdown] ${name} did not stop cleanly:`, e?.message ?? e); }
      waiting.delete(name);
    }));
    const timedOut = await Promise.race([Promise.all([closed, stopped]).then(() => false), sleep(graceMs).then(() => true)]);
    clearInterval(idle);
    if (timedOut) {
      console.warn(`[shutdown] grace period over; still waiting for: ${[...waiting].join(', ') || 'requests'}`);
      server?.closeAllConnections?.();
    }
    for (const close of closers) {
      await Promise.race([Promise.resolve().then(close).catch((e) => console.warn('[shutdown] close failed:', e?.message ?? e)), sleep(CLOSE_MS)]);
    }
    return { timedOut, waiting: [...waiting] };
  })();
  return running;
}
