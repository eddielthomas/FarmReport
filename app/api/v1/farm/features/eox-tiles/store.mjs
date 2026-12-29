// =============================================================================
// eox-tiles/store.mjs: tiles on disk, with a size cap.
// -----------------------------------------------------------------------------
// One file per tile at <dir>/<z>/<x>/<y>.jpg. A tile is written to a temporary name
// and renamed, so a half-written file is never served. The total size is counted once
// (a walk of the folder the first time the store is used) and then kept up to date;
// when it passes the cap, the oldest stored tiles are deleted until it is back under
// 90% of the cap (rules.evictionPlan). Only one eviction runs at a time.
// Keys come only from rules.tileKey(parseTile(...)): numbers and slashes, so a path
// can never leave the folder.
// =============================================================================

import { mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { EVICT_TO, evictionPlan } from './rules.mjs';

const KEY_RE = /^[0-9]{1,2}\/[0-9]{1,5}\/[0-9]{1,5}\.jpg$/;

export function createStore({ dir, maxBytes, log = console }) {
  let total = 0;
  let counted = null;    // the first walk, once
  let evicting = null;
  let tmpSeq = 0;
  let addedDuringEviction = 0;

  const pathOf = (key) => {
    if (!KEY_RE.test(key)) throw new Error('bad tile key');
    return join(dir, ...key.split('/'));
  };

  async function* walk(d, rel = '', cleanParts = false) {
    let entries;
    try { entries = await readdir(d, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) yield* walk(join(d, e.name), r, cleanParts);
      else if (e.isFile() && KEY_RE.test(r)) {
        try { const s = await stat(join(d, e.name)); yield { key: r, size: s.size, mtimeMs: s.mtimeMs }; } catch { /* gone meanwhile */ }
      } else if (cleanParts && e.isFile() && e.name.includes('.part-')) {
        await unlink(join(d, e.name)).catch(() => {});   // left by a crash mid-write (first count only)
      }
    }
  }

  function count() {
    counted ??= (async () => {
      let n = 0;
      for await (const f of walk(dir, '', true)) n += f.size;
      total += n;
    })().catch((e) => { log.warn?.('[eox-tiles] could not count the cache:', e?.message ?? e); counted = null; });
    return counted;
  }

  async function evict() {
    if (evicting) return evicting;
    evicting = (async () => {
      addedDuringEviction = 0;
      const files = [];
      for await (const f of walk(dir)) files.push(f);
      const plan = evictionPlan(files, Math.floor(maxBytes * EVICT_TO));
      for (const key of plan.remove) await unlink(pathOf(key)).catch(() => {});
      total = plan.left + addedDuringEviction;   // tiles stored while the walk ran
      return plan;
    })().finally(() => { evicting = null; });
    return evicting;
  }

  return {
    dir,
    /** → Buffer, or null when the tile is not stored. */
    async get(key) {
      try { return await readFile(pathOf(key)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    /** Store a tile; evicts in the background when over the cap. */
    async put(key, buf) {
      await count();
      const p = pathOf(key);
      await mkdir(join(p, '..'), { recursive: true });
      const tmp = `${p}.part-${process.pid}-${++tmpSeq}`;
      let before = 0;
      try { before = (await stat(p)).size; } catch { /* new */ }
      await writeFile(tmp, buf);
      await rename(tmp, p).catch(async (e) => { await rm(tmp, { force: true }); throw e; });
      total += buf.length - before;
      if (evicting) addedDuringEviction += buf.length - before;
      if (total > maxBytes) evict().catch((e) => log.warn?.('[eox-tiles] eviction failed:', e?.message ?? e));
    },
    evict,
    count,
    /** Bytes stored, as far as counted. */
    get total() { return total; },
    get evicting() { return evicting; },
  };
}
