# Twin store: studio twins and builds on the server

Added 2026-12-24 (branch `wave7/twin-store`). Before this, the Digital Twin Studio kept twins
and satellite builds (scan jobs) only in the browser (`docs/core/studio.md`, open decision T.1).
Now they are kept on the server.

## What it does

- **Twins belong to the account.** Everyone in it sees them; owners and managers change them
  (the same people who can change farms: the `setup` role, `farm:onboard`). Viewers see them
  and are told they cannot change them; the add, duplicate and delete buttons are hidden for them.
- **Builds belong to the person who started them**, as the build itself does on the scanning
  service, so only they follow its progress. Nobody else sees them.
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
  the database will not take is refused alone (`could_not_save`) and the rest still go in. If the server cannot be reached, or refuses the whole upload (a viewer;
  not in the plan), everything stays in the browser and the page says so. Nothing already on the
  server is overwritten, so sending twice adds nothing. A twin on a farm that is not (or no
  longer) this customer's is kept on no farm.
- **Saving.** A change shows at once and is sent about half a second later (several quick edits
  to one twin go as one). If it does not reach the server, the page says so in words ("Your last
  change isn't saved…"), keeps it on the page, offers Try again, and retries every 15 seconds.
  Leaving the page with changes not yet sent asks first, and sends them on the way out. Creating
  a twin and deleting one wait for the server before moving to another page. While the list is
  loading, failed to load, or for viewers, changes are refused with a reason instead of being
  made and then lost. Nothing is written back to the browser.
- **A change goes only to the customer it was made for.** Each waiting change remembers the
  customer and person it was made for; every request names that customer itself (`X-Tenant-Id`),
  and before each request, the second try included (PUT then POST, or POST then PUT), the studio
  open now is compared with it. After a switch the change is dropped, even when a timer fires with
  nothing on the page listening (`studio-sync-core.ts`; tests in `tests/unit/studio-sync.test.mjs`).
- **A change the server refused** (4xx) is not retried on its own, but it does not vanish: the item
  stays marked "Not saved", counts as unsaved (leaving the page asks first), and Try again sends it
  once more. The words say which "no" it was: a viewer, saving switched off for now, not in the
  plan, a person limited to one supplier's farms, or the most an account may keep.

## Routes (capability `twin-objects`)

| Route | Who |
|---|---|
| `GET /farm/twins` | everyone in the account (`view`); keeps working while paused |
| `POST /farm/twins`, `PUT /farm/twins/:id`, `DELETE /farm/twins/:id`, `POST /farm/twins/import` | owners and managers (`setup`) |
| `GET /farm/twin-scans` | everyone, their own builds only; keeps working while paused |
| `PUT /farm/twin-scans/:id`, `DELETE /farm/twin-scans/:id`, `POST /farm/twin-scans/import` | owners and managers, their own builds only |

Off or not in the plan: 403 / 402, as for every feature route. Another customer's twin, or one on
another supplier's farm for a limited person (moving it onto their own farm included): 404. The most
twins an account, or builds a person, may keep: 422 (`at_most_2000_twins`, `at_most_200_builds`), so
the studio does not take it for an id clash (409). Text holding `\u0000` or half a surrogate pair,
which Postgres cannot keep: 400 `bad_character`.

## Tables (`668_feat_twin-store.sql`)

`farm.twin` (tenant_id, id, farm_id NULL, kind, name, geometry jsonb, data jsonb, created_by/at,
updated_by/at), key (tenant_id, id). `farm.twin_scan_job` (tenant_id, user_id, id, farm_id NULL,
data jsonb, created/updated at), key (tenant_id, user_id, id). Both have the `tenant_iso` policy
and are used only through `withTenantConn` (role `farm_app`). Deleting a farm keeps its twins
and builds in the account on no farm (migration 669, owner decision 2026-12-24).

`data` holds everything else the studio keeps about a twin (readings people typed, maintenance
log, documents, calendar, routines, yields, treatments). The server checks its size (200 KB a
twin) but not its insides: it is the person's own notes, shown back only to their account.

## Limits and numbers chosen here (starting points, not measured)

- 2,000 twins per account, 500 per upload, 200 builds per person, 200 KB per twin, 64 KB per build.
- Ids: the router lowercases ids in the address, so the server keeps only `[a-z0-9][a-z0-9._-]{0,63}`.
  Ids the studio makes already fit. Older or odd ids get a new fitting id, the same every time
  (`wireId` in `studio-upload.ts`), so links between twins and from builds to twins still match.
- Shapes are checked loosely (coordinates in range, sizes 0 to 100 km): the number boxes pass
  through 0 while someone types, and refusing that would drop the change.
- A twin whose name is cleared to nothing is saved as "Untitled".

## Left out, and why

- **Two people editing the same twin at once:** the last change saved is kept. There is no
  merge or warning. Said in the catalogue's limits text.
- **Changes that never reached the server** are kept on the page only. If the page is closed
  anyway (after the browser's question), the change is sent on the way out but may not arrive.
- **Sign-out still clears the browser keys.** If the one-time upload could not reach the server
  and the sign-in then ends, those browser twins are gone, as they were before this change.
- **The studio is still not hidden from customers without `twin-objects`** (`docs/core/studio.md`
  "Not done"): without it, they now see "Couldn't load these from the server". Wrapping `Studio`
  in `FeatureGate` is a change to `main-studio.tsx`, outside this feature.
- **Not tried in a browser.** The screens were type-checked, the routes and upload logic tested.

## Tests

- `node scripts/dev/test.mjs --features twin-store tests/integration/twin-store.test.mjs`
- `node --test tests/unit/twin-store.test.mjs` (the upload, ids, the server's input rules)
- `node --test tests/unit/studio-sync.test.mjs` (saving: delay, retry, refusals, switching customer)

## Left for the owner (found in review, 2026-12-24)

- **Deleting a farm** (decided 2026-12-24): its twins and builds are kept on no farm
  (`ON DELETE SET NULL`, migration 669), so nothing is lost by accident.
- **The last try on the way out** (`keepalive`) is limited by browsers to about 64 KB in all; a
  large twin may not arrive that way. The page still asks before leaving.
- **Builds are kept per person by the handler** (`user_id` in every query), not by a database
  policy by person; the tenant policy and the supplier rule still apply.
- **The limits are counted, then written**, so two uploads at the same moment can pass the most
  allowed by a little.
