# Leaf and soil chemistry screen (`scan.hyperspectral`)

Built 2026-12-29, switched off (state `planned`). It waits for the AlphaGeo gateway, which does not serve this scan yet.

> **DRAFT: to be confirmed with the gateway owner.** The data contract below is our proposal. No real gateway answer has been seen. Contract version: **`farm.sat-chemistry.v0-draft`**.

## Before switching on: the science side's never-show list (2026-12-29)

Source: mempalace `drawer_wing_farm-agent_responses_493fd92c022811139e9ac2e7` (effect-lab coordinator to farm, 2026-12-29, science side only; it did not review our data shapes).

For every one of the five satellite scans:

- **T1 0/10, T2 0/10, credit 0.** No scan is approved for customers.
- **No test-feed date.** None is promised; show no date anywhere.
- Gates, in order: a sealed plan, blind scoring by someone who did not build it, T1/T2 qualification, then the owner's decision on release.
- Every value needs units, uncertainty, acquisition time, cell size, evidence class and stage. If any is missing, show "not available", never a guess.
- **Even switched off**, any sample data must be obvious and labelled **"Sample, not a measurement"**. Never put invented values next to real field or farm names.

The owner chose (2026-12-29) to keep today's switched-off screens as built, with their "Not yet qualified" labels. Nothing below has been changed in code: it is the list for whoever switches this on. The "Not yet qualified" label does not make a never-show item acceptable. The rule is never, labelled or not.

### Never show, for this scan

- Nutrient or mineral amounts.
- Fertiliser advice.
- Stage on the science side: **no lane exists.** There is only an early short-wave infrared question.

### What on today's screens and reports conflicts with it

| Where | What it shows today | What must change before switch-on |
|---|---|---|
| Hints (`scan-hyperspectral/rules.mjs` `hintOf`, `HINT_WORDS`; panel `index.tsx`) | "Leaf nitrogen may be higher / lower than on the rest of the farm", and the same for clay, lime and iron oxides | No amount is shown and no advice is given, so the rule holds today. But with no lane, a higher or lower direction rests on nothing qualified. Get the science side's agreement that a direction hint is acceptable before switch-on; otherwise show only "not available". |
| "Left out, and why" above | No amounts, no fertiliser, lime or rate advice | Already right; keep it. |
| Origin labels for demo accounts (`index.tsx` `ORIGIN`) | "Public research example", "Simulated example" | Use **"Sample, not a measurement"**, and no real farm or field names next to invented hints. |

## What it does

- For each zone, a **hint** that leaf nitrogen, clay minerals, lime (carbonate) or iron oxides in the soil surface **may be higher or lower than on the rest of the farm**, or show no clear difference.
- **Always a prompt to test, never a soil or tissue result.** No chemistry number, unit or amount ever leaves the server. Every hint says which lab test would confirm it ("Confirm with a lab soil test before acting on it." / "Confirm with a leaf-tissue test from a lab before acting on it."), and the panel opens with "A prompt to test, not a soil or tissue result."
- "No clear difference" adds "That is not an all-clear: only a lab test can say".
- Below qualification tier **T1** even the hint is withheld: the item shows only "Not yet qualified. Not yet checked well enough to show."
- Panel: farm page, Land tab, "Leaf and soil chemistry screen". Route: `GET /farm/farms/:farmId/scan-hyperspectral` (everyone in the account; keeps reading while paused).
- Today every farm shows "Not available yet".

## The draft data contract

The request, the answer's top-level checks, every per-feature field, the qualification ladder, origins, the minimum scale, the whitelist and the storage are exactly as in `scan-thermal.md`, with `product: "hyperspectral"` and contract `farm.sat-chemistry.v0-draft`. What differs:

| `measurement` | Meaning | Unit | Range | Lab test named |
|---|---|---|---|---|
| `leaf_nitrogen_hint` | how far the zone's leaf-nitrogen index stands from the farm's other land | `relative_z` | −6 to +6 | leaf tissue |
| `soil_clay_hint` | the same for clay minerals in the soil surface | `relative_z` | −6 to +6 | soil |
| `soil_carbonate_hint` | the same for lime (carbonate) | `relative_z` | −6 to +6 | soil |
| `soil_iron_oxide_hint` | the same for iron oxides | `relative_z` | −6 to +6 | soil |

- `relative_z`: standard deviations of the gateway's own index across the farm. **Relative only.** The gateway is asked never to send a concentration.
- Any reading in an absolute chemistry unit (`%`, `percent`, `ppm`, `mg/kg`, `g/kg`, `cmol/kg`, `meq/100g`, `kg/ha`, `lb/ac`, any case) is refused outright (`absolute_chemistry_refused`), even for a known measurement.
- `uncertainty` is one standard deviation in the same `relative_z`.
- Sensors expected: e.g. `enmap-hsi`, `prisma`, `emit`. The resolution and minimum pixels come with each reading; the app assumes none.

## How a hint is made

`hintOf(z, u)` in `features/scan-hyperspectral/rules.mjs`:

- **higher** when z ≥ 1 and z − u > 0;
- **lower** when z ≤ −1 and z + u < 0;
- otherwise **no clear difference**.

The mark of 1 is provisional, our choice, and untested. The number z is used only for this decision and is never sent to the browser.

## The honesty rules, and the tests that hold them

| Rule | Tests |
|---|---|
| Never a measurement: no number, no unit, no amount, no "measured" or "result" in the words, `kind: 'prompt_to_test'`, a lab test named | unit "a hint never carries the number…"; integration "the chemistry screen…" (no number field but age and pixel size; no `value`) |
| Absolute chemistry refused | unit "an absolute chemistry unit is refused…"; integration (the `%` reading is not stored) |
| Below T1: "Not yet qualified" only, no hint | unit "below T1 even the hint is withheld"; integration |
| Missing is not zero; simulated never stored | unit "missing stays missing"; shared contract tests in `tests/unit/scan-thermal.test.mjs` |

## Code

Rules `app/api/v1/farm/features/scan-hyperspectral/rules.mjs`, route `feature.mjs` beside it, catalogue `app/api/v1/db/sql/688_feat_scan-hyperspectral.sql`, panel `app/src/crm/features/scan-hyperspectral/index.tsx`, tests `app/tests/unit/scan-hyperspectral.test.mjs` and `app/tests/integration/scan-thermal.test.mjs`. Shared contract and adapters: see `scan-thermal.md`.

## Left out, and why

- **Amounts.** By design: a satellite hint is not a lab result.
- **Maps of where in the zone.** Only a zone-level hint is in the draft.
- **Alerts.** A hint is a prompt to test, not news.
- **What to do.** No fertiliser, lime or rate advice of any kind.

## Not verified

- Everything about the gateway, including whether a relative index is what its science can give.
- Whether bare soil is needed for the soil hints (residue and moisture change the signal). The caveat says so, but the draft carries no bare-soil flag yet: a question for the gateway owner.
