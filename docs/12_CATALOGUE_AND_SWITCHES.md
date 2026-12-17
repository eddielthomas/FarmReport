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

## Adding a scan

1. Write an adapter (the contract is at the top of `adapters.mjs`) and register it there.
2. In a migration, set `built = true` on its catalogue row.
3. On the control page: start testing, choose farms, record the evidence, switch it on. Every eligible farm is picked up by the next scheduled run and its history is filled in.

## Adding a feature

1. Build it. List its routes in `ROUTES`. Wrap its screen in `<FeatureGate feature="…">`.
2. In a migration, set `built = true`.
3. Switch it on from the control page.

Scans run on their own only when the API has `SCAN_WORKER=1`.
