# Notification drafts (`review-drafts`)

RF2 package E, 2026-12-23. Catalogue row `review-drafts` (650), migration `666_feat_review-drafts.sql`.

## What it does

Drafts of the notifications Report.Farm **would** send about a farm's open alerts, held on
the farm page for the customer to read. **Nothing is ever sent**: there is no sender, no
email, no text, no webhook, and no queue entry. Accepting a draft only records the decision.
The panel and every answer say so (`sent: false`).

- `GET  /farm/farms/:farmId/review-drafts`: the drafts, waiting ones first, then newest (100 shown). Everyone in the account (`view`, keeps working while paused).
- `POST /farm/farms/:farmId/review-drafts/refresh`: build drafts now. Owners and managers (`alerts`).
- `POST /farm/farms/:farmId/review-drafts/:draftId` `{ "status": "accepted" | "dismissed" }`: decide one. Owners and managers. The same decision again changes nothing; a different decision on a decided draft is `409 already_decided`.
- A worker (`SCAN_WORKER=1`, every 15 minutes) builds drafts for every farm whose customer may use the capability. One failing farm does not stop the rest.
- Every route answers 404 unless `FARM_RF2=1`; the worker does nothing then.

States: `draft`, `accepted`, `dismissed`.

## How a draft is made (`features/review-drafts/rules.mjs`)

A port of the RF2 kit's `digest` (`gateway.py`) as previewed by `notify.py`:

1. Read the farm's open alerts (`status` open or acknowledged) from the last 16 days.
2. Each alert's day is its creation day **on the farm's clock** (`farm_profile.timezone`); today is the farm's today.
3. Per zone and rule (alert category), take the newest open alert. The kit takes each zone's newest record and every rule on it; one alert is one rule, so this is the same idea per rule.
4. Leave it out if it is more than **14 days** old.
5. Leave it out if the same rule on the same zone was drafted less than **7 days** before (or later than this alert). A farm-wide alert (no zone) is its own "zone".
6. Otherwise make a draft and move the cooldown day forward. Drafts and cooldown state are written in one transaction, under a per-farm lock, so two workers cannot both pass the same cooldown.

The cooldown state is kept per customer and farm in `farm.review_draft_state`. The draft's
stable id (`draft_key`) is the kit's: sha256 of `[tenant, farm, zone]`, then rule and day, so
running again changes nothing.

### Thresholds: rehearsal defaults

The 14-day freshness and 7-day cooldown are the kit's (`RF2-Board.md`, "Notification and field
loop": *"It suppresses stale rows after 14 days and repeats of the same rule and zone inside
seven days. Those defaults are for rehearsal only."*). They are provisional triage settings,
not tuned for any source, crop or person, and the screen says so. Before anything is ever
delivered the board requires: freshness per source and crop, opt-in channels, recipient
roles, quiet hours, escalation limits, bundling by farm and route, a transactional outbox with
retries and delivery audit. None of that is built here.

## Words

`compose()` makes: the alert's title; `(zone, farm)` when known; the alert's summary; "Open
Report.Farm to see the details." Missing parts are left out, never filled in. Everything that
reads as a coordinate (decimal degrees, degree signs, N/S/E/W, lat/lon labels) is replaced by
"[location left out]" (board: *"Avoid sensitive coordinates in messages"*). No evidence, ids,
people's names or numbers from the alert's evidence are copied in.

## Who sees what

- Another customer: 404 on every route.
- Viewers read; only owners and managers refresh or decide (403 otherwise).
- Origins: a draft keeps its alert's origin (`evidence.origin`, default `observed`; an
  unknown origin is not drafted). Drafts are made only from alerts of the origins the
  account may see (`visibleOrigins`): a customer's from `observed` alerts only, and other
  origins neither make a draft nor move the cooldown. A demo account
  (`platform.demo_account`) has `public_reference` and `simulated` drafts too, labelled on screen.
- Consent (`farm.farm_consent`): **not applied here.** Drafts read only alerts the platform
  already shows the customer; they do not read the farm's own instrument records. A view that
  raises alerts from those records must check consent when it raises them.

## Outside sources

None.

## Left out, and why

- Delivery of any kind (by design; the board keeps previews unsent until approved).
- A signed in-app link in the message: the draft lives in the app already.
- Per-source freshness, quiet hours, channels, recipients, escalation (owner decisions first).
- Accepting does not "carry forward" anything else: the cooldown moves when a draft is made,
  and dismissing does not reset it.

## Settings

`FARM_RF2=1` (the RF2 family). `SCAN_WORKER=1` for the worker. No other setting.

## Tests

- `node --test tests/unit/review-drafts.test.mjs` (15 pass, 2026-12-23)
- `node scripts/dev/test.mjs --features review-drafts tests/integration/review-drafts.test.mjs` (16 pass, 2026-12-24)
- `node scripts/dev/typecheck.mjs src/crm/features/review-drafts` (no new type errors)

## Known platform gap

`visibleOrigins(c, …)` in `_rf2/shared.mjs` fails inside `withTenantConn` (the tenant role may
not read `platform.demo_account`). This feature asks through the pool with the signed-in
tenant id, as `field-watch` does. A `GRANT SELECT ON platform.demo_account TO farm_app` (or a
security-definer function) would let it run in the tenant connection.
