# Sign-in, people and roles

Keycloak proves who someone is. Report.Farm decides what they may do. Signing in never
changes anyone's roles, and roles claimed inside a Keycloak token are ignored.

## How it works

1. `/login.html` sends people to Keycloak's own page (`GET /api/v1/auth/oidc/login`). We
   never see a password.
2. Keycloak returns a one-time code. The server swaps it for a signed token and checks the
   signature, issuer, audience and nonce, with PKCE and a state value tied to that browser.
3. The person must match an active row in `iam.user_profile`: by Keycloak id, or the first
   time by an email address Keycloak has confirmed. No row means no access.
4. The browser gets a random cookie that scripts cannot read. `iam.session` stores only its
   hash. Every request reloads the person, their roles and the customer's status, so
   removal or suspension applies to the next request. Live chat connections are rechecked
   every minute.

Sessions end after a day unused or a week in all. Requests that change something must carry
`x-report-farm: 1`, which another website cannot add. `lib/api.ts` does this.

Outside development the API refuses to start without sign-in settings or without https, and
demo sign-in tokens are refused.

## Roles

| Role | Can |
|---|---|
| Viewer | See farms, findings and reports |
| Manager | Also add farms, handle alerts, make reports |
| Owner | Also manage people and billing |

A manager or viewer can also be limited to one supplier's farms; the database then hides
every other farm from them (`docs/core/suppliers.md`). Owners are never limited.
`GET /auth/session` gives their `supplier_id` (null when they see every farm), so the menu
can hide what they cannot use.

Owners manage people at `/operations.html?view=team`. The plan's `users` limit is enforced,
and an account always keeps at least one owner. The bundles are `TEAM_ROLES` in
`api/v1/iam/team.mjs`.

The first person in an account (or Report.Farm's own staff) is added from the server:

    node --env-file=.env.local scripts/grant-access.mjs --customer demo-buyer --email a@b.com --name "Ann Bee" --role owner

`--role platform-admin` sees every customer. Use it for Report.Farm staff only.

## Development

    docker compose -f infra/auth/docker-compose.yml up -d

Keycloak is on http://localhost:8290 and every email it sends is caught at
http://localhost:8025. Set the `OIDC_*` values from `.env.example`; the development secret is
in the compose file. Without them the sign-in page offers only the demo accounts.

Tests: `tests/integration/sign-in.test.mjs` uses a stand-in Keycloak, so it needs no container.

## Before launch

- A Keycloak in production mode (`start`, not `start-dev`) with its own Postgres database,
  behind https. The realm file reads `APP_ORIGIN`, `API_ORIGIN`, `OIDC_CLIENT_SECRET` and
  `SMTP_*` from the environment. Use new secrets.
- An email-sending account. Without one, nobody can be invited or reset a password.
- Two-step sign-in for platform administrators (a Keycloak setting; not turned on yet).
- `TRUST_PROXY=1` only behind a proxy we control.

## The pilot access code

It used to be readable in a public script. It is removed from the site, and migration 343
revokes every existing code. The gate itself is off unless `ACCESS_GATE=1`. The codes are no
longer written in migrations, scripts or docs, and a database made outside development gets
no pilot codes, demo customers or demo people at all (`docs/core/demo-data.md`).
