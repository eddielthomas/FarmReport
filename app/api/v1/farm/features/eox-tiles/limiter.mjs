// =============================================================================
// eox-tiles/limiter.mjs: how gently we ask EOX, and asking once per tile.
// -----------------------------------------------------------------------------
// One gate for the whole process (every customer shares it), because EOX sees one
// server, not our customers:
//   - at most `concurrency` requests at once and `perSecond` started in any second;
//   - after a 429 or a failure, nothing at all until the backoff has passed
//     (rules.backoffMs), and callers are told how long instead of being queued;
//   - a queue of at most `maxQueue`, each waiting at most `maxWaitMs`, so a burst
//     becomes "try again" answers, never a spike at EOX.
// singleFlight: while one request for a tile is out, everyone else asking for the
// same tile waits for that one answer.
// `now` and `sleep` are injectable so unit tests run without real time.
// =============================================================================

import { backoffMs } from './rules.mjs';

export class Busy extends Error {
  constructor(reason, retryAfterMs) { super(reason); this.reason = reason; this.retryAfterMs = retryAfterMs; }
}

export function createGate({ concurrency = 2, perSecond = 4, maxQueue = 200, maxWaitMs = 15_000, now = Date.now, setTimer = setTimeout } = {}) {
  const queue = [];           // [{ go, fail, at }]
  let running = 0;
  const started = [];         // start times within the last second
  let pausedUntil = 0;
  let failures = 0;
  let timer = null;

  const pausedFor = () => Math.max(0, pausedUntil - now());

  function pump() {
    timer = null;
    const t = now();
    while (started.length && t - started[0] >= 1000) started.shift();
    // Old waiters give up first.
    while (queue.length && t - queue[0].at > maxWaitMs) queue.shift().fail(new Busy('upstream_queue_timeout', 1000));
    if (pausedFor() > 0) {
      const wait = pausedFor();
      for (const w of queue.splice(0)) w.fail(new Busy('upstream_backoff', wait));
      return;
    }
    while (queue.length && running < concurrency && started.length < perSecond) {
      const w = queue.shift();
      running++; started.push(t);
      w.go();
    }
    if (queue.length && !timer) {
      const next = started.length >= perSecond ? 1000 - (t - started[0]) : 25;
      timer = setTimer(pump, Math.max(1, next));
      timer?.unref?.();
    }
  }

  /** Run fn() when the gate allows. Throws Busy when backed off, full, or waited too long. */
  function run(fn) {
    if (pausedFor() > 0) return Promise.reject(new Busy('upstream_backoff', pausedFor()));
    if (queue.length >= maxQueue) return Promise.reject(new Busy('upstream_queue_full', 1000));
    return new Promise((resolve, reject) => {
      queue.push({
        at: now(),
        fail: reject,
        go: () => {
          Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; pump(); });
        },
      });
      pump();
    });
  }

  /** EOX refused (429) or failed: stop everyone for a while. */
  function backOff(retryAfter = null) {
    failures++;
    const ms = backoffMs(failures, retryAfter, { now: now() });
    pausedUntil = Math.max(pausedUntil, now() + ms);
    pump();
    return ms;
  }
  /** EOX answered well: the next refusal starts the doubling again. */
  function succeeded() { failures = 0; }

  return { run, backOff, succeeded, pausedFor, get running() { return running; }, get queued() { return queue.length; }, get failures() { return failures; } };
}

/** key → the promise already out for it, or a new one from fn(). */
export function singleFlight() {
  const out = new Map();
  return {
    do(key, fn) {
      if (out.has(key)) return out.get(key);
      const p = Promise.resolve().then(fn).finally(() => out.delete(key));
      out.set(key, p);
      return p;
    },
    get size() { return out.size; },
  };
}
