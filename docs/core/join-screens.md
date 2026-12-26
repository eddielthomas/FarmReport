# Join: screen changes after wave three

Wave three's engineers listed changes they needed in screens they did not own. This change makes them. Server code is unchanged; one integration test checks the refusals the screens depend on.

## What changed

| Item | What the customer gets | Where |
|---|---|---|
| relay 3 | When it is not known whether a build started, the studio no longer says "try again". It says: "We could not confirm the build started. It may still be running, so wait about 10 minutes and reload this page before starting another." The build button then stays off for 10 minutes (until the page is reloaded). "Not known" is any failure of the scan request itself except a clear answer: the relay's `scan_status_unknown` (504), the line dropping after the request went out (no status), or any other 5xx such as a bare 504 from a proxy. A refusal (4xx), "not answering" (502 `gateway_not_answering`) or "not connected" (503) says it didn't start, as does a failure while registering the outline (before the scan request). Failures show in an alert (`role="alert"`, `--risk-high`). | `lib/scan-jobs.ts` `scanMayHaveStarted`, `scanRequestError`, `scanStartFailureText`; `StudioMap.tsx` |
| relay 4 | A build the server no longer knows ends at once with "We no longer have a record of this scan." instead of being retried for 12 minutes. Two ways in: a 404 on `/farm/gw/jobs/:id/events` (not this person's job: the relay's ownership check), and the relay's `farm.error` event for a job the scanning service has no record of (`rules.mjs` `refusalFrame`: message "...has no record of this scan", or an error code ending in `404`/`not_found`, or a `status: 404` field). Any other `farm.error` says "The build didn't finish." | `scan-jobs.ts` `streamFailureFinal`, `jobEventStep`, `driveJob` |
| farm-wording 1 | Already done by another package: `StudioMap.tsx` no longer says "Connect the AlphaGeo gateway" or "No AOI". This change also stops the studio from showing the scanning service's own error text and replaces "Backend error.", "Scan complete (twin not returned).", "HD twin ready." with plain sentences kept as constants in the tested part of `scan-jobs.ts`. | `scan-jobs.ts` |
| farm-wording 4 | `useCapability()` now returns `failed: true` when the catalogue could not be loaded, so a screen can say "couldn't load" rather than "not available to you". | `lib/catalogue.ts` |
| farm-wording 5 | The zone editor's heading is "About this zone", not "Monitoring intent". A note under the settings says alert sensitivity is the starting setting for how big a greenness drop raises an alert (when change alerts are on), that a zone alert rule changed on the farm page is used instead (`change-alerts.mjs`: `r.level ?? levelFromIntent(intent)`), and that the water settings and vegetation priority are saved for later and not checked yet. "Standing water flags" now reads "Standing water isn't expected". | `components/farm/ZoneIntentEditor.tsx` |
| inherited-routes 2 | On the customer page, map layers can be changed only by those the server allows (`INHERITED_ACCESS.gisWrite`: sales or operations, never someone limited to one supplier; staff always). Everyone else sees the list without upload, rename, color, show/hide or delete, and a line saying the account's team adds and changes layers. Delete now asks in the page, not with a browser dialog. A list that could not be loaded says so (`role="alert"`) instead of "no layers", and the count is shown only once the list is known. Each show/hide, rename, recolor and delete is confirmed in words, or says it failed. | `components/gis/GisLayersCard.tsx` `mayChangeLayers` |
| studio 2 | The portal's "project last open" is kept per customer and person (`rf.studio.customer-project.v1:<tenant>:<user>`). It sits under the studio prefix, so sign-out already removes it (`studio-storage.ts`). The old shared key is deleted the first time it is seen; its value is not carried over, since it is only a preference. | `lib/customer-scenes.ts` |
| supplier-admin 3, farm-settings 1 | A registry page or panel can now say who it is for: `roles` (any of these roles; staff pass) and `wholeAccount: true` (hidden from people limited to one supplier). `FarmPanel`, `HomePanel` and `PageView` take both. The rule is `maySeeFor()` in `features/registry.tsx`. "Suppliers and regions" and "Add from a file" are `wholeAccount`; "Farm details" is for `farm:onboard` (managers and owners), so viewers no longer see an empty panel. | `features/registry.tsx`, the three `index.tsx` |
| supplier-admin 4 | The portfolio's Suppliers section links to "Add or rename suppliers" for exactly those who are shown that page (same rule). | `pages/farm/PortfolioDashboard.tsx` |

Hiding is tidiness only. The server refuses each of these on its own; `tests/integration/join-screens.test.mjs` checks the refusals the screens rely on.

Until the account is known just after sign-in (`currentTenantId` not yet set), a person tied to one supplier counts as limited, both in `useMaySee` and in the map-layer card, so they never see a whole-account link or the layer controls for a moment.

## Decisions taken (easy to change)

- **Unconfirmed build wording.** The server's sentence says "Check your scans", but the studio keeps no record of a build whose start was not confirmed, so there is nothing to check there. The page says to wait about 10 minutes and reload instead. Ten minutes is a starting point: builds take about five. Change `SCAN_UNKNOWN_TEXT` in `scan-jobs.ts`.
- **404 ends a build.** Only a 404, the relay's "no record" event and "not connected" end it at once. Any other failure is still retried until the 12-minute limit, because a busy service may recover. When the scanning service is down, the relay answers 502 (not 404), so a live job is not ended by an outage.
- **Unknown start holds the button for 10 minutes** (`SCAN_UNKNOWN_HOLD_MS`). A reload clears it, as the message says.
- **The old saved project is dropped, not moved.** Moving it to whoever opens the page first could show one person's choice to another.
- **Who may change map layers** copies `INHERITED_ACCESS.gisWrite` in `api/v1/iam/teams.mjs`. A unit test fails if the two drift apart.

## Tests

- `tests/unit/join-screens.test.mjs`: the rules themselves. They sit inside screen files that Node cannot load, so each file marks its pure part (`// --- pure: ... ---` to `// --- end pure ---`, no imports inside). The test cuts that part out, strips its types and loads it. It also checks that the screens use the rules.
- `tests/integration/join-screens.test.mjs`: an unknown build answers 404; the suppliers and import pages refuse someone limited to one supplier (`whole_account_only`); the farm details routes refuse viewers and change nothing; a customer-portal person can list map layers but not add, change or delete them.

## Not done here

- `FindMyFarm.tsx` still reads `useCatalogue().isError` directly; it could use `useCapability(...).failed`. Not in this change's files.
- `components/farm/ZoneList.tsx` (farm page) still shows "Standing water: not allowed" in the stress tint and "Water flow: expected", though nothing checks either. Not in this change's files; listed for the platform.
- The relay's `farm.error` frame carries no HTTP status; the screen recognises "no record" by its words or code. A `status` field in the frame would make that exact (asked of the platform).
- `driveJob` itself is not run by a test (it needs the browser store); its per-event decision (`jobEventStep`) and error rule (`streamFailureFinal`) are.
- Not seen in a browser: the changes were type-checked and tested, not looked at on screen.
