# Twin store: studio twins and builds on the server

Added 2026-12-24 (branch `wave7/twin-store`), follow-ups 2026-12-26 (branch `wave8/twin-followups`).
Before this, the Digital Twin Studio kept twins and satellite builds (scan jobs) only in the
browser (`docs/core/studio.md`, open decision T.1). Now they are kept on the server.

## What it does

- **Twins belong to the account.** Everyone in it sees them; owners and managers change them
  (the same people who can change farms: the `setup` role, `farm:onboard`). Viewers see them
  and are told they cannot change them; the add, duplicate and delete buttons are hidden for them.
- **Builds belong to the person who started them**, as the build itself does on the scanning
  service, so only they follow its progress. Nobody else sees them. The handler asks only for the
  person's own (`user_id = …`), and since migration 670 the database refuses the rest too.
- **A person limited to one supplier** sees and changes only twins on that supplier's farms. They
  cannot keep twins that are on no farm: those read as the whole account's. Both tables have
  `farm_id`, so the supplier rule in `380_supplier_scope.sql` covers them by itself.
- **The one-time upload.** The first time the studio opens after sign-in, twins and builds still
  kept in this browser (keys `rf.studio.twins.v2:<customer>:<person>`, `rf.studio.scanjobs.v2:…`)
  are sent once (`POST /farm/twins/import`, `/farm/twin-scans/import`). What the server took is
  removed from the browser. What it already had is answered by id (`alreadyIds`): the browser copy
  is removed only where it is the same as the saved one; a different copy stays in the browser and
  the page says some were already saved and some differ. What it refused stays there, is shown in
  the list, and the page says how many. Each uploaded item goes in a savepoint of its own, so one
  the database will not take is refused alone (`could_not_save`) and the rest still go in. If the
  server cannot be reached, or refuses the whole upload (a viewer; not in the plan), everything
  stays in the browser and the page says so. Nothing already on the server is overwritten, so
  sending twice adds nothing. A twin on a farm that is not (or no longer) this customer's is kept
  on no farm.
- **The oldest browser keys are left alone, never uploaded.** Keys from before 2026-12-20
  (`rf.studio.twins.v1`, `rf.studio.scanjobs.v1`) record no customer and no person. Uploading them
  would send them to whichever customer the studio happened to open first, which may not be the
  one they were made in. So they are never sent or moved; they are counted, left in this browser
  (owner's preference, 2026-12-26: keep data rather than delete it), and the page says how many
  were not saved and that they stay until sign-out, which removes every studio key as before
  (`countLegacy` in `studio-storage.ts`, `legacyNotice` in `studio-sync-core.ts`). Before
  2026-12-26 they were moved to the first person's key instead; anything moved that way already
  looks like that customer's own and is uploaded as such. That only matters if a real browser held
  them, which, as far as we know, none did before 2026-12-20.
- **Saving.** A change shows at once and is sent about half a second later (several quick edits
  to one twin go as one). If it does not reach the server, the page says so in words ("Your last
  change isn't saved…"), keeps it on the page, offers Try again, and retries every 15 seconds.
  Leaving the page with changes not yet sent asks first. Creating a twin and deleting one wait for
  the server before moving to another page. While the list is loading, failed to load, or for
  viewers, changes are refused with a reason instead of being made and then lost. Nothing is
  written back to the browser.
- **The last try on the way out.** When the page is closed anyway, changes still waiting are sent
  with `keepalive`. Browsers refuse such sends over about 64 KB in all, without a word, so only
  changes that fit in 60,000 bytes together go that way (`KEEPALIVE_BUDGET`); a larger twin (one
  may hold up to 200 KB) is left to the question before leaving. An item already on its way is
  not sent again, and one sent on the way out is not sent again by a later flush (a page put away
  and shown again fires the way out twice).
- **A change goes only to the customer it was made for.** Each waiting change remembers the
  customer and person it was made for; every request names that customer itself (`X-Tenant-Id`,
  `studioRequest` in `studio-sync.ts`, which always passes it to `api()`), and before each
  request, the second try included (PUT then POST, or POST then PUT), the studio open now is
  compared with it. After a switch the change is dropped, even when a timer fires with nothing on
  the page listening (`studio-sync-core.ts`; tests in `tests/unit/studio-sync.test.mjs`, and
  `tests/unit/studio-request.test.mjs` for the header itself).
- **A change the server refused** (4xx) is not retried on its own, but it does not vanish: the item
  stays marked "Not saved", counts as unsaved (leaving the page asks first), and Try again sends it
  once more. The words say which "no" it was: a viewer, saving switched off for now, not in the
  plan, a person limited to one supplier's farms, or the most an account may keep. Loading the list
  again (Try again under "Couldn't load these") is offered only after the list failed to load, so
  it never throws away changes waiting or refused.
- **Two people changing one twin.** Every twin the server sends carries its version (`updatedAt`,
  to the microsecond). A change or a delete names the version it was made on. If the twin was
  changed since, nothing is written: the answer is `409 changed_elsewhere` with the twin as it is
  now. The studio keeps the person's change on the page, marked "Not saved", says "Someone else
  changed "…" since you opened it, so your change is not saved yet", and offers **Load their
  version** (their copy replaces this page's; nothing is sent) or **Keep mine** (sent again on
  their version, so it replaces theirs). Further edits to that twin stay with the question until
  they choose, and Keep mine sends the latest of them. If a third change lands before Keep mine
  does, nothing is overwritten: the question comes back with the newest copy. The words are in
  one place (`conflictText` and `CHANGED_ELSEWHERE_TEXT` in `studio-sync-core.ts`, wording of
  2026-12-28). A twin that is gone
  (deleted elsewhere, or moved where this person cannot see it) is not added back on its own: the
  choice is **Remove it here** or **Keep mine** (added again). A change the server already has
  (the same content, sent twice) is simply taken, whatever version it names. A new twin whose id
  the server already has is taken only if it is the same; otherwise it is the same question.
  Builds are one person's own, so they are not versioned.
- **Signed out in another tab.** Changes not yet saved (waiting, refused, or waiting for the
  choice above) are held on the page, for that same person and that same customer only. The page
  says how many and asks before it is closed. When that same person is signed in again in another
  tab, the list is read again and the held changes are put back and sent, each on the version it
  was made on, so one made elsewhere meanwhile is not overwritten. If someone else signs in, or
  another customer is opened, in another tab, this tab does not hear of it (the sign-in and
  account stores do not follow other tabs): the held changes stay in this tab's memory and are
  never sent to anyone else; they go, to the customer they were made in, only if the original
  person signs in again for that customer. Any request from this tab that is answered "signed
  out" (401) sends the tab to the sign-in page and forgets the person, and then the held changes
  cannot be picked up again; the same is true of a session that ended by itself. The page asks
  before leaving, and the changes are lost if it is left.
- **A plan without twins.** Twins (`twin-objects`) and the farm map (`twin-layers`) are separate
  in the plans: the Buyer plan has the map and not twins. There the studio shows a plain note
  where twins would be, "Twins … aren't part of your plan … The farm map, its fields and crop
  health still work", with a link to `/operations.html?view=features`, instead of "Couldn't load
  these from the server". The add buttons are hidden, and a change is refused with the same words.
  The map, farms, crop health and reports keep working. The note comes from the server's refusal
  of the list (`402 feature_not_in_plan`, or `403 feature_not_available` for "not available yet"),
  or, before that answer, from the catalogue; once the list has loaded, twins are shown whatever
  the catalogue said (`useTwinsBlocked` in `studio-ui.tsx`).

- **In the data download** (since 2026-12-26). Account owners get every twin of the account as
  `twins.geojson` and their own builds as `scan-jobs.csv` from "Your data"
  (`docs/features/data-export.md`). The export runs as the owner who asks, so the per-person row
  rule (670) holds there too: builds other people started are in nobody else's download. The
  download works whether `twin-objects` is switched on or not (data portability is not sold).
- **Everyone's own builds** (owner decision 2026-12-26). Anyone in the account, any role, downloads
  a file of only the builds they started themselves from "Your data"
  (`GET /farm/data-export/mine/scan-jobs.csv`, the same rows as `scan-jobs.csv`). So a manager's or
  viewer's builds are no longer in nobody's download: they are in that person's own. That route
  needs `twin-objects` (readable, so it works while paused); the full download stays owners-only.

## Routes (capability `twin-objects`)

| Route | Who |
|---|---|
| `GET /farm/twins` | everyone in the account (`view`); keeps working while paused |
| `POST /farm/twins`, `PUT /farm/twins/:id`, `DELETE /farm/twins/:id`, `POST /farm/twins/import` | owners and managers (`setup`) |
| `GET /farm/twin-scans` | everyone, their own builds only; keeps working while paused |
| `PUT /farm/twin-scans/:id`, `DELETE /farm/twin-scans/:id`, `POST /farm/twin-scans/import` | owners and managers, their own builds only |

`PUT /farm/twins/:id` takes `updatedAt` in the body and `DELETE /farm/twins/:id` takes
`?updatedAt=`: the version last seen, exactly as the server sent it (`null` in a PUT: never seen a
saved copy). Changed since and not the same: `409 changed_elsewhere` with `current`, the twin as it
is now. Not a version: `400 bad_version` (it is only ever compared as text). Left out, the change
is saved whatever is there, as before; the studio always sends it.

Off or not in the plan: 403 / 402, as for every feature route. Another customer's twin, or one on
another supplier's farm for a limited person (moving it onto their own farm included): 404
`not_found`. A farm that is not there for the caller: 404 `farm_not_found`, so the studio does not
take it for a twin deleted elsewhere. The most twins an account, or builds a person, may keep: 422
(`at_most_2000_twins`, `at_most_200_builds`), so the studio does not take it for an id clash (409).
Text holding `\u0000` or half a surrogate pair, which Postgres cannot keep: 400 `bad_character`.

## Tables (`668_feat_twin-store.sql`, `669…`, `670…`)

`farm.twin` (tenant_id, id, farm_id NULL, kind, name, geometry jsonb, data jsonb, created_by/at,
updated_by/at), key (tenant_id, id). `farm.twin_scan_job` (tenant_id, user_id, id, farm_id NULL,
data jsonb, created/updated at), key (tenant_id, user_id, id). Both have the `tenant_iso` policy
and are used only through `withTenantConn` (role `farm_app`). Deleting a farm keeps its twins
and builds in the account on no farm (migration 669, owner decision 2026-12-24).

Migration 670 adds a restrictive policy `scan_job_owner` on `farm.twin_scan_job`: a row is seen
and written only when its `user_id` is the person in `app.actor_id`, which `withTenantConn` sets
for every request (`db/pool.mjs`; '' for a staff token with no person, who sees none). Deleting
a farm or a customer still reaches every person's builds: those are foreign-key actions, which row
security does not stop (tested through the farm delete route). 670 also changes the catalogue's
limits text, which said the last change saved wins, while it still says that.

`data` holds everything else the studio keeps about a twin (readings people typed, maintenance
log, documents, calendar, routines, yields, treatments). The server checks its size (200 KB a
twin) but not its insides: it is the person's own notes, shown back only to their account.

## Limits and numbers chosen here (starting points, not measured)

- 2,000 twins per account, 500 per upload, 200 builds per person, 200 KB per twin, 64 KB per build.
- Counting and adding are done one request at a time per account (`pg_advisory_xact_lock` on the
  table and the customer, held to the end of the transaction), for a single add, a build, and an
  upload alike, so requests at the same moment cannot pass the most allowed.
- 60,000 bytes in all for the last try on the way out (`KEEPALIVE_BUDGET`).
- Ids: the router lowercases ids in the address, so the server keeps only `[a-z0-9][a-z0-9._-]{0,63}`.
  Ids the studio makes already fit. Older or odd ids get a new fitting id, the same every time
  (`wireId` in `studio-upload.ts`), so links between twins and from builds to twins still match.
- Shapes are checked loosely (coordinates in range, sizes 0 to 100 km): the number boxes pass
  through 0 while someone types, and refusing that would drop the change.
- A twin whose name is cleared to nothing is saved as "Untitled".

## Left out, and why

- **No merge.** Two people changing one twin are told and choose a whole version; the two are not
  merged field by field. Builds are not versioned (one person's own).
- **Changes that never reached the server** are kept on the page only. If the page is closed
  anyway (after the browser's question), small ones are sent on the way out but may not arrive.
- **Sign-out still clears the browser keys.** If the one-time upload could not reach the server
  and the sign-in then ends, those browser twins are gone, as they were before this change.
- **The whole studio is not hidden** from plans without `twin-objects`: the map is theirs
  (`twin-layers`). Only the twin parts say they are not in the plan.
- **Not tried in a browser.** The screens were type-checked, the routes and the saving logic tested.

## Tests

- `node scripts/dev/test.mjs --features twin-store tests/integration/twin-store.test.mjs`
  (routes, versions and conflicts, keeping mine on a version that moved on again, requests at the same moment, the per-person policy under the
  app's role, a plan without twins)
- `node --test tests/unit/twin-store.test.mjs` (the upload, ids, the server's input rules)
- `node --test tests/unit/studio-sync.test.mjs` (saving: delay, retry, refusals, switching
  customer, conflicts and their words, the way out, reloading, signing out, a plan without twins, the oldest keys)
- `node --test tests/unit/studio-request.test.mjs` (the customer on the request: `api()` and the
  studio's wrapper, with fetch stubbed)
- `node --test tests/unit/studio-storage.test.mjs` (keys, the oldest keys removed, sign-out)

## Decided by the owner

- **Deleting a farm** (2026-12-24, changed 2026-12-29): deleting a farm now archives it
  (`693_core__farm-archive.sql`, `docs/features/farm-settings.md`). Its twins and builds stay on the
  farm, hidden with it, and come back when an owner restores it. When a farm row really is removed
  (the account is erased), they are kept on no farm (`ON DELETE SET NULL`, migration 669).
- **The data download** (2026-12-26): twins and builds are in it. Builds stay per person: an
  owner's download holds only the builds that owner started, and everyone else in the account
  downloads their own builds from "Your data" (`/farm/data-export/mine/scan-jobs.csv`).
