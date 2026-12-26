# Customers (staff page)

A page for Report.Farm staff to bring a new customer on board, which before needed `scripts/grant-access.mjs` on the command line. Open it at `/operations.html?view=customers` (a "Customers" link in the top bar, shown to staff only).

It is not sold and has no catalogue row: every route needs `operator` (Report.Farm staff, role `platform:admin`). Customers of any role get 403 and nothing changes.

## What it does

- **Lists every customer account**: name and short name, plan, status, number of people, number of farms, last sign-in. A suspended account shows since when and why. An account this page opened shows whether its first owner's set-up email went out, until that owner first signs in. At most 500 accounts are shown, by name; the page says so when there are more.
- **Opens an account**: company name, short name, a plan, and the first owner's name and email. It does what `scripts/grant-access.mjs` does:
  1. the short name is taken first, by writing the account row (`iam.tenant`) with status `provisioning`, which nobody can sign in to. A short name in use (in any case, including old names in `iam.tenant_alias`) is refused here, before Keycloak is asked anything, so two people opening the same name at once leave no stray sign-in behind;
  2. the owner gets a sign-in in Keycloak (`kc.ensureUser`; someone who already has one keeps it unchanged). If Keycloak fails, the `provisioning` row is deleted and the short name is free again;
  3. the owner (`iam.user_profile` with `TEAM_ROLES.owner` from `iam/team.mjs`), this page's note (`farm.customers_setup`) and the account becoming `active` are written in one statement, so all or none happen;
  4. Keycloak is asked to email a link to choose a password (`kc.sendSetupEmail`), unless the owner already has a Report.Farm password (`kc.hasPassword`).
  If the email cannot be sent, the account still exists; the page says the email failed and offers a button to send it again. The list keeps offering it until it goes.
- **Sends the set-up email again** for an account this page opened, while it is not suspended. If the owner has meanwhile chosen a password, it says so and sends nothing. If one went out less than 5 minutes ago it is refused (429 `sent_recently`), so a double click or a stuck page cannot flood the owner's inbox; the button is also disabled while one is being sent.
- **Suspends** an account, after asking on the page and taking a reason (3 to 300 letters). Staff cannot suspend the account they are signed in to or working in, since that would end their own session. When Report.Farm staff (`platform:admin`) belong to the account, the row says so and suspending needs a ticked box (`confirm_staff: true`), because they are locked out of it too; without it the answer is 409 `holds_staff`. Anyone signed in to the account is signed out, including staff who switched into it.
- **Reactivates** a suspended account, after asking on the page. It takes effect at once. An account its owner closed (see `iam/close-account.mjs`) is listed with the day it will be erased, and reactivating it stops the erasing.
- Every change is recorded with `recordAudit` (`customers.create`, `customers.setup_email`, `customers.suspend`, `customers.reactivate`) against the account it is about.

## How the plan is set

The same way `340_platform_catalogue.sql` reads it: the plan's key goes in `iam.tenant.plan`, and `platform.plan_for()` finds the current version (the approved one, else the draft). The form offers exactly those versions, one per plan key, and says when a plan's prices are still a draft. No `billing.subscription` row is made; when one exists for an account it takes precedence, as `plan_for()` already does.

## How suspending stops sessions

`middleware/session.mjs` looks every session up joined to `iam.tenant t ... AND t.status IN ('active', 'trial')` (lines 65–66 and 80–81), so a suspended account's sessions stop working on their next request. As well, suspending marks every open session of that account revoked (`revoked_reason = 'account_suspended'`), so reactivating does not quietly bring an old sign-in back; people sign in again. Each suspension and its end are kept in `iam.tenant_suspension`. The integration test signs a customer in, suspends the account, and checks the same session is refused.

## The account cache

`middleware/tenant.mjs` keeps each account's row in memory for up to 30 seconds. Opening, suspending and reactivating clear it through `invalidateTenantCache` from the kit, so a change takes effect on the next request. The cache is per process: a deployment with several API processes would need a shared way to clear it.

## How each number is made

- **People**: active people in the account, leaving out Report.Farm staff (`platform:admin`).
- **Farms**: rows in `farm.farm_profile` for the account.
- **Last sign-in**: the latest `last_login_at` of the account's own active people (not staff, not people who were removed, the same group as People). `last_login_at` is written only when someone signs in through the present sign-in page (`middleware/session.mjs` `startSession`), so sign-ins from before it, or by other means, are not known. The page says "No sign-in recorded", not that nobody has signed in.
- **Staff here**: active `platform:admin` people in the account. Shown on the row, not counted in People.
- **Plan**: `platform.plan_for()` as above. "No plan we know" when it finds none (for example an old plan key, or a subscription that has lapsed).

Nothing is estimated.

## Rules and starting points

- Short name: 3 to 40 lower-case letters, numbers and single hyphens, starting with a letter; not shaped like an account id; not already a short name or old short name (`iam.tenant_alias`) of any account. Checked as typed in any case (it is lower-cased first).
- Reserved short names (`admin`, `api`, `app`, `auth`, `billing`, `help`, `login`, `mail`, `platform`, `report-farm`, `reportfarm`, `staff`, `status`, `support`, `www`): a starting list chosen so a short name cannot collide with our own addresses if short names ever become part of web addresses. Not studied; change it in `rules.mjs`.
- Names up to 120 letters. A company or owner name may not start with `=`, `+`, `-` or `@`, so it cannot run as a formula if it is ever exported to a spreadsheet.
- Email up to 254 characters, with the same test as the sign-up page (`auth-signup.mjs`): no markup or quote characters (`<>()[]\,;:"`), a local part up to 64, and a domain of proper labels.
- Set-up email resend gap: 5 minutes (`RESEND_GAP_MINUTES` in `rules.mjs`). A starting point chosen to cover normal mail delay, not studied.
- The set-up link lasts 72 hours: that is `iam/keycloak.mjs`'s setting, not this page's.

## Database

`480_feat_customers.sql` adds one table, `farm.customers_setup`: for each account opened here, its first owner, who opened it, and whether the set-up email was `not_sent`, `sent` or `not_needed`. It has the usual tenant policy; customer requests cannot read it at all (`REVOKE ALL ... FROM farm_app`). Staff use the platform's own connection, as `platform/admin.mjs` does, because they act across customers and `withTenantConn` cannot write `iam.tenant`.

## Outside services

Only Keycloak, our own sign-in service, through `iam/keycloak.mjs` (settings below). Nothing else is sent anywhere. Tests use the stand-in `tests/fixtures/fake-keycloak.mjs` and never the network.

## Needs from the platform

- `kit.mjs` to re-export what this feature takes straight from platform files, as the task allowed: `configured`, `ensureUser`, `hasPassword`, `sendSetupEmail` from `iam/keycloak.mjs`, and `TEAM_ROLES` from `iam/team.mjs`. Then the imports in `feature.mjs` move to the kit, and a change inside those files cannot break this page unseen.

## Settings

None of its own. It reads the sign-in settings of `iam/keycloak.mjs`: `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `APP_ORIGIN`. Without them the list still shows, but opening an account is refused (`sign_in_not_configured`) and the page says why: an owner without a sign-in could never get in.

## Left out, and why

- **Deleting an account, renaming it or changing its short name or plan afterwards**: not asked for, and each has consequences (billing, links already sent) that need a decision. There is no route for them.
- **Adding more people**: the owner does that on the Team page.
- **Trial accounts**: every account opens as `active`. The status `trial` exists but nothing here sets it, because what a trial means (the 10-acre trial in the catalogue notes) is not settled.
- **Accounts opened before this page** (by the script or the seed) have no set-up note, so no "send again" button; the script still serves for them.
- **An account left half-opened**: if the server stops between taking the short name and finishing, the account stays `provisioning` ("Being set up" on the list) and nobody can sign in to it. Nothing on this page clears it; that needs the database by hand.
- **Ending the Keycloak-side session** on suspend: our sessions are ended, and they are the only way into the app. Keycloak's own single-sign-on session is left as it is; signing in again is refused while the account is suspended.

## Files

- `app/api/v1/farm/features/customers/feature.mjs`, `rules.mjs`
- `app/api/v1/db/sql/480_feat_customers.sql`
- `app/src/crm/features/customers/index.tsx`, `words.ts`
- `app/tests/unit/customers.test.mjs`, `customers-feature.test.mjs`, `customers-words.test.mjs`
- `app/tests/integration/customers.test.mjs`
