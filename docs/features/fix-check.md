# Did the fix work? (`fix-check`)

Built 2026-12-18, not switched on. Needs `crop-health` (and with it `scan.optical`) to be on.

**State of the tests, 2026-12-18 (after review).** The rule's 34 unit tests pass (`node --test tests/unit/fix-check.test.mjs`), the 32 API tests pass (`node scripts/dev/test.mjs --features fix-check tests/integration/fix-check.test.mjs`), and the screen type-checks with no new errors. The `tests` evidence row is recorded by `411_feat_fix-check__more.sql`. Nothing is switched on.

**Review fixes, 2026-12-18.** An independent review found ten problems; all ten are fixed and each has a test:
"Came back" given for a rise smaller than a real change; "a difference under 0.10" said when one pass differed by more; "we saw no drop" claimed when there was a drop that had recovered, or nothing earlier to look at; a verdict marked final that still changed after the watch, and promised a held drop "will count" when it never could; alert-made actions saying "before you acted" about the day the alert was closed; a long closing note thrown away for the title; invisible text accepted; dates from another year shown without the year; and "Still low" for a zone that came back and then fell again.

## What it does

- People record what they did in a zone: the zone, the day, and a few words. Owners and managers can record and remove; everyone in the account can read.
- When an alert on a zone is closed as "dealt with", an action is recorded by itself, if the customer has this capability at that moment. It is dated the day the alert was closed, in the farm's time zone. Its words are the note typed when closing (cut on a word, with "…", when longer than 300 letters), or "Dealt with: <the alert's title>". Its sentences say "before the alert was closed", not "before you acted", and say that the day may be later than the work, and that an owner or manager can remove it and record the real day.
- For every action the panel on the Crop tab says how the zone's greenness compares before and after. It gives a verdict only once two clear passes follow the action. Before that it says what is missing.
- It always says that it compares numbers and cannot tell what caused a change.

Only the action is stored (`farm.fix_check_action`). The verdict is worked out from the stored readings every time it is shown, so it can never disagree with the Crop health panel above it, and it corrects itself when a held-back pass is confirmed or thrown out.

## How each answer is made

The rule is `judge()` in `app/api/v1/farm/features/fix-check/rules.mjs`. It is pure and has its own unit tests. It uses only trusted readings: the ones the platform's check (`checkSeries`, from the kit) marks `ok`. A sharp drop that is still waiting for a second pass, and a pass thrown out as haze, are never used.

Three levels are read:

| Name | What it is |
|---|---|
| before | The newest trusted reading on or before the day of the action, at most 21 days old. |
| normal | The highest trusted reading in the 60 days before the action, kept only when it is at least 0.10 above `before`. If there is one, the zone "had dropped" when the person acted. |
| after | The two newest trusted readings in the 42 days after the action. |

Only what was known by the end of the 42 days counts. Readings after it are dropped and the rest are checked again with the platform's own check, so a pass after the watch can neither confirm nor throw out a pass inside it. A verdict marked final therefore never changes. The rule is given the platform check (`checkSeries` from the kit) to do this; it refuses to run without it.

A pass on the day of the action counts as before it. Sentinel-2 passes at about 10:30 in the morning, local solar time, and a crop does not answer in hours.

| Answer | When |
|---|---|
| Nothing to compare with | No trusted reading in the 21 days up to the action. |
| No clear pass yet | No trusted reading since the action, and the 42 days are not over. |
| Too early to say | One trusted reading since the action. One is never enough: haze the cloud map missed looks like a change. |
| No verdict | The 42 days ended with fewer than two trusted readings. |
| Came back | The zone had dropped, and both `after` readings are within 0.05 of `normal` **and** at least 0.10 above `before`. A smaller rise is not a change at all, so it is not called coming back. |
| Still low | The zone had dropped and is not back by that test. This includes "partly back" and "lower still"; the numbers are shown. The sentence says when only one of the two passes was back, and when it was close to its old level but rose less than 0.10. |
| Low again (label; state `still_low`) | As Still low, but two passes in a row earlier in the watch were back. The sentence says when it was back, then that it is below it again. |
| Went up | The zone had not dropped, and both `after` readings are at least 0.10 above `before`. Called a rise, not a recovery. The sentence says what was looked at: "when you acted it was not 0.10 or more below its highest reading of the 60 days before", or, when there is no earlier reading in those 60 days, that we cannot tell whether it had dropped. |
| Went down | The zone had not dropped, and both `after` readings are at least 0.10 below `before`. |
| No real change | The zone had not dropped, and the readings do not both differ from `before` by 0.10 in the same direction. When one of them did differ by 0.10 or more, the sentence says the two passes do not agree on a change, never that the difference was under 0.10. |

When the two `after` readings disagree, the one that claims less decides. While the 42 days are running, a verdict says it can still change and until when. If the newest pass is a sharp drop still waiting for a second pass, the answer says it will count once another clear pass agrees. Once the 42 days are over, a drop on the last pass that nothing confirmed in time is said not to be counted, with no promise.

Dates in the sentences carry the year when it is not the current year.

The task asked for three verdicts: came back, still low, no real change. "Went up" and "Went down" were added because a zone that had not dropped cannot "come back" or be "still low", and calling a real move "no real change" would be false.

Every sentence the customer reads is made by `describe()` in the same file, from the measured numbers and their dates. Nothing is rounded into a score, and no number is shown that was not measured. With no readings the answer has no numbers at all.

### What it cannot tell

- **Cause.** Rain, heat, the crop's own growth and ripening, harvest and mowing all move greenness. Nothing here compares the zone with weather, with a neighbouring zone, or with what the same zone did in other years. "Came back" does not prove the action worked, and "Still low" does not prove it failed. The panel says this under every list, and "Came back" and "Went up" repeat it in their own sentence.
- **Anything but greenness.** A fix to a leak, a fence or a drain that does not change the crop's green cover will show as "No real change".
- **Small changes.** A difference under 0.10 is not called a change.
- **Speed.** Two clear passes can take weeks when it is cloudy. After 42 days with fewer than two, there is no verdict.
- NDVI itself has not been checked against field measurements here (see `crop-health`).

## Thresholds and where they came from

All four are starting points, not field-tested values. They are constants at the top of `rules.mjs`.

| Value | Constant | Where it came from |
|---|---|---|
| 0.10, a real change | `REAL` | The same size the platform uses to hold back a sharp drop (`DROP` in `farm/crop-series.mjs`) and its smallest alert level (`LEVELS.small` in `farm/change-rules.mjs`). That number came from the December 2026 probe: passes one day apart never differed by more than 0.021, and a known haze case fell by 0.22. Eight pairs is a small sample. The kit does not export `DROP`, so the value is repeated here. |
| 0.05, "back" | `REAL / 2` | The same form as the test that closes a greenness alert by itself (`findRecovery` in `farm/change-rules.mjs`: within half the alert level of where it was). |
| Two passes | in `judge()` | The platform's rule for alerts: one pass is never enough. |
| 21 days, how old "before" may be | `BEFORE_DAYS` | Our own choice. It matches how old news may be for an alert (`STALE_DAYS` in `farm/change-rules.mjs`). |
| 60 days, look-back for "normal" | `NORMAL_DAYS` | Our own choice. An alert looks back 35 days for the level before a drop, its two passes can be 20 days apart, and then someone has to act. Longer, and the season's own course is mistaken for a drop more often. |
| 42 days, the watch | `WATCH_DAYS` | Our own choice: long enough for regrowth to show on several clear passes, short enough that harvest months later is not read as "still low". Needs checking with people who know what happened in their fields. |
| 300 letters, 2 years back, 100 shown | `MAX_WHAT`, `OLDEST_DAYS`, `LIST` | Limits on input and list size. Two years is the shortest history a paid plan lists (Basic, in the draft plans). |

Before switching on, replay the rule over real zones where someone knows what was done and what happened, the way change alerts were replayed over the demo zone. That has not been done: no real action has been judged yet.

## Outside sources

None. The feature reads only what is already stored: the greenness readings from the crop-health scan, and the alert that was closed. Nothing is fetched and nothing leaves the app.

One public fact is relied on, for the choice that a pass on the day of the action counts as before it: Sentinel-2 crosses at "a 10:30 (am) Mean Local Solar Time (MLST) at the descending node" (Copernicus SentiWiki, Sentinel-2 mission, https://sentiwiki.copernicus.eu/web/s2-mission, read 2026-12-18).

## Rules it keeps

Each line is proved by the API tests (`app/tests/integration/fix-check.test.mjs`), which pass.

- Every query runs inside `withTenantConn` with `tenant_id = $n`; the table has the `tenant_iso` policy. The farm, the zone and the action are each checked to belong to the customer; anything else answers 404.
- The event handler receives every customer's alert events. It asks `access()` as that customer, then reads the alert again as that customer, so an old or changed event records nothing.
- An alert makes one action however often its event arrives (unique on `alert_id`), also after that action was removed (removed rows are kept, marked). Saving the same entry twice gives the first one back (unique on zone, day and words).
- Paused: the list stays readable; recording and removing are refused; closing an alert records nothing. Alerts closed while it was off, paused or not in the plan are not made into actions later.
- No credits: the catalogue gives `fix-check` no price.
- "What was done" is one line of 1 to 300 letters. Line breaks and control characters become spaces; characters that show as nothing or reorder the text (zero-width spaces, direction overrides, soft hyphens, Hangul fillers) are taken out, and text with nothing visible left is refused. The joiners inside emoji and some scripts are kept.
- The answer holds no people's names. `created_by` is stored for the audit trail and never sent.

## What was left out, and why

- **No message when a verdict arrives.** Not asked for. It would need a worker and a stored "already told" mark. The verdict is seen when the Crop tab is opened.
- **No changing an action.** Remove it and record it again.
- **Not in reports.** The field report does not list actions or verdicts.
- **No roll-up for buyers** across supplier farms.
- **No comparison with weather, a neighbouring zone or other years.** That is what would be needed to say anything about cause, and it cannot be done honestly from one zone's greenness. Left out on purpose.
- **Actions for a whole farm.** Greenness is measured per zone, so an action needs a zone. An alert with no zone (a weather warning) records nothing.
- **The alert's own "before" level is not used.** The 60-day look-back is used for every action alike. If someone deals with an alert more than about 60 days after the zone was last at its old level, the drop is no longer seen and the answer falls back to "Went up", "Went down" or "No real change".
- **The verdict is not stored**, so there is no record of what it said on an earlier day.

## Known limits of the build

- The day of a reading is its UTC date; the day of an action is the farm's calendar day. For farms east of about 157°E the morning pass falls on the previous UTC date, so a pass on the morning after the action counts as "before". Not a problem in the United States.
- A farm whose time zone was never set is treated as UTC when an alert is closed, so an evening close in the US is dated the next day. The effect is the same one-day shift.
- An action made by closing an alert is dated the day the alert was closed, which may be later than the day the work was done. If the zone had already come back by then, the answer will be "No real change" or "No clear pass yet". The sentence now says the comparison is with the day the alert was closed, that this may be later than the work, and that an owner or manager can remove it and record the real day. The alert's own drop date is still not used as the baseline (see below).
- The same fix recorded by hand and by closing its alert is listed twice. Not treated as a fault: either can be removed.
- After a verdict is final, a sharp drop later in the season is not mentioned: the watch is about the action, not the season. The Crop health panel shows it.
- The panel has not been looked at in a browser. Unit tests cover the rule and its words, the API tests cover the routes and the event, and the type-check covers the screen's code.

## Settings

None. No environment variables.

## Files

- `app/api/v1/farm/features/fix-check/feature.mjs`: routes and the event handler.
- `app/api/v1/farm/features/fix-check/rules.mjs`: the rule and the words.
- `app/api/v1/db/sql/410_feat_fix-check.sql`: the table, and the catalogue row marked built.
- `app/api/v1/db/sql/411_feat_fix-check__more.sql`: the `tests` evidence row.
- `app/src/crm/features/fix-check/index.tsx`: the panel on the Crop tab.
- `app/tests/unit/fix-check.test.mjs`, `app/tests/integration/fix-check.test.mjs`.
