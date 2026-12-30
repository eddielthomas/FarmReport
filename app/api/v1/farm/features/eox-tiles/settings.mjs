// =============================================================================
// eox-tiles/settings.mjs: the cache's settings (listed in lib/settings-catalogue.mjs).
// -----------------------------------------------------------------------------
//   EOX_TILE_CACHE_DIR          folder for the tiles. Default: app/infra/data/eox-tiles
//                               (git-ignored), next to this code: on a laptop that is the
//                               drive the repo is on.
//   EOX_TILE_CACHE_MAX_MB       size cap; the oldest tiles are deleted past it (2048)
//   EOX_TILE_FETCH_PER_SEC      requests to EOX started per second, whole server (4)
//   EOX_TILE_FETCH_CONCURRENCY  requests to EOX at once, whole server (2)
//   EOX_TILE_UPSTREAM           a stand-in for EOX, development and tests only; ignored
//                               anywhere else, so a server can only ever ask EOX itself
// =============================================================================

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EOX_HOST } from './rules.mjs';

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', '..');
export const DEFAULT_DIR = join(APP, 'infra', 'data', 'eox-tiles');

const int = (v, d, lo, hi) => {
  const n = Number(v);
  return v != null && String(v).trim() !== '' && Number.isInteger(n) && n >= lo && n <= hi ? n : d;
};

export function readSettings(env = process.env) {
  const dev = env.NODE_ENV === 'development';
  const raw = (env.EOX_TILE_CACHE_DIR ?? '').trim();
  const dir = raw ? (isAbsolute(raw) ? raw : resolve(APP, raw)) : DEFAULT_DIR;
  const upstream = dev && /^https?:\/\/[^\s]+$/.test((env.EOX_TILE_UPSTREAM ?? '').trim()) ? env.EOX_TILE_UPSTREAM.trim() : EOX_HOST;
  // On a Windows laptop the system drive is kept clear: tiles go on the repo's drive.
  const refused = dev && process.platform === 'win32' && /^c:/i.test(dir)
    ? 'EOX_TILE_CACHE_DIR is on C:, which is kept clear on development machines; set it to another drive'
    : null;
  return {
    dir,
    maxBytes: int(env.EOX_TILE_CACHE_MAX_MB, 2048, 1, 1_000_000) * 1024 * 1024,
    perSecond: int(env.EOX_TILE_FETCH_PER_SEC, 4, 1, 20),
    concurrency: int(env.EOX_TILE_FETCH_CONCURRENCY, 2, 1, 8),
    upstream,
    refused,
  };
}

// Can this process keep tiles in the folder? Made if missing, then a file written and removed.
// Returns null, or a sentence for the log (the status then says cache_folder_refused). Run
// once per process (feature.mjs): without it, a folder that cannot be written (a server with
// no volume, where the default lies inside the read-only code) would fetch every tile from
// EOX on every view and store none, which is what the cache exists to avoid.
export function folderProblem(dir) {
  const probe = join(dir, `.probe-${process.pid}`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(probe, '');
    rmSync(probe, { force: true });
    return null;
  } catch (e) {
    return `EOX_TILE_CACHE_DIR (${dir}) cannot be written to (${e?.code ?? e?.message ?? e}): the tile cache stays off and maps keep loading EOX directly. On a server, mount a volume there (deploy/compose.yml, eox_tiles)`;
  }
}
