// Spaces Find my farm's address lookups from this browser and answers a repeated lookup
// from a cache instead of sending it again (docs/core/data-credits.md). The lookups go to our
// own API (/farm/geo/*, api/v1/farm/geocoder.mjs), which keeps the real limits: per account,
// and one a second app-wide when development uses the public Nominatim server. Lookups run
// only on a click or a dropped pin, never as the user types. Pure: no fetch here.

export interface PoliteOptions<T> {
  /** Smallest gap between two requests, in ms. The policy's ceiling is one a second. */
  minGapMs?: number;
  /** How many answers to keep. The oldest goes first. */
  max?: number;
  /** Whether an answer may be kept (failed lookups are not, so a retry is sent). */
  keep?: (value: T) => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Wraps `get` so calls are spaced out and repeated URLs come from the cache. */
export function politeFetcher<T>(get: (url: string) => Promise<T>, opts: PoliteOptions<T> = {}): (url: string) => Promise<T> {
  const minGap = opts.minGapMs ?? 1000;
  const max = opts.max ?? 50;
  const keep = opts.keep ?? (() => true);
  const now = opts.now ?? (() => Date.now());
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const cache = new Map<string, Promise<T>>();
  let queue: Promise<unknown> = Promise.resolve();
  let last = -Infinity;

  return (url: string) => {
    const hit = cache.get(url);
    if (hit) return hit;
    const run = queue.then(async () => {
      const wait = last + minGap - now();
      if (wait > 0) await sleep(wait);
      last = now();
      return get(url);
    });
    queue = run.catch(() => undefined);
    const answer = run.then((v) => { if (!keep(v)) cache.delete(url); return v; }, (e) => { cache.delete(url); throw e; });
    cache.set(url, answer);
    while (cache.size > max) cache.delete(cache.keys().next().value as string);
    return answer;
  };
}
