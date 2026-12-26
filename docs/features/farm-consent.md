# Data agreement (farm-consent)

Written 2026-12-23 for RF2 (package B). Catalogue capability: `farm-consent` ("Data agreement", 650). Behind `FARM_RF2=1`.

**State: built and tested, not switched on. The agreement wording below is a DRAFT for the owner to review.** Not seen in a browser.

## What it does

One agreement per farm lets Report.Farm use that farm's own records: water meter readings, soil probe readings and other instrument records the farm brings in (owner's decision of 2026-12-23: one agreement covers everything). Every RF2 view that uses the farm's own records asks `consentOf()` in `app/api/v1/farm/features/_rf2/shared.mjs` and answers `unavailable('no_consent')` without it. Greenness from public satellite pictures does not need it.

On the farm's Overview tab, a "Data agreement" panel shows where the agreement stands, the words, and (to owners only) a button to agree or to withdraw. Withdrawing asks first, on the page.

## Routes

All under `/api/v1`. With `FARM_RF2` not `1`, the feature adds no routes, so every one answers 404.

| Route | Who | What |
|---|---|---|
| `GET /farm/farms/:farmId/consent` | everyone in the account; still answers while paused | `{ state, current_version, live, history, agreement_text }`. `state` is `given`, `outdated` (given to older words) or `not_given`. `history` is the newest 20 changes, with who and when. |
| `POST /farm/farms/:farmId/consent` | account owners, as a person | `{ "version": "v1" }`. The version must be the current one (`CONSENT_VERSION`), so nobody agrees to words they were not shown. Giving it again changes nothing. Giving it over an older version withdraws the older one in the same step. |
| `DELETE /farm/farms/:farmId/consent` | account owners and Report.Farm staff | Withdraws. Doing it again changes nothing. |

**Decisions taken without the owner:**

1. **Staff cannot agree for a farm** (403 `owner_must_agree`), nor can a token with no person behind it. An agreement is the farmer's.
2. **Staff can withdraw**, for a farmer who asks by phone or email. The audit entry says it was staff.
3. **Withdrawing works whatever the switch says.** The `DELETE` route has no capability, so it works when `farm-consent` is paused or switched off; the platform then lets only owners and staff through. A farm must always be able to take its agreement back. It is still behind `FARM_RF2`.
4. **A row per agreement; nothing deleted.** Withdrawing stamps `revoked_at` and `revoked_by` (650 table). Every change is written to the audit log (`farm.consent.given`, `farm.consent.revoked`).
5. **People are named as colleagues see them.** Staff are "Report.Farm staff"; someone who has left the account has no name (null), and the screen says so.

## How it is decided

There are no numbers. The rule is in `app/api/v1/farm/features/farm-consent/rules.mjs`:

- **given**: the newest row not withdrawn names the current version.
- **outdated**: the newest row not withdrawn names an older version. The screen asks the owner to agree to the new words.
- **not_given**: no row, or every row withdrawn.

`consentOf()` (shared, not this package's) counts only an agreement to the current words (`CONSENT_VERSION`). An agreement to older words counts as none, so every view answers `no_consent` until the owner agrees again. `liveAgreement()` returns the live row whatever its version; only this consent page uses it, to show "outdated" and replace the old agreement.

## The agreement, version v1 (DRAFT)

**DRAFT: for the owner to review before the feature is switched on.** The same words are in `app/api/v1/farm/features/farm-consent/agreement.mjs`, which the screen shows; a unit test fails if the two differ. When the owner has approved them, set `draft: false` there. Any change of meaning needs a new version (`CONSENT_VERSION` in `_rf2/shared.mjs`), so an old agreement is never read as agreeing to new words.

> **Using your farm's own records**
>
> This agreement is about the records that come from your own farm: water meter readings, soil probe readings, and other instrument records you bring in. Pictures from public satellites do not need it.
>
> By agreeing, you let Report.Farm do four things with those records. One: measure your farm with them, and show you the results. Two: keep the results we make from them, such as watering summaries and checks on your sensors, and show them to the people in your account. Three: use them, with your farm's name and location removed, to test and improve the methods and models behind Report.Farm. Four: add them into totals for a whole region, where no single farm can be picked out.
>
> We do not sell your records. We do not show them to other customers. Regional totals leave out any group too small to hide a single farm.
>
> Only an owner of the account can agree, and any owner can withdraw the agreement at any time on this page. When it is withdrawn, we stop using your records for anything new straight away. Results already shown to you stay in your account. Records already folded into regional totals or into a tested model cannot be pulled back out of them.
>
> We keep a record of who agreed or withdrew, and when.

**Points for the owner to decide while reviewing:**

- The RF2 board directive asks for "explicit rights for on-farm measurements, derivatives, model training and any external aggregation separately". The owner chose one agreement for all four (2026-12-23). The words list the four uses one by one so the farmer can see each; they cannot accept some and refuse others.
- "We do not sell your records" and "Regional totals leave out any group too small to hide a single farm" are promises. Nothing in the product sells records today, and regional totals (`regional-intel`) are not built, so nothing breaks them yet; whoever builds regional totals must keep the second one, with a minimum group size the owner sets.
- "Records already folded into ... a tested model cannot be pulled back out" is true of how models work; the owner may want a lawyer to word it.
- The words have not been read by a lawyer. They are plain-language, not a contract.

## Settings

`FARM_RF2=1` turns the routes on. Nothing else: no outside service, no worker, no emails.

## What was left out, and why

- **Separate agreements for each use.** The owner decided one agreement covers all.
- **Agreement by someone other than an owner** (a manager, or staff on the farm's behalf).
- **An email to owners when the agreement is given or withdrawn.** Not asked for; the audit log keeps every change.
- **Asking for agreement when the farm is added.** The panel is where it is given; onboarding is not this package's.

## Needs from the platform

- **The screen cannot tell whether `FARM_RF2` is on.** With the flag off and the capability switched on, the panel would show and say the agreement is not available here. A flag the screens can read (for example in the catalogue answer) would let RF2 panels hide instead.

## Tests

- `node --test tests/unit/farm-consent.test.mjs`: where the agreement stands (never given, given, outdated, withdrawn, someone who left); "I agree" must name the current version; the words are v1, a draft, cover the four uses, and are the same here as in code; no promise of savings, yield or safety; with `FARM_RF2` off there are no routes and every handler answers 404 without touching the database. **11 of 11 pass** (2026-12-23).
- `node scripts/dev/test.mjs --features farm-consent tests/integration/farm-consent.test.mjs` (with `FARM_RF2=1` set by the file): **17 of 17 pass** (2026-12-24). Covers: another customer gets 404 on every route; a manager and a viewer cannot agree or withdraw; staff cannot agree but can withdraw; switched off or not in the plan refuses reading and agreeing but withdrawing still works; paused keeps reading; bad input refused; agreeing or withdrawing twice changes nothing; no agreement stays "not given"; every change is in the audit log; the migration runs twice and does not switch anything on.
- `node scripts/dev/typecheck.mjs src/crm/features/farm-consent`: no new type errors.
- `consentOf()` (shared) is checked against what the owner did: none, given, another customer's id, withdrawn, and an agreement to older words (counts as none; `liveAgreement()` still sees it).

## Not verified

- The screen has not been opened in a browser, at any width.
- When `farm-consent` is switched off the panel is hidden, so an owner can withdraw only through the API (the route allows it). A way to withdraw from the screen in that case is not built.
- No lawyer has read the words.
