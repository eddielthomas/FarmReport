// =============================================================================
// data-export: account owners take their data away, and everyone their own builds.
// -----------------------------------------------------------------------------
//   GET /farm/data-export           what can be downloaded, and how many of each there are
//   GET /farm/data-export/:file     one file, or everything.zip with all of them and a guide
//   GET /farm/data-export/:file?part=2   the next part of a file too large for one download
//   GET /farm/data-export/mine                  how many satellite builds the caller started
//   GET /farm/data-export/mine/scan-jobs.csv    the file of them (?part=N as above)
//
// The files: farms.geojson, parcels.geojson, zones.geojson, greenness-readings.csv,
// alerts.csv, reports.csv, twins.geojson, scan-jobs.csv (the caller's own builds only).
//
// For account owners, with no capability: this is not something a plan sells. It only
// reads, and only the account the caller is signed in to. There is no account, farm or
// date to choose; only the part of a large file, which is a small whole number.
//
// Satellite builds are kept per person (twin-store, 670 scan_job_owner), so a manager's
// would be in nobody's download. Owner decision 2026-12-26: anyone in the account who may
// use the studio downloads a file of ONLY their own builds; the full download stays for
// owners. Those two routes are the studio's (capability twin-objects, `reading` so they
// work while it is paused) and for everyone in the account (`view`): the platform lets a
// route with no capability be only for owners or staff. The rows are exactly
// scan-jobs.csv's: the row rule and the query's own `user_id = app.actor_id` keep them
// the caller's. A request with no signed-in person is refused before anything is read.
//
// One request is bounded (rules.mjs LIMITS). A file that was cut off says so in its
// name, in the answer's x-export-contents header and, in the zip, in README.txt; the
// rest comes as further parts of that file. One account makes one download at a time,
// and the server a few: more is refused with 429.
// Every download is written to the audit log with who made it and what it held.
//
// The routes are listed here. What each does is in handlers.mjs, what goes in each file
// is decided in rules.mjs, and the queries are in files.mjs.
// =============================================================================

import * as kit from '../../kit.mjs';
import { LIMITS, limitFrom } from './rules.mjs';
import { handlers } from './handlers.mjs';

// Settings, read once. Anything that is not a sensible whole number is ignored.
const limits = Object.freeze({
  rows: limitFrom(process.env.DATA_EXPORT_MAX_ROWS, LIMITS.rows, { most: 1_000_000 }),
  bytes: limitFrom(process.env.DATA_EXPORT_MAX_BYTES, LIMITS.bytes, { least: 1024, most: 256 * 1024 * 1024 }),
  atOnce: limitFrom(process.env.DATA_EXPORT_AT_ONCE, LIMITS.atOnce, { most: 20 }),
});

const { list, download, mineList, mineDownload } = handlers(kit, limits);
// The studio's capability (twin-store feature.mjs).
const STUDIO = 'twin-objects';

export default {
  name: 'data-export',
  routes: [
    // First: '/farm/data-export/:file(slug)' would also match 'mine', and is for owners only.
    { method: 'GET', path: '/farm/data-export/mine', capability: STUDIO, reading: true, needs: 'view', handler: mineList },
    { method: 'GET', path: '/farm/data-export/mine/scan-jobs.csv', capability: STUDIO, reading: true, needs: 'view', handler: mineDownload },
    { method: 'GET', path: '/farm/data-export', needs: 'owner', handler: list },
    { method: 'GET', path: '/farm/data-export/:file(slug)', needs: 'owner', handler: download },
  ],
};
