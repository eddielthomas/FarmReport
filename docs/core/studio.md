# Twin Studio: what it keeps, where, and what it says

Changed 2026-12-20 ("studio"). The studio is `/studio.html`: the property map (`StudioMap.tsx`),
the twin explorer (`TwinStudio.tsx`) and one twin's page (`TwinDetail.tsx`), all under
`app/src/crm/pages/farm/studio/`.

## Where twins are kept

Since 2026-12-24 twins and satellite builds are kept on the server (`docs/features/twin-store.md`):
twins for the whole account, builds for the person who started them. The browser keys below are
read once more after sign-in, uploaded, and cleared; what the server refuses stays in the browser.
Every place twins are edited shows `TwinSaveNote` (`studio-ui.tsx`): "Saved for your team…", or
loading, or a failure in words with Try again.

What follows is how the browser copy was kept before, and still applies to what is left of it:

- **One customer, one person.** The browser key carries both:
  `rf.studio.twins.v2:<customer>:<person>` and `rf.studio.scanjobs.v2:<customer>:<person>`.
- **Old data is left alone, not moved.** Keys from before 2026-12-20 (`rf.studio.twins.v1`,
  `rf.studio.scanjobs.v1`) record no customer, so they cannot be saved to the right one. Since
  2026-12-26 they are never uploaded or moved; they stay in the browser until sign-out and the page
  says how many were not saved (`docs/features/twin-store.md`). Until then they were moved to the
  first person who opened the studio; what was moved that way cannot be told apart any more.
- **Sign-out clears it.** `useAuthStore.clear()` removes every `rf.studio.*` key and
  `rwr.customer.active-project`, also when the session runs out.
- **Signed out in another tab.** The studio compares the person this tab remembers with the
  sign-in the browser has saved (`rwr.auth`); when they differ it shows "You are signed out in
  this browser" and makes no changes. Changes not yet saved are held on the page for that same
  person and customer, and sent if they sign in again (`docs/features/twin-store.md`).
- Undo history is dropped when the list is reloaded, so it can never restore someone else's list.

Rules: `app/src/crm/lib/studio-storage.ts`, `studio-upload.ts` (pure, unit-tested). Wiring:
`studio-scope.ts`, `studio-sync.ts`, `twins-store.ts`, `scan-jobs.ts`.

## Nothing invented

- **The cutaway is an illustration.** Its soil layers are the same colours and random texture
  for every place. It is titled "Illustration" and says "An illustration, not a survey of this
  land." It no longer shows a made-up parcel code. The map's own cutaway already said so.
- **No sample readings.** The catalogue's made-up readings (`sampleReadings`) are deleted. A
  twin has only readings someone typed in, or values copied from a satellite build. The card is
  "Readings", not "Live telemetry", and says nothing there is live. The tab is "Readings".
- **What a satellite build adds** (`studio-record.ts`, used by `scan-jobs.ts`). Only values we
  can name in plain words (NDVI as "Crop greenness (NDVI)", NDMI, NDWI, EVI, soil moisture,
  ground temperature, cloud cover), rounded, with the build date in the label, plus how many
  satellite signals were found. Unknown indicator codes and the orbiter/raster counts are left
  out. Build readings are marked `from: 'build'`; a rebuild replaces only those and keeps what
  the person typed. The person's notes are kept; the build date is stored apart (`builtAt`)
  and shown as "Outline and some readings came from a satellite build on 20 Dec 2026." The old
  "HD twin composed by AlphaGeo · AOI …" note is dropped on the next build. The indicator keys
  the gateway sends are not confirmed (spec ask B4): add a key to `KNOWN` when it is.
- **No made-up score.** The 0 to 100 "health"/"record" ring (70 just for ticking "in service")
  is gone. The twin page and the map say "N of 6 details filled in" (description, vendor,
  installed, size, maintenance log, documents).
- **"In service", not "Online".** It is a box the person ticks; it is not connected to any
  device, so it no longer pulses green. A twin made by a satellite build is not marked in
  service by the build.
- Internal ids (twin id, farm id, AOI id) are no longer shown.

## Deleting asks first, in the page

The twin page and the explorer ask "Delete …? This cannot be undone." in the page, then say it
was deleted. On the map (Delete key, the bin, or the inspector) the twin goes at once and the
map says "… was deleted." with an Undo.

## Tools that saved nothing were removed

"Drop note", "Mark issue", "Assign task" kept their pins only until the page was left, and
"Assign task" assigned nothing. "Draw zone" threw the shape away. All four are gone from the
map. Zones are made on the farm page, where they are saved. Measuring stays: it is a
measurement, not a record.

## "Every week" never replaces a schedule without asking

There is one schedule per farm and report, and saving again replaces its cadence and its
people (`report-schedule.mjs`). The button used to post a schedule for the clicker alone, so
it could silently drop everyone a manager had set up on the farm page. Now it reads
`GET /farm/reports/schedules` first (`weekly-schedule.ts`):

| Found | What happens |
|---|---|
| nothing | a weekly schedule is made, emailed to the person who clicked |
| already weekly | nothing is sent; it says who gets it and links to the farm's Reports page |
| another cadence | it asks in the page; "Change to every week" keeps the same people, "Keep it as it is" does nothing |

The question belongs to one farm. Each report row is keyed by the farm, so picking another farm
closes any open question, and `weeklyBody` refuses (`schedule_mismatch`) a schedule that is not
the chosen farm's and report's own, so one farm's people can never land on another farm's
schedule (review finding, 2026-12-20).

If someone on the existing list has left the team, the server refuses, and the page says to
change the list on the farm's Reports page. The Generate and Every week buttons are hidden from
people who cannot make reports.

## Tests

- `node --test tests/unit/studio-storage.test.mjs tests/unit/studio-schedule.test.mjs tests/unit/studio-record.test.mjs`
- `node scripts/dev/test.mjs tests/integration/studio-schedule.test.mjs` (the button's steps
  against the real schedule API: create, ask, already, viewer and other customer refused, and a
  question about one farm answered after picking another changes neither).

## Not done

- **Who can open the studio.** It is not behind `twin-layers` / `twin-objects`; everyone who
  can open the operations page can open it. A plan without `twin-objects` (Buyer has the map, not
  twins) sees a plain note where twins would be, with a link to what each plan includes; the map
  keeps working (2026-12-26). Hiding the whole studio is still the owner's call (S1.7).
- ~~Twins on the server (T.1)~~: done 2026-12-24, `docs/features/twin-store.md`.
- `rwr.customer.active-project` (customer portal, `customer-scenes.ts`) is cleared on sign-out
  but is still one key for everyone in the browser between sign-ins.
- Not tried in a browser: the screens were type-checked, not looked at.
