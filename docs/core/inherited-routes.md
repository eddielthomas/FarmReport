# Inherited routes: who may use them

Report.Farm was cloned from RWR. Some older RWR parts are still in the API: the reports
engine, map layers, team rosters, the people directory, and the live chat and field rooms.
Before 2026-12-20 any signed-in person could use most of them, including a viewer or
someone limited to one supplier. Now each answers only to the roles that use it, and only
inside the caller's own customer.

## The rule

`INHERITED_ACCESS` and `inheritedRefusal()` in `app/api/v1/iam/teams.mjs` decide. Each
handler calls `allowInherited(req, res, rule)` first; `index.mjs` was not changed.

- Platform administrators (`platform:admin`, or the `platform.admin.all` permission) always pass.
- Report.Farm's own roles (owner, manager, viewer; `iam/team.mjs`) are refused unless a rule names them.
- Someone limited to one supplier's farms (`docs/core/suppliers.md`) is refused with
  `whole_account_only`, because these read the whole account. The people directory is the
  exception: it already leaves out other suppliers' people.
- A refusal is 403. A record of another customer is 404, as before (every query has `tenant_id`).

| Part | Routes | Who |
|---|---|---|
| Reports engine | `GET /reports`, `GET /reports/:id`, `POST /reports/:type` | `analytics:view`, `sales:manage`, `ops:manage` |
| Map layers, reading | `GET /gis/layers`, `/:id`, `/:id/features`, `/:id/download` | `sales:manage`, `ops:manage` (whole account); `customer:view` (only layers of their own leads) |
| Map layers, changing | `POST /gis/layers`, `PATCH` and `DELETE /gis/layers/:id` | `sales:manage`, `ops:manage` |
| Team rosters | `GET /iam/teams`, `GET /iam/teams/:id/members` (changes stay staff only) | `ops:manage` |
| People directory | `GET /tenants/me/users` | `account:owner`, `farm:onboard` (managers), `sales:manage`, `ops:manage` |
| Live chat, tenant-wide room | `chat:tenant:<id>` (carries every new conversation's subject) | permission `crm.chat.admin` (and platform staff) |
| Live chat, one conversation | `chat:join`, `chat:read` (membership is checked as well) | `sales:manage`, or permission `crm.chat.read`, `crm.chat.write` or `crm.chat.admin` |
| Live field room | the tenant-wide `field:tenant:<id>` room | `sales:manage`, `ops:manage`, or any `field.*` permission |

The role sets follow who uses each part in the older screens (`StaffAdmin`,
`OperationsDashboard`, `CustomerConsole`, `MapViewport`, `ProjectManager`, `FieldOpsPanel`)
and the REST gates in `index.mjs` (`/chat/*`, `/field/*`). They are cautious choices, not a
product decision: to open a part to Report.Farm managers, add `farm:onboard` to its line.

A customer-portal person (`customer:view`: the demo customer, the grower persona and
anyone invited through portal invites) reads only map layers tied to a lead they are a
contact of: their sign-in email on `sales.contact`, linked by `sales.contact_lead`, the
same walk as `customer/lib/scope.mjs`. A layer tied to no lead belongs to the account, so
they do not see it. They never upload, rename or delete.

The tenant-wide chat room is for chat administrators only because REST shows a
conversation only to its members and chat administrators (`chat/conversations.mjs`). Sales
and operations therefore no longer hear about a new conversation live; they see it when
the list is next loaded. Every connection also joins its own `chat:user:<user_id>` room,
so the relay can later send that news to members only (see "Not done").

The field room deliberately does not accept the chat permissions that the `/field/*` REST
gate accepts: it carries technicians' live positions, and `customer:view` holds `crm.chat.read`.

## Live connections

`app/api/v1/chat/socket.mjs`:

- Permissions are worked out at connection time the same way as for REST (`hydratePermissions`),
  and the supplier limit is read from `iam.user_profile`.
- A connection joins only the tenant-wide rooms its roles allow (`tenantRooms`). Conversation
  rooms still need membership as well.
- Outside development a browser may connect only from `CORS_ORIGIN` (comma-separated, `*`
  ignored) or `APP_ORIGIN` (`socketOrigins`, `originAllowed`). CORS does not cover WebSockets,
  so the Origin header is checked in `allowRequest`. A request without an Origin header is not
  from a browser; sign-in alone decides. `https://report.farm` and the localhost pages are no
  longer always allowed; localhost is added only in development.
- Roles are read once per connection. A role change applies when the person reconnects.
- Every minute (`SOCKET_RECHECK_MS`, tests use 500 ms) the session, when there is one, and
  the account's status are checked again. A connection of a suspended account is closed.

## Smaller fixes in the same files

- Reports engine: dates that are not dates, or a range that runs backwards, are refused with
  400 (they used to fail with 500). Titles are cut to 200 characters.
- Map layers: a `lead_id` must be a well-formed id of the customer's own lead (400 otherwise).
  An unreadable change body is refused with 400.
- Team members: `user_id` must be an id and `role` is `member` or `lead`.
- The router lets any 36 characters of hex and dashes through as an id. The handlers here
  (`/reports/:id`, `/gis/layers/:id…`, `/iam/teams/:id…`, `/tenants/:id`) now answer 404
  for one that is not a real id, instead of 500 with the database's error text.
- `PUT /tenants/:id` checks what it is given: `display_name` 1 to 200 characters, `plan` a
  plain key, `status` one of `active`, `trial`, `read_only`, `provisioning`. It no longer
  suspends or reactivates (400 `use_customers_suspend` / `use_customers_reactivate`).

## Tenant admin page (`/tenants.html`)

- Suspending a customer asks for a reason on the card (3 to 300 characters), then calls
  `POST /farm/customers/:id/suspend`; "Reactivate" calls `/reactivate`. These are the
  customers feature's routes (`farm/features/customers/feature.mjs`). They end the
  customer's sessions, refuse the account staff are signed in to or working in
  (`your_own_account`), ask before locking out Report.Farm staff who belong to it
  (`holds_staff`: the page offers "Suspend anyway"), and on reactivating clear a closed
  account's deletion date.
- Why not `PUT /tenants/:id` any more: a closed account is stored as suspended with
  `deleted_at` set. Reactivating it through PUT left `deleted_at` in place, so suspending
  it again later (for a late payment, say) made it due for erasure 30 days after closing,
  and while active it was missing from the Customers page. PUT now refuses both.
- Only a suspended customer shows "Reactivate". A trial customer shows "Suspend…". Reactivating
  sets the customer to active (a former trial does not go back to trial).
- The page shows an alert when the list cannot load (not only on 403) and a line when there
  are no customers. The New tenant dialog fits a 390 px screen.
- The customer dialog no longer calls `/tenants/:id/users` or `/tenants/:id/audit`, which do not
  exist. It says to switch to the customer and open Team instead. No new admin routes were added.

## Where people land after sign-in (owner, 2026-12-29)

- **Report.Farm's internal operations staff** (`ops:manage` with no customer farm access: neither `farm:view` nor `farm.portfolio.view`) land on the **staff dashboard** (`dashboard.html`). Example: `ops@acme-water.demo` as seeded (`ops:manage`, `dashboard:view`). `ops.coordinator` is not in the farm pack (it routes nowhere there, as before).
- **Customer admins and everyone with farm access** (`account:owner`, managers, viewers, buyers, growers, and a customer's own operations people such as `ops@demo-buyer.demo`, who carry `farm:view`) land on the **farm console** (`operations.html`).
- Where it is decided: `primarySurfaceByRole` in `packages/config/verticals/farm.yaml` (farm access is listed before `ops:manage`, which now names `dashboard.html`), generated into `app/public/role-gate-pack.js` and `app/src/crm/lib/solution-pack.generated.ts` by `scripts/gen-role-pack.mjs`, and read by `role-gate.js` and `auth-store.ts` (`primarySurfaceForRoles`, which the sign-in page uses through `landingFor`). Both now take the first matching entry **whose page the person may open**, so a start page is never one the gate sends them away from (before, `sales:manage` with `farm:view` would have been sent round in a loop once farm access came first).
- **Nothing is granted.** `roleSurfaceAllowList` is unchanged: the pages each role may open are what they were, and the API's permissions are untouched. The built-in fallback maps (used only if the generated pack is missing) are unchanged.
- **The staff dashboard degrades instead of calling what operations staff may not read.** `GET /tenants` (every customer) is for platform administrators, which is right: it lists other customers. `GET /crm/organizations` needs `crm.organization.read`, which `ops.manager` has never had (`120_iam_rbac_seed.sql`) and the `ops:manage` shim mirrors; that is a deliberate gap, not a mistake, so it is not granted. So, from the roles of the sign-in (`window.rwrDashboardAccess` in `dashboard.html`): for anyone but a platform administrator the account pill names their own account and opens no customer list, `/tenants` is not asked, and the Tenants link is not shown; organisation names are asked for only by `platform:admin` and `sales:manage`, otherwise a project shows its contact or no customer name. On `pm.html` the projects panel likewise does not ask for organisations, and has no "New client" button, for roles without `sales:manage`.
- Tests: `tests/unit/sign-in-landing.test.mjs` (each person, every mix of 11 roles for loops, the pack's allow list unchanged, the dashboard's calls), `tests/unit/role-spelling.test.mjs`.

## Tests

- `app/tests/unit/inherited-routes.test.mjs`: the rule, the rooms, the origins, the report dates.
- `app/tests/integration/inherited-routes.test.mjs`: per route (including `POST /reports/:type`
  and the layer download), an anonymous caller (401), a viewer and other wrong roles (403),
  another customer (404, absent, or 403 `tenant_mismatch` when picked by header), someone
  limited to one supplier (403), and the intended roles; ids that are not ids (404); the
  portal sees only its own leads' layers and changes none; changes refused to viewers; bad
  input refused; live rooms: who hears a new conversation and a technician's move; suspending:
  PUT refuses it, a reason is needed and recorded, reactivating closes the record, a closed
  account reactivated then suspended is not due for erasure, your own account is refused, and
  a suspended customer's open live connection is closed.

## Not done

- The map layer handlers still use the shared connection with a `tenant_id` filter on every
  query rather than `withTenantConn`. That is safe while limited people are refused, which they are.
- The production origin check is covered by unit tests only; the test server runs in development.
- `POST /iam/teams` and `PUT/DELETE /iam/teams/:id` are unchanged: staff only, checked in the handler.
- News of a new conversation goes to the tenant-wide room (`lib/chat-relay.mjs`, not this
  work's file). To give members that news live again, the relay should send
  `chat.conversation.created` to `chat:user:<id>` for each member; the rooms exist already.
- The grower portal's layer card (`GisLayersCard` on `CustomerDashboard`) still shows upload,
  rename and delete buttons to portal people; the server now refuses them with 403.
