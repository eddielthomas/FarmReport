# Suppliers and regions: add, rename, delete (`supplier-admin`)

Built 2026-12-20 as a plug-in feature. Part of the catalogue capability `buyer-portfolio`, which was already built and in testing; its row was not touched and nothing was switched on.

## What it does

A buyer can add a supplier or a sourcing region by hand, correct its name, put a supplier in a region (or in none), and delete either one when nothing uses it. Before this, suppliers and regions could only be added from a file (`supplier-import`), and never renamed or removed.

Page: `/operations.html?view=supplier-admin`, linked in the top bar as "Suppliers and regions" for owners and managers. Server: `app/api/v1/farm/features/supplier-admin/`.

| Route | Who | What |
|---|---|---|
| `GET /farm/supplier-admin` | everyone in the account (`view`), also while paused | Every supplier (name, region, how many farms use it, and for owners, managers and staff only: how many people on the team and removed from it are limited to it, and how many running report schedules it has) and every region (name, how many suppliers). By name, at most 2,000 of each; `cut` says when there are more. |
| `POST /farm/supplier-admin/suppliers` `{ name, region_id? }` | owners and managers (`setup`) | Adds a supplier. |
| `PUT /farm/supplier-admin/suppliers/:id` `{ name?, region_id? }` | `setup` | Renames it, moves it to a region, or (`region_id: null`) takes it out of its region. Only what is sent changes. |
| `DELETE /farm/supplier-admin/suppliers/:id` | `setup` | Deletes it, only when nothing uses it (below). |
| `POST /farm/supplier-admin/regions` `{ name }` | `setup` | Adds a region (a name only, no outline). |
| `PUT /farm/supplier-admin/regions/:id` `{ name }` | `setup` | Renames it. |
| `DELETE /farm/supplier-admin/regions/:id` | `setup` | Deletes it, only when no supplier belongs to it. |

## When a delete is refused

The answer is `409` with `error` and `in_use` (the counts), and the page says why in words and what to do first.

- **A supplier** (`supplier_in_use`) while any of these use it:
  - **farms** (`farm.farm_profile.supplier_id`). The database would quietly clear the farms' supplier; a buyer would lose track of whose farm it is.
  - **people who see only this supplier** (`iam.user_profile.supplier_id`, on the team). They would be left with nothing, and the database refuses it anyway (`ON DELETE RESTRICT`).
  - **people removed from the team who were limited to it** (`removed_people`; status `inactive`). Their limit is kept, never cleared: staff can make a removed person active again with `PUT /iam/users/:id {status:'active'}`, which changes only the status, so a cleared limit would bring them back seeing every supplier. No page can clear such a limit yet, so a supplier like this can't be deleted by the customer; the page says to contact support. Asked for in the report as a platform change.
  - **running report schedules** made as this supplier's part (`farm.report_schedule.supplier_id`, `active`). The database would delete them.
- **A region** (`region_in_use`) while any supplier belongs to it.

The rule is `supplierInUse` / `regionInUse` in `rules.mjs`. The row is locked first (`FOR UPDATE`, a statement of its own) and only then are its uses counted, in a second statement (`store.mjs` `lockRow`). A farm, person or supplier being pointed at it in another transaction holds a key-share lock on it, so the delete waits for that change to commit and the count then sees it (READ COMMITTED takes a fresh snapshot per statement). Counting inside the locking statement, as the first version did, used the snapshot from before the wait: a farm moved to the supplier at that moment had its supplier quietly cleared and the delete answered 200, and a person limited to it made the delete fail with 500. Once the row is locked, nothing new can point at it until the delete is done. If a foreign key still refuses the delete (SQLSTATE 23503), the answer is the same plain `409 supplier_in_use` / `region_in_use`. Tests: "deleting while something starts using it".

What a delete does take with it, on purpose:
- Stopped report schedules of the supplier are deleted by the database (`ON DELETE CASCADE`, `380_supplier_scope.sql`).
- Account reports already made as the supplier's part keep their wording ("one supplier's farms only" in the title and in "What is missing"), but lose the link to the supplier, so the Reports list no longer names it. Reports are stored whole and are not refused for this.
- A region's drought outlook (`farm.region_outlook`, from `regional-outlook`) is deleted with the region by the database. It is a cache that is fetched again for any region.
- `farm.disruption_alert` rows would lose their supplier or region link. Nothing in the app writes that table today.

## Names

- Tidied as the import tidies them: spaces collapsed, control characters and invisible marks removed. Up to 200 characters.
- Refused when they start with `=`, `+`, `-` or `@` (`name_invalid`): spreadsheets run such a cell as a formula, and names go into exports. The test is made on the name as it will be stored, after tidying, and skips anything invisible in front (control characters, direction marks, separators) and folds letter forms (NFKC). The first version tested only the typed text, so `\u0001=SUM(1)` was stored as `=SUM(1)`. `supplier-import/rules.mjs` has the same copied test on the typed text and probably the same gap; that is not this feature's file to change.
- Two suppliers (or two regions) in one account cannot share a name that differs only in capitals, spacing or letter forms (`name_taken`, 409). This is how the import tells a new supplier from one already there (`nameKey`, copied from `supplier-import/rules.mjs` because a feature imports only from the kit and its own folder). A supplier and a region may share a name.
- To keep that true when two changes arrive at once, every add and rename takes the same per-account lock as the import (`pg_try_advisory_xact_lock` on `'supplier-import:' || tenant`). It does not wait: a second change at the same moment gets `409 busy_try_again`, and the page says to try again. If the import's key ever changes, change it in `store.mjs` too.

## Who may

- Viewers can read the list (the API allows it) but change nothing, and do not get the counts of people and report schedules (the Team page shows who is limited to which supplier only to owners and managers). The page is shown in the top bar only to owners and managers.
- Staff (the admin persona) working in a customer's account may read, add and delete, and see the counts.
- Managers limited to one supplier still see the top-bar link (the registry cannot hide a view by supplier scope); the page then says it is for people who see every supplier. Asked for in the report.
- **People who see one supplier's farms are refused every route, the list included** (`403 whole_account_only`), and the page tells them it is for people who see every supplier. Adding, renaming or deleting suppliers is about the whole account, and a list holding only their own supplier with its counts would read as the whole. Same as `supplier-import`.
- Another customer's supplier or region id answers 404; one given as `region_id` answers `400 unknown_region`.
- Off (planned, retired): refused. Paused: the list still reads, changes are refused, and the page says changes are paused. Not in the plan: `402 feature_not_in_plan`.
- Every change goes to the audit trail (`farm.supplier_admin.*`) with the id, never the name.

## How each number is made

The counts on the page are counted from the database on each request: farms with this supplier, people in the account with this supplier who are not removed, people removed from the team with this supplier, active report schedules with this supplier, and suppliers in a region. Nothing is estimated. After a change is refused (now in use, gone, name taken) the page fetches the list again, so the row shows what uses it now.

## Outside sources

None.

## Thresholds and where they came from

- 200 characters for a name: the same as the import and the farm form.
- 2,000 suppliers or regions in one answer: our own limit, so the page stays quick; the page says when more are left out. An account with more needs paging, which is not built.

## Left out, and why

- **Its own switch.** The routes run under `buyer-portfolio`: when the portfolio is on, adding, renaming and deleting suppliers is on too. A separate catalogue row (depending on `buyer-portfolio`) is the owner's call; no catalogue row was added.
- **Unassigning on delete.** Deleting a supplier that still has farms or people is refused. Moving its farms to no supplier and its people to the whole account, in one step, is a product decision for the owner (it widens what those people see). Until then the page tells the owner to move the farms on each farm's page and change people on the Team page first.
- **A link on the portfolio page itself.** The page is reached from the top bar, which shows on the portfolio. Adding a link inside `PortfolioDashboard.tsx` is a change to a platform file; it is asked for in the report.
- **Region outlines, country, state, supplier code, tier, status and contact.** The tables have room for them, but nobody asked for them here, and a region outline needs a map editor.
- **Paging past 2,000.**

## Settings

None.

## Decisions taken without the owner

- Refuse, rather than unassign, when a supplier is in use (the cautious choice the task named).
- Running report schedules also block a supplier's delete, because the database would delete them.
- People removed from the team who were limited to a supplier block its delete, and keep their limit (changed after review: clearing it let a reactivated person see the whole account).
- Limited people are refused the list too, not only changes.
- Names must be unique per account within suppliers and within regions, compared as the import compares them.

## Tests

- `app/tests/unit/supplier-admin.test.mjs`: names, bodies, when a delete is refused.
- `app/tests/integration/supplier-admin.test.mjs`: adding and renaming, duplicates (also sent at the same moment), bad input (formulas hidden behind control characters too), every refusal to delete and what it leaves alone, deletes racing a farm, a person or a supplier being pointed at the row in an open transaction, the audit trail, viewers (no people counts), staff, limited managers and viewers, another customer, off, paused and out of the plan.

## Not verified

- The page was type-checked but not opened in a browser, so its look at 390 px wide is unchecked.
- Not run against an account with thousands of suppliers (four counting subqueries per supplier).
- Rows in `risk_score` / `yield_at_risk` that name a deleted supplier by `subject_id` (no foreign key) are left behind; what other screens show for them was not checked.
