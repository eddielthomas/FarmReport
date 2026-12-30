# Catalogue, switches and credits

How a feature, scan or report gets from an idea to something customers use. Decided with the user on 2026-12-17: build everything, switch each thing on when it is ready.

## Where things live

| What | Where |
|---|---|
| The list, states, plans, the access check | `app/api/v1/db/sql/340_platform_catalogue.sql`, first contents in `341_…_seed.sql` |
| The gate in front of every `/farm/*` route | `app/api/v1/platform/catalogue.mjs` |
| Control page API and page | `app/api/v1/platform/admin.mjs`, `/tenants.html?view=platform` |
| Credits | `app/api/v1/billing/credits.mjs` |
| Scans | `app/api/v1/farm/scans/engine.mjs` (runs them), `adapters.mjs` (the plug) |
| Screens | `app/src/crm/lib/catalogue.ts`, `components/farm/FeatureGate.tsx` |

## Rules

- **One answer.** `platform.access()` decides whether a customer may use something: released, everything it depends on released, in their plan. If it cannot be asked, the answer is no.
- **A new farm route must be listed** in `ROUTES` in `catalogue.mjs`, or it returns 404.
- **Nothing unbuilt can be switched on.** `built` is set only by the migration that ships the code.
- **On needs evidence:** tests, a run on real farms, approved wording of its limits, and (if it costs credits) a measured cost below its price. The server checks this, not only the page.
- **Paused keeps history readable** and stops new work.
- **Draft plans charge nothing.** Work is recorded at its price so you can see what it would have cost. Approving a plan starts charging.
- **Approved plan versions never change.** Customers keep the version they bought.
- **What a scan costs:** each new pass that gave a reading, for the land it covered. History, cloudy passes and failed runs are free.
- **A plan can include a scan or report in its price** (`plan_capability.included`), so it uses no credits. Buyer portfolio includes crop health (decided 2026-12-17).
- **An alert kind can have its own email switch** (`platform.alert_kind_email`, 691), shown in that item's "Alert emails" block on the control page. Its alerts always show on screen; they are emailed only while the switch is on, and turning it on does not email the ones already raised. A kind with no switch is emailed as always. `water-late` (water arrival) has one, off (owner, 2026-12-29).

## Adding a scan

1. Write an adapter (the contract is at the top of `adapters.mjs`) and register it there.
2. In a migration, set `built = true` on its catalogue row.
3. On the control page: start testing, choose farms, record the evidence, switch it on. Every eligible farm is picked up by the next scheduled run and its history is filled in.

## Adding a feature

New features plug in without editing shared files: see `docs/14_BUILDING_FEATURES.md`. The older way, still used by the platform's own parts:

1. Build it. List its routes in `ROUTES`. Wrap its screen in `<FeatureGate feature="…">`.
2. In a migration, set `built = true`.
3. Switch it on from the control page.

Scans run on their own only when the API has `SCAN_WORKER=1`.

## Zone rules and change alerts

Built 2026-12-17, not switched on. `zone-rules` must be on before `change-alerts` can work.

- After every scan, `checkFarm()` in `farm/change-alerts.mjs` looks at each zone. The decision itself is in `farm/change-rules.mjs`.
- An alert needs **two clear passes in a row** that are both lower than the zone was in the five weeks before. One pass is never enough, because missed haze looks the same.
- One live alert per zone. It closes itself after two passes back near the old level. When a person closes it, the same drop does not raise another.
- A quiet date covers harvest or other planned work, at most 180 days ahead.
- The alert and its emails are saved together (`email.outbox`). Owners and managers get emails unless they turn them off; viewers only if they turn them on.
- **What it cannot say:** why greenness fell. The message says so. Water settings on a zone are stored but nothing checks them.
- **Evidence so far:** replayed over the demo zone's 41 real readings (June to December 2026), the normal setting raised one alert, in October as the crop ripened, and none from cloud or haze. That is one field. The levels (0.10, 0.15, 0.25) need checking on real farms with people who know what happened there. Close reasons are recorded for that.

Emails need `RESEND_API_KEY`. Without it, a live server keeps the message as failed instead of marking it sent.

## Weather warnings

Built 2026-12-17, not switched on. `scan.weather` must be on before `weather-alerts` can work.

- **Source:** the US National Weather Service (`farm/weather/nws.mjs`), free for any use. United States only; other farms are told so. Another country's source is another file like it. Open-Meteo's free service is for non-commercial use only. MET Norway covers the world, but its commercial terms still need checking.
- We send only a position rounded to about a kilometre. Set `NWS_CONTACT` before launch: they ask for a way to reach us.
- `farm/weather/rules.mjs` decides. Warnings look three days ahead and are set per farm. Starting values: 36 °F between 15 March and 15 November, 95 °F, gusts of 40 mph, 1.5 inches in 24 hours.
- One warning per farm and kind. It follows the forecast, and people are told again only if it turns serious or lasts much longer. It is withdrawn only when the forecast is clearly past the limit. Missing numbers never cancel a warning.
- If the service is down, the last forecast stays with its age. After 12 hours it gives no spray advice, and the page says warnings have stopped.
- **Spray hours:** wind 4 to 10 mph and Delta T 2 to 8 °C come from Washington State University's AgWeatherNet guide. Keeping two hours from sunrise and sunset follows NDSU's inversion advice. Gusts under 15 mph, 40 °F and four dry hours are our own cautious choices and need an agronomist's check.
- **Not checked yet:** how often the warnings turn out right. "It didn't happen" is recorded when people close one.
- The worker runs with `SCAN_WORKER=1`, like the satellite scans.

## Soil and land profile

Built 2026-12-17, not switched on. `scan.land` must be on before `land-profile` can work.

- `farm/land/sources.mjs` asks three free US government sources, and `farm/land/land.mjs` keeps the answers per outline (a zone, or the farm while it has no zones):
  - **Soil:** USDA soil survey (SSURGO), through Soil Data Access. Unavailable nightly from about midnight to 2 AM Mountain time.
  - **Crop history:** USDA Cropland Data Layer, ten years, from USDA's own image server (the one behind CroplandCROS). Its address is not formally documented, so it could move.
  - **Slope:** USGS 1/3 arc-second elevation, read by `services/land-reader`.
- **Terms:** the crop and elevation data are public domain. The soil survey's pages ask for a citation and do not mention commercial use either way; confirm with USDA before launch.
- The outline is sent to USDA for soil and crops, with nothing about the customer. Tell customers this in the privacy notice.
- Each part stands alone. A failed one is retried after an hour and never hides the others or wipes what we had. A changed outline never shows the old one's facts.
- **Accuracy:** USDA states about 91 to 92% for corn and 90 to 91% for soybeans in the 2025 map, less for most other crops. Years before 2024 have 30 m pixels. Soil is for planning, not for single spots.
- `runReader()` gives a reader five seconds to leave after it says "done": the Python map library can hang on exit under Windows.

## The field report

Rebuilt 2026-12-17. `report.field` was already in testing; its state was not changed.

- `farm/report-field.mjs` gathers and arranges it. The result is stored whole and never recalculated.
- It holds only what the customer's features provide, also when staff make it for them. What is missing is listed in the report.
- Outsiders read these: no ids, no people's names and no notes go into it.
- A report with nothing in it is refused and costs nothing.
- **Sharing** (`farm/report-share.mjs`): a link for 7, 30 or 90 days that opens one report without an account. Only a hash is stored. The token sits after the `#`, so it stays out of server logs. It can be stopped at any time, and it stops if the customer is suspended.
- **Schedules:** one per farm and report. Emails go only to people in the account, so this cannot be used to mail strangers. A report that could not be made says why on the farm page.
- The executive summary was rebuilt in the same form on 2026-12-19 (`farm/report-executive.mjs`); see `docs/core/executive.md`. Ones made before then keep their old form and cannot be shared.
- PDF comes from the browser's print dialog. Nothing is attached to emails.
