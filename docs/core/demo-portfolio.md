# Demo portfolio of public reference farms ("demo-portfolio")

Built 2026-12-21 in the worktree `demo-portfolio`. Not committed, not pushed. This is the
infrastructure for the sales demonstration described in the approved plan: seven demo
accounts, one per plan, holding real, well-known farms that are clearly marked as **not
customers**.

Owner decisions this follows: the demo runs on this machine only; real property names may
appear, but every farm page, report and shared link of a demo farm carries "Public
reference property, not a customer"; no simulated numbers are shown as measured; nothing is
sent to anyone.

## What was built

| Part | Where |
|---|---|
| The switch and its rules (pure, tested) | `app/api/v1/platform/demo-portfolio.mjs` |
| Start-up guard: `DEMO_PORTFOLIO` refused outside development | `app/api/v1/lib/hardening.mjs` (`DEV_ONLY`) |
| Tables | `app/api/v1/db/sql/640_demo_portfolio.sql` |
| Loader | `app/scripts/demo/load-portfolio.mjs`, its target rule `app/scripts/demo/target.mjs` |
| Banner component | `app/src/crm/components/farm/PublicReferenceBanner.tsx` |
| Banner on the farm page | `app/src/crm/pages/farm/FarmDetail.tsx` |
| Banner on every report and every shared link | `app/src/crm/pages/farm/ReportView.tsx` |
| Banner on the home farm list and the buyer portfolio | `app/src/crm/pages/farm/MyFarms.tsx`, `PortfolioDashboard.tsx` |
| Banner data from the server | `farm/farms.mjs` (list, get, create, update), `farm/reports.mjs` (get), `farm/report-share.mjs` (shared link); the report query is `referenceSql` in `platform/demo-portfolio.mjs` |
| Banner in report and alert emails | `farm/report-schedule.mjs` (`queueReportEmails`), `farm/alert-emails.mjs` (`queueAlertEmails`), `email/templates.mjs` (`farmReport`, `farmAlert`) |
| Staff "Switch demo plan" menu | `app/src/crm/components/shell/DemoPlanMenu.tsx`, shown from `TopNav.tsx` |
| Its list of demo accounts | `app/api/v1/farm/features/demo-portfolio/feature.mjs` (`GET /farm/demo/accounts`) |
| Tests | `app/tests/unit/demo-portfolio.test.mjs`, `app/tests/integration/demo-portfolio.test.mjs`, fixtures in `app/tests/fixtures/demo-portfolio/` (three invented test properties, not real farms) |

## The switch

`DEMO_PORTFOLIO=1` together with `NODE_ENV=development`. Off by default. Outside development
the API refuses to start with it set to anything but empty or `0` (it is in `DEV_ONLY`, like
`ALLOW_DEV_LOGIN`). Without the switch:

- the loader refuses to write (exit 2, one `refusing:` line, no connection made);
- the feature adds no route, so `/farm/demo/accounts` answers 404 and the staff menu draws
  nothing.

**Choice made without the owner:** the banner itself is *not* behind the switch. A farm
marked as a public reference property always shows it, switch or no switch, because the
label is what keeps a real property from looking like a customer. Without the loader no farm
is ever marked, so customers' databases never show it.

## The seven accounts

| Scenario | Account | Plan set on the account (`iam.tenant.plan`) |
|---|---|---|
| trial | Demo: Trial | trial |
| basic | Demo: Basic | starter (Basic) |
| pro_160 | Demo: Pro 160 | growth (Pro) |
| pro_640 | Demo: Pro 640 | growth (Pro) |
| pro_2000 | Demo: Pro 2000 | growth (Pro) |
| business | Demo: Business | enterprise (Business) |
| buyer | Demo: Buyer | buyer |

- Short names `demo-plan-<scenario>` (`demo-buyer` is already the development seed's customer).
- The plan is set directly on the account. No Stripe customer or subscription is made, no
  price or plan is changed. The three Pro accounts share the Pro plan: the app has one Pro
  plan with acre price bands, and the band an account would pay is worked out from its land.
- Each account has a "Demo owner" and a "Demo viewer" at `owner@demo-plan-<scenario>.demo-portfolio.invalid`
  and `viewer@…`. `.invalid` can never receive mail (RFC 2606). They have no Keycloak
  account, so nobody can sign in as them; staff look in with the staff switch.
- Each account is marked in `platform.demo_account` (tenant, scenario), so all of them can be
  found and removed in one step.

## The loader

```
# a database of its own for the demo (recommended name: farm_demo_test), made once:
psql -h localhost -p 5444 -U farm -d postgres -c "CREATE DATABASE farm_demo_test"
PGDATABASE=farm_demo_test NODE_ENV=development node --env-file=.env.local api/v1/db/migrate.mjs

# check the property files (connects to nothing):
node scripts/demo/load-portfolio.mjs --check --manifests D:/Projects/FarmReport/demo/portfolio

# load (run again any time; it changes only what changed):
DEMO_PORTFOLIO=1 node --env-file=.env.local scripts/demo/load-portfolio.mjs --database farm_demo_test --manifests D:/Projects/FarmReport/demo/portfolio

# remove every demo account and everything in it:
DEMO_PORTFOLIO=1 node --env-file=.env.local scripts/demo/load-portfolio.mjs --database farm_demo_test --remove

# the API on the demo database, with the staff menu:
PGDATABASE=farm_demo_test DEMO_PORTFOLIO=1 node --env-file=.env.local api/server.mjs
```

Node's `--env-file` does not override a variable already set in the shell, so `PGDATABASE=…`
on the command line wins over `.env.local`. Check the log names the database you meant. The
migration with `NODE_ENV=development` also brings the development seed customers
(`demo-buyer`, `acme-produce`); they are harmless there. `--manifests` defaults to
`<repo>/demo/portfolio`; inside a worktree that folder does not exist, so give the path.

**Where it may write** (`scripts/demo/target.mjs`, tested):
- only with the switch on (`DEMO_PORTFOLIO=1` and `NODE_ENV=development`);
- only the database named with `--database`; `PGDATABASE` alone is never enough;
- only a Report.Farm database name (`farm`, `farm_test`, `farm_<name>_test`, the rule in
  `scripts/lib/safety.mjs`), never port 5434;
- only on this computer: `localhost`, `127.0.0.1` or `::1`. `FARM_SCRIPT_ALLOW_REMOTE_DB` does
  **not** lift this for demo data;
- `farm`, the development database, only with `--dev`.

Because of the name rule, a separate demo database has to be called `farm_<something>_test`.
`farm_demo_test` is safe from the test runner, which only drops `farm_test` and
`farm_s<N>_test`. If you would rather call it `farm_demo`, `scripts/lib/safety.mjs` needs a
change that is not mine to make.

**What it makes per property file** (in one transaction: all or nothing):
- one farm in the account of the file's `plan`, named as the file says; its outline is all
  the parcels together; its acreage is measured by PostGIS on the globe;
- each parcel as a parcel (a MultiPolygon parcel becomes "<name> (part 1)", "(part 2)"…);
- each zone as a zone: `type` is the zone's kind, and its kind, crop, source, source URL,
  licence, confidence and "why" are kept in `farm.public_reference_zone` (the zone table has
  no metadata column; this was added beside it instead of altering `farm.zone`);
- for the buyer account, each property is one supplier's farm, under a supplier named
  "<property> (public reference)";
- a `farm.public_reference` row: the label, country, region, published and mapped acres with
  their sources, the acreage note, the parcels' sources, licences, confidence, why and
  retrieval date, what is missing, the sources tried, and the geometry version;
- `farm.public_reference_version`: every geometry the farm has had, numbered.

**Running twice changes nothing** (tested by comparing every row and its change time). A
changed file updates its farm:
- words only (notes, sources, names): the same geometry version;
- a changed outline: the next geometry version, kept beside the earlier ones. Parcels are
  replaced. A zone whose outline is unchanged keeps its id and its readings; a zone whose
  outline changed is made anew, so readings taken on the old outline are never shown as
  the new one's. Zones that left the file are removed. Zones people drew by hand stay.
- a property whose `plan` moved to another account is refused: run `--remove`, then load.

**What it refuses or changes in a file** (`checkManifest`, tested):
- text the format asks for is checked for being there, not for length: a long licence note
  or source description is fine. Only text over 10,000 characters (200 for names) is refused,
  and then as "too long (N characters; at most M)", never as "missing";
- anything missing or not understood (the label must be exactly "Public reference property,
  not a customer"; `public_reference` must be `true`; each parcel and zone needs a source,
  URL, licence, confidence and why; rings must be closed lon/lat). Every problem in every file
  is listed and nothing is loaded;
- an outline PostGIS finds invalid (for example self-crossing) is refused, never repaired;
  all of them are listed before anything is written;
- a zone given as a MultiPolygon becomes one zone per part ("<name> (part 1)"…), because a
  zone is one polygon in the database;
- zone names used twice are numbered in file order ("Building", "Building (2)"…), because
  names are how a zone is found again when the file changes. Names written in the file keep
  their name;
- a height given as a third coordinate is dropped.
- It only *notes* (never changes) mapped acres that differ by more than 2% from what it
  measures, zones more than 1% outside the parcels, and accounts holding more than their plan
  allows. It does not resize anything.

**Removing** (`--remove`): every account in `platform.demo_account` is erased with the same
code that erases a closed customer (`eraseAccountData` in `iam/close-account.mjs`): every row
it owns, table by table. Append-only records (the audit log, written when staff look into a
demo account) refuse deletion on purpose; such an account's row then stays, renamed
"Erased account", and is closed (`suspended`, `deleted_at` set) so nobody can use it. Nothing
outside the demo accounts is touched (tested by comparing every other customer's tenants,
people, farms, zones, suppliers and reports before and after).
Files staff uploaded inside a demo account (under `tenant=<id>/` in the field bucket) are
removed too, as `close-account.mjs` does for a closed customer, but only when
`MINIO_ENDPOINT` is set and is this computer; otherwise the loader says so and lists the
accounts. A failure there is reported, not fatal (the database is already clean).

## The banner

"Public reference property, not a customer. Outlines: <verified|estimated> from <sources>."

- **verified** only when every parcel is verified; one estimated parcel makes it
  "estimated", so the banner never claims more than its weakest part.
- `<sources>` are the parcels' dataset names, without repeats; more than four are shortened
  to "A, B, C, D and 2 more".
- The words are made on the server (`referenceLine` in `platform/demo-portfolio.mjs`); the
  page, the report, the shared link and the email all show that one sentence.
- It carries no ids, so it is safe on a shared link. A shared link of any other report
  answers exactly as before (no new key).
- Where it shows: the farm page (under the header), the report page above every report kind
  (the field report, the executive summary, every feature report, and the older plain form),
  shared report links, printed reports (it is not hidden in print), scheduled report emails
  and alert emails (a panel at the top), the home farm list and the buyer portfolio page (a
  banner at the top, one per distinct sentence, and a short "Public reference property, not
  a customer" tag under each such farm's name). Tested: it shows for demo farms and is null
  or absent for every other farm, report, link and email.
- **Reports about a whole account** (command, attention, land, executive, a supplier's part)
  have no farm. They carry the banner when the account holds any public reference farm,
  with the sources of all of them, "verified" only when every one is (`referenceSql`). The
  wording stays the owner's singular sentence, so every place says the same words. A
  customer's account holds no such farm, so its account reports never show it (tested).
- The operations command center page draws no farm names yet ("Nothing to show yet"), so it
  needs no banner; when it is built, its report already carries one.
- Still without it: data exports and anything else not listed above.

## The staff menu

"Switch demo plan" sits beside the account switch in the top bar. It shows only to platform
staff (`platform:admin`), and only while the switch is on (otherwise its list answers 404 and
it draws nothing). Choosing an account does what the staff account switch does: it sets the
current account and opens the home page. `GET /farm/demo/accounts` is `needs: 'operator'`:
any other caller gets 403 (tested with the switch on and off).

## Tests

- `node --test tests/unit/demo-portfolio.test.mjs`: the switch and the start-up guard in
  every environment, every loader refusal (as rules and by running the script with bad
  settings, which must exit 2 without connecting), the property file rules, the banner's
  words, the email with and without it, the menu route with the switch off and on.
- `node scripts/dev/test.mjs tests/integration/demo-portfolio.test.mjs`: on a throwaway
  database, the loader makes the seven accounts and the fixture farms; loading twice changes
  nothing; a changed file updates words, then makes geometry version 2 and keeps the
  unchanged zone's id; an invalid outline is refused with nothing written; the banner on farm
  pages, reports, shared links and emails of the demo farm and never on a customer's; the
  menu's list 404 with the switch off, 200 for staff and 403 for an owner with it on, and the
  staff switch into a demo account; removal removes every demo row and nothing else.
- Also run, still passing: all unit tests, and the change-alerts, weather, livestock,
  suppliers, field report, executive report, report library, farm settings and boot
  hardening integration tests.
- The screens were not run in a browser (not allowed here). Their show-or-hide rules are cut
  from marked pure parts of `PublicReferenceBanner.tsx` and `DemoPlanMenu.tsx` and tested
  (the `join-screens.test.mjs` method); the layout at 390 px and in print is not checked.

## The property files today (checked 2026-12-21, read only)

`--check` on `D:/Projects/FarmReport/demo/portfolio`: 14 files, all pass the file rules
(after the review fix: RF-11's long licence notes and RF-14's long source names were refused
as "missing" by length caps the format does not set; the caps were removed).
A trial load of them into a throwaway test database (then dropped):
- **RF-07 (Opus One) is refused**: zone "To Kalon west - vineyard block 11" crosses itself
  (PostGIS: Self-intersection near -122.41645, 38.43613). Its author needs to fix the
  outline; the loader will not repair it, and while it is invalid the whole load stops.
- The other 13 loaded, and a second run changed nothing. Notes it gave: Demo: Trial holds 2
  farms and 38 zones (plan: 1 farm, 3 zones); Demo: Basic 2 farms, 16 zones, 27 acres (plan:
  1 farm, 10 zones, 25 acres); Demo: Pro 2000 about 2,323 acres (plan: 2,000). The app will
  show these accounts as over their limits. Which property goes in which plan was decided in
  the files, not here.
- RF-09 has 262 zones after its MultiPolygon zones were split.

## For the owner

- **Trial account clock.** The trial account's 14 days start when the loader makes it. After
  that the app shows the trial as ended. To restart it: `--remove`, then load again. A trial
  also needs a card check before it draws zones or runs scans; the loader writes the zones
  itself, but scans for that account follow the app's rules.
- **No readings are made here.** The loader writes outlines only. Greenness readings come
  from the app's own reader when scans run, as for any farm, and only for capabilities you
  switch on. Nothing is simulated.
- **Restart the API after loading or removing**, so its account cache sees the change.
- **Migration 640 is a core migration**, not a demo seed: it makes empty tables in every
  database, production too. Nothing writes to them outside the loader. The farm, report and
  shared-link queries now join `farm.public_reference`.
- **Not done, needs a decision:** `docs/core/boot-hardening.md` lists the development-only
  settings; `DEMO_PORTFOLIO` is now one of them but that page was not edited (another
  engineer's notes). The database name rule (see above).
- Nothing was switched on, no price or plan was changed, nothing was sent anywhere. The
  development database `farm` was not touched.
