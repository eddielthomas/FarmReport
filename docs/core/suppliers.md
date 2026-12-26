# People who see one supplier's farms

Built 2026-12-19 as a core change ("suppliers"). Nothing was switched on and no price or plan changed.

## What it does

A buyer's account holds many suppliers (`farm.supplier`), and each farm may belong to one (`farm.farm_profile.supplier_id`). A person's membership of an account (`iam.user_profile`) may now name one supplier (`iam.user_profile.supplier_id`). That person sees and acts on only the farms of that supplier, and everything held about them: the farm list, a farm by its id, zones and parcels, readings, greenness, rules, weather, land, alerts, reports (making, listing, opening, sharing, schedules), the portfolio views, every plug-in feature, the assistant and alert and report emails. With no supplier named, nothing changes for anyone.

Owners and Report.Farm staff are never limited (a database check refuses it). Only managers and viewers can be.

## How it is enforced

1. **The database decides.** `withTenantConn` (`api/v1/db/pool.mjs`) puts the person's supplier in `rwr.supplier_id` for the transaction, beside `rwr.tenant_id`. It takes it from `req.tenant.supplier_id` when the request carries one, and otherwise looks up the signed-in person's own membership row in the same statement, so a request object that lost the field (a feature passing `{ tenant: { id } }` with the user) still cannot see more.
2. **Row security.** `380_supplier_scope.sql` adds a RESTRICTIVE policy named `supplier_scope` to every farm table that holds a farm's data. Restrictive policies are added to the tenant policies, so they can only take rows away. `farm.apply_supplier_scope()` creates them: its own rule for `farm_profile`, `supplier`, `sourcing_region`, `region_outlook`, `disruption_alert`, `risk_score`, `yield_at_risk`, `report`, `report_schedule` and `report_share`, and the general rule (`farm_id` is one of the supplier's farms) for every other farm table with a `farm_id`. The migration runner (`api/v1/db/migrate.mjs`) calls it after every run, so tables that feature migrations add later (all numbered above 380) get it too. A table with no row security at all is left alone and the test fails on it.
3. **Clear answers in the app** where hiding rows alone would confuse: `api/v1/farm/supplier-scope.mjs` holds the rules (pure, unit-tested), used by farms, reports, schedules, portfolio, the team page, supplier import and credits.
4. **`index.mjs`** reads the person's supplier once per request and gives the limited a private copy of `req.tenant` with `supplier_id` (the cached tenant row is shared, so it is never changed). Staff working in another customer's account are never limited.

Things that are worked out across the whole account even for a limited person, through `acrossAccount()` in `pool.mjs` (features get it from the kit): plan limits (farms, acres, zones), the plan's monthly or per-supplier-farm credits, and the assistant's daily allowance and questions-at-once. Without this, a limited manager could add farms past the plan's limit, be the first to ask for credits this month and fix a smaller grant for everyone, or get a fresh allowance of paid model questions for each supplier.

Outside schema `farm`, `billing.credit_hold` (credits set aside, which name a farm) has the same restrictive `supplier_scope` policy: holds for the person's own farms and the account's (no farm). The balance is in `billing.credit_lot`, which names no farm, so no sum changes.

## Decisions per screen (taken cautiously; easy to change in `ACCOUNT_VIEWS` in `supplier-scope.mjs`)

| Screen | Limited person gets | Why |
|---|---|---|
| Portfolio totals (`/farm/portfolio/rollup`) | Refused, 403 `whole_account_only` | "Suppliers monitored", buyer revenue at risk: one supplier's part would read as the buyer's whole. The page says "Shown to people who see every supplier" and the title becomes "Your farms". |
| Regions (`/farm/portfolio/regions`) | Refused | A region's figures would silently leave out the other suppliers there. |
| Suppliers (`/farm/portfolio/suppliers`) | Their own supplier's row | It is true on its own. |
| Attention list and its supplier/region groups | Their farms only | Each farm is judged on its own. Its shared in-memory reading is now per supplier too. |
| Executive summary report | Refused to make or schedule; existing ones hidden | It carries the buyer's whole portfolio. |
| Account reports (attention, land) | Made over their supplier's farms only, stored with `supplier_id`, seen by people of that supplier and by everyone who sees the whole account | Labelled so nobody reads the part as the whole: an attention report's title ends "one supplier's farms only" (no supplier name: titles show on shared links), its summary starts "Only Supplier one's farms.", and "What is missing" opens with "This report covers only one supplier's farms, not every farm in the account." (`labelPart` in `supplier-scope.mjs`). The report list returns `supplier_id`, `supplier_name` and `whole_account`, and the Reports page adds "only Supplier one's farms" to the line. A land report is about an outline someone drew, not farms, so only its visibility changes. Account reports made by someone who sees everything are `whole_account` and hidden from limited people. |
| A new kind of account report | Refused (`whole_account_only`) | Until someone adds `report.<kind>` to `ACCOUNT_VIEWS` after checking that one supplier's part reads true. A buyer-wide report a feature adds later is closed to limited people by default. |
| Account report schedules | A limited person's schedule is separate from the account's own and runs as their supplier | Otherwise the scheduler, which has no person, would make the whole account's report. The Reports page shows such schedules to the owner beside the account's own, labelled with the supplier, each with Stop. When the person who set one up is moved to another supplier, or removed from the team, it stops (`schedules_stopped` in the answer); if they are given the whole account it keeps running, because they can still open it. |
| Supplier import | Refused | It creates suppliers. |
| Regional outlook | Their supplier's region only | Rows are hidden by the database. |
| Credits balance | The account's balance; usage lines only for their farms and account-level work | Credits are shared by the account. |

## Emails

- Alert emails go to someone limited only for their supplier's farms (`alert-emails.mjs`).
- Feature emails through the kit's `queueEmail` take an optional `farmId`; with it, people limited to another supplier are left out. No feature emails farm news to 'managers' today; docs/14 says to pass it.
- Report emails skip anyone who could not open the report (`queueReportEmails`), and a schedule naming such a person is refused with `cannot_see_this_report`. The rule is `personSees` in `supplier-scope.mjs`; the SQL filters are its twins.

## The team page

- Owners choose, when inviting, whether the person sees every farm or one supplier's (not for owners). Owners and managers who see the whole account can change it later for managers and viewers (`PUT /team/:id/supplier`). The Team link now shows for managers too; they can read the list and change who sees what, but inviting, roles and removing stay with owners.
- A limited person cannot open the team page or change anyone's scope, their own included. Nobody changes their own. The Team link is hidden for them: `/auth/session` now returns the person's `supplier_id`, and the menu uses it. The Portfolio page does not ask a limited person for the totals at all, and shows "—" rather than 0 while the totals load for others.
- The supplier choice lists the first 500 suppliers by name, and always any supplier someone is already limited to, so a limited person is never shown as seeing every farm. When the list is cut, the page says so (`suppliers_cut`).
- The directory of people (`GET /tenants/me/users`, used for assignment lists) leaves out, for a limited person, the people limited to other suppliers. People who see the whole account are listed.
- Making someone an owner ends their limit.
- A supplier with people limited to it cannot be deleted (foreign key, `ON DELETE RESTRICT`). The app has no supplier deletion today.

## Speed

Measured in `tests/integration/suppliers.test.mjs` on 3,000 farms and 60,000 readings, medians of seven runs on the test database (2026-12-19):

| Query | No supplier policy | Whole account | One supplier |
|---|---|---|---|
| Farm list (500 newest, with supplier and risk) | 0.30 ms | 0.32 ms | 0.39 ms |
| One farm's readings | 0.02 ms | 0.03 ms | 0.32 ms |
| Newest readings across the account | 12.7 ms | 11.8 ms | 5.6 ms |

The first version evaluated the scope function once per row and made the farm list six times slower (2.3 ms). Writing it as `(SELECT farm.scope_supplier())` makes Postgres work it out once per statement. No new index was needed: `farm_profile (tenant_id, supplier_id)` already existed. One test laptop, one run: treat as an indication, not a benchmark.

## Files

- `api/v1/db/sql/380_supplier_scope.sql`, `api/v1/db/migrate.mjs` (runs `farm.apply_supplier_scope()` after every migration run)
- `api/v1/db/pool.mjs` (binding, `acrossAccount`), `api/v1/index.mjs` (reads the scope, `/team/:id/supplier`)
- `api/v1/middleware/session.mjs`, `api/v1/auth-oidc.mjs` (the session answer carries `supplier_id`), `api/v1/tenants.mjs` (directory of people)
- `api/v1/farm/features/assistant/feature.mjs` (allowance counted across the account)
- `api/v1/farm/supplier-scope.mjs` (rules), `farms.mjs`, `portfolio.mjs`, `reports.mjs`, `report-schedule.mjs`, `alert-emails.mjs`, `kit.mjs` (exports `scopeOf` for features)
- `api/v1/platform/catalogue.mjs` (plan limits), `api/v1/billing/credits.mjs`, `api/v1/iam/team.mjs`
- `api/v1/farm/features/attention/feature.mjs` (cache key), `api/v1/farm/features/supplier-import/feature.mjs` (refused)
- Screens: `src/crm/pages/farm/TeamPage.tsx`, `PortfolioDashboard.tsx`, `FarmConsole.tsx` (comment), `src/crm/components/farm/ReportPanel.tsx`, `src/crm/components/shell/TopNav.tsx`, `src/crm/lib/types.ts`
- Tests: `tests/unit/supplier-scope.test.mjs`, `tests/integration/suppliers.test.mjs`; `tests/integration/action-cards.test.mjs` now counts only permissive policies (it counted all policies and the new restrictive one made it two); `tests/integration/sign-in.test.mjs` now expects a manager to read the team (`can_manage: false`) and to be refused when inviting, instead of being refused the page.

## For the next engineer

- A new farm table needs nothing extra if it has `farm_id` and row security: the runner gives it the policy. A table keyed some other way (by zone only, by region, by report) needs its own line in `farm.apply_supplier_scope()`; the test lists tables with `farm_id`, `supplier_id` or `report_id` and fails when one has no policy.
- Code that runs on a request must use `withTenantConn(req, …)` (or `{ tenant: req.tenant }`, which keeps the supplier). `q()` bypasses every policy: keep it for workers and for sums that must count everything.
- To change a policy on a database that already ran 380, drop the `supplier_scope` policy in a new migration; `apply_supplier_scope()` only creates missing ones.
- Workers and event handlers run without a person and see everything, as before.

## Not covered, or not verified

- The gateway relay (`/farm/gw/*`) works on outlines sent by the browser, not on our farms, and is not limited. A limited person can still draw any outline there.
- Webhooks and data export are owner-only, and owners cannot be limited, so they are untouched. Webhook messages carry events of every farm.
- `platform.event`, `platform.capability_tester` and `email.outbox` hold farm ids but have no supplier policy; customers read them only through owner-only or filtered screens, or not at all.
- Farm schedules (about one farm) that a limited person set up are not stopped when they move: the owner sees them under the farm, and report emails already skip anyone who cannot open the report.
- Report shares already made before this change keep working for anyone holding the link, as intended.
- The screens were type-checked but not opened in a browser.
- Old account reports and executive summaries are marked `whole_account` by the migration, so limited people do not see them. That is the cautious choice; an owner can make a new one.

## After review (2026-12-19)

Two reviewers tried to break the first version. Fixed, each with a test in `tests/integration/suppliers.test.mjs` or `tests/unit/supplier-scope.test.mjs`:

- A limited person's attention report read like the account's whole report. It is now labelled (above), and the list and report answers carry `supplier_id`, `supplier_name` and `whole_account`.
- A schedule set up as one supplier's part went on running, and being charged, after its maker moved supplier or left. It now stops then.
- Any new account report kind was open to limited people. It is now refused until it is listed in `ACCOUNT_VIEWS`.
- The assistant's daily allowance and questions-at-once were counted per supplier under row security. They are counted across the account.
- `billing.credit_hold` now has the supplier policy.
- The directory of people showed a limited person the people of other suppliers.
- The Team link showed for limited managers, who can do nothing there; the Portfolio page showed 0 and the buyer heading while the refused totals were retried.
- The Team page could show someone limited to a supplier past the first 500 as seeing every farm.
- A JSON body that is a bare number or string crashed `PUT /team/:id/supplier` and `PUT /farm/farms/:id` (500). Both now answer 400.
- The test sweep over feature routes now accepts a 400 for the other supplier's farm only when the same call on the person's own farm gives the same 400; the on-demand attention report must be made (201), so its checks always run.

Speed on the run after these changes: farm list 0.30 / 0.34 / 0.45 ms, one farm's readings 0.02 / 0.04 / 0.36 ms, newest readings 12.3 / 12.8 / 5.5 ms (no policy / whole account / one supplier).
