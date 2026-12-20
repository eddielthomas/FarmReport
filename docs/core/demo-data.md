# Demo data stays out of real databases ("demo-data")

Built 2026-12-20 on branch `wave3/demo-data` (package P5; audit R5 and 0.6).

## What changed

A new database made **outside development** gets no demo customers, no demo people (and so
no demo platform admins) and no pilot access codes. Development databases and the test
databases are made exactly as before, with `demo-buyer`, `acme-produce` and the old
`demoville-a` / `acme-water`, and the dev logins (`owner`, `manager`, `viewer`, `admin`, …)
keep working.

## How

- **The rule** (`app/api/v1/db/demo-seed.mjs`): demo data goes in only when
  `NODE_ENV=development` at the moment the database is migrated. Anything else
  (production, staging, unset) gets none.
- **The mark.** A migration that only adds demo rows has the line
  `-- demo-seed: development databases only (...)` in its header (it counts only in the
  first 5 lines). A marked file must hold no schema change (`CREATE`, `ALTER`, `DROP`,
  `GRANT`, `REVOKE`, `TRUNCATE`, `COMMENT ON`): outside development it is skipped for good,
  so a schema change there would never reach production. The unit test fails if one does.
  These are
  `099_seed_demo`, `100_demo_accounts`, `148_access_code_seed`, `149_access_code_stardate`,
  `299_farm_seed_demo`, `300_farm_demo_accounts` and `301_farm_demo_tenants`.
- **The runner** (`app/api/v1/db/migrate.mjs`): outside development a marked file is not run,
  but it is recorded in `public._migrations` as done. So a production database can never
  pick the demo rows up later, even if it is once started in development mode by mistake.
  Every migration also runs with `farm.seed_demo` set to `on` or `off` for its transaction.
  The runner logs every demo file by name with the database it is in: `seeding DEMO data
  into <db>` or `skip demo data ...; <file> is recorded as done in <db> and will never run
  there`, so a run in the wrong mode shows in the log.
- **One mixed migration.** `163_org_hierarchy.sql` creates real tables and also the demo org
  `lone-star-water`; its demo block now returns early unless `farm.seed_demo` is `on`.
- **The rest need nothing.** `005`, `165`, `166`, `320` and `341` only touch the demo
  customers when they exist, so with no demo customers they do nothing.

### Why editing old migrations is safe here

`migrate.mjs` remembers applied migrations **by file name only**: no checksum, no comparison
of contents. A database that has already applied a file never reads it again. So:

- the development database (`farm`) and any other existing database are unaffected: every
  edited file is already recorded there, and nothing new is added for them;
- only databases made from now on see the change.

No new migration was needed.

## The pilot access code

The plaintext codes are gone from the working tree: the comments of 148 and 149, the label
149 stored with the code, `app/scripts/qa-s10b-gate.mjs` (it now reads `QA_PLATFORM_CODE` and
`QA_TENANT_CODE`) and `docs/_STATUS.md`. Only the SHA-256 hashes remain in 148 and 149, and
every code is revoked by 343 anyway. The unit test checks every word of every text file in
the repository (leaving out `node_modules`, `.git` and build output) against those hashes,
so a code written down again anywhere fails the test.

**The hashes are not a secret.** They are unsalted SHA-256 of short codes that follow a
guessable pattern, with the customer names beside them, so anyone with the repository can
recover the codes by guessing (the unit test does exactly that, with the words of the tree).
They are safe only because every code is revoked. Never un-revoke or reuse them. A future
pilot code must be long random text (at least 128 bits), or be hashed with a server-side
key (HMAC) in `api/v1/access.mjs`, so a hash in the repository cannot be reversed.

Still there, and left for the owner:

- **git history** (the old commits still hold the codes). Rewriting history is the owner's call;
  the codes are revoked, so leaving it is defensible.
- **existing databases** keep the row label 149 wrote, which contains the code. The
  development database was deliberately not touched. Any other database made before this
  change can be fixed with
  `UPDATE iam.access_code SET name = 'Pilot — Platform Global' WHERE code_hash = 'f48780b7…'`.
  A migration doing this was **not** added: it would change the development database, which
  this change must leave untouched. If the owner wants it, it is a one-line, idempotent
  migration that is not marked `demo-seed`.

## For developers

- A **new development database** must be migrated with `NODE_ENV=development` (the
  `.env.local` used by `npm run api:dev` / `api:migrate` already sets it). Migrated
  without it, it is made like production: no demo customers, and the demo logins answer
  `unknown_tenant_slug`. Drop it and migrate again with the setting.
- **The other way round.** If an *existing* development database (such as `farm`) is ever
  migrated without `NODE_ENV=development` (say PG settings exported in the shell and
  `node api/v1/db/migrate.mjs` run without `--env-file`), any demo seed it had not applied
  yet is recorded as done and skipped (the log says so, by name). To run it after all:
  `DELETE FROM public._migrations WHERE filename = '<file>';` then migrate again with
  `NODE_ENV=development`.
- A new demo seed: put it in its own migration with the `-- demo-seed` line in the header,
  or inside a mixed migration guard it with
  `IF current_setting('farm.seed_demo', true) IS DISTINCT FROM 'on' THEN RETURN; END IF;`
  in a `DO` block. Update the list in `tests/unit/demo-seed.test.mjs`.
- Tests: `tests/unit/demo-seed.test.mjs` (the rule, the mark in the header only, no schema
  change in a marked file, no plaintext codes anywhere in the tree) and
  `tests/integration/demo-seed.test.mjs` (a production-mode database gets none of the demo
  rows, not even after a later run in development, and the log names every skipped file;
  the harness database keeps them and the demo logins work on both demo customers).

## For the owner

- **Is there already a production database?** If one was made before this change it has
  the demo customers and their platform-admin people. Dev sign-in is refused outside
  development, so nobody can sign in as them, but they would show on staff pages. A
  clean-up script was not written (nothing says such a database exists); say if one is
  needed.
- **A demo account for sales demos in production?** The cautious choice was taken: none.
  If wanted, add a real customer with `scripts/grant-access.mjs` rather than the dev data.
- **Git history** still holds the old (revoked) pilot codes; see above.
- **One switch decides.** Demo people (including demo platform admins) go into a new
  database whenever it is migrated with `NODE_ENV=development`. Running `npm run api:migrate`
  (which loads `.env.local`) against a new production database by mistake would seed them.
  A second opt-in (for example `FARM_DEMO_SEED=1`) was considered and not added: it would
  need `.env.local` changed on every developer machine, and a dev database migrated without
  it would silently skip future demo seeds for good. The loud log line is the guard for now.
  Say if you want the second switch.

## Review follow-up (2026-12-20)

Fixed: the `_STATUS.md` front-door step (no code to enter), the mark now counts only in the
header and a marked file may hold no schema change (tested), the plaintext guard covers the
whole repository, the runner logs every demo file by name and database (tested), and these
notes now cover the hashes, the reverse case and the single switch.
Not done, by choice: a migration relabelling the 149 row in existing databases (would touch
the dev database) and a second opt-in switch (see above).
