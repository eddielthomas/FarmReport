# Notify when ready

Written 2026-12-18, finished after review the same day. Its 22 unit tests and 12 database tests pass (see "Not verified" for what they do not cover). It has no catalogue entry and no switch of its own: it answers the "Tell me when it's ready" button that is already on every coming-soon item.

## What it does

A person presses "Tell me when it's ready" on something that is coming soon. The platform keeps that in `platform.capability_interest`. Until now nothing ever told them.

A worker now looks every ten minutes for people who asked and whose account can use the thing. It emails each of them once. The email says what is ready, gives the catalogue's one-line summary, and has a button to the Features page.

- **Who is emailed:** the person who pressed the button. Nobody else in their account.
- **Only active members:** someone removed from the account gets nothing. If they are given access again later and the thing is still usable, they are told then.
- **Only when they can use it:** the question is `platform.access()` for their account, the same answer the Features page shows. So nothing is sent while the item is coming soon, in testing for other customers, paused, retired, waiting on something it depends on, or outside their plan. Hidden items and suspended accounts are skipped too.
- **In testing counts.** A customer chosen as a tester can use the item, so they are told. The email then says "is ready for you to try" and that it is still being tested and may be on for only some of their farms. The same wording is used when the item itself is on but something it needs (at any depth) is still in testing for that account.
- **Once per request:** `told_at` on the request records it. Pressing the button twice, running the worker twice, two workers at the same moment, or pausing and resuming the item never sends a second email. Un-pressing and pressing again is a new request, and it is answered again (within ten minutes if the item is usable). The button also accepts a press on something that is already usable; that person then gets the email too.
- **What it promises:** "It is now on in your account", not "you can use it". Access is decided per account; a viewer who asked about something only managers can set up can see it but not change it.
- **Several at once:** when more than one thing became usable for the same person since the last run, they get one email that lists each with its own line.
- **Taking it back:** un-pressing the button before the item is ready removes the request, so no email.

## How it works

| What | Where |
|---|---|
| The worker, its three queries and the email template | `app/api/v1/farm/features/notify-ready/feature.mjs` |
| The wording, and the order of marking and emailing (no database in it) | `app/api/v1/farm/features/notify-ready/rules.mjs` |
| The `told_at` column | `app/api/v1/db/sql/470_feat_notify-ready.sql` |
| Tests | `app/tests/unit/notify-ready.test.mjs`, `app/tests/integration/notify-ready.test.mjs` |

There are no routes and no screens.

**Which connection writes what.** `platform.capability_interest` belongs to the operator. A customer's connection (`farm_app`) may add and remove its own rows there but has no UPDATE (`340_platform_catalogue.sql`). So:

- finding who is due, and writing `told_at`, use the plain connection (`q`);
- the email is queued through the kit's `queueEmail`, on the customer's connection, like every other email. `queueEmail` itself only mails active people in that account.

**Order of the two steps** (`tellOne` in `rules.mjs`). The kit gives a feature no way to do both in one transaction, so they are two steps:

1. Mark the request as told. Of two workers that found the same person, only one gets the rows.
2. Queue the email. If that fails, or nobody was queued because the person left a moment ago, the mark is taken back and the next run tries again.

This is "never twice", not "always once". If the server stops in the moment between the two steps, that one person is recorded as told and gets no email. It is a few milliseconds per person. See "Needs from the platform".

**The email is written when it is sent**, not when it is queued, so a corrected wording also applies to mail still waiting. The name and summary in it are the catalogue's as they were when it was queued.

## Numbers and thresholds

There are no measured numbers in this feature. Two values were chosen and are starting points:

- **Every 10 minutes** (`EVERY_MS` in `feature.mjs`). Chosen so that people hear soon after a switch-on without the worker being busy. Nothing depends on it being exact.
- **200 people per run** (`PEOPLE_PER_RUN`). A bound on one run's work. Anyone beyond it is told on the next run, oldest request first.

## Outside sources

None. Nothing is fetched and nothing leaves the server except the email itself, which goes through the platform's own email queue.

## Settings

- `APP_ORIGIN`, then `PUBLIC_BASE_URL`: the address the button in the email points at. Without either it is `https://report.farm`. The alert emails use the same two.
- `SCAN_WORKER=1`: workers run only on a server that has this, as for scans.
- `RESEND_API_KEY`: the platform's email setting. Without it a live server keeps the message as failed instead of sending it.

## Decisions taken without the owner

Each is easy to change, and where is noted.

- **No switch of its own.** The task gave it no catalogue entry, so it runs wherever workers run. What triggers an email is the owner switching something on, choosing a tester, or a customer changing plan.
- **The first run catches up.** Anyone who asked earlier and can already use the thing is told on the first run. They were never told, which is the fault this feature fixes. To skip the backlog instead, set `told_at` on those rows before the worker first runs.
- **Never twice, even if the item goes away and comes back.** If something is taken back to coming soon after people were told, their button still reads "We'll tell you" (the request is still there), but they are not told a second time. They can un-press and press again to ask afresh. To tell them again automatically, clear `told_at` when access goes back to `not_released`. The same holds for a tester told during testing: if the item goes back to coming soon and is later switched on for everyone, they are not told again. **The owner should decide this one**: keep "never twice" (and have the platform show the button as answered once `told_at` is set, see below), or clear `told_at` when the item is withdrawn so they hear again.
- **Testers are told**, with honest wording, and are not told again when it is switched on for everyone.
- **One email per person per run**, not one per item, so a release day or a plan upgrade does not send someone a string of emails.
- **The link goes to the Features page** (`/operations.html?view=features`). The server does not know which screen an item lives on: screens are registered in the browser. The Features page is the one address that is right for every item, and it shows the item's limits and price. Change `featuresLink` in `rules.mjs` when there is something better.
- **No waiting period.** An item switched on by mistake and switched off within minutes may already have emailed people. Emails cannot be recalled. This includes mail still waiting in the queue: access is checked when the email is queued, not again when the queue sends it, so an item switched off between those two moments (normally well under a minute) still gets its "is ready" email. Closing that needs the platform (below).
- **No opt-out setting.** The person asked for this one email. Un-pressing the button is the way to stop it.
- **Staff are skipped.** `queueEmail` never mails platform staff, so their requests are not picked up.

## What was left out, and why

- **A link straight to the item.** Needs the platform to say where each item lives (see below).
- **Price or limits in the email.** The task asked for the summary and a link. The Features page shows both.
- **Telling people that something was withdrawn, paused or retired.** Not asked for.
- **A record of the email on the control page.** `told_at` is stored but no page shows it.

## Needs from the platform

- **A way to mark and queue together.** Either a plain-connection transaction helper in the kit that `queueEmail` can run in, or a `queueEmail` that takes a key and refuses a second email with the same key. That would close the short gap described above.
- **An address per catalogue item.** For example an `id` on each row of the Features page so `#<item>` scrolls to it, or a path stored with the item. Then the email could link straight to it.
- **A check at send time, or a way to withdraw queued mail.** Either let a feature's email template decline at send time after a database check (templates are synchronous and see only their own data today), or let a feature remove its own queued rows from `email.outbox`. The worker could then drop queued "is ready" emails whose items were switched off before they went.
- **Refusing a press on something already usable.** `POST /farm/catalogue/:id/interest` accepts it today, and the worker then answers it. Harmless (only the presser is mailed), but the platform could refuse it instead.
- **The button's wording after someone was told.** `GET /farm/catalogue` reports `interested` as long as the request exists. If an item returns to coming soon, the button reads "We'll tell you" for someone who will not be told again. Either report `interested` only while `told_at` is empty, or decide they should be told again.

## Not verified

Verified on 2026-12-18: `node --test tests/unit/notify-ready.test.mjs` 22 of 22 pass; `node scripts/dev/test.mjs --features notify-ready tests/integration/notify-ready.test.mjs` 12 of 12 pass against the throwaway test database. Those cover the migration, the query that finds who is due, the mark, the queueing, the drain sending the template, and the four cases the task named (asked and now usable gets one; still off gets none; asked twice gets one; a person who left gets none), plus a tester whose item rests on something in testing.

Still not verified:

- No real email was sent. The tests stop at the queue and the platform's mock transport.
- How the email looks in a mail client. It uses the shared template unchanged.
- A real switch-on from the control page: the tests set states in the database directly, as `docs/14` prescribes.
- The migration on a database that already holds data. It has run only on the empty test database (it adds one nullable column).
- That `req.user.sub` always equals `iam.user_profile.id` under Keycloak sign-in in production. It does in the test harness.
- Type-check: not run, because there are no screens.
