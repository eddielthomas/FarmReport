# Report library and all schedules

Built 2026-12-20 as a core change ("report-library", package P12; E4.1, E4.2). Nothing was switched on and no price or plan changed. No migration.

## What customers get

On the Reports page (`/operations.html?view=reports`):

- **All reports.** Every report the person can see, newest first, 50 at a time with "Show 50 older reports". Filter by farm and by kind. Each line opens the report. A farm's Reports tab now has "See all reports for this farm", which opens the page filtered to that farm (`&farm=<id>`).
- **All schedules.** Every running schedule in the account, including ones whose report kind is paused, not in the plan or no longer offered (they cannot otherwise be found, since the farm page shows schedules only under kinds that can be made now). Each shows the kind, the farm (or "whole account", and "only X's farms" for a supplier's part), how often, who gets it, who set it up, and when it next runs. The next date is shown only when the server's own check (`run_state`, below) says the scheduler would make it; otherwise the line says why not (paused, not in the plan, no longer offered, not available yet, or the check failed). Owners and managers get **Stop**, which asks in the page first ("Stop the … ? No more of these will be made or emailed. Reports it already made are kept.") and says "Stopped …" afterwards.
- Account reports are still made at the top of the page, as before.

## Decisions taken (cautious, easy to change)

- **No deleting reports.** Shared links to a deleted report would stop working; this is an owner decision. Nothing here deletes a report, and stopping a schedule keeps the reports it made (tested).
- **No search box.** Not asked for in this package.
- **Page size 50** on screen (`PAGE` in `ReportLibrary.tsx`); the API allows 1 to 200 per page.
- **The schedule list returns up to 1,000** (was 200). One schedule per farm and kind, so a large buyer could pass 200.
- **Who set it up** (`made_by`) is the person's display name, only while they are still active in the account. It is never an email, and a name containing "@" is not shown either, because viewers and supplier-limited people may not read the team list (`GET /team` is 403 for them). `made_by_recorded` says whether anyone was recorded. The page says "Set up by …", "Set up by someone who has left or has no name set." or "Who set it up was not recorded." (staff, or a person since deleted: the column is `ON DELETE SET NULL`).
- **Unknown list parameters are refused** (`400 unknown_parameter`), so a misspelt filter such as `farmId` or `farm_id[]` never returns the unfiltered list as if it were filtered (docs/14: refuse what is not understood).
- **The farm filter, when the farm in the address is not in the person's list** (still loading, another supplier's, or older than the 500 listed): the option reads "Loading farms…" while loading, then "A farm not in your list", with a note under the filters. The list itself is still filtered by that id, so it shows only what row security lets them see (nothing, for another supplier's farm).
- **Older reports without a kind** (stored before kinds were kept in the body) are listed under "All kinds" only, and are labelled "Report". The page says so when a kind is chosen.

## API

`GET /farm/reports` (`api/v1/farm/reports.mjs`), additive; the answer is still an array:

| Parameter | Meaning | Refused with 400 |
|---|---|---|
| `farm_id` | one farm's reports | `invalid_farm_id` (not an id) |
| `kind` | one kind (`field`, `executive-monthly`, a feature's kind) | `invalid_kind` (not lower-case letters, digits, dots, hyphens; 60 at most) |
| `before` | id of the last report already shown; the next page starts after it | `invalid_before` |
| `limit` | 1 to 200, default 200 (as before) | `invalid_limit` |

A parameter given twice, or one not in this table, is refused (`unknown_parameter`). Order is `created_at DESC, id DESC`, and the page cursor compares both, so two reports made in the same instant are neither skipped nor repeated (tested). The screen asks for 51 to learn whether there is another page. The rules are the pure `libraryQuery()` (unit-tested).

A cursor that is another customer's report, or one the person cannot see (another supplier's), finds nothing: it is looked up under the same row security as the list.

`GET /farm/reports/schedules` (`api/v1/farm/report-schedule.mjs`) now also returns `farm_name`, `made_by`, `made_by_recorded` and `run_state`. `run_state` is what `runDueSchedules` would decide if the schedule were due now: the same `platform.access()` question, asked as the customer (never as staff), for every schedule in one query (`runStates()`). Values: `ok`, `paused`, `retired`, `not_released`, `not_in_plan`, `not_available` (the kind is unknown or does not fit the schedule), `check_failed` (the question could not be asked; the page says it couldn't check). The client no longer infers this from the catalogue, which leaves retired items out and so used to promise a next date that would never come. The farm page's "last one was not made" line also has wording now for `retired`, `not_released` and `not_available`. `DELETE /farm/reports/schedule/:id` is unchanged: owners and managers (`report:generate`), allowed while paused (`catalogue.mjs`).

## Tenancy and supplier-limited people

Nothing new: the list queries run in `withTenantConn(req, …)` with `tenant_id = $1`, and row security (`380_supplier_scope.sql`) hides other suppliers' reports and schedules and the whole-account ones from a limited person. Tested: another customer's reports and schedules never appear, cannot be used as a filter or cursor, and cannot be stopped (404); a limited manager sees and stops only their supplier's, and gets 404 on a whole-account schedule on their own supplier's farm and on another supplier's account schedule (the rows stay); a limited person gets 404 opening another supplier's or a whole-account report by id; a viewer, and a limited viewer, read but get 403 on Stop; with `reports` switched off (`planned`), the list, the schedules and Stop all answer 403.

## Files

- `app/api/v1/farm/reports.mjs` (list: filters and paging; `libraryQuery`, `LIST_MAX`)
- `app/api/v1/farm/report-schedule.mjs` (list: farm name, who set it up, `run_state` via `runStates()`, up to 1,000)
- `app/src/crm/components/farm/ReportLibrary.tsx` (new: `ReportLibrary`, `AllSchedules`)
- `app/src/crm/components/farm/ReportPanel.tsx` (exports its helpers; `history` option; "See all reports for this farm"; skip wording for `retired`, `not_released`, `not_available`)
- `app/src/crm/pages/farm/ReportsPage.tsx`
- `app/tests/unit/report-library.test.mjs`, `app/tests/integration/report-library.test.mjs`

## Not done or not checked

- Not seen in a browser (not allowed in this wave): the 390 px layout and the in-page confirmation were checked only by reading the code and the type-check.
- Filtering by "whole account" reports only (no farm) is not offered.
- The farm filter lists the farms `GET /farm/farms` returns (the 500 newest). A farm beyond that can still be reached from its own page's "See all" link.
- The schedule list stops at 1,000 rows with no paging and no message.
- Recipients' email addresses are shown to everyone who can read the schedule list (viewers and supplier-limited people included). That was already so on the farm page; it was not changed here and is a product decision.
- Staff (operator) sessions see `run_state` as the customer's own run would, not as staff; not probed further.
- No index on `(tenant_id, created_at DESC, id DESC)` for the account-wide list; asked of the platform as an optional migration.

## Review fixes (2026-12-20)

- `run_state` from the server replaces the catalogue guess (a retired kind no longer shows a next date).
- `made_by`: no email fallback, no name with "@", only active people; `made_by_recorded` added.
- Unknown list parameters refused with 400.
- The preset-farm label no longer claims "The farm you came from".
- Tests added: whole-account and other-supplier schedules hidden from and refused to a limited manager; limited viewer refused Stop; limited person refused other suppliers' and whole-account reports by id; `reports` off refuses list, schedules and Stop; `run_state` for retired, not in plan, unknown kind, paused and ok; who set it up for unnamed, email-like and departed people; unknown parameters (unit and integration).
