# Farm screen wording (farm-wording)

Changed 2026-12-20 so the portfolio, onboarding and zone screens say only what is true, in acres and plain words. Nothing on the server changed.

## The rules

They are in `app/src/crm/components/farm/farm-words.ts`, with tests in `app/tests/unit/farm-wording.test.mjs`.

- **Risk is hidden until a score exists.** Nothing writes `farm.risk_score` or `farm.yield_at_risk` yet. The portfolio's risk legend, its Risk column and the risk pills on supplier rows and farm cards appear only once at least one supplier or farm has a score (`riskShown`). After that, a row without a score says **No risk score yet**. It used to say "Unmonitored", which was wrong for farms whose crop health is being read.
- **Revenue at risk is hidden while every figure is missing or zero** (`revenueShown`). The server sends 0 when it has nothing, so zero cannot be shown as a figure. Once the column shows, a row without a figure says "Not known". The Yield and Revenue at Risk cards still say "Coming soon", as before.
- **Acres everywhere** on the portfolio and in onboarding (`acresText`, and `sizeText` wherever a size is printed). One hectare is 10,000 m² and one acre is 4,046.8564224 m², so 1 ha = 2.4710538 acres. A size that is not known (or cannot be worked out, such as NaN) shows "Size not known", never 0 and never a blank. Under 0.05 acres shows "under 0.1 acres".
- **Only bands the pill can draw** (`drawableBand`). The database comment allows `low|medium|high|critical`; the pill draws `healthy|watch|stress|high|critical`. An unknown band falls back to the score (`scoreToBand`), and with no score the pill says "No risk score yet". Before, the first `low` row would have crashed the portfolio page. The legend and column count only drawable bands or real scores.
- **The footnote names only what is still not calculated** (`notCalculatedText`), so it never contradicts a risk column or revenue figure on the same page.
- **Adding a farm that half-worked** (`createProblemText`, `partialCreateText`). Server codes are never shown raw. Once the farm itself exists, one message says the farm was added, how many parcels and zones were not saved and why, and that they cannot be added later yet. It never says "try again", and the Create button is replaced by "Open the farm", so a second farm cannot be created by accident.

## The screens

| Screen | Change |
|---|---|
| Portfolio (`PortfolioDashboard.tsx`) | The supplier table and farm grid say "Couldn't load …" (`role="alert"`) when their request fails, instead of "No suppliers yet". If the totals fail for any reason other than "whole account only", the Suppliers card says so. The Farms figure in that card is "Farms with a supplier", because it counts only those, while the Farms panel counts every farm. The revenue card says "Total across your suppliers", not "Across flagged suppliers". The heading drops "Global". Legend, risk and revenue columns and pills follow the rules above. "Suppliers Under Active Monitoring" and "Monitored Farms" are now "Suppliers" and "Farms", and the "Suppliers Monitored" card is "Suppliers". Nothing watches every farm unless its features are switched on. Farm cards show acres. The footnote is in plain words. "Onboard farm" is now "Add a farm". The "Twin Studio" link is now "Farm map" and shows only when `twin-layers` is usable for the customer. |
| Risk pill (`RiskPill.tsx`) | "Unmonitored" is now "No risk score yet". |
| Zone list (`ZoneList.tsx`) | "Confirm AI-detected zones in onboarding" was untrue: no zones are detected, and zones can be added only while a farm is being added. It now says so. The standing-water chip said "flag", but nothing checks water settings (`docs/12_CATALOGUE_AND_SWITCHES.md`). It now says "not allowed", the setting itself. |
| Find my farm (`FindMyFarm.tsx`) | Every lookup it makes (by address, by pin, auto-trace) is the `auto-trace` capability on the server (`ROUTES` in `catalogue.mjs`). The whole block shows only when `useCapability('auto-trace').usable`; otherwise a note says it is not available on the account and to draw or import the boundary. The button says "Trace the field outline", without "AI (SAM2 on Sentinel-2)". Raw error codes are no longer shown. Area is in acres. If the catalogue itself fails to load, the note says it couldn't check, not that the feature is unavailable. "Auto-trace ran into a problem" became "Tracing the field didn't work this time", and both failure notes carry `role="alert"`. |
| Boundary editor and import | Acres instead of hectares (with "Size not known" as the fallback), "corners" instead of "vertex"/"pts" (also in the drawing hint), "There's no field outline in that file/text" instead of naming GeoJSON geometry types, "shapes" instead of "polygons", and no shape type ("Polygon") next to the area. |
| Onboarding (`OnboardingCopilot.tsx`) | Acres in the review. Roles named as they are (owner, manager); "Buyer Admin" and "Farm Operations" do not exist. The internal farm id is no longer shown. The zones step no longer talks about "the pipeline". It says zones can be drawn only here for now. The zones step is titled "Zones", not "Monitoring zones". A bad outline reads "This outline crosses over itself or isn't closed", not "not a valid polygon (self-intersecting)". When a farm was created but a parcel or zone failed, the old message said that creating again "will not duplicate it", which was untrue. Worse, the error handler read the new farm id from stale state, so a bad zone outline sent the person back to the boundary step and a second Create added the farm twice. The id is now passed to the handler directly; see the rules above. The eyebrow "Onboarding Copilot" is now "New farm": there is no copilot. |

## Left as it was

- `?view=command` (`OperationsCommandCenter.tsx`) stays. It is behind `FeatureGate feature="report.command"`, so it already says honestly that the view is not available. It is not this change's file.
- "Monitoring intent" in `ZoneIntentEditor.tsx`, and the wording in `StudioMap.tsx` ("Connect the AlphaGeo gateway", "No AOI on this property"), belong to other files.
- The welcome email template (`api/v1/email/templates.mjs`) still describes the old RWR screens. Nothing sends it today.
- Messages that name file formats (GeoJSON, KML, Shapefile) stay, because people need the names to pick a file.

## Decisions taken without the owner (easy to change)

- The farm map link is hidden unless `twin-layers` is usable. To show it to everyone, drop the `farmMap &&` condition in `PortfolioDashboard.tsx`.
- Find my farm is hidden as a whole, not only its trace button, because the server refuses all its lookups under the same capability. Without this, people would press a button that always fails.

## Tests

- `app/tests/unit/farm-wording.test.mjs`: the rules above, including unknown bands, NaN sizes, raw codes never shown, the half-worked message, the footnote, and a source check that onboarding hands the farm id to its error handler and hides Create once the farm exists.
- `app/tests/integration/farm-wording.test.mjs`: a new database has no risk score or revenue figure; find-my-farm lookups are refused exactly when the catalogue says auto-trace is not usable; and, last, a real `low` risk score written to the test database comes back through `/farm/farms` as a band the pill does not draw, with a score to fall back to.
