# Farm details (feature `farm-settings`)

Built 2026-12-20. Not switched on by this work: it runs under the existing `farm-setup` capability, whose catalogue row was not changed (no migration).

## What it does

A **Farm details** panel on a farm's Overview tab. Managers and owners can:

- rename the farm (up to 120 characters, with at least one letter or digit),
- change its crops (a comma-separated list, stored in lower case like the onboarding does, each once, at most 20 of up to 40 characters, each with a letter or digit),
- move it to another supplier, or to none.

Names and crops refuse control characters, line separators and invisible format characters (zero-width spaces, text-direction overrides, byte-order marks), so a name cannot look empty or read differently from what is stored. The two joiners some scripts and emoji need (U+200C, U+200D) are allowed. A crop may not contain a comma, because the form shows crops joined by commas and would otherwise split it into two on the next save.

Viewers see one line saying a manager or owner can do this. While `farm-setup` is paused the details stay readable and the button is hidden; the server refuses changes. If the capability cannot be looked up, or is in any other state, the button is hidden and a line says changes can't be made right now and to reload or ask an owner.

When a save is refused, the form says why in words that match the answer: the known refusals have their own words; 404 says the farm is no longer one you can change and to reload; 402 and 403 say the account does not allow it and to ask an owner; the "check your connection" message is kept for real network failures.

## Routes

| Route | Who | Capability |
|---|---|---|
| `GET /farm/farms/:farmId/details[?find=text]` → `{ name, crops, supplier, suppliers, suppliers_cut, may_move }` | managers and owners (`needs: 'setup'`) | `farm-setup`, readable while paused |
| `PUT /farm/farms/:farmId/details` `{ name?, crops?, supplier_id? }` | managers and owners | `farm-setup` |

The PUT accepts only those three fields. Anything else (outline, status, tenant) is refused with 400 `unknown_field`, never ignored. A supplier must be one of the customer's own (`unknown_supplier` otherwise). Saving what is already there changes nothing, not even `updated_at`, and answers `changed: []`. Every real change is written to the audit log with the old and new values.

It is a feature route rather than a call to the platform's `PUT /farm/farms/:id`, because that route also accepts the outline, the status and other fields this panel must not reach, takes any list of crops without a size limit, and reads a supplier id that is not an id as "no supplier". The platform route is unchanged.

## The supplier list

The list to choose from holds at most 500 suppliers, by name. Without a search, the farm's own supplier always comes first, so the form never shows a supplier the farm does not have. When the account has more, `suppliers_cut` is true and the form says only the first 500 are listed and offers **Find a supplier by name** (`?find=`, up to 80 characters, matched anywhere in the name, `%` and `_` taken literally). A supplier chosen from one search stays in the list across later searches.

## People limited to one supplier

- They see and change only their supplier's farms; another supplier's farm is 404, like another customer's.
- They may rename those farms and change their crops.
- They may not move a farm: not to another supplier and not to "no supplier" (which would hide it from them and hand it to the whole account). That is refused with 403 `farm_must_stay_with_your_supplier`, before the supplier id is looked up, so ids cannot be probed. The screen does not offer the choice and says why.
- Their supplier list is empty, searched or not: they are shown only the farm's own supplier.

## Numbers

None. This feature shows and stores what the customer typed. A farm with no crops or no supplier says "None recorded" / "None"; nothing is filled in.

## Outside sources

None.

## Left out, and why

- **Deleting a farm.** The platform's `DELETE /farm/farms/:id` exists, but what deleting does to the farm's readings, alerts, reports (including shared links and schedules) and credits already used has not been decided by the owner. Not offered.
- **Changing the outline.** The platform's PUT can change it, but whether an outline may change after readings exist, and what happens to readings, alerts, the land profile and reports made for the old outline, is the owner's decision. Not offered. The panel says both are not available yet.
- Timezone, farm types and status: nobody asked for them.

## Decisions taken (cautious, easy to change)

- Crops are a free comma-separated list, not a fixed menu, as in onboarding. Limits (20 crops, 40 characters, a name of 120) are our own choices to keep inputs bounded; they live in `rules.mjs` and are mirrored in the screen.
- A whole-account manager can move a farm away from a supplier. What follows comes from the platform, not from this feature, and the form says it when a move is chosen:
  - People limited to the old supplier stop seeing the farm.
  - People limited to the new supplier see the farm **with its whole history**: past reports, report schedules, shared links and alerts made while it was under the old supplier. The supplier-scope policies (`380_supplier_scope.sql`) decide by the farm's supplier at the time of reading.
  - Account reports already made for the old supplier keep the farm in their stored body.
  - On a plan with `per_supplier_farm_year` credits, a farm given a supplier (from none) brings a yearly credit grant at the next grant run (`billing/credits.mjs`); a farm moved to none is left out of later grant runs, but a grant already made stays.
- Reports already made keep the name and crops the farm had when they were made (reports are stored whole). The report list, though, shows the farm's current name (`reports.mjs` joins the live name), so after a rename the list shows the new name beside a report that uses the old one. The form says so.
- After a real change, every farm view on the page is refreshed (all `['farm', …]` queries), so lists, the portfolio and alerts show the new name or supplier.

## Questions for the owner

1. What should deleting a farm do to its readings, alerts, reports, share links, schedules and credits? Should it be an archive instead?
2. May an outline change after readings exist? If so, are the old readings and land facts kept, hidden or redone?
3. When a farm moves to another supplier, should people limited to the new supplier see its past reports, shared links, schedules and alerts (today they do)? Should account reports made for the old supplier keep it (today they do)? Should a move be allowed at all once reports exist?
4. Does a supplier move affect credits the way you want (a farm given a supplier brings a yearly grant on per-supplier-farm plans)?

## Settings

None.

## Files

- `app/api/v1/farm/features/farm-settings/feature.mjs`, `rules.mjs`
- `app/src/crm/features/farm-settings/index.tsx`, `DetailsPanel.tsx`
- `app/tests/unit/farm-settings.test.mjs`, `app/tests/integration/farm-settings.test.mjs`

## For the platform

- `FarmPanel` in `registry.tsx` has no `roles` field, so a manager-only panel can only show viewers a note.
- A body over 16 KB drops the connection instead of answering 400: the platform's `readBody` destroys the request before rejecting. Nothing changes on the server; only the caller sees a reset.
