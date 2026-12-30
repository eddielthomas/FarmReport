# Building a feature

A feature plugs in. It lives in its own folders and nothing shared is edited to add it. This is what lets many features be built at once. Read this whole page before starting, and `docs/12_CATALOGUE_AND_SWITCHES.md` for how features are switched on and sold.

## The five places a feature lives

| What | Where |
|---|---|
| Server code | `app/api/v1/farm/features/<name>/feature.mjs` (and more files beside it) |
| Database | `app/api/v1/db/sql/NNN_feat_<name>.sql` (a second one: `NNN_feat_<name>__more.sql`) |
| Screens | `app/src/crm/features/<name>/index.tsx` (and more files beside it) |
| Tests | `app/tests/unit/<name>*.test.mjs`, `app/tests/integration/<name>*.test.mjs`, stand-ins in `app/tests/fixtures/<name>*` |
| Notes | `docs/features/<name>.md` |

`<name>` is lower-case with hyphens and is the same everywhere.

## Server: `feature.mjs`

The default export says what the feature adds. `app/tests/fixtures/features/demo/feature.mjs` is a complete small example.

```js
import { ok, notFound, withTenantConn, farmOf } from '../../kit.mjs';

async function show(req, res, { farmId }) {
  const farm = await withTenantConn(req, (c) => farmOf(c, farmId, req.tenant.id));
  if (!farm) return notFound(res);              // not this customer's farm
  ok(res, { name: farm.name });
}

export default {
  name: 'my-feature',
  routes: [
    // path parts: literal, :name (an id), or :name(slug). Must start with /farm/.
    { method: 'GET', path: '/farm/farms/:farmId/my-feature', capability: 'my-feature', reading: true, needs: 'view', handler: show },
  ],
  workers: [{ name: 'refresh', everyMs: 600_000, run: async () => {} }],
  emails: { myFeatureNews: (vars) => renderEmail({ subject, preheader, title, blocks, cta }) },
  alertKinds: { 'my-feature': ['my-kind'] },
  on: { 'alert.created.v1': async (event) => {} },
  reports: { 'my-report': { capability: 'report.mine', scope: 'farm', build: async (req, { farmId, periodStart, periodEnd, input }) => ({ title, summary, body }) } },
};
```

**Routes.** Before your handler runs, the platform checks the capability (switched on, and in the customer's plan) and then the caller's role. `needs` is one of:

| needs | who |
|---|---|
| `view` | everyone in the account |
| `alerts` | managers and owners (act on alerts, change rules) |
| `setup` | managers and owners (add or change farms and zones) |
| `reports` | managers and owners (make and schedule reports) |
| `owner` | account owners |
| `operator` | Report.Farm staff only |

`reading: true` marks a route that only reads: it keeps working while the capability is paused. A route with no `capability` is allowed only with `owner` or `operator`, or as a `portability: true` route: a person downloading **their own** data, which keeps working whatever is switched on or in the plan (data portability is not sold). The loader refuses `portability` unless the route is a GET with `reading: true`, names no capability, is not `operator`-only, and is at `/farm/<your feature>/mine` or under it with no `:part` (whose data it is comes only from the sign-in); the platform refuses it with 403 `signed_in_person_required` when the sign-in has no person id. Your handler must still read only that person's rows (a row rule and its own `actor` filter). Never use it for something a plan sells. Example: `data-export`'s `/farm/data-export/mine` (docs/features/data-export.md). A route that copies one the platform already has never runs. Features cannot add routes outside `/farm/` or routes without sign-in; if you need one, say so in your report.

**Handlers** get `(req, res, params)`. `req.tenant.id` is the customer and `req.user` the person. Answer with `ok`, `created`, `badReq(res, 'reason_in_snake_case')`, `notFound`, `send(res, status, body)`.

**Workers** run only where `SCAN_WORKER=1`. Use `farmsWith(capability)` to find the farms to work on. One slow or failing farm must not stop the rest.

**Events** (`on`) are recorded by the database when things change (`348_events.sql`): `alert.created.v1`, `alert.updated.v1`, `report.created.v1`, `ingest.scan.completed.v1`. A handler gets `{ id, type, tenant_id, farm_id, payload, created_at }` for every customer, so it must check `access({ tenant: { id } }, capability, { farmId })` itself. It may see an event twice: make it safe to repeat. A new subscriber starts from the moment it first runs.

**Reports.** `build` returns `{ title, summary, body }`, or `{ empty: true }` when there is nothing to say (nobody is charged), or `null` when the farm is not the customer's. `scope: 'account'` reports have no farm. The body is stored whole and never recalculated. See "Reports" below.

### `kit.mjs`

Import from `../../kit.mjs` and your own folder only. It has the database (`withTenantConn`, `q`), answers, `recordAudit`, `access`, `farmOf`, `zonesOf`, `cropHealthByZone` (checked greenness readings per zone, only as far back as the customer's plan shows), `historyFrom` (the earliest date the plan shows: a feature that reads `farm.observation` itself must leave older readings out), `landOf` (soil, crop history, slope), `forecastOf` (hourly forecast), `farmsWith`, `raiseAlerts`, `closeAlert`, `queueEmail`, `renderEmail`, `hold`/`settle` (credits) and `actor(req)`. Read the comments in `app/api/v1/farm/kit.mjs`: they give each shape.

If the kit lacks something, do not reach into the platform's files. Write what you need in your own folder, or ask for it in your report.

## Rules

These are not style. Each exists because breaking it harms a customer.

**One customer never sees another's data.**
- Every query runs inside `withTenantConn(req, …)` and has `tenant_id = $n` in it.
- An id from the address or the body is checked to belong to the customer before use (`farmOf` returns null otherwise). Answer 404, not 403, so ids cannot be probed.
- Never take a tenant id from the request body. In workers and event handlers use `{ tenant: { id } }`.
- Some people see only one supplier's farms (`docs/core/suppliers.md`). On a request, pass `req` or `{ tenant: req.tenant }` to `withTenantConn`, never `{ tenant: { id } }`, or they would see every farm. `scopeOf(req)` from the kit says whether they are limited: refuse what would read as the whole account. A count that is an allowance or limit for the whole account (questions a day, things at once) must be counted with the kit's `acrossAccount(c, () => c.query(...))`, or each supplier's people would get an allowance of their own; return only the number from it. An account report kind (`scope: 'account'`) is refused to a limited person until it has a `report.<kind>` line in `ACCOUNT_VIEWS` (`app/api/v1/farm/supplier-scope.mjs`).
- Build SQL with parameters only. Look up by key with `Object.hasOwn`, never `obj[input]` alone.

**Nothing is invented.**
- A number we do not have is `null` and the screen says it is missing. Never fill a gap, never show zero for unknown.
- Say how a number was made and what it cannot tell. A forecast is called a forecast, an estimate an estimate.
- Thresholds you choose are starting points. Say so in your notes, with where they came from.
- Do not claim accuracy nobody measured. Do not diagnose: greenness falling does not say why.
- If something cannot be built honestly from the data we have, build the part that can, say plainly what is left out, and leave the rest.

**Decision D1: no image or model work in this app.** Build only on what is stored: greenness readings, forecasts, soil, crop history, slope, alerts, and free public data sources. No satellite image processing, no machine-learning models.

**Outside services.**
- Only free sources whose terms allow commercial use. Read the terms, and quote and link them in your notes. If the terms are unclear, say so and build the feature so the source can be swapped.
- Send only what is needed: a location rounded to two decimals (`farmOf` gives it), or the outline when a map lookup needs it. Never names, ids, emails or anything else about the customer. Identify as `ReportFarm`.
- Time out, cache, and keep the last good answer when a source fails. Say on screen when data is old.
- The base address comes from an environment variable so tests can point at a stand-in. Tests never use the network.
- No new npm packages. `fetch` and the libraries already in `app/package.json` only.

**Alerts and emails.**
- Raise alerts with `raiseAlerts`, with a `dedupKey` that is the same every time the same thing is seen. Declare the categories in `alertKinds`. Close them with `closeAlert` when the cause is over. Every alert shows on screen and, by default, is emailed to the people who get alert emails. Pass `email: false` for an alert that is for the screen only. An alert kind that must not be emailed until the owner approves gets a row in `platform.alert_kind_email` (off) in its migration, as `water-late` has (691): it is emailed only once the owner turns that switch on, on the control page. Kinds without a row are emailed as always.
- One alert per event, not per check. Nobody should get the same news twice.
- Email only people in the account, through `raiseAlerts` or `queueEmail`. Never an address typed by a user. An email about one farm passes `farmId` to `queueEmail`, so people limited to another supplier's farms are left out.

**Money.** If the catalogue gives your capability a credit price, set the credits aside with `hold`, do the work, and `settle` with what was used: nothing when it failed or was empty. Reports do this for you.

**Inputs.** Check type, range and length of everything. Refuse what you do not understand with 400. Limit list sizes.

## Database

- File name `NNN_feat_<name>.sql`; your number is given to you. Safe to run twice (`IF NOT EXISTS`, `ON CONFLICT DO NOTHING`). Only add; never change or drop what exists.
- Tables go in schema `farm`, each with `tenant_id UUID NOT NULL REFERENCES iam.tenant(id) ON DELETE CASCADE` and this, exactly:

```sql
ALTER TABLE farm.my_table ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_iso ON farm.my_table;
CREATE POLICY tenant_iso ON farm.my_table
  USING (tenant_id = current_setting('rwr.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('rwr.tenant_id', true)::uuid);
```

- Mark the catalogue row as built and give it honest wording. **Never set `state`**: switching on is the owner's decision.

```sql
UPDATE platform.capability SET built = true,
  summary = 'One plain sentence: what the customer gets.',
  limits_text = 'What it cannot do, and where it applies.'
 WHERE id = 'my-feature' AND NOT built;
INSERT INTO platform.capability_check (capability_id, gate, evidence) VALUES
('my-feature', 'tests', 'My feature tests, 2026-12-18.') ON CONFLICT DO NOTHING;
```

- Do not add catalogue rows, change `depends_on`, prices or plans unless your task says to. If you think one is needed, say so in your report.
- `344_zone_rules_and_alerts.sql` and `345_weather.sql` are good examples.

## Screens: `index.tsx`

```tsx
import { Droplets } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { apiGet } from '@crm/lib/api';
import { EmptyNote } from '@crm/components/farm/Panel';
import type { FeatureUi } from '../registry';

function MyPanel({ farmId }: { farmId: string }) {
  const q = useQuery({ queryKey: ['farm', 'my-feature', farmId], queryFn: () => apiGet<{ name: string }>(`/farm/farms/${farmId}/my-feature`) });
  if (q.isLoading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  return <p className="text-[13px]">{q.data.name}</p>;
}

const ui: FeatureUi = {
  name: 'my-feature',
  farmPanels: [{ id: 'my-feature', tab: 'water', order: 100, title: 'My feature', icon: Droplets, capability: 'my-feature', reading: true, Panel: MyPanel }],
};
export default ui;
```

A `FeatureUi` can have `farmPanels` (on a farm's page, in the tab you name: overview, crop, weather, water, land, reports), `homePanels` (the start page), `views` (a page of your own at `/operations.html?view=<view>`, with an optional top-bar link; `nav.When` is a wrapper drawn around that link that may hide it, for a link that depends on the person's own data: ask the server at most once per page load) and `reports` (the layout for a report kind). The types and their comments are in `app/src/crm/features/registry.tsx`.

The page draws the card and its title. Your `Panel` is only what goes inside. A panel is shown only to customers who can use its capability; the server still checks every request.

**Use what exists:** `apiGet/apiPost/apiPut/apiDel` and `ApiError` (`@crm/lib/api`), `useHasRole('alert:manage' | 'farm:onboard' | 'report:generate' | 'account:owner')`, `useCapability`, `creditPrice` (`@crm/lib/catalogue`), `Button` (`@crm/components/ui/button`), `Input`, `Label`, `EmptyNote`, and for reports `ReportDoc`, `ReportSection`, `reportDay` (`@crm/components/farm/ReportDoc`). Good models: `WeatherPanel.tsx`, `LandPanel.tsx`, `AlertList.tsx`, `ZoneRules.tsx`, and `Season` in `CropHealthPanel.tsx` for a small chart.

**How screens must be:**
- Plain words, short sentences, said to the reader ("your field"). No jargon, no internal ids or code names, no "N/A".
- US units: acres, °F, inches, mph. Dates as "Dec 18".
- Always handle loading, failure (`role="alert"`) and empty, each with words that say what to do next.
- Works at 390 px wide with no sideways scroll of the page. Wide tables scroll inside their own box.
- Colors only from the theme: `var(--fg)`, `--fg-muted`, `--border`, `--border-strong`, `--surface`, `--surface-sunken`, `--accent`, `--risk-high`. Text 13 to 14 px, small print 12 px, numbers `tabular-nums`.
- Never color alone: a status has words. Every input has a label. Buttons say what they do. Hide buttons the person's role cannot use.
- A change is confirmed in words on the page. A destructive one asks first, in the page, not with a browser dialog.

## Reports

- The body is plain JSON holding everything the page needs. It must not hold ids, people's names or notes: outsiders read reports through shared links.
- Include only what the customer's own capabilities provide. List what is missing in `missing` and where every fact comes from in `sources`, then draw them with `ReportDoc`.
- It must print: no fixed heights, `break-inside-avoid` on blocks that belong together.
- `app/api/v1/farm/report-field.mjs` and `app/src/crm/pages/farm/FieldReport.tsx` are the model.

## Tests

- Rules that decide something go in pure functions with unit tests: `node --test tests/unit/<name>.test.mjs`.
- Everything through the API goes in an integration test, run on its own throwaway database:

```
node scripts/dev/test.mjs --features <name> tests/integration/<name>.test.mjs
```

- `tests/integration/harness.mjs` gives `start`, `stop`, `login(persona, 'demo-buyer')`, `raw`, `db`, `square`, `giveReading`, `fakePort(k)`. Personas: `owner`, `manager`, `viewer` (the three real roles), `admin` (staff). `login('owner', 'acme-produce')` is another customer. The demo customer has one farm with one zone.
- Features are off in a new database. Switch on what you need, including what it depends on: `UPDATE platform.capability SET state = 'on' WHERE id = ANY($1)`.
- Stand-ins for outside services listen on `fakePort(1)`, `fakePort(2)`…; set the feature's base-address variable before importing the harness. `tests/fixtures/fake-nws.mjs` and `tests/integration/weather.test.mjs` show how.
- Every feature's tests must show: another customer gets 404 on every route; a viewer cannot change anything; off means refused and nothing fetched; paused keeps reading working; bad input is refused; running twice changes nothing; missing data stays missing.
- Type-check your screens: `node scripts/dev/typecheck.mjs src/crm/features/<name>`.

## Working beside others

Other people are building other features in this same folder at the same moment.

- Create and edit files only in your five places. Read anything; change nothing else. If the platform must change for your feature, do not do it: describe the change in your report.
- Never run a git command that changes anything (add, commit, stash, checkout, reset, clean, restore). Never run `npm install`, `npm test`, `npm run build`, `npm run migrate`, docker, a dev server or a browser. Run tests only with the two commands above.
- Do not touch the development database. Tests make their own.
- Put scratch files in the system temp folder, not in the repo.
- A test may fail because of someone else's half-finished file. If the error names a file that is not yours, wait a minute and run again; do not fix it.

## Done means

- Unit and integration tests pass with the commands above, and the type-check shows no errors in your folder.
- `docs/features/<name>.md` says: what it does; how each number is made; each outside source with its terms quoted and linked; thresholds and where they came from; what was left out and why; any settings.
- Your report lists every file you made, anything you need from the platform, and anything you are unsure of. Say what you did not verify. A feature reported honestly as half-built is worth more than one reported as finished that is not.
